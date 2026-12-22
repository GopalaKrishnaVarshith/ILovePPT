import { assertDecodableImage } from './input-limits.js';

const canvasOf = (width,height) => typeof document==='undefined' ? new OffscreenCanvas(width,height) : Object.assign(document.createElement('canvas'),{width,height});
const context = canvas => canvas.getContext('2d',{willReadFrequently:true});
const clamp = (value,min,max) => Math.max(min,Math.min(max,value));

export const toPng = canvas => new Promise((resolve,reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(Error('Could not encode the slide image.')),'image/png'));

export async function sourceCanvas(blob,{signal}={}) {
  await assertDecodableImage(blob,{signal});
  signal?.throwIfAborted();
  const bitmap = await createImageBitmap(blob);
  try {
    signal?.throwIfAborted();
    const scale = Math.min(1,2400/Math.max(bitmap.width,bitmap.height));
    const canvas = canvasOf(Math.max(1,Math.round(bitmap.width*scale)),Math.max(1,Math.round(bitmap.height*scale)));
    const ctx = context(canvas);
    ctx.fillStyle = '#fff';
    ctx.fillRect(0,0,canvas.width,canvas.height);
    ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
    return canvas;
  } finally { bitmap.close(); }
}

export function canvasFromPixels(pixels) {
  const canvas=canvasOf(pixels.width,pixels.height);
  context(canvas).putImageData(pixels,0,0);
  return canvas;
}

export function maskOverlaps(a,b) {
  const x0 = Math.max(a.x,b.x), y0 = Math.max(a.y,b.y);
  const x1 = Math.min(a.x+a.w,b.x+b.w), y1 = Math.min(a.y+a.h,b.y+b.h);
  for (let y=y0; y<y1; y++) for (let x=x0; x<x1; x++) {
    if (a.mask[(y-a.y)*a.w+x-a.x] && b.mask[(y-b.y)*b.w+x-b.x]) return true;
  }
  return false;
}

export function isolate(cv,source,box) {
  const padding = clamp(Math.round(Math.min(box.w,box.h)*.12),10,48);
  const x = Math.max(0,box.x-padding), y = Math.max(0,box.y-padding);
  const w = Math.min(source.width,box.x+box.w+padding)-x;
  const h = Math.min(source.height,box.y+box.h+padding)-y;
  if (w*h>850000) throw Error('Select one smaller graphic at a time.');
  const pixels = context(source).getImageData(x,y,w,h);
  const rgba = cv.matFromImageData(pixels), rgb = new cv.Mat(), labels = new cv.Mat();
  const background = new cv.Mat(), foreground = new cv.Mat();
  try {
    cv.cvtColor(rgba,rgb,cv.COLOR_RGBA2RGB);
    cv.grabCut(rgb,labels,new cv.Rect(box.x-x,box.y-y,box.w,box.h),background,foreground,3,cv.GC_INIT_WITH_RECT);
    let left=w, top=h, right=-1, bottom=-1, count=0;
    for (let i=0;i<labels.data.length;i++) if (labels.data[i]&1) {
      const px=i%w, py=Math.floor(i/w);
      left=Math.min(left,px);
      top=Math.min(top,py);
      right=Math.max(right,px);
      bottom=Math.max(bottom,py);
      count++;
    }
    if (count<100 || count>box.w*box.h*.94) throw Error('No distinct silhouette was found. Draw a box with space around one graphic.');
    const aw=right-left+1, ah=bottom-top+1, mask=new Uint8Array(aw*ah);
    let clippedEllipse=false;
    if(aw/ah>.86 && aw/ah<1.16 && aw>44) {
      let hits=0,outside=0;
      for(let py=0;py<ah;py++) for(let px=0;px<aw;px++) {
        if (!(labels.data[(py+top)*w+px+left]&1)) continue;
        const radius=((2*px+1)/aw-1)**2+((2*py+1)/ah-1)**2;
        if(radius>1.05) outside++;
        if(radius<=1) hits++;
      }
      // Keep interior highlights cut out with solid, round icon plates.
      clippedEllipse=hits/(Math.PI*aw*ah/4)>.87 && outside/count<.025;
    }
    const layer=canvasOf(aw,ah), layerCtx=context(layer), out=layerCtx.createImageData(aw,ah);
    for(let py=0;py<ah;py++) for(let px=0;px<aw;px++) {
      const i=(py+top)*w+px+left, index=py*aw+px;
      if (!(labels.data[i]&1) && !(clippedEllipse && ((2*px+1)/aw-1)**2+((2*py+1)/ah-1)**2<=1)) continue;
      mask[index]=255;
      out.data.set(pixels.data.subarray(i*4,i*4+4),index*4);
    }
    layerCtx.putImageData(out,0,0);
    return {x:x+left,y:y+top,w:aw,h:ah,mask,layer,count,kind:'picture'};
  } finally {
    for (const mat of [rgba,rgb,labels,background,foreground]) mat.delete();
  }
}

