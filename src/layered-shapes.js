import { canvasFromPixels, maskOverlaps, roundGraphics, flatShape, proposeRegions, isolate, cacheFrameRegions, repair } from './layers.js';
import { detectShapes } from './shapes.js';
import { cleanText } from './text-recovery.js';
import { findTables } from './table-recovery.js';
import { detectFineLines, detectGraphicRuns } from './raster-geometry.js';
import { detectStructuralLayouts } from './structural-layout.js';
import { paintShape } from './shape-drawing.js';
import { estimateOcclusionBackdrop, orderOccludedShapes, recoverOccludedShapes } from './occluded-shapes.js';
import { detectPhotoMattes, matteOwnsShape } from './photo-matte.js';
import { photoDuplicatesGraphicDetail, recoverGraphicDetails } from './graphic-details.js';
import { recoverEnamelGraphics } from './enamel-graphics.js';

const colorAt=(data,i)=>(data[i*4]<<16)|(data[i*4+1]<<8)|data[i*4+2];
const rgb=c=>[c>>16,(c>>8)&255,c&255];
const css=c=>'#'+c.toString(16).padStart(6,'0');
const delta=(a,b)=>Math.max(Math.abs((a>>16)-(b>>16)),Math.abs(((a>>8)&255)-((b>>8)&255)),Math.abs((a&255)-(b&255)));
const area=b=>b.w*b.h;
const contains=(a,b,pad=0)=>b.x>=a.x-pad&&b.y>=a.y-pad&&b.x+b.w<=a.x+a.w+pad&&b.y+b.h<=a.y+a.h+pad;
const intersect=(a,b)=>Math.max(0,Math.min(a.x+a.w,b.x+b.w)-Math.max(a.x,b.x))*
  Math.max(0,Math.min(a.y+a.h,b.y+b.h)-Math.max(a.y,b.y));
const iou=(a,b)=>intersect(a,b)/(area(a)+area(b)-intersect(a,b));
const surface=(w,h)=>new OffscreenCanvas(w,h);
const context=canvas=>canvas.getContext('2d',{willReadFrequently:true});

export function dominantPalette({width,height,data}, separation=8) {
  // Quantize for frequency, then retain an actual pixel color for the PowerPoint fill.
  const bins=new Map(),stride=Math.max(1,Math.floor(width*height/265000));
  for(let i=0;i<width*height;i+=stride) {
    const color=colorAt(data,i),key=color&0xfcfcfc;
    let bin=bins.get(key);
    if(!bin) {bin={n:0,colors:new Map()};bins.set(key,bin);}
    bin.n++;
    bin.colors.set(color,(bin.colors.get(color)||0)+1);
  }
  const palette=[];
  const samples=[...bins.values()].filter(b=>b.n>=Math.max(9,width*height/stride*.00018)).sort((a,b)=>b.n-a.n);
  for(const {colors} of samples) {
    let best=0,count=0;
    for(const [color,n] of colors) if(n>count){best=color;count=n;}
    if(!palette.some(c=>delta(c,best)<=separation)) palette.push(best);
    if(palette.length===25) break;
  }
  return palette;
}

export function fitPanel(points,box) {
  const {x,y,w,h}=box;
  const min=Math.min(w,h),right=x+w-1,bottom=y+h-1,tolerance=Math.max(2,min*.029);
  const distances=points.map(([a,b])=>Math.min(Math.abs(a-x),Math.abs(a-right),Math.abs(b-y),Math.abs(b-bottom)));
  const corners=[[x,y],[right,y],[right,bottom],[x,bottom]];
  const cornerOffsets=corners.map(([a,b])=>Math.min(...points.map(([px,py])=>Math.hypot(a-px,b-py))));
  if(cornerOffsets.every(d=>d<=tolerance)&&distances.every(d=>d<=tolerance)) return {type:'rect'};
  const offset=cornerOffsets.reduce((sum,n)=>sum+n,0)/4;
  if(offset>1.6&&offset<min*.32&&cornerOffsets.every(n=>Math.abs(n-offset)<Math.max(3,offset*.52))) {
    const radius=Math.min(min/2,offset/(Math.SQRT2-1));
    const innerX=x+radius,innerY=y+radius;
    const pointsOnRound=points.every(([a,b])=>{
      const dx=Math.max(innerX-a,a-(right-radius),0),dy=Math.max(innerY-b,b-(bottom-radius),0);
      return Math.abs(Math.hypot(dx,dy)-radius)<=Math.max(3,radius*.22);
    });
    if(pointsOnRound) return {type:'roundRect',radius};
  }
  return {type:'rect',vertices:points};
}

function isolatedPanel(cv,pixels) {
  const {width,height,data}=pixels;
  if(width>760||height>440)return null;
  const palette=dominantPalette(pixels),background=palette[0];
  if(background===undefined)return null;
  const b=rgb(background);
  if(Math.min(...b)<242)return null;
  const mask=new cv.Mat(height,width,cv.CV_8UC1);
  let winner=null;
  try {
    for(const color of palette.slice(1,9)){
      const distance=delta(color,background),c=rgb(color);
      if(distance<10||distance>72||Math.max(...c)-Math.min(...c)<12)continue;
      for(let i=0;i<width*height;i++)mask.data[i]=delta(color,colorAt(data,i))<=7?255:0;
      contoursOf(cv,mask,(contour,box)=>{
        const {x,y,w,h}=box, amount=cv.contourArea(contour);
        if(amount<width*height*.19||w<width*.35||h<height*.24||x<5||y<5||
           x+w>width-4||y+h>height-4||amount/area(box)<.78)return;
        if(winner&&winner.coverage>=amount)return;
        const points=contourPoints(cv,contour,.8),model=fitPanel(points,box);
        if(model.vertices&&points.length>17)return;
        const index=(Math.max(0,y-2)*width+Math.round(x+w/2));
        const border=colorAt(data,index);
        winner={...box,...model,kind:'shape',fill:css(color).slice(1),bg:css(background).slice(1),coverage:amount,
          ...(delta(border,color)>=8&&delta(border,background)>10?{stroke:css(border).slice(1),strokeWidth:1.5}:{}),
          name:model.type==='roundRect'?'Recovered rounded panel':'Recovered panel'};
      });
    }
  } finally {mask.delete();}
  return winner?{...winner,mask:localMask(winner)}:null;
}

