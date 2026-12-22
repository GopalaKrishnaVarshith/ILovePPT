import { Zip, ZipPassThrough } from 'fflate';
import { toPng } from './layers.js';

export function releaseSlideCanvases(canvas,result) {
  const {background,objects=[]}=result||{};
  for(const surface of new Set([canvas,background,...objects.map(object=>object.layer)])) {
    if(surface)surface.width=surface.height=0;
  }
}

export async function prepareSlide(result,canvas,page,{keepSource=false,signal}={}) {
  try {
    signal?.throwIfAborted();
    const {width,height}=canvas;
    const {background,backgroundColor,objects,texts}=result;
    const encodings=new Map();
    const asPng=surface=>{
      if(!surface)return null;
      if(!encodings.has(surface))encodings.set(surface,toPng(surface));
      return encodings.get(surface);
    };
    const imageOnly=!objects.length&&!texts.length;
    const sourcePng=keepSource&&imageOnly?await asPng(canvas):null;
    const backgroundPng=imageOnly?null:await asPng(background);
    const prepared=[];
    for(const {layer,png,...shape} of objects) {
      signal?.throwIfAborted();
      prepared.push({...shape,png:png||await asPng(layer)});
    }
    signal?.throwIfAborted();
    return {page,canvas:{width,height},texts,objects:prepared,sourcePng,backgroundColor,backgroundPng};
  } finally {
    releaseSlideCanvases(canvas,result);
  }
}

const ZIP_SLICE=256*1024;
const tick=()=>new Promise(resolve=>setTimeout(resolve,0));

export async function storedArchive(entries,signal) {
  const chunks=[];
  let error;
  const archive=new Zip((problem,chunk)=>{if(problem)error=problem;else chunks.push(chunk);});
  let lastYield=performance.now();
  try {
    for(const [name,entry] of Object.entries(entries)) {
      signal?.throwIfAborted();
      const file=new ZipPassThrough(name);
      archive.add(file);
      const isBytes=entry instanceof Uint8Array;
      const length=isBytes?entry.byteLength:entry.size;
      let offset=0;
      do {
        const end=Math.min(length,offset+ZIP_SLICE);
        const piece=isBytes?entry.subarray(offset,end):new Uint8Array(await entry.slice(offset,end).arrayBuffer());
        signal?.throwIfAborted();
        file.push(piece,end===length);
        if(error)throw error;
        offset=end;
        if(performance.now()-lastYield>12) {
          await tick();
          lastYield=performance.now();
        }
      }while(offset<length);
    }
    signal?.throwIfAborted();
    archive.end();
    if(error)throw error;
    return new Blob(chunks,{type:'application/vnd.openxmlformats-officedocument.presentationml.presentation'});
  } catch(reason) {
    archive.terminate();
    throw reason;
  }
}
