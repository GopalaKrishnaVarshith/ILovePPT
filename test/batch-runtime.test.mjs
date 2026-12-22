import assert from 'node:assert/strict';
import { unzipSync } from 'fflate';
import { prepareSlide, storedArchive } from '../src/batch-assets.js';
import { cacheFrameRegions } from '../src/layers.js';
import { processGraphics, releaseGraphicsFrame } from '../src/vision.js';

const bytes = new Uint8Array(1024*1024);
for(let i=0;i<bytes.length;i++)bytes[i]=i%251;
const entries={'a.xml':new Uint8Array([1,2,3]),'ppt/media/sample.png': new Blob([bytes]), 'empty':new Uint8Array(0)};
const zip=await storedArchive(entries);
const extracted=unzipSync(new Uint8Array(await zip.arrayBuffer()));
assert.deepEqual(extracted['a.xml'],entries['a.xml']);
assert.deepEqual(extracted['ppt/media/sample.png'],bytes);
assert.equal(extracted.empty.length,0);
const aborted=new AbortController();
aborted.abort();
await assert.rejects(storedArchive(entries,aborted.signal),{name:'AbortError'});
const during=new AbortController();
setTimeout(()=>during.abort(),0);
await assert.rejects(storedArchive({'15mb':new Blob([new Uint8Array(15*1024*1024)])},during.signal),{name:'AbortError'});

function fakeCanvas(width,height) {
  return {width,height,encoded:0,toBlob(done) {
    assert.ok(this.width>0 && this.height>0);
    this.encoded++;
    done(new Blob([String(this.width), 'x', String(this.height)],{type:'image/png'}));
  }};
}
const source=fakeCanvas(800,600);
const bg=fakeCanvas(800,600);
const ink=fakeCanvas(90,50);
const recovered={background:bg,objects:[{kind:'shape',name:'mapped shape'},{kind:'shape',name:'picture-fill',layer:ink},{kind:'picture',layer:ink}],texts:[{text:'test'}]};
const prepared=await prepareSlide(recovered,source,4,{keepSource:true});
assert.deepEqual(prepared.canvas,{width:800,height:600});
assert.equal(prepared.page,4);
assert.equal(prepared.texts[0].text,'test');
assert.equal(prepared.objects[0].name,'mapped shape');
assert.ok(!('layer' in prepared.objects[1]));
assert.equal(await prepared.objects[1].png.text(),'90x50');
assert.equal(await prepared.objects[2].png.text(),'90x50');
assert.equal(await prepared.backgroundPng.text(),'800x600');
assert.equal(source.encoded,0);
assert.equal(ink.encoded,1,'a shared layer is encoded once');
for(const c of [source,bg,ink])assert.equal(c.width+c.height,0);
const fallback=fakeCanvas(320,200);
const imageOnly=await prepareSlide({objects:[],texts:[]},fallback,2,{keepSource:true});
assert.equal(await imageOnly.sourcePng.text(),'320x200');
assert.equal(fallback.width,0);
const pptx=fakeCanvas(320,200);
const existing=await prepareSlide({objects:[],texts:[]},pptx,3);
assert.equal(existing.sourcePng,null);
assert.equal(pptx.encoded,0);
const canceled=fakeCanvas(400,200);
await assert.rejects(prepareSlide(recovered,canceled,1,{signal:aborted.signal}),{name:'AbortError'});
assert.equal(canceled.width,0);

class VisionWorker extends EventTarget {
  static instances=[];
  constructor() {
    super();
    VisionWorker.instances.push(this);
  }
  requests=[];
  postedRelease=0;
  postMessage(message) {
    if(message.release) {this.postedRelease++;return;}
    this.requests.push(message);
    queueMicrotask(()=>{
      if(!this.ended)this.dispatchEvent(new MessageEvent('message',{data:{id:message.id,objects:[],texts:[]}}));
    });
  }
  terminate(){this.ended=true;}
}
globalThis.Worker=VisionWorker;
let reads=0;
const frame={width:1,height:1,getContext:()=>({getImageData:()=>{
  reads++;
  return {width:1,height:1,data:new Uint8ClampedArray(4)};
}})};
await processGraphics(frame,[]);
await processGraphics(frame,[{text:'changed OCR'}]);
assert.equal(reads,1,'reconstruction retry uses the held worker frame');
assert.equal(VisionWorker.instances[0].requests[1].pixels,null);
releaseGraphicsFrame(frame);
assert.equal(VisionWorker.instances[0].postedRelease,1);
const visionCancel=new AbortController();
const request=processGraphics(frame,[],{signal:visionCancel.signal});
visionCancel.abort();
await assert.rejects(request,{name:'AbortError'});
assert.ok(VisionWorker.instances[0].ended);
await processGraphics(frame,[]);
assert.equal(VisionWorker.instances.length,2,'retry creates a fresh worker');
assert.equal(reads,3);
releaseGraphicsFrame(frame);


let isolations=0;
const proposal={x:1,y:2,w:3,h:4};
const isolateRegion=cacheFrameRegions(box=>{
  isolations++;
  return {w:box.w,h:box.h,count:box.w*box.h};
},16);
assert.strictEqual(isolateRegion(proposal),isolateRegion({...proposal}),'same frame and region share the extracted pixels');
assert.equal(isolations,1);
const other={...proposal,x:2};
assert.notStrictEqual(isolateRegion(other),isolateRegion({...other}),'do not retain results beyond the memory budget');
assert.equal(isolations,3);
console.log('Batch canvas release, archive cancellation, and vision retry checks passed.');