export function shapeOrder(shapes) {
  return [...shapes].sort((a,b)=>area(b)-area(a));
}

function contourPoints(cv,contour,epsilon) {
  const approx=new cv.Mat();
  try {
    cv.approxPolyDP(contour,approx,epsilon,true);
    const points=[];
    for(let i=0;i<approx.data32S.length;i+=2)points.push([approx.data32S[i],approx.data32S[i+1]]);
    return points;
  } finally {approx.delete();}
}

function contoursOf(cv,mask,visit) {
  const contours=new cv.MatVector(),hierarchy=new cv.Mat();
  try {
    cv.findContours(mask,contours,hierarchy,cv.RETR_EXTERNAL,cv.CHAIN_APPROX_SIMPLE);
    for(let i=0;i<contours.size();i++) {
      const contour=contours.get(i);
      try {
        const {x,y,width:w,height:h}=cv.boundingRect(contour);
        visit(contour,{x,y,w,h});
      } finally {contour.delete();}
    }
  } finally {contours.delete();hierarchy.delete();}
}

function localMask(shape) {
  const c=surface(shape.w,shape.h),ctx=context(c);
  ctx.translate(-shape.x,-shape.y);
  paintShape(ctx,shape);
  const a=ctx.getImageData(0,0,c.width,c.height).data,mask=new Uint8Array(c.width*c.height);
  for(let i=0;i<mask.length;i++)mask[i]=a[i*4+3];
  return mask;
}

function boundaryBackground(pixels,box,tolerance=12) {
  const {width,height,data}=pixels;
  const pos=[];
  for(let k=1;k<18;k++) {
    const x=box.x+Math.round((box.w-1)*k/18),y=box.y+Math.round((box.h-1)*k/18);
    if(box.y>1)pos.push((box.y-2)*width+x);
    if(box.y+box.h+1<height)pos.push((box.y+box.h+1)*width+x);
    if(box.x>1)pos.push(y*width+box.x-2);
    if(box.x+box.w+1<width)pos.push(y*width+box.x+box.w+1);
  }
  let best=null,n=0;
  const colors=pos.map(i=>colorAt(data,i));
  for(const c of colors) {
    const hits=colors.filter(d=>delta(c,d)<=tolerance).length;
    if(hits>n){n=hits;best=c;}
  }
  return colors.length&&n/colors.length>=.5?best:null;
}

function straightEdges(pixels,box) {
  const {width,height,data}=pixels;
  const band={x:Math.max(0,box.x-3),y:Math.max(0,box.y-3),w:box.w+6,h:box.h+6};
  const outer=boundaryBackground(pixels,band);
  if(outer===null)return null;
  const stroke=new Map();
  for(let k=1;k<10;k++) {
    const px=box.x+Math.floor(box.w*k/10),py=box.y+Math.floor(box.h*k/10);
    for(const [x,y] of [[px,box.y-1],[px,box.y+box.h],[box.x-1,py],[box.x+box.w,py]]) {
      if(x<0||y<0||x>=width||y>=height)continue;
      const c=colorAt(data,y*width+x);
      if(delta(c,outer)>13)stroke.set(c,(stroke.get(c)||0)+1);
    }
  }
  const border=[...stroke].sort((a,b)=>b[1]-a[1])[0];
  return {outer,border:border?.[1]>=4?border[0]:undefined};
}

function openOutline(cv,contour,pixels,color) {
  const {width,height,data}=pixels,path=contourPoints(cv,contour,1.15),points=[];
  for(let i=0;i<path.length;i++) {
    const [x0,y0]=path[i],[x1,y1]=path[(i+1)%path.length];
    const n=Math.max(1,Math.ceil(Math.hypot(x1-x0,y1-y0)/4));
    for(let j=0;j<n;j++){
      const x=x0+(x1-x0)*j/n,y=y0+(y1-y0)*j/n;
      let found=false;
      for(let py=Math.round(y)-2;py<=Math.round(y)+2;py++)for(let px=Math.round(x)-2;px<=Math.round(x)+2;px++){
        if(px>=0&&py>=0&&px<width&&py<height&&delta(colorAt(data,py*width+px),color)<15)found=true;
      }
      points.push({x,y,found});
    }
  }
  if(points.filter(p=>p.found).length/points.length>.96)return {type:'rect',vertices:path};
  let current=[];
  const runs=[];
  for(const p of [...points,...points.slice(0,1)]){
    if(p.found)current.push([p.x,p.y]);
    else if(current.length){runs.push(current);current=[];}
  }
  if(current.length)runs.push(current);
  const paths=runs.filter(run=>run.length>=6);
  return paths.length?{type:'rect',paths}:null;
}

