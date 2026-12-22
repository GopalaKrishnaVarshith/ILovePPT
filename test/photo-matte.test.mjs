import assert from 'node:assert/strict';
import {createCanvas,ImageData} from '@napi-rs/canvas';
import cvModule from '@techstark/opencv-js';
import {detectPhotoMattes,fitPhotoBackdrop} from '../src/photo-matte.js';
import {reconstructLayers} from '../src/layered-shapes.js';
import {paintShape} from '../src/shape-drawing.js';

globalThis.ImageData=ImageData;
globalThis.OffscreenCanvas=class {constructor(w,h){return createCanvas(w,h)}};
const {cv}=await new Promise((resolve,reject)=>cvModule.then(cv=>resolve({cv}),reject));
const width=622,height=384;

function fixture(photo,overlaid=false,withSun=false) {
  const canvas=createCanvas(width,height),ctx=canvas.getContext('2d');
  const ramp=ctx.createLinearGradient(0,0,width,0);
  ramp.addColorStop(0,'#efdfef');
  ramp.addColorStop(1,'#f5ecdd');
  ctx.fillStyle=ramp;
  ctx.fillRect(0,0,width,height);
  const background=ctx.getImageData(0,0,width,height);
  ctx.fillStyle='#603483';
  ctx.beginPath();
  [[300,29],[526,29],[579,98],[352,98]].forEach(p=>ctx.lineTo(...p));
  ctx.closePath();
  ctx.fill();
  ctx.save();
  ctx.beginPath();
  [[-4,126],[176,105],[327,104],[368,143],[329,325],[72,309],[-3,276]].forEach(p=>ctx.lineTo(...p));
  ctx.closePath();
  if(overlaid) {
    ctx.moveTo(244,170);
    ctx.ellipse(219,170,25,19,0,0,Math.PI*2);
  }
  ctx.clip('evenodd');
  if(photo) {
    const art=ctx.createLinearGradient(0,112,0,322);
    art.addColorStop(0,'#303f69');
    art.addColorStop(.51,'#737885');
    art.addColorStop(1,'#f29f54');
    ctx.fillStyle=art;
    ctx.fillRect(0,100,390,234);
    if(withSun) {
      ctx.fillStyle='#e2ca8a';
      ctx.beginPath();
      ctx.arc(163,150,23,0,Math.PI*2);
      ctx.fill();
    }
    ctx.fillStyle='#27435a';
    ctx.beginPath();
    [[0,255],[105,154],[208,236],[278,158],[390,221],[390,340],[0,340]].forEach(p=>ctx.lineTo(...p));
    ctx.closePath();
    ctx.fill();
    for(let i=0;i<90;i++){
      ctx.fillStyle=i%2?'#456e68':'#50646e';
      ctx.fillRect((i*31)%390,247+(i*23)%65,7,3);
    }
  } else {
    ctx.fillStyle='#27435a';
    ctx.fillRect(0,100,390,234);
  }
  ctx.restore();
  if(overlaid) {
    ctx.fillStyle='#567c77';
    ctx.beginPath();
    ctx.ellipse(356,246,29,29,0,0,Math.PI*2);
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(343,246);
    ctx.lineTo(353,254);
    ctx.lineTo(366,241);
    ctx.strokeStyle='#fbedd8';
    ctx.lineWidth=4;
    ctx.stroke();
  }
  return {canvas,source:ctx.getImageData(0,0,width,height),background};
}

const {source,background}=fixture(true);
const box=detectPhotoMattes(cv,source);
assert.equal(box.length,1,'one irregular picture survives the neighboring solid ribbon');
const [photo]=box;
assert.equal(photo.x,0,'cutout can touch the left slide edge');
assert.ok(Math.abs(photo.y-104)<5&&Math.abs(photo.w-369)<5&&Math.abs(photo.h-222)<8);
const offset=(x,y)=>((y-photo.y)*photo.w+x-photo.x);
const edge=offset(0,208);
assert.equal(photo.mask[edge],255,'the slide edge is a hard clip and stays opaque');
assert.ok(photo.mask.some(alpha=>alpha>0&&alpha<255),'the matte retains partially transparent contour pixels');
assert.equal(photo.mask[offset(photo.w-1,photo.y)],0,'exterior pixels stay transparent');
const fit=fitPhotoBackdrop(source);
const rgb=(pixels,i)=>Array.from(pixels.data.subarray(i*4,i*4+3));
assert.ok(fit(260,208).every((channel,index)=>Math.abs(channel-rgb(background,208*width+260)[index])<=1));
for(const [x,y] of [[0,208],[153,209],[319,236],[91,277]]) {
  const i=offset(x,y);
  assert.equal(photo.mask[i],255);
  const underlay=photo.matteBackground.slice(i*3,i*3+3);
  const bg=rgb(background,y*width+x);
  assert.ok(underlay.every((channel,index)=>Math.abs(channel-bg[index])<=1),'move exposes the correct slide gradient');
  const reconstructed=photo.layer.getContext('2d').getImageData(x-photo.x,y-photo.y,1,1);
  assert.deepEqual(rgb(reconstructed,0),rgb(source,y*width+x),'opaque photo pixels remain unchanged');
}
assert.deepEqual(detectPhotoMattes(cv,fixture(false).source),[],'flat graphics should remain available to native vector detection');
const [withHole]=detectPhotoMattes(cv,fixture(true,true).source);
const alphaAt=(item,x,y)=>item.mask[(y-item.y)*item.w+x-item.x];
assert.equal(alphaAt(withHole,219,170),0,'a background-colored bounded opening remains transparent');
assert.equal(alphaAt(withHole,239,175),0,'the antialiased opening has a clean inner rim');
assert.equal(alphaAt(withHole,356,246),0,'a separate overlapping disk is excluded from the picture');
assert.equal(withHole.matteOverlays.length,1,'a flat disk on the photo boundary is recovered as a native shape');
const [disk]=withHole.matteOverlays;
assert.equal(disk.type,'ellipse');
assert.ok(Math.abs(disk.x-327)<4&&Math.abs(disk.y-217)<4&&Math.abs(disk.w-58)<5);
console.log('Irregular photo matte recovers separated silhouettes, soft edges, source pixels and the clean gradient beneath.');

const scenic=fixture(true,false,true);
const moved=reconstructLayers(cv,scenic.source,scenic.canvas);
const scenicPhoto=moved.objects.find(object=>object.kind==='picture'&&object.x===0&&object.w>330);
assert.ok(scenicPhoto,'the scenic artwork remains a movable photo');
const composite=createCanvas(width,height),compositeCtx=composite.getContext('2d');
compositeCtx.drawImage(moved.background,0,0);
for(const object of moved.objects) {
  if(object===scenicPhoto) continue;
  if(object.layer) compositeCtx.drawImage(object.layer,object.x,object.y);
  else if(object.kind==='shape') paintShape(compositeCtx,object);
}
const afterMove=compositeCtx.getImageData(0,0,width,height);
let mismatch=0;
for(let y=118;y<299;y++)for(let x=6;x<320;x++) {
  if(alphaAt(scenicPhoto,x,y)<220)continue;
  const i=(y*width+x)*4;
  if([0,1,2].some(c=>Math.abs(afterMove.data[i+c]-scenic.background.data[i+c])>8))mismatch++;
}
assert.equal(mismatch,0,'a fully contained illustrated sun and other scenic colors move with the picture');
