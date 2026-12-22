import { dominantPalette } from './layered-shapes.js';
import { cleanText } from './text-recovery.js';
import { paintShape } from './shape-drawing.js';

const colorAt=(data,i)=>(data[i*4]<<16)|(data[i*4+1]<<8)|data[i*4+2];
const rgb=c=>[c>>16,(c>>8)&255,c&255];
const hex=c=>c.toString(16).padStart(6,'0');
const delta=(a,b)=>Math.max(Math.abs((a>>16)-(b>>16)),Math.abs(((a>>8)&255)-((b>>8)&255)),Math.abs((a&255)-(b&255)));
const luminance=c=>{const [r,g,b]=rgb(c);return .299*r+.587*g+.114*b;};
const overlap=(a,b)=>Math.max(0,Math.min(a.x+a.w,b.x+b.w)-Math.max(a.x,b.x))*
  Math.max(0,Math.min(a.y+a.h,b.y+b.h)-Math.max(a.y,b.y));

// Only promote residuals on flat artwork. On a photographic slide nearby
// colors can form incidental contours that have no independently editable meaning.
export function isFlatArtwork(pixels,palette=dominantPalette(pixels)) {
  const {width,height,data}=pixels,n=width*height;
  if(width<600||height<360||palette.length<3)return false;
  let explained=0,total=0;
  for(let i=0;i<n;i+=19){
    const color=colorAt(data,i);
    if(palette.some(p=>delta(p,color)<=9))explained++;
    total++;
  }
  return explained/total>=.89;
}

function solidCanvasColor(pixels,palette) {
  const {width,height,data}=pixels,samples=[];
  for(let i=0;i<30;i++) {
    const x=Math.floor(width*(i+.5)/30),y=Math.floor(height*(i+.5)/30);
    samples.push(colorAt(data,4*width+x),colorAt(data,(height-5)*width+x),
      colorAt(data,y*width+4),colorAt(data,y*width+width-5));
  }
  return palette.find(color=>samples.filter(s=>delta(s,color)<=9).length>=samples.length*.87);
}

function fitLocalText(pixels,lines,palette) {
  const {width,height,data}=pixels;
  const accepted=[];
  for(const line of lines) {
    if(line.confidence<45||line.h<9||line.w<14)continue;
    const {x,y,w,h}=line;
    const xa=Math.max(0,x-2),xb=Math.min(width,x+w+2),ya=Math.max(0,y-2),yb=Math.min(height,y+h+2);
    const surrounding=[];
    for(let px=xa;px<xb;px+=2)surrounding.push(colorAt(data,ya*width+px),colorAt(data,(yb-1)*width+px));
    for(let py=ya;py<yb;py+=2)surrounding.push(colorAt(data,py*width+xa),colorAt(data,py*width+xb-1));
    const matches=palette.map(c=>({c,total:surrounding.filter(s=>delta(c,s)<12).length})).sort((a,b)=>b.total-a.total);
    if(matches[0].total/surrounding.length<.74)continue;
    const bg=matches[0].c;
    const [br,bg1,bb]=rgb(bg);
    const ink=new Map(),touched=[];
    const light=luminance(bg)>132;
    for(let py=y;py<y+h;py++)for(let px=x;px<x+w;px++) {
      const id=py*width+px,c=colorAt(data,id),change=luminance(c)-luminance(bg);
      if(light?change>-10:change<10)continue;
      if(delta(c,bg)<13)continue;
      touched.push(id);
      if(Math.abs(change)>31){
        const key=c&0xf8f8f8,p=ink.get(key);
        if(p)p.n++;else ink.set(key,{n:1,c});
      }
    }
    if(touched.length<12||touched.length>w*h*.63||!ink.size)continue;
    const strongest=[...ink.values()].sort((a,b)=>b.n-a.n)[0].c;
    for(const id of touched) {
      const i=id*4;
      data[i]=br; data[i+1]=bg1; data[i+2]=bb;
    }
    accepted.push({...line,color:hex(strongest),bold:touched.length/(w*h)>.39});
  }
  return accepted;
}