function canvasFill(pixels) {
  const {width,height,data}=pixels,color=dominantPalette(pixels)[0];
  if(color===undefined)return null;
  let n=0,x0=width,y0=height,x1=0,y1=0;
  for(let y=0;y<height;y+=2)for(let x=0;x<width;x+=2) {
    if(delta(color,colorAt(data,y*width+x))>7)continue;
    n++;x0=Math.min(x,x0);x1=Math.max(x,x1);y0=Math.min(y,y0);y1=Math.max(y,y1);
  }
  const w=Math.min(width-x0,x1-x0+2),h=Math.min(height-y0,y1-y0+2);
  const c=rgb(color);
  if(n*4<width*height*.43||w<width*.87||h<height*.76||Math.max(...c)-Math.min(...c)<38)return null;
  const tracks=Array.from({length:32},(_,i)=>(i+.5)/32);
  const top=tracks.filter(t=>delta(color,colorAt(data,(y0+3)*width+x0+Math.floor(w*t)))<8).length;
  const bottom=tracks.filter(t=>delta(color,colorAt(data,(y0+h-5)*width+x0+Math.floor(w*t)))<8).length;
  if(Math.min(top,bottom)<24)return null;
  return {x:x0,y:y0,w,h,color};
}

// A smooth, full-page paint can be reconstructed behind exposed objects using
// the exterior pixels. Reject frames, photos, and patterned page backgrounds.
function gradientBackdrop(pixels) {
  const {width,height,data}=pixels;
  if(Math.min(width,height)<200)return null;
  const at=(x,y)=>colorAt(data,y*width+x);
  const ends=[[0,0],[width-1,0],[0,height-1],[width-1,height-1]];
  const corners=ends.map(([x,y])=>rgb(at(x,y)));
  if(Math.max(...ends.map(([x,y])=>delta(at(x,y),at(0,0))))<9)return null;
  const colorAtPoint=(x,y)=>{
    const u=x/(width-1),v=y/(height-1);
    const channels=corners[0].map((n,c)=>Math.round((n*(1-u)+corners[1][c]*u)*(1-v)+(corners[2][c]*(1-u)+corners[3][c]*u)*v));
    return (channels[0]<<16)|(channels[1]<<8)|channels[2];
  };
  for(let i=0;i<48;i++) {
    const x=Math.round(i*(width-1)/47),y=Math.round(i*(height-1)/47);
    if([[x,3],[x,height-4],[3,y],[width-4,y]].some(([a,b])=>delta(at(a,b),colorAtPoint(a,b))>6))return null;
  }
  let consistent=0;
  for(let y=1;y<24;y++)for(let x=1;x<32;x++) {
    const px=Math.round(x*(width-1)/32),py=Math.round(y*(height-1)/24);
    if(delta(at(px,py),colorAtPoint(px,py))<=8)consistent++;
  }
  return consistent>=31*23*.42?colorAtPoint:null;
}

function shapeCandidates(cv,pixels,lines,backdrop,gradient) {
  const {width,height,data}=pixels;
  const candidates=[],palette=dominantPalette(pixels,4), mask=new cv.Mat(height,width,cv.CV_8UC1);
  const kernel=cv.getStructuringElement(cv.MORPH_RECT,new cv.Size(3,3));
  const sealed=new cv.Mat();
  const colors=new Uint32Array(width*height);
  for(let i=0;i<colors.length;i++)colors[i]=colorAt(data,i);
  try {
    for(const color of palette) {
      const closest=palette.reduce((d,next)=>next===color?d:Math.min(d,delta(color,next)),Infinity);
      const tolerance=closest<=17?Math.max(2,Math.floor(closest/2)):6;
      for(let i=0;i<colors.length;i++)mask.data[i]=delta(color,colors[i])<=tolerance?255:0;
      cv.morphologyEx(mask,sealed,cv.MORPH_CLOSE,kernel);
      if(backdrop&&delta(color,backdrop.color)>28) {
        const {x,y,w,h}=backdrop,edgeX=x+1,hits=[];
        for(let py=y;py<y+h;py++){
          if([0,1,2,3].some(d=>Boolean(sealed.data[py*width+edgeX+d])))hits.push(py);
        }
        for(let i=1;i<hits.length;i++){
          const gap=hits[i]-hits[i-1];
          if(gap>h*.08&&gap<h*.28)for(let py=hits[i-1];py<=hits[i];py++)sealed.data[py*width+edgeX]=255;
        }
      }
      contoursOf(cv,sealed,(contour,box)=>{
        const {x,y,w,h}=box, scale=Math.max(1,Math.min(width,height)/720), ca=Math.abs(cv.contourArea(contour));
        const density=ca/area(box);
        if(w<17*scale||h<7*scale||area(box)<175*scale||density<(w>=h*2?.24:.31)) return;
        if(w>=width*.95&&h>=height*.88||h>=height*.98&&w<width*.12) return;
        // Full-height app chrome and single-pixel separators do not describe slide graphics.
        if(Math.min(w,h)/Math.max(w,h)<.025&&Math.min(w,h)<20*scale) return;
        const peri=cv.arcLength(contour,true);
        // Anti-aliased slanted arrowheads produce short pixel steps along both sides.
        const points=contourPoints(cv,contour,Math.max(w>=h*2&&density<.62?2.2:.8,Math.min(w,h)*.011));
        if(points.length<3||points.length>29) return;
        const pointsHull=new cv.Mat();
        let convexity;
        try {cv.convexHull(contour,pointsHull,false,true);convexity=ca/Math.max(1,cv.contourArea(pointsHull));}
        finally {pointsHull.delete();}
        const arrow=points.length>=6&&points.length<=10&&w>=h*2&&convexity>=.43&&density>=.24&&density<=.62;
        if((convexity<.88||density<.31)&&!arrow) return;
        let bg=boundaryBackground(pixels,box,tolerance<5?Math.max(3,tolerance):12);
        if(gradient&&bg===null) bg=gradient(x+w/2,y+h/2);
        if(bg===null) return;
        let border;
        const contrast=delta(bg,color);
        if(contrast<32) {
          const rim=straightEdges(pixels,box);
          if(rim&&rim.border!==undefined&&delta(rim.outer,bg)>12) {
            border=rim.border;bg=rim.outer;
          } else if(contrast<5||contrast<11&&(w<width*.065||h<height*.012))return;
        }
        const relevant=lines.some(line=>intersect(line,box)/area(box)>.37&&!contains(box,line,3));
        if(relevant&&h<height*.1) return;
        let model=fitPanel(points,box);
        if(model.type==='roundRect'&&model.radius>Math.min(w,h)*.18)model={type:'rect',vertices:points};
        if(model.vertices?.length>=9&&convexity>.95&&Math.min(w,h)>28)model.smooth=true;
        let fills=0,samples=0;
        const stride=Math.max(1,Math.floor(Math.sqrt(area(box)/4800)));
        for(let py=y;py<y+h;py+=stride)for(let px=x;px<x+w;px+=stride) {
          samples++;if(delta(color,colors[py*width+px])<=tolerance+2)fills++;
        }
        const fraction=fills/samples/(ca/area(box));
        if(contrast<11&&(convexity<.97||fraction<.76))return;
        if(fraction<.45) {
          // Closed thin loops keep a genuine editable stroke; the blue inside is transparent.
          const center=colors[(y+Math.floor(h/2))*width+x+Math.floor(w/2)];
          const strokeWidth=fills*stride*stride/peri;
          if(fraction<.007||fraction>.25||delta(center,bg)>13||strokeWidth<.6||strokeWidth>12*scale) return;
          if(backdrop&&x<=backdrop.x+3&&x+w<backdrop.x+backdrop.w-5) {
            model=openOutline(cv,contour,pixels,color);
            if(!model)return;
          }
          candidates.push({...box,...model,kind:'shape',stroke:css(color).slice(1),strokeWidth,bg:css(bg).slice(1),name:'Recovered outline',coverage:ca,confidence:convexity});
        } else {
          if(model.vertices&&fraction<(arrow?.65:.77)) return;
          candidates.push({...box,...model,kind:'shape',fill:css(color).slice(1),bg:css(bg).slice(1),
            ...(border===undefined?{}:{stroke:css(border).slice(1),strokeWidth:1.5}),
            name:'Recovered '+(model.type==='roundRect'?'rounded panel':model.vertices?'freeform':'rectangle'),coverage:ca,confidence:convexity});
        }
      });
    }
  } finally {mask.delete();kernel.delete();sealed.delete();}
  const selected=[];
  for(const shape of candidates.sort((a,b)=>b.coverage-a.coverage)) {
    const equivalent=selected.find(s=>iou(s,shape)>.87);
    if(!equivalent) {
      if(selected.some(parent=>intersect(parent,shape)/area(shape)>.72&&!contains(parent,shape,3)&&!contains(shape,parent,3))) continue;
      selected.push(shape);
      if(selected.length===100)break;
    } else if(equivalent.stroke&&!equivalent.fill&&shape.fill&&contains(equivalent,shape,3)) {
      equivalent.fill=shape.fill;
      equivalent.name=shape.name;
    }
  }
  return shapeOrder(selected).map(shape=>({...shape,mask:localMask(shape)}));
}

