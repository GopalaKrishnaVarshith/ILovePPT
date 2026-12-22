import { canvasFromPixels, repair, flatShape, maskOverlaps } from './layers.js';
import { rebuildWorkflow } from './workflow-layout.js';
import { cleanText } from './text-recovery.js';
import { createSourceProposals, reconstructLayers } from './layered-shapes.js';
import { enrichFlatArtwork } from './flat-vector.js';
import { acceptsReconstruction, compareToSource, preferEditable, preservesSource } from './reconstruction-quality.js';
import { fitRasterText } from './raster-text-style.js';
import { getRasterTextRuns } from './raster-text-runs.js';

let ready,frame;
function loadOpenCv() {
  if(!ready) {
    importScripts('./opencv.js');
    ready=new Promise((resolve,reject)=>self.cv.then(cv=>resolve({cv}),reject));
  }
  return ready;
}

self.onmessage=async ({data:{id,pixels:source,lines=[],release}})=>{
  if(release) {frame=null;return;}
  try {
    if(source)frame={pixels:source,canvas:canvasFromPixels(source)};
    const {canvas,pixels}=frame;
    const structured=rebuildWorkflow(pixels,canvas,lines);
    const compare=compareToSource(canvas);
    const measure=new OffscreenCanvas(1,1).getContext('2d',{willReadFrequently:true});
    const styled=new Map();
    const style=candidate=>{
      if(!candidate)return null;
      candidate.texts=candidate.texts.map(line=>{
        const key=JSON.stringify([line.x,line.y,line.w,line.h,line.text,line.color,line.fontPx,line.bold,line.font,line.align]);
        if(!styled.has(key)) {
          const fitted=fitRasterText(line,measure,pixels);
          const runs=getRasterTextRuns(line,fitted,pixels,measure);
          styled.set(key,runs?{...fitted,runs}:fitted);
        }
        return styled.get(key);
      });
      return candidate;
    };
    if(structured) {
      const score=compare(structured);
      if(preservesSource(score)) return postResult(id,structured);
    }
    const {cv}=await loadOpenCv();
    const proposals=frame.proposals??=createSourceProposals(cv,pixels,canvas);
    let layered,score;
    try {
      layered=style(reconstructLayers(cv,pixels,canvas,lines,proposals));
      if(layered) score=compare(layered);
      const refined=style(enrichFlatArtwork(cv,pixels,layered,lines));
      if(refined) {
        const refinedScore=compare(refined);
        const shapes=objects=>objects.filter(o=>o.kind==='shape'&&!o.layer).length;
        if(!layered||preferEditable(score,refinedScore,shapes(refined.objects)-shapes(layered.objects))) {
          layered=refined;
          score=refinedScore;
        }
      }
    }
    catch(error) { console.warn('Layer reconstruction:',typeof error==='number'&&cv.exceptionFromPtr ? cv.exceptionFromPtr(error).msg : error?.stack||String(error)); }
    if(score&&acceptsReconstruction(score,layered)) return postResult(id,layered);
    if(lines.length&&layered?.objects.length) {
      const graphicsOnly=reconstructLayers(cv,pixels,canvas,[],proposals);
      if(graphicsOnly&&preservesSource(compare(graphicsOnly))) return postResult(id,graphicsOnly);
    }
    const objects=proposals.circles();
    objects.push(...proposals.shapes().map(flatShape).filter(shape=>!objects.some(object=>maskOverlaps(object,shape))));
    for(const candidate of proposals.regions()) {
      try {
        const object=proposals.isolateRegion(candidate);
        if(object.count>=1700 && !objects.some(other=>maskOverlaps(object,other))) objects.push(object);
      } catch { /* Low-confidence region. */ }
    }
    const background=contextPixels(repair(cv,{canvas,objects}));
    const legacy=style({objects,background,texts:cleanText(background,lines,objects)});
    if(preservesSource(compare(legacy))) return postResult(id,legacy);
    // If moving any proposed graphics would expose a visibly wrong plate, keep their pixels.
    const textOnly={objects:[],background:contextPixels(canvas),texts:[]};
    textOnly.texts=cleanText(textOnly.background,lines,[]);
    style(textOnly);
    if(textOnly.texts.length&&preservesSource(compare(textOnly))) return postResult(id,textOnly);
    return postResult(id,{objects:[],background:canvas,texts:[]});
  } catch(error) {
    console.warn('Graphics processing:',error?.stack||String(error));
    self.postMessage({id,error:error?.message||'Graphics processing failed.'});
  }
};

function postResult(id,{objects,background,texts=[],backgroundColor}) {
  const result=objects.map(({layer,mask,matteBackground,matteOverlays,occludedBy,replaces,enamelBacking,...object})=>({...object,image:layer?contextPixels(layer):object.image}));
  const base=backgroundColor||!objects.length&&!texts.length?null:background.data?background:contextPixels(background);
  const transfer=result.flatMap(object=>object.image?[object.image.data.buffer]:[]);
  if(base) transfer.push(base.data.buffer);
  self.postMessage({id,objects:result,background:base,backgroundColor,texts},transfer);
}

function contextPixels(canvas) {
  return canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height);
}
