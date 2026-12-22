import { textLayout } from './text-recovery.js';

const clamp=(n,lo,hi)=>Math.min(hi,Math.max(lo,n));
const measurementSize=100;
const cssFont=(name,bold,italic,size)=>(italic?'italic ':'')+(bold?'bold ':'')+size+'px "'+name+'"';

function observedInk(line,pixels) {
  if(!pixels||! /^[0-9a-f]{6}$/i.test(line.color||''))return null;
  const {data,width,height}=pixels,{x,y,w,h}=line;
  if(w*h>60000||x<1||y<1||x+w>=width||y+h>=height)return null;
  const colors=Array.from({length:3},(_,i)=>parseInt(line.color.slice(i*2,i*2+2),16));
  const background=[[],[],[]];
  for(let dx=0;dx<w;dx+=Math.max(1,Math.floor(w/24))) {
    for(const dy of [-1,h]) {
      const offset=((y+dy)*width+x+dx)*4;
      for(let c=0;c<3;c++)background[c].push(data[offset+c]);
    }
  }
  const base=background.map(values=>values.sort((a,b)=>a-b)[values.length>>1]);
  if(background.some(values=>values.at(-1)-values[0]>80))return null;
  const direction=colors.map((color,c)=>color-base[c]);
  const norm=direction.reduce((a,b)=>a+b*b,0);
  if(norm<2800)return null;
  const alpha=new Uint8Array(w*h);
  let top=h,left=w,right=0,bottom=0,mass=0;
  for(let row=0;row<h;row++) for(let col=0;col<w;col++) {
    const i=((y+row)*width+x+col)*4;
    const value=clamp(((data[i]-base[0])*direction[0]+(data[i+1]-base[1])*direction[1]+
      (data[i+2]-base[2])*direction[2])/norm,0,1);
    alpha[row*w+col]=Math.round(value*255);
    if(value<.44)continue;
    mass+=value;
    left=Math.min(left,col);
    right=Math.max(right,col+1);
    top=Math.min(top,row);
    bottom=Math.max(bottom,row+1);
  }
  if(mass<12||right-left<w*.64||bottom-top<h*.56||mass>w*h*.69)return null;
  return {x:x+left,y:y+top,w:right-left,h:bottom-top,alpha,mass};
}

function metricsFor(ctx,text,font,bold,italic) {
  if('letterSpacing' in ctx)ctx.letterSpacing='0px';
  ctx.font=cssFont(font,bold,italic,measurementSize);
  return ctx.measureText(text);
}

function calibriAvailable(ctx) {
  if('letterSpacing' in ctx)ctx.letterSpacing='0px';
  const width=fallback=>{
    ctx.font=measurementSize+'px Calibri, '+fallback;
    return ctx.measureText('mM@W9.i-fi').width;
  };
  return Math.abs(width('monospace')-width('serif'))<.01;
}

function estimate(ctx,line,ink,font,bold,scaleAdjust=1) {
  const measured=metricsFor(ctx,line.text,font,bold,line.italic);
  const ascent=measured.actualBoundingBoxAscent,descent=measured.actualBoundingBoxDescent;
  const left=measured.actualBoundingBoxLeft,right=measured.actualBoundingBoxRight;
  if(![ascent,descent,left,right].every(Number.isFinite)||ascent+descent<10||left+right<8)return null;
  const height=ink.h*measurementSize/(ascent+descent);
  const fontPx=clamp(height*scaleAdjust,Math.max(6,line.fontPx*.70),line.fontPx*1.34);
  const scale=fontPx/measurementSize;
  const count=Array.from(line.text).length;
  const spacing=count>1?clamp((ink.w-(left+right)*scale)/(count-1),-.10*fontPx,.13*fontPx):0;
  const baselinePx=ink.y+ascent*scale+(ink.h-(ascent+descent)*scale)/2;
  // Zero-inset PowerPoint renders use Calibri's measured ascent, while Arial
  // needs a small lead adjustment to align the first baseline.
  const lead=font==='Calibri'?0:.055;
  const officeAscent=(measured.fontBoundingBoxAscent||measurementSize*.906)*scale+fontPx*lead;
  const x=ink.x+left*scale;
  const powerPointLeft=Math.max(0,x);
  const end=x+Math.max(right,measured.width)*scale+spacing*Math.max(0,count-1);
  const w=Math.max(8,end-powerPointLeft+3);
  return {font,bold,fontPx,w,characterSpacingPx:spacing,baselinePx,
    powerPointTop:baselinePx-officeAscent,powerPointLeft,
    widthError:Math.abs(ink.w-((left+right)*scale+spacing*Math.max(0,count-1)))/Math.max(1,ink.w)};
}

function shapeError(ctx,line,ink,style) {
  if(!ink.alpha||!ctx.canvas||typeof ctx.getImageData!=='function')return style.widthError;
  ctx.canvas.width=line.w;
  ctx.canvas.height=line.h;
  ctx.font=cssFont(style.font,style.bold,line.italic,style.fontPx);
  if('letterSpacing' in ctx)ctx.letterSpacing=style.characterSpacingPx+'px';
  ctx.fillStyle='#000';
  ctx.fillText(line.text,style.powerPointLeft-line.x,style.baselinePx-line.y);
  const {data}=ctx.getImageData(0,0,line.w,line.h);
  let mismatch=0,total=0;
  for(let i=0;i<ink.alpha.length;i++) {
    mismatch+=Math.abs(ink.alpha[i]-data[4*i+3]);
    total+=Math.max(ink.alpha[i],data[4*i+3]);
  }
  return mismatch/Math.max(1,total);
}

export function fitRasterText(line,ctx,pixels) {
  const fallback=()=>textLayout(line,size=>{
    if('letterSpacing' in ctx)ctx.letterSpacing='0px';
    ctx.font=cssFont(line.font||'Arial',line.bold,line.italic,size);
    return ctx.measureText(line.text).width;
  });
  if(line.pdfNative||line.font||line.align==='center'||line.text.length<2||line.h<7||line.w/line.h<1.1||line.w*line.h>60000)
    return fallback();
  const measuredInk=observedInk(line,pixels);
  const ink=measuredInk||line;
  const fonts=measuredInk&&calibriAvailable(ctx)?['Arial','Calibri']:['Arial'];
  let best=null;
  // OCR glyph bounds can differ from actual hinted glyphs by a fraction of a pixel.
  const scaleAdjustments=measuredInk?[1,.975,1.025]:[1];
  for(const font of fonts) {
    for(const bold of measuredInk?[!!line.bold,!line.bold]:[!!line.bold]) {
      for(const adjust of scaleAdjustments) {
        const style=estimate(ctx,line,ink,font,bold,adjust);
        if(!style)continue;
        const extraSpacing=Math.max(0,style.characterSpacingPx/style.fontPx-.025);
        const error=shapeError(ctx,line,ink,style)+style.widthError*.2+extraSpacing*.85+
          Number(font!=='Arial')*.025+Number(bold!==!!line.bold)*.02+Math.abs(1-adjust)*.10;
        if(!best||error<best.error)best={style,error};
      }
    }
  }
  if(!best||best.style.widthError>.16)return fallback();
  const {widthError,...style}=best.style;
  return {...line,...style,h:Math.max(line.h+4,style.fontPx*1.2)};
}