function brandMark(pixels,lines) {
  const {width,height,data}=pixels;
  // A cropped, heavily kerned wordmark can look like text to OCR. Preserve its
  // connected, single-color artwork rather than replacing it with a font.
  if(width>420||height>185||lines.length>1)return null;
  const line=lines[0]||{x:0,y:0,w:width,h:height};
  if(line.w<width*.34||line.h<height*.13)return null;
  if(line.text&&(!/^[A-Z][A-Z0-9]{2,15}$/i.test(line.text.trim())||line.text.length>16))return null;
  const colors=new Map();
  let xmin=Math.max(0,line.x-5),xmax=Math.min(width,line.x+line.w+6);
  let ymin=Math.max(0,line.y-6),ymax=Math.min(height,line.y+line.h+7);
  for(let y=ymin;y<ymax;y++)for(let x=xmin;x<xmax;x++){
    const c=colorAt(data,y*width+x),channels=rgb(c);
    if(Math.max(...channels)-Math.min(...channels)<62)continue;
    colors.set(c,(colors.get(c)||0)+1);
  }
  const best=[...colors].sort((a,b)=>b[1]-a[1])[0];
  if(!best||best[1]<Math.max(80,line.w*line.h*.07))return null;
  const ink=best[0],bg=0xffffff;
  let x0=xmax,y0=ymax,x1=xmin,y1=ymin,count=0;
  for(let y=ymin;y<ymax;y++)for(let x=xmin;x<xmax;x++)if(delta(ink,colorAt(data,y*width+x))<23){
    x0=Math.min(x,x0);y0=Math.min(y,y0);x1=Math.max(x,x1);y1=Math.max(y,y1);count++;
  }
  if(!count)return null;
  xmin=Math.max(0,x0-2);xmax=Math.min(width,x1+3);ymin=Math.max(0,y0-2);ymax=Math.min(height,y1+3);
  const w=xmax-xmin,h=ymax-ymin;
  if(w<width*.4||h<height*.12||w/h<2.5||w/h>12||count/area({w,h})>.66)return null;
  const c=surface(w,h),ctx=context(c),img=ctx.createImageData(w,h),mask=new Uint8Array(w*h);
  const channels=rgb(ink),distance=delta(ink,bg);
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const k=y*w+x,offset=((y+ymin)*width+x+xmin)*4;
    const alpha=Math.max(0,Math.min(1,delta(colorAt(data,offset/4),bg)/distance));
    if(delta(colorAt(data,offset/4),ink)>distance*(1-alpha)+28||alpha<.04)continue;
    img.data.set(channels,k*4);img.data[k*4+3]=mask[k]=Math.round(alpha*255);
  }
  ctx.putImageData(img,0,0);
  return {x:xmin,y:ymin,w,h,mask,layer:c,kind:'picture',name:'Brand mark',underlay:bg};
}

