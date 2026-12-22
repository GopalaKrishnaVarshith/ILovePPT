
import { normalizeLines } from './text-recovery.js';
import { workflowTextStrips } from './workflow-layout.js';
import { findInkBands } from './ocr-ink-bands.js';
import { selectOcrCrops } from './ocr-crop-selection.js';
import { excludeDecorativePrefix, recoverTerminalPeriod } from './ocr-endmark.js';
import { recoverNumericSymbols, recoverRangeDashes } from './ocr-numeric-symbols.js';
import { acceptWholeReading, planWholeLineCrops } from './ocr-whole-line.js';
import { refineChartText } from './chart-ocr.js';

let worker;
const intersection=(a,b)=>Math.max(0,Math.min(a.x+a.w,b.x+b.w)-Math.max(a.x,b.x))*
  Math.max(0,Math.min(a.y+a.h,b.y+b.h)-Math.max(a.y,b.y));
const spelling=value=>value.toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
const luminance=(data,i)=>(77*data[i]+150*data[i+1]+29*data[i+2])>>8;
const recoverSourceMarks=(pixels,line)=>recoverTerminalPeriod(pixels,recoverNumericSymbols(pixels,line));
const finishReading=(pixels,line)=>recoverRangeDashes(pixels,recoverSourceMarks(pixels,line));

function waitForWorker(promise,owner,signal) {
  return new Promise((resolve,reject)=>{
    const stop=reason=>{
      cleanup();
      if(worker===owner)worker=null;
      owner.then(engine=>engine.terminate()).catch(()=>{});
      reject(reason);
    };
    const abort=()=>stop(signal.reason);
    const timer=setTimeout(()=>stop(Error('Local text recognition timed out.')),120000);
    const cleanup=()=>{
      clearTimeout(timer);
      signal?.removeEventListener('abort',abort);
    };
    promise.then(value=>{cleanup();resolve(value);},error=>{cleanup();reject(error);});
    if(signal?.aborted)abort();
    else signal?.addEventListener('abort',abort,{once:true});
  });
}

async function getEngine(signal) {
  signal?.throwIfAborted();
  const assets=new URL('./ocr/',document.baseURI);
  if(!worker) {
    const starting=import(new URL('tesseract.js',assets).href).then(({default:Tesseract})=>{
      signal?.throwIfAborted();
      return Tesseract.createWorker('eng',1,{
        workerPath:new URL('worker.min.js',assets).href,
        corePath:new URL('core',assets).href,
        langPath:assets.href,
        cacheMethod:'none',
        workerBlobURL:false,
        errorHandler:error=>console.warn('English OCR worker:',String(error))
      });
    }).catch(error=>{
      if(worker===starting)worker=null;
      throw error;
    });
    worker=starting;
  }
  const owner=worker,engine=await waitForWorker(owner,owner,signal);
  return {recognize(...args){
    signal?.throwIfAborted();
    if(owner!==worker)throw Error('The local text worker stopped.');
    return waitForWorker(engine.recognize(...args),owner,signal);
  }};
}

function moveLine(line,dx,dy,scale=1,pad=0) {
  const transform=({x,y,w,h})=>{
    const left=dx+Math.round((x-pad)/scale),top=dy+Math.round((y-pad)/scale);
    return {x:left,y:top,w:Math.max(1,dx+Math.round((x+w-pad)/scale)-left),
      h:Math.max(1,dy+Math.round((y+h-pad)/scale)-top)};
  };
  return {...line,...transform(line),fontPx:Math.round(line.fontPx/scale),
    ...line.inkBoxes?.length?{inkBoxes:line.inkBoxes.map(transform)}:{}};
}

function surroundedByDark(data,width,height,x,y,tone,reach) {
  const left=x-reach,right=x+reach,top=y-reach,bottom=y+reach,max=tone+26;
  return left>=0&&right<width&&luminance(data,(y*width+left)*4)<=max&&
    luminance(data,(y*width+right)*4)<=max||
    top>=0&&bottom<height&&luminance(data,(top*width+x)*4)<=max&&
    luminance(data,(bottom*width+x)*4)<=max;
}

