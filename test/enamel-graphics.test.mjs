import assert from 'node:assert/strict';
import cvPackage from '@techstark/opencv-js';
import {createCanvas} from '@napi-rs/canvas';
import {recoverEnamelGraphics} from '../src/enamel-graphics.js';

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