function prominentLightMark(cv,pixels,lines,backdrop) {
  if(!backdrop)return null;
  const {width,height,data}=pixels,mask=new cv.Mat(height,width,cv.CV_8UC1),joined=new cv.Mat();
  const unit=Math.max(1,Math.round(width/1500));
  const kernel=cv.getStructuringElement(cv.MORPH_RECT,new cv.Size(unit*9,unit*3));
  let result=null;
  try {
    for(let y=Math.round(backdrop.y+backdrop.h*.68);y<backdrop.y+backdrop.h;y++) {
      for(let x=Math.round(backdrop.x+backdrop.w*.71);x<backdrop.x+backdrop.w;x++) {
        const i=y*width+x,r=data[i*4],g=data[i*4+1],b=data[i*4+2];
        if(Math.min(r,g,b)>202)mask.data[i]=255;
      }
    }
    cv.morphologyEx(mask,joined,cv.MORPH_CLOSE,kernel);
    contoursOf(cv,joined,(_contour,box)=>{
      const {x,y,w,h}=box;
      if(w<backdrop.w*.07||w>backdrop.w*.24||h<backdrop.h*.026||h>backdrop.h*.085||w/h<2.7||w/h>7)return;
      if(lines.some(line=>intersect(line,box)>area(box)*.3&&line.text.includes(' ')))return;
      const c=surface(w,h),ctx=context(c),img=ctx.createImageData(w,h),own=new Uint8Array(w*h);
      const bg=rgb(backdrop.color);
      for(let py=0;py<h;py++)for(let px=0;px<w;px++) {
        const k=py*w+px,j=((y+py)*width+x+px)*4;
        const a=Math.max(0,Math.min(1,(Math.min(data[j],data[j+1],data[j+2])-Math.min(...bg))/(255-Math.min(...bg))));
        if(a<.08)continue;
        img.data.set([255,255,255,Math.round(a*255)],k*4);own[k]=img.data[k*4+3];
      }
      ctx.putImageData(img,0,0);
      result={...box,layer:c,mask:own,kind:'picture',name:'Brand mark',underlay:backdrop.color};
    });
    return result;
  } finally {mask.delete();joined.delete();kernel.delete();}
}

function subtractColor(source,base,clip) {
  const {data,width}=source;
  let n=0;
  const raw=clip?new Uint8Array(clip.w*clip.h):new Uint8Array(width*source.height);
  const x=clip?.x||0,y=clip?.y||0,w=clip?.w||width,h=clip?.h||source.height;
  for(let row=0;row<h;row++)for(let col=0;col<w;col++) {
    const i=(y+row)*width+x+col,p=row*w+col;
    if(clip&&!clip.mask[p])continue;
    if(delta(colorAt(data,i),colorAt(base.data,i))>17){raw[p]=255;n++;}
  }
  return {raw,n};
}

function photoAndMarks(cv,source,plate,objects,lines,backdrop,gradient) {
  const {width,height,data}=source,scale=Math.max(.53,Math.min(width,height)/900);
  const mask=new cv.Mat(height,width,cv.CV_8UC1),sealed=new cv.Mat();
  const kernel=cv.getStructuringElement(cv.MORPH_ELLIPSE,new cv.Size(5,5));
  const {raw}=subtractColor(source,plate);
  mask.data.set(raw);
  // Closing groups a photographic silhouette but does not turn neighboring graphics into one full-slide image.
  cv.morphologyEx(mask,sealed,cv.MORPH_CLOSE,kernel);
  const results=[];
  try {
    contoursOf(cv,sealed,(contour,box)=>{
      const {x,y,w,h}=box,ca=Math.abs(cv.contourArea(contour));
      if(w<28*scale||h<13*scale||ca<230*scale*scale||area(box)>width*height*.44||w/h>13) return;
      const recognized=lines.some(line=>intersect(line,box)/area(box)>.29);
      if(recognized&&h<height*.055) return;
      if(h<height*.065||w<width*.04) return;
      const vectors=objects.filter(item=>item.fill&&intersect(item,box)>.92*area(box));
      if(!gradient&&!vectors.length&&!contains(backdrop||{x:0,y:0,w:0,h:0},box,3)&&boundaryBackground(source,box)===null) return;
      let n=0,counts=new Set();
      for(let py=y;py<y+h;py+=3)for(let px=x;px<x+w;px+=3) {
        if(!raw[py*width+px])continue;
        n++;counts.add(colorAt(data,py*width+px)&0xf0f0f0);
      }
      if(n/Math.max(1,area(box)/9)<.18||counts.size<12) return;
      const perimeter=cv.arcLength(contour,true);
      if(perimeter/Math.sqrt(ca)>8) return;
      const c=surface(w,h),ctx=context(c),rgba=ctx.createImageData(w,h);
      const points=contourPoints(cv,contour,.85);
      ctx.fillStyle='#fff';ctx.beginPath();ctx.moveTo(points[0][0]-x,points[0][1]-y);
      for(const [a,b] of points.slice(1))ctx.lineTo(a-x,b-y);
      ctx.closePath();ctx.fill();
      const silhouette=ctx.getImageData(0,0,w,h).data;
      const ownMask=new Uint8Array(w*h);
      for(let py=0;py<h;py++)for(let px=0;px<w;px++) {
        const i=(y+py)*width+x+px,j=py*w+px;
        if(!silhouette[j*4+3])continue;
        rgba.data.set(data.subarray(i*4,i*4+3),j*4);
        rgba.data[j*4+3]=ownMask[j]=silhouette[j*4+3];
      }
      ctx.putImageData(rgba,0,0);
      const bg=backdrop&&contains(backdrop,box,3)?backdrop.color:boundaryBackground(source,box);
      results.push({...box,mask:ownMask,layer:c,kind:'picture',name:'Clipped picture',underlay:bg});
    });
    return results;
  } finally {mask.delete();sealed.delete();kernel.delete();}
}