function markCovered(covered,width,height,lines) {
  const credible=lines.filter(line=>line.confidence>=75);
  if(!credible.length)return;
  for(const {x,y,w,h} of credible) {
    const left=Math.max(0,x-2),right=Math.min(width,x+w+2);
    const top=Math.max(0,y-2),bottom=Math.min(height,y+h+2);
    for(let row=top;row<bottom;row++) covered.fill(1,row*width+left,row*width+right);
  }
}

// Add one recognition pass for uncovered light glyphs on a predominantly flat, dark surface.
export function lightTextImage({width,height,data},lines) {
  const block=Math.max(28,Math.min(68,Math.round(width/29)));
  const cols=Math.ceil(width/block),rows=Math.ceil(height/block),tiles=[],reach=Math.ceil(block/3);
  const covered=new Uint8Array(width*height);
  markCovered(covered,width,height,lines);
  let missed=0;
  for(let ty=0;ty<rows;ty++)for(let tx=0;tx<cols;tx++) {
    const x0=tx*block,y0=ty*block,x1=Math.min(width,x0+block),y1=Math.min(height,y0+block);
    const bins=new Uint16Array(16);
    let samples=0;
    for(let y=y0;y<y1;y+=2)for(let x=x0;x<x1;x+=2) {
      bins[luminance(data,4*(y*width+x))>>4]++;
      samples++;
    }
    let tone=0,hits=0,mode=0;
    for(let i=0;i<10;i++) {
      const count=(bins[i-1]||0)+bins[i]+bins[i+1];
      if(count>hits||count===hits&&bins[i]>mode) {hits=count;mode=bins[i];tone=i*16+8;}
    }
    if(hits<samples*.72||tone>149)continue;
    let light=0,missing=0;
    for(let y=y0;y<y1;y++)for(let x=x0;x<x1;x++) {
      const k=y*width+x;
      if(luminance(data,k*4)<tone+42)continue;
      light++;
      if(!covered[k]&&surroundedByDark(data,width,height,x,y,tone,reach))missing++;
    }
    if(missing<3||light>(x1-x0)*(y1-y0)*.29)continue;
    tiles.push({x0,y0,x1,y1,tone});
    missed+=missing;
  }
  if(missed<28)return null;
  const alternate=new Uint8ClampedArray(width*height*4).fill(255);
  for(const {x0,y0,x1,y1,tone} of tiles) {
    for(let y=y0;y<y1;y++)for(let x=x0;x<x1;x++) {
      const k=y*width+x,i=k*4;
      if(covered[k]||!surroundedByDark(data,width,height,x,y,tone,reach))continue;
      const contrast=luminance(data,i)-tone;
      const shade=Math.round(255-255*Math.max(0,Math.min(1,(contrast-22)/Math.min(96,225-tone))));
      alternate[i]=alternate[i+1]=alternate[i+2]=shade;
    }
  }
  return {width,height,data:alternate};
}

async function refineLightText(engine,pixels,lines) {
  const alternate=lightTextImage(pixels,lines);
  if(!alternate)return;
  const crop=Object.assign(document.createElement('canvas'),{width:alternate.width,height:alternate.height});
  crop.getContext('2d').putImageData(new ImageData(alternate.data,alternate.width,alternate.height),0,0);
  try {
    const {data}=await engine.recognize(crop,{tessedit_pageseg_mode:'11'},{blocks:true});
    for(const line of normalizeLines(data.blocks,crop.width,crop.height)) {
      const content=spelling(line.text);
      if(line.confidence<78||content.length<2||line.w<12||line.h<5)continue;
      const peers=lines.filter(old=>intersection(old,line)>.5*Math.min(old.w*old.h,line.w*line.h));
      if(peers.some(old=>old.confidence>=line.confidence-8||
        intersection(old,line)<.73*old.w*old.h))continue;
      for(const old of peers) lines.splice(lines.indexOf(old),1);
      lines.push(line);
    }
  } catch { /* Keep the primary English reading if the alternate pass fails. */ }
}