// A region proposal is source-only. Reuse successful GrabCut work during the
// OCR retry, but bound retained cutout pixels to one source frame.
export function cacheFrameRegions(extract,maxPixels=2_000_000) {
  const regions=new Map();
  let remaining=maxPixels;
  return box=>{
    const key=[box.x,box.y,box.w,box.h].join(':');
    if(regions.has(key))return regions.get(key);
    const region=extract(box);
    const size=region.w*region.h;
    if(size<=remaining) {
      regions.set(key,region);
      remaining-=size;
    }
    return region;
  };
}

// A closed round boundary can carry a multi-colour symbol as one movable object.
export function roundGraphics(cv,canvas) {
  const width=canvas.width,height=canvas.height,ctx=context(canvas);
  const rgba=cv.matFromImageData(ctx.getImageData(0,0,width,height)),gray=new cv.Mat(), blurred=new cv.Mat(), circles=new cv.Mat();
  try {
    cv.cvtColor(rgba,gray,cv.COLOR_RGBA2GRAY);
    cv.GaussianBlur(gray,blurred,new cv.Size(5,5),1.1);
    const scale=Math.min(width,height)/941;
    cv.HoughCircles(blurred,circles,cv.HOUGH_GRADIENT,1.15,Math.max(20,40*scale),100,25,
      Math.max(12,Math.round(19*scale)),Math.max(18,Math.round(57*scale)));
    const pixels=rgba.data;
    const density=(x,y)=>{
      const i=(y*width+x)*4,r=pixels[i],g=pixels[i+1],b=pixels[i+2];
      return Math.max(r,g,b)-Math.min(r,g,b);
    };
    const objects=[];
    for(let i=0;i<circles.data32F.length;i+=3) {
      const [cx,cy,rad]=circles.data32F.subarray(i,i+3);
      const x=Math.floor(cx-rad-1),y=Math.floor(cy-rad-1),w=Math.ceil(2*rad+2),h=w;
      if(x<width*.025 || x+w>width*.978 || y<height*.18 || y+h>height*.955) continue;
      let circularEdges=0,chromatic=0;
      for(let j=0;j<48;j++) {
        const a=j*Math.PI/24,cos=Math.cos(a),sin=Math.sin(a);
        const inside=density(Math.round(cx+rad*.72*cos),Math.round(cy+rad*.72*sin));
        const outside=density(Math.round(cx+(rad+4)*cos),Math.round(cy+(rad+4)*sin));
        if(inside>=45) chromatic++;
        if(inside>=45 && outside<=inside-22) circularEdges++;
      }
      if(chromatic<33 || circularEdges<30) continue;
      const mask=new Uint8Array(w*h),layer=canvasOf(w,h),lctx=context(layer);
      const asset=ctx.getImageData(x,y,w,h);
      let count=0;
      for(let row=0;row<h;row++) for(let col=0;col<w;col++) {
        const j=row*w+col;
        const alpha=Math.round(255*clamp(rad+.5-Math.hypot(x+col+.5-cx,y+row+.5-cy),0,1));
        if(alpha>=10){mask[j]=alpha;count++;}
        asset.data[j*4+3]=alpha;
      }
      lctx.putImageData(asset,0,0);
      const object={x,y,w,h,mask,layer,count,kind:'picture',name:'Circular graphic '+(objects.length+1)};
      if(!objects.some(other=>maskOverlaps(other,object)))objects.push(object);
    }
    return objects;
  } finally { for(const mat of [rgba,gray,blurred,circles])mat.delete(); }
}

export function flatShape(graphic) {
  return {...graphic,kind:'shape',mask:new Uint8Array(graphic.w*graphic.h).fill(255)};
}