// A verified simple shape owns its antialiased source edge as well as its fitted
// interior. Leave nearby pixels that do not look like a blend with its backing.
function claimDetailFringe(pixels,shape,used,claimed,cleanData) {
  const {x,y,w,h,mask,enamelBacking}=shape,{width,height,data}=pixels;
  const pad=3,fill=rgb(parseInt(shape.fill,16)),bg=rgb(parseInt(shape.bg,16));
  const part=(u,v)=>u>=0&&u<w&&v>=0&&v<h&&mask[v*w+u]>=45;
  for(let v=Math.max(-pad,-y);v<Math.min(h+pad,height-y);v++)for(let u=Math.max(-pad,-x);u<Math.min(w+pad,width-x);u++) {
    const i=(y+v)*width+x+u;
    const edge=(Math.max(0,Math.min(h-1,v))*w+Math.max(0,Math.min(w-1,u)))*3;
    const behind=enamelBacking?.subarray(edge,edge+3)||bg;
    if(!part(u,v)) {
      let nearby=false;
      for(let dy=-pad;dy<=pad&&!nearby;dy++)for(let dx=-pad;dx<=pad;dx++) {
        if(dx*dx+dy*dy<=pad*pad&&part(u+dx,v+dy)){nearby=true;break;}
      }
      if(!nearby)continue;
      const at=i*4;
      let energy=0,projection=0;
      for(let c=0;c<3;c++) {
        const change=fill[c]-behind[c];
        energy+=change*change;
        projection+=(data[at+c]-behind[c])*change;
      }
      const alpha=projection/energy;
      if(!Number.isFinite(alpha)||alpha<.035||alpha>1.13||
        fill.some((value,c)=>Math.abs(data[at+c]-behind[c]-(value-behind[c])*alpha)>14))continue;
    }
    used[i]=1;
    if(!claimed[i])cleanData.data.set(behind,i*4);
  }
}
function materialize(cv,pixels,shapes,graphics,lines,backdrop,gradient,photoMattes=[]) {
  const {width,height}=pixels,base=canvasFromPixels(pixels);
  const render=surface(width,height),ctx=context(render);
  const rendered=ctx.createImageData(width,height);
  rendered.data.set(pixels.data);
  const claimed=new Uint8Array(width*height);
  // Build a clean base only under the extracted shapes, then paint the new native objects over it.
  for(const shape of shapes) {
    const bg=parseInt(shape.bg,16),fill=rgb(bg);
    const coversGradient=!shape.verifiedFlatBacking&&gradient&&delta(gradient(shape.x+shape.w/2,shape.y+shape.h/2),bg)<25;
    for(let y=0;y<shape.h;y++)for(let x=0;x<shape.w;x++) {
      const local=y*shape.w+x,j=(y+shape.y)*width+x+shape.x;
      if(shape.mask[local]<45||claimed[j])continue;
      claimed[j]=1;
      const observed=shape.enamelBacking?.subarray(local*3,local*3+3);
      rendered.data.set(observed||(coversGradient?rgb(gradient(shape.x+x,shape.y+y)):fill),j*4);
    }
  }
  context(base).putImageData(rendered,0,0);
  ctx.putImageData(rendered,0,0);
  for(const shape of shapes)paintShape(ctx,shape);
  const model=ctx.getImageData(0,0,width,height);
  const cleaned=new ImageData(new Uint8ClampedArray(pixels.data),width,height);
  let proposals=model;
  if(gradient) {
    const layer=surface(width,height),pctx=context(layer),base=pctx.createImageData(width,height);
    // Sample each edge once and use a linear interpolation between the two rows.
    const top=Array.from({length:width},(_,x)=>rgb(gradient(x,0)));
    const bottom=Array.from({length:width},(_,x)=>rgb(gradient(x,height-1)));
    for(let y=0;y<height;y++) {
      const t=y/(height-1);
      for(let x=0;x<width;x++) {
        const j=(y*width+x)*4;
        for(let c=0;c<3;c++)base.data[j+c]=top[x][c]*(1-t)+bottom[x][c]*t;
        base.data[j+3]=255;
      }
    }
    pctx.putImageData(base,0,0);
    for(const shape of shapes)paintShape(pctx,shape);
    proposals=pctx.getImageData(0,0,width,height);
  } else if(backdrop) {
    const layer=surface(width,height),pctx=context(layer);
    pctx.putImageData(model,0,0);
    pctx.fillStyle=css(backdrop.color);pctx.fillRect(backdrop.x,backdrop.y,backdrop.w,backdrop.h);
    for(const shape of shapes)paintShape(pctx,shape);
    proposals=pctx.getImageData(0,0,width,height);
  }
  const photos=[...photoMattes,...photoAndMarks(cv,pixels,proposals,shapes,lines,backdrop,gradient).filter(photo=>
    !photoMattes.some(matte=>intersect(matte,photo)>.42*Math.min(area(matte),area(photo))))];
  const chartPart=image=>shapes.some(shape=>shape.name==='Chart bar'&&intersect(shape,image)>.67*area(image));
  const falseTextCircle=image=>image.name?.startsWith('Circular graphic')&&lines.some(line=>{
    if(line.confidence<78||line.text.trim().length<4||intersect(line,image)<.08*area(line))return false;
    return shapes.some(shape=>shape.fill&&shape.w>image.w*1.65&&contains(shape,line,4)&&
      intersect(shape,image)>.30*area(image)&&(line.w>image.w*1.50||shape.w/shape.h>=2.4&&line.h<=shape.h*.54));
  });
  const images=[...photos,...graphics.filter(image=>!photos.some(photo=>intersect(image,photo)/area(image)>.22)&&
    !shapes.some(shape=>iou(shape,image)>.72))].filter(image=>!chartPart(image)&&!falseTextCircle(image)&&
      !photoDuplicatesGraphicDetail(pixels,image,shapes));
  // A logo or photo is an asset; OCR must not erase text printed inside it.
  const texts=cleanText(cleaned,lines,images);
  const cleanData=context(base).getImageData(0,0,width,height);
  for(let i=0;i<claimed.length;i++)if(!claimed[i])cleanData.data.set(cleaned.data.subarray(i*4,i*4+3),i*4);
  const used=new Uint8Array(claimed.length);
  for(const shape of shapes) {
    if(shape.enamelPrimary||shape.name==='Recovered status dot')claimDetailFringe(pixels,shape,used,claimed,cleanData);
  }
  const cutouts=[];
  for(const image of images) {
    const matte=image.matteBackground;
    const independent=/^(Clipped picture|Brand mark)/.test(image.name||'');
    const bg=independent?(image.underlay??boundaryBackground(pixels,image)):null;
    const coversGradient=gradient&&independent&&!shapes.some(shape=>contains(shape,image,2));
    if(!matte&&bg===null&&!coversGradient)cutouts.push(image);
    for(let y=0;y<image.h;y++)for(let x=0;x<image.w;x++) {
      if(!image.mask[y*image.w+x])continue;
      const k=(image.y+y)*width+x+image.x;
      used[k]=1;
      if(claimed[k])continue;
      const local=(y*image.w+x)*3;
      if(matte)cleanData.data.set(matte.subarray(local,local+3),k*4);
      else if(bg!==null||coversGradient)cleanData.data.set(rgb(coversGradient?gradient(image.x+x,image.y+y):bg),k*4);
    }
  }
  context(base).putImageData(cleanData,0,0);
  const repaired=cutouts.length?repair(cv,{canvas:base,objects:cutouts}):base;
  // Preserve foreground details that were not interpreted. Clip them to their owning panel
  // and keep the panel fill itself native so it can still be recolored or repositioned.
  const tables=findTables(pixels,shapes,texts,lines),details=[];
  const tableText=tables.flatMap(table=>table.ownedText);
  for(const table of tables) {
    const color=boundaryBackground(pixels,table);
    if(color!==null) {
      const bctx=context(repaired);
      bctx.fillStyle=css(color);
      bctx.fillRect(table.x,table.y,table.w,table.h);
    }
    const removed=new Uint8Array(table.w*table.h);
    for(const box of table.ownedText) {
      const x0=Math.max(0,Math.floor(box.x-2-table.x)),x1=Math.min(table.w,Math.ceil(box.x+box.w+2-table.x));
      const y0=Math.max(0,Math.floor(box.y-2-table.y)),y1=Math.min(table.h,Math.ceil(box.y+box.h+2-table.y));
      if(x0<x1)for(let y=y0;y<y1;y++)removed.fill(1,y*table.w+x0,y*table.w+x1);
    }
    for(const [row,cells] of table.cells.entries())for(const [col,cell] of cells.entries()) {
      if(!cell.sourceBox||cell.merged||cell.vertMerged||!cell.fill)continue;
      const {x,y,w,h}=cell.sourceBox;
      if(w<5||h<5)continue;
      const c=surface(w,h),cctx=context(c),patch=cctx.createImageData(w,h);
      const fill=parseInt(cell.fill,16);
      let count=0;
      for(let py=2;py<h-2;py++)for(let px=2;px<w-2;px++) {
        const j=(y+py)*width+x+px,q=(py*w+px)*4;
        // Use original pixels because slide-wide OCR can erase uncertain cell text.
        if(removed[(y+py-table.y)*table.w+x+px-table.x]||delta(colorAt(pixels.data,j),fill)<36)continue;
        patch.data.set(pixels.data.subarray(j*4,j*4+3),q);
        patch.data[q+3]=255;
        count++;
      }
      if(count<24||count>w*h*.25)continue;
      cctx.putImageData(patch,0,0);
      cctx.globalCompositeOperation='destination-over';
      cctx.fillStyle=css(fill);
      cctx.fillRect(0,0,w,h);
      details.push({kind:'tableDetail',x,y,w,h,layer:c,tableX:table.x,tableY:table.y,row,col});
    }
  }
  for(const shape of [...shapes].reverse()) {
    if(!shape.fill)continue;
    const c=surface(shape.w,shape.h),cctx=context(c),patch=cctx.createImageData(shape.w,shape.h);
    let count=0;
    for(let y=1;y<shape.h-1;y++)for(let x=1;x<shape.w-1;x++) {
      const q=y*shape.w+x,j=(y+shape.y)*width+x+shape.x;
      if(tables.some(table=>x+shape.x>=table.x&&x+shape.x<table.x+table.w&&y+shape.y>=table.y&&y+shape.y<table.y+table.h))continue;
      if(used[j]||shape.mask[q]<250||shape.mask[q-1]<200||shape.mask[q+1]<200||
        shape.mask[q-shape.w]<200||shape.mask[q+shape.w]<200)continue;
      used[j]=1;
      if(shape.enamelGroup)continue;
      if(delta(colorAt(cleaned.data,j),colorAt(model.data,j))<25)continue;
      patch.data.set(cleaned.data.subarray(j*4,j*4+3),q*4);
      patch.data[q*4+3]=255;count++;
    }
    if(count<30)continue;
    cctx.putImageData(patch,0,0);
    details.push({kind:'picture',x:shape.x,y:shape.y,w:shape.w,h:shape.h,layer:c,name:'Preserved panel details'});
  }
  const baseData=structuredBase(repaired,backdrop);
  return {
    objects:[...shapes.filter(shape=>!tables.some(table=>contains(table,shape,4))),...tables,
      ...images.filter(image=>!tables.some(table=>contains(table,image,3))),...details],
    background:repaired,
    backgroundColor:baseData,
    texts:texts.filter(text=>!tableText.some(owned=>intersect(owned,text)>.65*area(text))&&
      !tables.some(table=>contains(table,text,3)))
  };
}