function sourceTypography(pixels,background,line) {
  const {width,height,data}=pixels;
  const x0=Math.max(0,line.x),y0=Math.max(0,line.y),x1=Math.min(width,line.x+line.w),y1=Math.min(height,line.y+line.h);
  let ink=0,support=0,minX=x1,minY=y1,maxX=x0,maxY=y0,peak=0;
  for(let y=y0;y<y1;y++)for(let x=x0;x<x1;x++) {
    const i=y*width+x,d=delta(colorAt(data,i),colorAt(background.data,i));
    if(d>24)support++;
    peak=Math.max(peak,d);
  }
  if(peak<45)return line;
  for(let y=y0;y<y1;y++)for(let x=x0;x<x1;x++) {
    const i=y*width+x,d=delta(colorAt(data,i),colorAt(background.data,i));
    if(d<peak*.58)continue;
    ink++;minX=Math.min(minX,x);maxX=Math.max(maxX,x);minY=Math.min(minY,y);maxY=Math.max(maxY,y);
  }
  if(ink<10)return line;
  const glyphHeight=maxY-minY+1,glyphWidth=maxX-minX+1;
  const density=ink/Math.max(1,glyphHeight*glyphWidth);
  const bold=line.bold||((glyphHeight>19||line.y<height*.19)&&density>.204)||density>.285;
  // Use the visible glyph height rather than the full OCR line box when deriving
  // the size. Large titles in particular include extra vertical space.
  const fontPx=Math.max(7,Math.round(Math.min(line.fontPx*1.15,glyphHeight*(bold?1.29:1.32))));
  return {...line,bold,fontPx: support>glyphHeight*glyphWidth*.12?fontPx:line.fontPx};
}

function removeSourceInk(pixels,clean,model,text) {
  const {width,height,data}=pixels;
  // Remove glyph remnants only in the boxes replaced by native text. Use the
  // reconstructed surface's polarity, keeping nearby light capsule/badge fills.
  for(const line of text) {
    const r=Math.min(width,line.x+line.w+1),b=Math.min(height,line.y+line.h+1);
    const title=line.h>=14,ink=Number.parseInt(line.color,16);
    if(!Number.isFinite(ink)) continue;
    const glyphs=line.inkBoxes;
    for(let y=Math.max(0,line.y-1);y<b;y++)for(let x=Math.max(0,line.x-1);x<r;x++){
      if(glyphs?.length&&!glyphs.some(box=>x>=box.x-1&&x<box.x+box.w+1&&y>=box.y-1&&y<box.y+box.h+1))continue;
      const i=y*width+x,source=colorAt(data,i),plate=colorAt(model.data,i);
      if(delta(source,plate)<7)continue;
      // A badge can have a bright fill with dark letters, or a dark fill with
      // bright letters. Keep pixels unrelated to the measured glyph color.
      if(delta(source,ink)>Math.max(16,delta(ink,plate)*(title?.81:.7)))continue;
      const j=i*4;
      clean.data[j]=model.data[j];
      clean.data[j+1]=model.data[j+1];
      clean.data[j+2]=model.data[j+2];
    }
  }
}

function fillModel(pixels,back,candidates) {
  const {width,height}=pixels;
  const out=new OffscreenCanvas(width,height),ctx=out.getContext('2d',{willReadFrequently:true});
  ctx.fillStyle='#'+hex(back);ctx.fillRect(0,0,width,height);
  for(const object of candidates) {
    if(object.kind!=='shape'||object.layer||!object.fill&&!object.stroke&&!object.gradient)continue;
    paintShape(ctx,object);
  }
  return ctx.getImageData(0,0,width,height);
}

function polygon(cv,contour,epsilon) {
  const approx=new cv.Mat();
  try {
    cv.approxPolyDP(contour,approx,epsilon,true);
    const points=[];
    for(let i=0;i<approx.data32S.length;i+=2)points.push([approx.data32S[i],approx.data32S[i+1]]);
    return points;
  } finally {approx.delete();}
}