export function repair(cv,page) {
  const {canvas,objects,plate} = page;
  const {width,height} = canvas;
  const output = canvasOf(width,height), ctx = context(output);
  ctx.drawImage(canvas,0,0);
  if (!objects.length) return output;
  const data = ctx.getImageData(0,0,width,height);
  const mask = new Uint8Array(width*height);
  for (const box of objects) {
    if (box.kind==='shape') {
      ctx.fillStyle='#'+box.bg;
      ctx.fillRect(box.x-1,box.y-1,box.w+2,box.h+2);
      continue;
    }
    for(let py=0;py<box.h;py++) for(let px=0;px<box.w;px++) {
      if (box.mask[py*box.w+px]) mask[(box.y+py)*width+box.x+px]=255;
    }
  }
  if (!mask.some(Boolean)) return output;
  let repaired;
  if (plate) {
    repaired=context(plate).getImageData(0,0,width,height).data;
  } else {
    const rgba=cv.matFromImageData(data), rgb=new cv.Mat(), result=new cv.Mat(), expanded=new cv.Mat();
    const marks=cv.matFromArray(height,width,cv.CV_8UC1,mask);
    const kernel=cv.getStructuringElement(cv.MORPH_ELLIPSE,new cv.Size(3,3));
    try {
      cv.cvtColor(rgba,rgb,cv.COLOR_RGBA2RGB);
      cv.dilate(marks,expanded,kernel);
      cv.inpaint(rgb,expanded,result,4,cv.INPAINT_TELEA);
      cv.cvtColor(result,rgba,cv.COLOR_RGB2RGBA);
      repaired = rgba.data.slice();
    } finally { for (const mat of [rgba,rgb,result,expanded,marks,kernel]) mat.delete(); }
  }
  const clean=ctx.getImageData(0,0,width,height);
  // Keep all pixels outside the exact extracted mask unchanged.
  for(let i=0;i<mask.length;i++) if(mask[i]) clean.data.set(repaired.subarray(i*4,i*4+4),i*4);
  ctx.putImageData(clean,0,0);
  return output;
}

// Saturated, compact, separated regions are useful proposals on illustrated slides.
export function proposeRegions(cv,canvas) {
  const pixels=context(canvas).getImageData(0,0,canvas.width,canvas.height);
  const m=new cv.Mat(canvas.height,canvas.width,cv.CV_8UC1), labels=new cv.Mat(), stats=new cv.Mat(), centers=new cv.Mat();
  const kernel=cv.getStructuringElement(cv.MORPH_ELLIPSE,new cv.Size(5,5));
  const sealed=new cv.Mat();
  try {
    for(let i=0;i<m.data.length;i++) {
      const off=i*4, r=pixels.data[off],g=pixels.data[off+1],b=pixels.data[off+2];
      const max=Math.max(r,g,b),min=Math.min(r,g,b);
      m.data[i]=max-min>=59 && max>=125 && min<=170 ? 255 : 0;
    }
    cv.morphologyEx(m,sealed,cv.MORPH_CLOSE,kernel);
    const count=cv.connectedComponentsWithStats(sealed,labels,stats,centers,8,cv.CV_32S);
    const boxes=[];
    for(let i=1;i<count;i++) {
      const x=stats.intAt(i,0), y=stats.intAt(i,1), w=stats.intAt(i,2), h=stats.intAt(i,3), area=stats.intAt(i,4);
      if(Math.min(w,h)<43 || area<1700 || area/(w*h)<.31 || Math.max(w/h,h/w)>3.7 ||
         w*h>canvas.width*canvas.height*.15 || x<3 || y<3 ||
         x+w>canvas.width-3 || y+h>canvas.height-3) continue;
      // Fragmented letter clusters and page-edge decoration are poor automatic candidates.
      if (Math.max(w/h,h/w)>1.6 && Math.min(w,h)<canvas.height*.07) continue;
      const left=Math.max(0,x-5),top=Math.max(0,y-5);
      boxes.push({x:left,y:top,w:Math.min(canvas.width,x+w+5)-left,h:Math.min(canvas.height,y+h+5)-top,area});
    }
    return boxes.sort((a,b)=>b.area-a.area).slice(0,16);
  } finally { for(const mat of [m,labels,stats,centers,kernel,sealed]) mat.delete(); }
}
