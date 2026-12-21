import { normalizeLines } from './text-recovery.js';
import { workflowTextStrips } from './workflow-layout.js';

let worker;

export async function recognizeEnglish(canvas) {
  const assets=new URL('./ocr/',document.baseURI);
  worker ||= import(new URL('tesseract.js',assets).href).then(async ({default:Tesseract})=>{
    const engine=await Tesseract.createWorker('eng',1,{
      workerPath:new URL('worker.min.js',assets).href,
      corePath:new URL('core',assets).href,
      langPath:assets.href,
      cacheMethod:'none',
      workerBlobURL:false,
      errorHandler:error=>console.warn('English OCR worker:',String(error))
    });
    return engine;
  }).catch(error=>{worker=null;throw error;});
  const engine=await worker;
  const {data}=await engine.recognize(canvas,{tessedit_pageseg_mode:'11'}, {blocks:true});
  let lines=normalizeLines(data.blocks,canvas.width,canvas.height);
  const pixels=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height);
  for(const box of workflowTextStrips(pixels)) {
    const crop=Object.assign(document.createElement('canvas'),{width:box.w+20,height:box.h+20});
    const ctx=crop.getContext('2d');
    ctx.fillStyle='#fff';ctx.fillRect(0,0,crop.width,crop.height);
    const ink=ctx.createImageData(box.w,box.h);
    for(let py=0;py<box.h;py++) for(let px=0;px<box.w;px++) {
      const i=(py*box.w+px)*4,j=((py+box.y)*pixels.width+px+box.x)*4;
      const shade=Math.min(pixels.data[j],pixels.data[j+1],pixels.data[j+2]);
      ink.data[i]=ink.data[i+1]=ink.data[i+2]=255-Math.min(255,Math.max(0,(shade-164)*3.3));
      ink.data[i+3]=255;
    }
    ctx.putImageData(ink,10,10);
    let refined;
    try { refined=await engine.recognize(crop,{tessedit_pageseg_mode:'7'},{blocks:true}); }
    catch { continue; }
    const matches=normalizeLines(refined.data.blocks,crop.width,crop.height).filter(line=>line.confidence>=65);
    if(matches.length!==1||box.footer&&matches[0].text.length<65) continue;
    lines=lines.filter(line=>line.x+line.w/2<box.x||line.x+line.w/2>box.x+box.w||line.y+line.h/2<box.y||line.y+line.h/2>box.y+box.h);
    const item=matches[0];
    lines.push({...item,x:item.x+box.x-10,y:item.y+box.y-10});
  }
  return lines.sort((a,b)=>a.y-b.y||a.x-b.x);
}