function drawnClaims(commands,box,residual,written,width,value) {
  const canvas=new OffscreenCanvas(box.w,box.h),ctx=canvas.getContext('2d',{willReadFrequently:true});
  ctx.translate(-box.x,-box.y);
  ctx.beginPath();
  for(const [kind,x,y] of commands) {
    if(kind==='M')ctx.moveTo(x,y);
    else if(kind==='L')ctx.lineTo(x,y);
    else ctx.closePath();
  }
  ctx.fill('evenodd');
  ctx.lineWidth=1.1;
  ctx.stroke();
  const mask=ctx.getImageData(0,0,box.w,box.h).data;
  for(let y=0;y<box.h;y++)for(let x=0;x<box.w;x++) {
    const i=(y+box.y)*width+x+box.x;
    if(mask[(y*box.w+x)*4+3]&&residual[i]===value)written[i]=1;
  }
}

function residualShapes(cv,pixels,clean,model,palette,back,candidates,accepted) {
  const {width,height}=pixels,size=width*height,residual=new Int16Array(size).fill(-1);
  const written=new Uint8Array(size),labelSize=Math.max(11,Math.round(size/102000));
  const protectedArea=new Uint8Array(size);
  for(const asset of candidates.filter(o=>o.kind==='table'||o.kind==='picture'&&!/^Preserved panel details/.test(o.name||''))) {
    for(let y=asset.y;y<asset.y+asset.h;y++)for(let x=asset.x;x<asset.x+asset.w;x++) {
      if(y<0||y>=height||x<0||x>=width)continue;
      if(asset.kind==='table'||!asset.mask||asset.mask[(y-asset.y)*asset.w+x-asset.x]>38)protectedArea[y*width+x]=1;
    }
  }
  for(let i=0;i<size;i++) {
    if(protectedArea[i])continue;
    const color=colorAt(clean.data,i),underlay=colorAt(model.data,i);
    if(delta(color,underlay)<14||delta(color,back)<10)continue;
    let winner=-1,best=17;
    for(let p=0;p<palette.length;p++) {
      const d=delta(color,palette[p]);
      if(d<best){winner=p;best=d;if(!d)break;}
    }
    if(winner>=0&&delta(palette[winner],underlay)>16)residual[i]=winner;
  }
  const mask=new cv.Mat(height,width,cv.CV_8UC1),objects=[];
  try {
    for(let p=0;p<palette.length;p++) {
      for(let i=0;i<size;i++)mask.data[i]=residual[i]===p?255:0;
      const contours=new cv.MatVector(),tree=new cv.Mat();
      try {
        cv.findContours(mask,contours,tree,cv.RETR_CCOMP,cv.CHAIN_APPROX_SIMPLE);
        for(let k=0;k<contours.size();k++) {
          if(tree.data32S[k*4+3]>=0)continue;
          const c=contours.get(k);
          try {
            const {x,y,width:w,height:h}=cv.boundingRect(c),box={x,y,w,h};
            if(w*h<labelSize||w*h>size*.34||(!h||!w))continue;
            if(accepted.some(line=>overlap(line,box)>w*h*.6))continue;
            const own=Math.abs(cv.contourArea(c));
            let coverage=0;
            for(let py=y;py<y+h;py++)for(let px=x;px<x+w;px++)if(residual[py*width+px]===p)coverage++;
            if(coverage<labelSize||own<4&&Math.min(w,h)>3)continue;
            const commands=[];
            const append=curve=>{
              if(curve.length<3)return;
              commands.push(['M',...curve[0]],...curve.slice(1).map(point=>['L',...point]),['Z']);
            };
            if(Math.min(w,h)<=3&&coverage>=w*h*.68) {
              commands.push(['M',x,y],['L',x+w,y],['L',x+w,y+h],['L',x,y+h],['Z']);
            } else {
              const points=polygon(cv,c,Math.max(.45,Math.min(w,h)*.013));
              if(points.length>85)continue;
              append(points);
              let hole=tree.data32S[k*4+2],attempts=0;
              while(hole>=0&&attempts<15) {
                const inner=contours.get(hole);
                try {if(Math.abs(cv.contourArea(inner))>5)append(polygon(cv,inner,.65));}
                finally {inner.delete();}
                hole=tree.data32S[hole*4];attempts++;
              }
            }
            if(!commands.length)continue;
            const sourceColor=palette[p];
            const caption=h<height*.043&&w<width*.17&&luminance(sourceColor)<135&&w*h<650
              ?'Traced lettering':Math.min(w,h)<=3?'Graphic rule':'Recovered color region';
            objects.push({...box,w:Math.max(1,w),h:Math.max(1,h),fill:hex(sourceColor),type:'rect',
              kind:'shape',commands,name:caption,coverage});
            drawnClaims(commands,box,residual,written,width,p);
          } finally {c.delete();}
        }
      } finally {contours.delete();tree.delete();}
    }
  } finally {mask.delete();}
  return {objects:objects.sort((a,b)=>b.coverage-a.coverage),written,protectedArea};
}