function addRecoveredLine(lines,line) {
  const boxArea=line.w*line.h;
  if(line.confidence<76||spelling(line.text).length<2||line.h<4)return false;
  const peers=lines.filter(old=>intersection(old,line)>Math.min(boxArea,old.w*old.h)*.48);
  // A crop that sees only the right end of a line may look very confident.
  const unreliableRegion=old=>old.confidence<55&&line.confidence>=88&&
    intersection(old,line)>=boxArea*.82&&old.w*old.h>boxArea*1.4;
  const priorFragments=peers.length>1&&peers.every(old=>intersection(old,line)>=old.w*old.h*.83&&
    line.w>old.w*1.20&&spelling(line.text).includes(spelling(old.text)));
  if(peers.some(old=>!unreliableRegion(old)&&(intersection(old,line)<old.w*old.h*.66||
      old.confidence>=line.confidence-6&&spelling(old.text)===spelling(line.text)||
      old.confidence>=78&&line.confidence<old.confidence+10&&!priorFragments&&!(old.local&&
        intersection(old,line)>.85*old.w*old.h&&line.w>=old.w*1.22&&line.confidence>=old.confidence-9))))return false;
  for(const old of peers)lines.splice(lines.indexOf(old),1);
  lines.push({...line,local:true});
  return true;
}

async function recognizeCrops(engine,canvas,lines,boxes) {
  const next=[...lines];
  for(const box of boxes) {
    const {x,y,w,h}=box,scale=box.tone===undefined?Math.min(3,Math.max(1.25,38/h)):2,pad=12;
    const cw=Math.round(w*scale),ch=Math.round(h*scale);
    const crop=Object.assign(document.createElement('canvas'),{width:cw+2*pad,height:ch+2*pad});
    const ctx=crop.getContext('2d',{willReadFrequently:true});
    ctx.fillStyle='#fff';ctx.fillRect(0,0,crop.width,crop.height);
    ctx.drawImage(canvas,x,y,w,h,pad,pad,cw,ch);
    const invert=box.invert??box.inkIsLight??(box.tone<144);
    if(invert||Number.isFinite(box.tone)) {
      const img=ctx.getImageData(pad,pad,cw,ch);
      for(let i=0;i<img.data.length;i+=4) {
        const light=luminance(img.data,i);
        const shade=Number.isFinite(box.tone)?255-Math.round(255*Math.max(0,Math.min(1,((invert?1:-1)*(light-box.tone)-11)/51))):
          Math.min(255,(255-light)*1.24);
        img.data[i]=img.data[i+1]=img.data[i+2]=shade;
      }
      ctx.putImageData(img,pad,pad);
    }
    try {
      const {data}=await engine.recognize(crop,{tessedit_pageseg_mode:'7'},{blocks:true});
      const matches=normalizeLines(data.blocks,crop.width,crop.height).filter(item=>item.x>=pad-1&&item.y>=pad-1&&
        item.x+item.w<=pad+cw+1&&item.y+item.h<=pad+ch+1);
      if(matches.length!==1)continue;
      addRecoveredLine(next,moveLine(matches[0],x,y,scale,pad));
    } catch { /* Preserve the page-level readings if a crop fails. */ }
  }
  return next.length===lines.length&&next.every((line,i)=>line===lines[i])?lines:next.sort((a,b)=>a.y-b.y||a.x-b.x);
}

