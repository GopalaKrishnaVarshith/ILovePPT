import assert from 'node:assert/strict';
import { MAX_INPUT_BYTES, MAX_DECODE_PIXELS, readImageSize, assertDecodableImage, validateFiles } from '../src/input-limits.js';
import { sourceCanvas } from '../src/layers.js';

for (const name of ['slide.png','slide.jpeg','slides.pdf']) {
  assert.equal(validateFiles([{ name, size: 50_000_000 }]),'');
  assert.equal(validateFiles([{ name, size: 50_000_001 }]).title,'This selection is too large');
}
assert.equal(validateFiles([{name:'a.jpg',size:1},{name:'b.png',size:MAX_INPUT_BYTES-1}]),'');
assert.equal(validateFiles([{name:'a.jpg',size:2},{name:'b.png',size:MAX_INPUT_BYTES-1}]).title,'This selection is too large');
assert.ok(validateFiles([{name:'a.jpg',size:10},{name:'b.pdf',size:10}]));

function png(width,height,extra=0) {
  const head=Buffer.alloc(33);
  Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]).copy(head);
  head.writeUInt32BE(13,8);
  head.write('IHDR',12);
  head.writeUInt32BE(width,16);
  head.writeUInt32BE(height,20);
  return new Blob([head,new Uint8Array(extra)],{type:'image/png'});
}

function jpeg(width,height,segments) {
  const metadata=Buffer.alloc(65537);
  metadata.set([0xff,0xe1,0xff,0xff]);
  const frame=Buffer.from([0xff,0xc2,0,11,8,height>>8,height&255,width>>8,width&255,1,1,0x11,0,0xff,0xd9]);
  return new Blob([Buffer.from([0xff,0xd8]),...Array(segments).fill(metadata),frame],{type:'image/jpeg'});
}

function webp(kind,payload) {
  const header=Buffer.alloc(20);
  header.write('RIFF',0);
  header.writeUInt32LE(payload.length+12,4);
  header.write('WEBP'+kind,8);
  header.writeUInt32LE(payload.length,16);
  return new Blob([header,payload]);
}

assert.deepEqual(await readImageSize(png(7680,4320)),{width:7680,height:4320});
assert.deepEqual(await readImageSize(jpeg(2048,768,2)),{width:2048,height:768});
assert.deepEqual(await readImageSize(webp('VP8X',Buffer.from([0,0,0,0,0x7f,2,0,0x67,1,0]))),{width:640,height:360});
assert.deepEqual(await readImageSize(webp('VP8 ',Buffer.from([0,0,0,0x9d,1,0x2a,0x80,2,0x68,1]))),{width:640,height:360});
const lossless=Buffer.alloc(5);lossless[0]=0x2f;lossless.writeUInt32LE(639|(359<<14),1);
assert.deepEqual(await readImageSize(webp('VP8L',lossless)),{width:640,height:360});
assert.equal((await assertDecodableImage(png(7680,4320,50_000_000-33))).width,7680,'50 MB compressed size may still be supported');
assert.ok(MAX_DECODE_PIXELS>=7680*4320);
await assert.rejects(assertDecodableImage(png(12000,12000)),{title:'This image has too many pixels'});
await assert.rejects(assertDecodableImage(png(40000,80)),{title:'This image has too many pixels'});
await assert.rejects(assertDecodableImage(png(0,80)),/image dimensions/i);
await assert.rejects(assertDecodableImage(new Blob(['invalid jpeg'])),/image dimensions/i);
await assert.rejects(assertDecodableImage(jpeg(500,500,0).slice(0,5)),/image dimensions/i);
const excessiveMarkers=new Blob([Buffer.from([0xff,0xd8]),Buffer.alloc(20_000,0xff),jpeg(1024,768,0).slice(3)]);
await assert.rejects(assertDecodableImage(excessiveMarkers),/image dimensions/i);
const aborted=new AbortController();
aborted.abort();
await assert.rejects(assertDecodableImage(png(100,100),{signal:aborted.signal}),{name:'AbortError'});
const originalDecoder=globalThis.createImageBitmap;
let decodes=0;
globalThis.createImageBitmap=()=>{decodes++;throw Error('Unexpected full bitmap allocation');};
try {
  await assert.rejects(sourceCanvas(png(12000,12000)),{title:'This image has too many pixels'});
  await assert.rejects(sourceCanvas(png(100,100),{signal:aborted.signal}),{name:'AbortError'});
  assert.equal(decodes,0,'dimension and cancel checks run before the browser allocates a decoded bitmap');
} finally {
  if(originalDecoder)globalThis.createImageBitmap=originalDecoder;
  else delete globalThis.createImageBitmap;
}
console.log('Compressed upload limit and pre-decode image working-set checks passed.');
