
const clamp=(value,low,high)=>Math.min(high,Math.max(low,value));
const rgbHex=rgb=>[...rgb].map(n=>Math.round(n).toString(16).padStart(2,'0')).join('').toUpperCase();

function clipBounds(bbox,width,height) {
  if(!bbox||![bbox.x0,bbox.y0,bbox.x1,bbox.y1].every(Number.isFinite)) return null;
  const x=clamp(Math.floor(bbox.x0),0,width),y=clamp(Math.floor(bbox.y0),0,height);
  const w=clamp(Math.ceil(bbox.x1),x,width)-x,h=clamp(Math.ceil(bbox.y1),y,height)-y;
  return w>0&&h>0?{x,y,w,h}:null;
}

export function normalizeLines(blocks,width,height) {
  const lines=(blocks||[]).flatMap(block=>block.paragraphs||[]).flatMap(paragraph=>paragraph.lines||[]);
  return lines.flatMap(({text,confidence,bbox,words})=>{
    text=text?.trim();
    if(!text||!/\p{L}|\p{N}/u.test(text)||!Number.isFinite(confidence)) return [];
    const box=clipBounds(bbox,width,height);
    if(!box||box.w<3||box.h<4) return [];
    const inkBoxes=(words||[]).flatMap(word=>{
      const symbols=(word.symbols||[]).map(symbol=>clipBounds(symbol.bbox,width,height)).filter(Boolean);
      if(symbols.length)return symbols;
      return [clipBounds(word.bbox,width,height)].filter(Boolean);
    });
    const fontPx=Math.max(6,Math.round(box.h*1.22));
    return [{text,confidence,...box,fontPx,...inkBoxes.length?{inkBoxes}:{}}];
  }).sort((a,b)=>a.y-b.y||a.x-b.x);
}

function overlap(a,b,padding=0) {
  const w=Math.min(a.x+a.w,b.x+b.w+padding)-Math.max(a.x,b.x-padding);
  const h=Math.min(a.y+a.h,b.y+b.h+padding)-Math.max(a.y,b.y-padding);
  return Math.max(0,w)*Math.max(0,h)/(a.w*a.h);
}

export function matchText(lines,box) {
  return lines.filter(line=>line.confidence>=45&&overlap(line,box,3)>=.73);
}

function backdrop(data,width,height,xa,xb,ya,yb) {
  if(ya<1||yb>=height-1) return null;
  const boundaryWidth=xb-xa,channels=boundaryWidth*3;
  const sides=[new Uint8ClampedArray(channels),new Uint8ClampedArray(channels)];
  for(const [side,y,dy] of [[sides[0],ya,-1],[sides[1],yb,1]]) {
    for(let x=xa;x<xb;x++) {
      const left=Math.max(0,x-2),right=Math.min(width-1,x+2);
      for(let c=0;c<3;c++) {
        const samples=[
          data[(y*width+x)*4+c],data[(y*width+left)*4+c],data[(y*width+right)*4+c],
          data[((y+dy)*width+x)*4+c],data[((y+2*dy)*width+x)*4+c]
        ].filter(Number.isFinite);
        samples.sort((a,b)=>a-b);
        side[(x-xa)*3+c]=samples[samples.length>>1];
      }
    }
  }
  // A sharp transition cannot be reconstructed by interpolation. Allow isolated border pixels.
  for(let c=0;c<3;c++) {
    const samples=[];
    for(let i=c;i<channels;i+=3) samples.push(sides[0][i],sides[1][i]);
    samples.sort((a,b)=>a-b);
    const low=samples[Math.floor(samples.length*.08)],high=samples[Math.floor(samples.length*.92)];
    if(high-low>56) return null;
  }
  return sides;
}

function symbolMask(line,width,height,x0,y0,padding) {
  const owned=new Uint8Array(width*height);
  if(!line.inkBoxes?.length) return owned.fill(1);
  for(const box of line.inkBoxes) {
    const left=Math.max(0,box.x-x0-padding),right=Math.min(width,box.x+box.w-x0+padding);
    const top=Math.max(0,box.y-y0-padding),bottom=Math.min(height,box.y+box.h-y0+padding);
    if(right<=left||bottom<=top)continue;
    for(let y=top;y<bottom;y++) owned.fill(1,y*width+left,y*width+right);
  }
  return owned;
}

function sameColor(data,a,b,tolerance=15) {
  return Math.abs(data[a]-data[b])<=tolerance&&Math.abs(data[a+1]-data[b+1])<=tolerance&&
    Math.abs(data[a+2]-data[b+2])<=tolerance;
}