async function recoverWholeReadings(engine,canvas,pixels,lines) {
  const regions=planWholeLineCrops(pixels,lines);
  if(!regions.length)return lines;
  const next=[...lines];
  for(const region of regions) {
    const {x,y,w,h,tone,invert}=region,pad=12;
    if(region.group.some(line=>!next.includes(line)))continue;
    const passes=invert?[[2.5,true]]:[[2.5,false],[2.5,true]];
    if(region.projected)passes.push([2,true]);
    for(const [scale,binary] of passes) {
      const width=Math.round(w*scale),height=Math.round(h*scale);
      const crop=Object.assign(document.createElement('canvas'),{width:width+2*pad,height:height+2*pad});
      const ctx=crop.getContext('2d',{willReadFrequently:true});
      ctx.fillStyle='#fff';ctx.fillRect(0,0,crop.width,crop.height);
      ctx.drawImage(canvas,x,y,w,h,pad,pad,width,height);
      if(binary) {
        const img=ctx.getImageData(pad,pad,width,height);
        for(let i=0;i<img.data.length;i+=4) {
          const shade=(luminance(img.data,i)-tone)*(invert?1:-1)>=45?0:255;
          img.data[i]=img.data[i+1]=img.data[i+2]=shade;
        }
        ctx.putImageData(img,pad,pad);
      }
      try {
        const {data}=await engine.recognize(crop,{tessedit_pageseg_mode:'7'},{blocks:true});
        const found=normalizeLines(data.blocks,crop.width,crop.height);
        if(found.length!==1)continue;
        const raw=moveLine(found[0],x,y,scale,pad),reading=recoverSourceMarks(pixels,raw);
        if(!acceptWholeReading(region,reading)&&!(reading!==raw&&acceptWholeReading(region,raw)))continue;
        for(const old of region.group) {
          const index=next.indexOf(old);
          if(index>=0)next.splice(index,1);
        }
        next.push({...reading,local:true});
        break;
      } catch { /* Preserve the prior fragments if this crop cannot be read. */ }
    }
  }
  return next;
}

export async function recognizeEnglish(canvas,{signal}={}) {
  const engine=await getEngine(signal);
  const {data}=await engine.recognize(canvas,{tessedit_pageseg_mode:'11'}, {blocks:true});
  let lines=normalizeLines(data.blocks,canvas.width,canvas.height);
  const pixels=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height);
  const strips=workflowTextStrips(pixels);
  for(const box of strips) {
    const pad=10;
    const crop=Object.assign(document.createElement('canvas'),{width:box.w+2*pad,height:box.h+2*pad});
    const ctx=crop.getContext('2d');
    ctx.fillStyle='#fff';ctx.fillRect(0,0,crop.width,crop.height);
    const ink=ctx.createImageData(box.w,box.h);
    for(let py=0;py<box.h;py++) for(let px=0;px<box.w;px++) {
      const i=(py*box.w+px)*4,j=((py+box.y)*pixels.width+px+box.x)*4;
      const shade=Math.min(pixels.data[j],pixels.data[j+1],pixels.data[j+2]);
      ink.data[i]=ink.data[i+1]=ink.data[i+2]=255-Math.min(255,Math.max(0,(shade-164)*3.3));
      ink.data[i+3]=255;
    }
    ctx.putImageData(ink,pad,pad);
    let refined;
    try { refined=await engine.recognize(crop,{tessedit_pageseg_mode:'7'},{blocks:true}); }
    catch { continue; }
    const matches=normalizeLines(refined.data.blocks,crop.width,crop.height).filter(line=>line.confidence>=65);
    if(matches.length!==1||box.footer&&matches[0].text.length<65) continue;
    lines=lines.filter(line=>line.x+line.w/2<box.x||line.x+line.w/2>box.x+box.w||line.y+line.h/2<box.y||line.y+line.h/2>box.y+box.h);
    lines.push(moveLine(matches[0],box.x,box.y,1,pad));
  }
  await refineLightText(engine,pixels,lines);
  if(!strips.length) {
    lines=await recoverWholeReadings(engine,canvas,pixels,lines);
    lines=await recognizeCrops(engine,canvas,lines,findInkBands(pixels,lines));
  }
  return lines.map(line=>finishReading(pixels,line)).sort((a,b)=>a.y-b.y||a.x-b.x);
}