function structuredBase(canvas,backdrop) {
  if(!backdrop)return undefined;
  const {width,height}=canvas;
  if(backdrop.x>4||backdrop.y>4||backdrop.w<width-8||backdrop.h<height-8)return undefined;
  const data=context(canvas).getImageData(0,0,width,height).data;
  let different=0;
  for(let i=0;i<width*height;i+=5)if(delta(backdrop.color,colorAt(data,i))>12)different++;
  return different<width*height*.0003?css(backdrop.color).slice(1):undefined;
}

export function createSourceProposals(cv,pixels,canvas) {
  const backdrop=canvasFill(pixels);
  const gradient=gradientBackdrop(pixels)||(!backdrop&&estimateOcclusionBackdrop(pixels));
  let shapes,circles,regions;
  return {backdrop,gradient,isolateRegion:cacheFrameRegions(box=>isolate(cv,canvas,box)),shapes:()=>shapes??=detectShapes(pixels),
    circles:()=>[...(circles??=roundGraphics(cv,canvas))],regions:()=>regions??=proposeRegions(cv,canvas)};
}

export function reconstructLayers(cv,pixels,canvas,lines=[],source=createSourceProposals(cv,pixels,canvas)) {
  const {backdrop,gradient}=source;
  const mark=brandMark(pixels,lines)||prominentLightMark(cv,pixels,lines,backdrop);
  if(mark&&pixels.width<=420&&pixels.height<=185)return materialize(cv,pixels,[],[mark],lines,backdrop);
  const candidates=shapeCandidates(cv,pixels,lines,backdrop,gradient);
  const small=isolatedPanel(cv,pixels);
  if(small)return materialize(cv,pixels,[small],[],lines,backdrop);
  const shapes=backdrop?candidates.filter(shape=>!(shape.w<pixels.width*.085&&shape.h<pixels.height*.083)):candidates;
  const {tracks,dividers:possibleDividers}=detectGraphicRuns(pixels,shapes);
  const bars=tracks.flatMap(t=>[t.rail,t.bar]);
  const dividers=possibleDividers.filter(s=>!bars.some(b=>intersect(s,b)>.5*area(s)));
  const chartFragment=s=>Boolean(s.fill)&&bars.some(b=>delta(parseInt(s.fill,16),parseInt(b.fill,16))<=10&&
    intersect(s,b)>.72*area(s));
  let detected=[...shapes.filter(s=>!chartFragment(s)),...bars,...dividers];
  const structures=detectStructuralLayouts(cv,pixels,detected,lines);
  detected=[...detected.filter(shape=>!structures.some(s=>s.replaces===shape||s.gradient&&iou(s,shape)>.8)),
    ...structures.filter(s=>!chartFragment(s))];
  detected=recoverOccludedShapes(cv,pixels,detected,{palette:dominantPalette(pixels,6),gradient});
  detected.push(...detectFineLines(pixels,detected,lines));
  // At nearly identical bounds and color two proposals describe the same paint.
  // Prefer the one with an independently verified edge or a complete occluded outline.
  const rank=s=>4*Number(!!s.occludedBy)+3*Number(!!s.stroke)+2*Number(!!s.gradient)+Number(s.type==='roundRect');
  const unique=[];
  for(const shape of [...detected].sort((a,b)=>rank(b)-rank(a))) {
    if(shape.fill&&unique.some(s=>s.fill&&delta(parseInt(s.fill,16),parseInt(shape.fill,16))<=8&&iou(s,shape)>.94))continue;
    unique.push(shape);
  }
  detected=recoverGraphicDetails(cv,pixels,unique,lines,{gradient});
  const enamel=recoverEnamelGraphics(cv,pixels,detected,lines,{gradient});
  detected.push(...enamel);
  const extra=source.shapes().filter(s=>
    !chartFragment(s)&&
    !detected.some(a=>iou(a,s)>.66)&&
    (mark?intersect(mark,s)<area(s)*.8:true)&&
    (!backdrop||s.w>=pixels.width*.085||s.h>=pixels.height*.083)).map(flatShape);
  const candidatesWithMasks=[...detected.map(s=>s.mask?s:{...s,mask:localMask(s)}),...extra];
  const mattes=detectPhotoMattes(cv,pixels,{shapes:candidatesWithMasks,lines});
  const covers=orderOccludedShapes([...candidatesWithMasks.filter(shape=>!mattes.some(matte=>matteOwnsShape(matte,shape))),
    ...mattes.flatMap(matte=>(matte.matteOverlays||[])
    .map(shape=>({...shape,mask:localMask(shape)})))]);
  // On a verified ramp, subtracting its paint isolates imagery with less
  // distortion than asking GrabCut to estimate both the ramp and foreground.
  const graphics=mark?[mark]:gradient?[]:source.circles();
  for(const candidate of gradient?[]:source.regions()) {
    if(covers.some(shape=>iou(shape,candidate)>.62))continue;
    try {
      const picture=source.isolateRegion(candidate);
      if(picture.count>=1700&&!graphics.some(other=>maskOverlaps(picture,other))&&
         !covers.some(shape=>iou(shape,picture)>.62))graphics.push(picture);
    } catch { /* Low-confidence silhouette. */ }
  }
  const recovered=materialize(cv,pixels,covers,graphics,lines,backdrop,gradient,mattes);
  return recovered.objects.length||recovered.texts.length?recovered:null;
}
