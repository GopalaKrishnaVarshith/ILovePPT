import { canvasFromPixels, isolate, repair, proposeRegions, roundGraphics, flatShape, maskOverlaps } from './layers.js';
import { detectShapes } from './shapes.js';
import { rebuildWorkflow } from './workflow-layout.js';
import { cleanText } from './text-recovery.js';

let ready;
function loadOpenCv() {
  if(!ready) {
    importScripts('./opencv.js');
    ready=new Promise((resolve,reject)=>self.cv.then(cv=>resolve({cv}),reject));
  }
  return ready;
}

self.onmessage=async ({data:{id,pixels,lines=[]}})=>{
  try {
    const canvas=canvasFromPixels(pixels);
    const structured=rebuildWorkflow(pixels,canvas,lines);
    if(structured) {
      postResult(id,structured.objects,structured.background,true,structured.texts);
      return;
    }
    const {cv}=await loadOpenCv();
    const objects=roundGraphics(cv,canvas);
    objects.push(...detectShapes(pixels).map(flatShape).filter(shape=>!objects.some(object=>maskOverlaps(object,shape))));
    for(const candidate of proposeRegions(cv,canvas)) {
      try {
        const object=isolate(cv,canvas,candidate);
        if(object.count>=1700 && !objects.some(other=>maskOverlaps(object,other))) objects.push(object);
      } catch { /* Low-confidence region. */ }
    }
    const background=repair(cv,{canvas,objects});
    postResult(id,objects,background,false,lines);
  } catch(error) { self.postMessage({id,error:error?.message||'Graphics processing failed.'}); }
};

function postResult(id,objects,background,structured=false,texts=[]) {
  const imageOf=canvas=>canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height);
  const result=objects.map(({layer,...object})=>({...object,image:layer?imageOf(layer):object.image}));
  const base=structured?background:imageOf(background);
  if(!structured&&texts.length) texts=cleanText(base,texts,objects);
  const transfer=[base.data.buffer,...result.flatMap(object=>object.image?[object.image.data.buffer]:[])];
  self.postMessage({id,objects:result,background:base,texts},transfer);
}
