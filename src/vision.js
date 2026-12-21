import { canvasFromPixels } from './layers.js';

let worker,id=0;
export function processGraphics(canvas,lines=[]) {
  worker||=new Worker('./vision-worker.js');
  const engine=worker, request=++id;
  const pixels=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height);
  return new Promise((resolve,reject)=>{
    const cleanup=()=>{
      clearTimeout(timer);
      engine.removeEventListener('message',received);
      engine.removeEventListener('error',failed);
    };
    const failed=()=>{
      cleanup();
      engine.terminate();
      worker=null;
      reject(Error('The local graphics engine failed or timed out.'));
    };
    const received=({data})=>{
      if(data.id!==request) return;
      cleanup();
      if(data.error) reject(Error(data.error));
      else resolve({
        texts:data.texts,
        background:canvasFromPixels(data.background),
        objects:data.objects.map(({image,...object})=>({...object,layer:image?canvasFromPixels(image):undefined}))
      });
    };
    const timer=setTimeout(failed,50000);
    engine.addEventListener('message',received);
    engine.addEventListener('error',failed);
    engine.postMessage({id:request,pixels,lines},[pixels.data.buffer]);
  });
}