export function enrichFlatArtwork(cv,pixels,layered,lines) {
  const palette=dominantPalette(pixels);
  if(!isFlatArtwork(pixels,palette))return null;
  const back=solidCanvasColor(pixels,palette);
  if(back===undefined)return null;
  const {width,height}=pixels;
  const objects=(layered?.objects||[]).filter(item=>!/^Preserved panel details/.test(item.name||''));
  // The enamel palette already accounts for the complete artwork. The generic
  // residual pass can reintroduce its edge pixels as separate stationary shapes.
  if(objects.some(item=>item.kind==='table'||item.enamelPrimary))return null;
  const model=fillModel(pixels,back,objects);
  const cleaned=new ImageData(pixels.data.slice(),width,height);
  const pins=objects.filter(item=>item.kind==='picture');
  const cleanLines=cleanText(cleaned,lines,pins);
  const missed=lines.filter(line=>!cleanLines.some(t=>overlap(t,line)>line.w*line.h*.6)&&
    !pins.some(picture=>overlap(picture,line)>line.w*line.h*.19));
  const rescued=fitLocalText(cleaned,missed,palette);
  const text=[...cleanLines,...rescued].map(line=>sourceTypography(pixels,model,line)).sort((a,b)=>a.y-b.y||a.x-b.x);
  removeSourceInk(pixels,cleaned,model,text);
  const {objects:vector,written,protectedArea}=residualShapes(cv,pixels,cleaned,model,palette,back,objects,text);
  if(vector.length<12||vector.length>320)return null;
  const detail=new ImageData(width,height);
  let remaining=0,left=width,top=height,right=-1,bottom=-1;
  for(let i=0;i<width*height;i++){
    if(written[i]||protectedArea[i]||delta(colorAt(cleaned.data,i),colorAt(model.data,i))<=18)continue;
    const offset=i*4,x=i%width,y=Math.floor(i/width);
    left=Math.min(left,x);top=Math.min(top,y);right=Math.max(right,x);bottom=Math.max(bottom,y);
    detail.data.set(cleaned.data.subarray(offset,offset+3),offset);detail.data[offset+3]=255;remaining++;
  }
  if(remaining>width*height*.13)return null;
  // Keep sparse delicate residuals as a transparent, separately removable layer.
  if(remaining>100) {
    const w=right-left+1,h=bottom-top+1;
    const detailCanvas=new OffscreenCanvas(w,h);
    detailCanvas.getContext('2d').putImageData(detail,-left,-top);
    vector.push({x:left,y:top,w,h,layer:detailCanvas,name:'Fine artwork detail',kind:'picture'});
  }
  const background=new OffscreenCanvas(width,height),bgctx=background.getContext('2d');
  bgctx.fillStyle='#'+hex(back);bgctx.fillRect(0,0,width,height);
  const recoveries=[...objects.filter(o=>o.kind!=='picture'),...vector,...pins];
  return {objects:recoveries,background,backgroundColor:hex(back),texts:text};
}