// A stroke that enters and leaves the OCR box can belong to a grid or diagram.
function sharedRules(data,sourceWidth,sourceHeight,x0,y0,width,height,contrast) {
  const protectedInk=new Uint8Array(width*height),probe=3;
  if(width>=17&&x0>=probe&&x0+width+probe<=sourceWidth) {
    for(let y=0;y<height;y++) {
      const start=((y0+y)*sourceWidth+x0)*4,row=y*width;
      if(contrast[row]<16||!sameColor(data,start-probe*4,start+(width+probe-1)*4))continue;
      let hits=0;
      for(let x=0;x<width;x++) if(sameColor(data,start+x*4,start-probe*4)) hits++;
      if(hits>=width*.79) protectedInk.fill(1,row,row+width);
    }
  }
  if(height>=8&&y0>=probe&&y0+height+probe<=sourceHeight) {
    const stride=sourceWidth*4;
    for(let x=0;x<width;x++) {
      const start=(y0*sourceWidth+x0+x)*4,above=start-probe*stride,below=start+(height+probe-1)*stride;
      if(!sameColor(data,above,below,10))continue;
      let hits=0;
      for(let y=0;y<height;y++) if(contrast[y*width+x]>=16&&sameColor(data,start+y*stride,above,10)) hits++;
      if(hits>=height*.82) for(let y=0;y<height;y++) protectedInk[y*width+x]=1;
    }
  }
  return protectedInk;
}

// Repair lettering on a plain or smoothly varying surface. Leave patterned areas for review.
export function cleanText(pixels,lines,objects,{padding=2,wideGlyphs=false}={}) {
  const {data,width,height}=pixels,result=[];
  for(const line of lines) {
    if(line.confidence<55||objects.some(object=>overlap(line,object)>.08)) continue;
    const left=Math.max(0,line.x-padding),right=Math.min(width,line.x+line.w+padding);
    const top=Math.max(0,line.y-padding),bottom=Math.min(height,line.y+line.h+padding);
    const w=right-left,h=bottom-top;
    if(w<=0||h<=0)continue;
    const edges=backdrop(data,width,height,left,right,top-1,bottom);
    if(!edges)continue;
    const [above,below]=edges;
    const owned=symbolMask(line,w,h,left,top,wideGlyphs?padding:1);
    const contrast=new Uint8Array(w*h),ambient=new Uint8ClampedArray(w*h*3);
    for(let y=0;y<h;y++) for(let x=0;x<w;x++) {
      const pixel=y*w+x,offset=((top+y)*width+left+x)*4,t=(y+1)/(h+1);
      for(let c=0;c<3;c++) {
        const k=x*3+c,v=above[k]+(below[k]-above[k])*t;
        ambient[pixel*3+c]=v;
        contrast[pixel]=Math.max(contrast[pixel],Math.abs(data[offset+c]-v));
      }
    }
    const protectedInk=sharedRules(data,width,height,left,top,w,h,contrast);
    const repair=new Uint8Array(w*h),colors=new Map();
    const seedDistance=wideGlyphs?54:29;
    let count=0,peak=0,best;
    for(let y=0;y<h;y++) for(let x=0;x<w;x++) {
      const k=y*w+x;
      if(!owned[k]||protectedInk[k]||contrast[k]<seedDistance)continue;
      const offset=((top+y)*width+left+x)*4;
      const [r,g,b]=data.subarray(offset,offset+3),key=(r>>4)*256+(g>>4)*16+(b>>4);
      const cluster=colors.get(key)||{hits:0,peak:0};
      cluster.hits++;
      if(contrast[k]>cluster.peak) Object.assign(cluster,{peak:contrast[k],offset});
      colors.set(key,cluster);
      if(contrast[k]>peak) {peak=contrast[k];best=offset;}
      repair[k]=1;
      count++;
    }
    if(peak<seedDistance||count>line.w*line.h*.69)continue;
    // Prefer a recurring strong ink color over a single darker artifact.
    let score=0;
    for(const cluster of colors.values()) {
      const weight=cluster.hits*Math.pow(cluster.peak/peak,3);
      if(weight>score&&cluster.peak>=peak*.66) {score=weight;best=cluster.offset;}
    }
    const color=rgbHex(data.subarray(best,best+3));
    const reach=wideGlyphs?(padding>3?5:2):line.local?2:1;
    const dilute=new Uint8Array(repair);
    for(let y=0;y<h;y++) for(let x=0;x<w;x++) {
      if(!repair[y*w+x])continue;
      for(let dy=-reach;dy<=reach;dy++) for(let dx=-reach;dx<=reach;dx++) {
        const px=x+dx,py=y+dy,k=py*w+px;
        if(px<0||px>=w||py<0||py>=h||dx*dx+dy*dy>reach*reach||protectedInk[k])continue;
        if(wideGlyphs||owned[k]&&contrast[k]>=7) dilute[k]=1;
      }
    }
    for(let y=0;y<h;y++) for(let x=0;x<w;x++) {
      const k=y*w+x;
      if(dilute[k])data.set(ambient.subarray(k*3,k*3+3),((top+y)*width+left+x)*4);
    }
    result.push({...line,color});
  }
  return result;
}

export function textLayout(line,measure) {
  const w=Math.max(line.w+5,8);
  const fit=line.fontPx*w/Math.max(w,measure(line.fontPx));
  const fontPx=Math.max(6,Math.floor(fit));
  return {...line,w,fontPx,h:Math.max(line.h+5,Math.ceil(fontPx*1.18))};
}