export async function refineGraphicText(canvas,lines,objects,{signal}={}) {
  const pixels=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height);
  if(workflowTextStrips(pixels).length)return lines;
  const cleaned=lines.map(line=>excludeDecorativePrefix(line,objects));
  const base=await refineChartText(canvas,cleaned.some((line,i)=>line!==lines[i])?cleaned:lines,objects,()=>getEngine(signal));
  const crops=selectOcrCrops(pixels,objects,base.filter(line=>!line.local));
  if(!crops.length)return base;
  const refined=await recognizeCrops(await getEngine(signal),canvas,base,crops);
  return refined===base?base:refined.map(line=>finishReading(pixels,line));
}

function normalizeCropPolarity(ctx,pad,width,height) {
  const img=ctx.getImageData(pad,pad,width,height);
  const {data}=img,samples=[];
  for(let x=1;x<width-1;x+=3) samples.push(luminance(data,x*4),luminance(data,((height-1)*width+x)*4));
  for(let y=1;y<height-1;y+=3) samples.push(luminance(data,(y*width)*4),luminance(data,((y+1)*width-1)*4));
  if(samples.filter(tone=>tone<137).length<samples.length*.65)return;
  for(let i=0;i<data.length;i+=4) {
    const shade=255-luminance(data,i);
    data[i]=data[i+1]=data[i+2]=shade;
  }
  ctx.putImageData(img,pad,pad);
}

export async function refineTableText(canvas,lines,objects,{signal}={}) {
  const boxes=objects.filter(o=>o.kind==='table').flatMap(table=>table.cells.flat())
    .filter(cell=>cell.needsOcr&&cell.sourceBox?.w>16&&cell.sourceBox?.h>11)
    .map(cell=>cell.sourceBox).slice(0,10);
  if(!boxes.length)return lines;
  const engine=await getEngine(signal),next=[...lines];
  const pixels=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height);
  for(const {x,y,w,h} of boxes) {
    const left=Math.max(0,Math.ceil(x)+2),top=Math.max(0,Math.ceil(y)+2);
    const width=Math.min(Math.floor(w)-4,canvas.width-left),height=Math.min(Math.floor(h)-4,canvas.height-top);
    if(width<16||height<9)continue;
    const scale=Math.max(1,Math.min(2.4,1120/width,540/height)),pad=12;
    const crop=Object.assign(document.createElement('canvas'),{width:Math.round(width*scale)+2*pad,height:Math.round(height*scale)+2*pad});
    const ctx=crop.getContext('2d',{willReadFrequently:true});
    ctx.fillStyle='#fff';ctx.fillRect(0,0,crop.width,crop.height);
    ctx.drawImage(canvas,left,top,width,height,pad,pad,width*scale,height*scale);
    normalizeCropPolarity(ctx,pad,crop.width-2*pad,crop.height-2*pad);
    try {
      const recognized=await engine.recognize(crop,{tessedit_pageseg_mode:height<55?'7':'6'}, {blocks:true});
      for(const item of normalizeLines(recognized.data.blocks,crop.width,crop.height)) {
        if(item.confidence<75||!spelling(item.text)||item.x<pad-2||item.y<pad-2||
          item.x+item.w>crop.width-pad+2||item.y+item.h>crop.height-pad+2)continue;
        const line=finishReading(pixels,moveLine(item,left,top,scale,pad));
        const peers=next.filter(old=>intersection(old,line)>.4*Math.min(old.w*old.h,line.w*line.h));
        if(peers.some(old=>spelling(old.text)===spelling(line.text)&&old.confidence>=line.confidence-2))continue;
        if(peers.some(old=>old.confidence>=line.confidence&&intersection(old,line)>.65*line.w*line.h))continue;
        for(const old of peers)if(intersection(old,line)>.64*old.w*old.h&&line.confidence>=old.confidence-4)
          next.splice(next.indexOf(old),1);
        next.push(line);
      }
    } catch { /* Keep the original OCR results if a targeted crop fails. */ }
  }
  if(next.length===lines.length&&next.every((item,i)=>item===lines[i]))return lines;
  return next.sort((a,b)=>a.y-b.y||a.x-b.x);
}
