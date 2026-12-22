import assert from 'node:assert/strict';
import cvPackage from '@techstark/opencv-js';
import {createCanvas,ImageData} from '@napi-rs/canvas';
import {recoverEnamelGraphics} from '../src/enamel-graphics.js';
import {reconstructLayers} from '../src/layered-shapes.js';
import {paintShape} from '../src/shape-drawing.js';

const {cv}=await new Promise((resolve,reject)=>cvPackage.then(cv=>resolve({cv}),reject));
const width=580,height=320;
const plateLeft='e0e5e6',plateRight='eaebe4',main='71878c',accent='9aaea7';
const outline=[[-9,124],[28,89],[46,111],[79,74],[111,89],[98,124],
  [74,138],[81,168],[52,177],[34,152],[14,166],[-9,151]];
const insert=[[13,124],[29,108],[46,122],[77,93],[95,98],[88,117],
  [61,134],[66,151],[55,157],[35,136]];

function page({mirrored=false,highlight=true,backing=true}={}) {
  const canvas=createCanvas(width,height),ctx=canvas.getContext('2d');
  if(mirrored){ctx.translate(width,0);ctx.scale(-1,1);}
  ctx.fillStyle='#'+plateLeft;
  ctx.fillRect(0,0,width,height);
  ctx.fillStyle='#'+plateRight;
  ctx.fillRect(66,0,width-66,height);
  if(!backing){
    ctx.fillStyle='#b48c78';
    ctx.fillRect(0,180,125,8);
    ctx.fillRect(0,69,125,4);
  }
  for(const [points,color] of [[outline,main],...(highlight?[[insert,accent]]:[])]){
    ctx.fillStyle='#'+color;
    ctx.beginPath();
    for(const point of points)ctx.lineTo(...point);
    ctx.closePath();
    ctx.fill();
  }
  return ctx.getImageData(0,0,width,height);
}

const [body,highlight]=recoverEnamelGraphics(cv,page(),[]);
assert.ok(body&&highlight);
assert.equal(body.enamelPrimary,true);
assert.equal(body.x,0);
assert.equal(body.fill,main);
assert.equal(highlight.fill,accent);
assert.equal(highlight.enamelGroup,body.enamelGroup);
assert.ok(body.vertices.some(([x])=>x===0));
assert.ok(highlight.vertices.length>6);

function backingPixel(part,x,y) {
  const i=(y-part.y)*part.w+x-part.x;
  assert.equal(part.mask[i],255);
  return [...part.enamelBacking.subarray(i*3,i*3+3)].map(channel=>channel.toString(16).padStart(2,'0')).join('');
}
assert.equal(backingPixel(body,42,130),plateLeft);
assert.equal(backingPixel(body,77,105),plateRight);
const mirrored=recoverEnamelGraphics(cv,page({mirrored:true}),[]);
assert.equal(mirrored.length,2);
assert.ok(mirrored[0].vertices.some(([x])=>x===width));
assert.equal(backingPixel(mirrored[0],width-78,105),plateRight);
assert.deepEqual(recoverEnamelGraphics(cv,page({highlight:false}),[]),[],
  'an isolated solid edge polygon remains available to general path recovery');
assert.deepEqual(recoverEnamelGraphics(cv,page({backing:false}),[]),[],
  'incompatible backing evidence leaves the original image details intact');
console.log('Editable enamel contours preserve the clipped edge, separate fill details, and both underlying colors.');

globalThis.OffscreenCanvas=class {constructor(w,h){return createCanvas(w,h)}};
globalThis.ImageData=ImageData;
const scene=createCanvas(760,475),ctx=scene.getContext('2d');
const palette=['#f4f4f0','#e8edeb','#eef0eb','#efe6e8'];
ctx.fillStyle=palette[0];ctx.fillRect(0,0,scene.width,scene.height);
function panel(x,y,w,h,r,color) {
  ctx.fillStyle=color;
  ctx.beginPath();ctx.roundRect(x,y,w,h,r);ctx.fill();
}
panel(0,58,618,379,24,palette[1]);
panel(79,92,488,294,21,palette[2]);
panel(483,131,252,302,22,palette[3]);
const clean=ctx.getImageData(0,0,scene.width,scene.height);
for(const [points,color] of [[outline,main],[insert,accent]]) {
  ctx.fillStyle='#'+color;
  ctx.beginPath();
  for(const [x,y] of points)ctx.lineTo(x,y+54);
  ctx.closePath();ctx.fill();
}
panel(277,270,101,29,11,'#d0d5cf');
ctx.fillStyle='#859b9e';
ctx.beginPath();ctx.ellipse(411,284,8,8,0,0,Math.PI*2);ctx.fill();
ctx.fillStyle='#9b9d8c';ctx.fillRect(444,283,56,3);
const layers=reconstructLayers(cv,ctx.getImageData(0,0,scene.width,scene.height),scene);
const moved=layers.objects.filter(s=>s.enamelGroup||s.name==='Recovered status dot');
assert.ok(moved.some(s=>s.enamelPrimary),'an emblem is recognized');
assert.ok(moved.some(s=>s.name==='Recovered status dot'),'the marker is recognized');
const comparison=createCanvas(scene.width,scene.height),compare=comparison.getContext('2d');
compare.drawImage(layers.background,0,0);
for(const layer of layers.objects) {
  if(moved.includes(layer)) continue;
  if(layer.kind==='shape')paintShape(compare,layer);
  else if(layer.layer)compare.drawImage(layer.layer,layer.x,layer.y);
}
const actual=compare.getImageData(0,0,scene.width,scene.height);
for(const [left,top,right,bottom] of [[0,123,114,234],[400,273,423,295]]) {
  let ghosts=0;
  for(let y=top;y<bottom;y++)for(let x=left;x<right;x++) {
    const i=(y*scene.width+x)*4;
    if([0,1,2].some(c=>Math.abs(actual.data[i+c]-clean.data[i+c])>12))ghosts++;
  }
  assert.ok(ghosts<=3,`old graphic perimeter at ${left},${top} has ${ghosts} residual pixels`);
}
