import { canvasFromPixels } from './layers.js';

let worker,id=0,lastCanvas;
export function releaseGraphicsFrame(canvas) {
  if(!canvas||lastCanvas!==canvas)return;
  lastCanvas=null;
  worker?.postMessage({release:true});
}

export function processGraphics(canvas,lines=[],{signal}={}) {
  signal?.throwIfAborted();
  worker||=new Worker('./vision-worker.js');
  const engine=worker, request=++id;
  const pixels=lastCanvas===canvas?null:canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height);
  lastCanvas=canvas;
  return new Promise((resolve,reject)=>{
    const cleanup=()=>{
      clearTimeout(timer);
      engine.removeEventListener('message',received);
      engine.removeEventListener('error',failed);
      signal?.removeEventListener('abort',abort);
    };
    const failed=()=>{
      cleanup();
      engine.terminate();
      if(worker===engine) {worker=null;lastCanvas=null;}
      reject(Object.assign(Error('Try a smaller batch or reduce the image dimensions, then convert again.'),{title:'Slide reconstruction took too long'}));
    };
    const abort=()=>{
      cleanup();
      engine.terminate();
      if(worker===engine) {worker=null;lastCanvas=null;}
      reject(signal.reason);
    };
    const received=({data})=>{
      if(data.id!==request) return;
      cleanup();
      if(data.error) reject(Error(data.error));
      else resolve({
        texts:data.texts,
        background:data.background?canvasFromPixels(data.background):null,
        backgroundColor:data.backgroundColor,
        objects:data.objects.map(({image,...object})=>({...object,layer:image?canvasFromPixels(image):undefined}))
      });
    };
    const timer=setTimeout(failed,165000);
    engine.addEventListener('message',received);
    engine.addEventListener('error',failed);
    signal?.addEventListener('abort',abort,{once:true});
    try {engine.postMessage({id:request,pixels,lines},pixels?[pixels.data.buffer]:[]);}
    catch(error) {
      cleanup();
      engine.terminate();
      if(worker===engine) {worker=null;lastCanvas=null;}
      reject(error);
    }
  });
}
