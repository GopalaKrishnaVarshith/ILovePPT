import assert from 'node:assert/strict';
import { createCanvas } from '@napi-rs/canvas';
import { detectBarTracks, detectFineLines } from '../src/raster-geometry.js';

const canvas=createCanvas(500,420),ctx=canvas.getContext('2d');
const pixels=()=>ctx.getImageData(0,0,canvas.width,canvas.height);
function surface(color) {
  ctx.fillStyle=color;
  ctx.fillRect(0,0,canvas.width,canvas.height);
}
function pill(x,y,w,h,radius,color) {
  ctx.beginPath();
  ctx.roundRect(x,y,w,h,radius);
  ctx.fillStyle=color;
  ctx.fill();
}
function segment(a,b,weight,color) {
  ctx.beginPath();
  ctx.moveTo(...a);
  ctx.lineTo(...b);
  ctx.strokeStyle=color;
  ctx.lineWidth=weight;
  ctx.stroke();
}

surface('#f8f7ec');
pill(30,68,228,22,11,'#d9e4d9');
pill(30,68,139,22,11,'#327856');
pill(35,132,212,16,4,'#ddd7cc');
pill(158,132,89,16,4,'#aa6629');
pill(326,65,18,189,9,'#d8d5dc');
pill(326,139,18,115,9,'#7435b4');
pill(45,239,236,22,11,'#e6dfce');
pill(113,239,98,22,11,'#a07751');
ctx.fillStyle='#92a4b9';
ctx.fillRect(70,330,100,22);
ctx.fillStyle='#588bbe';
ctx.fillRect(170,330,100,22);

const pairs=detectBarTracks(pixels());
assert.equal(pairs.length,4,'four continuous tracks with no false paired grid cells');
for(const [fill,railBox,barBox] of [
  ['327856',[30,68,228,22],[30,68,139,22]],
  ['aa6629',[35,132,212,16],[158,132,89,16]],
  ['7435b4',[326,65,18,189],[326,139,18,115]],
  ['a07751',[45,239,236,22],[113,239,98,22]],
]) {
  const pair=pairs.find(item=>item.bar.fill===fill);
  assert.ok(pair,fill);
  assert.equal(pair.rail.fill,pair.bar.bg,'the moved fill exposes the continuous track');
  for(const [box,target] of [[pair.rail,railBox],[pair.bar,barBox]]) {
    assert.ok(['x','y','w','h'].every((k,i)=>Math.abs(box[k]-target[i])<=2),JSON.stringify({box,target}));
  }
}

surface('#faf8f2');
segment([42,41.5],[58,41.5],1,'#a2196f');
segment([141.5,64],[141.5,84],1,'#2659bf');
segment([228,84],[252,107],2,'#13834c');
segment([281,98],[304,98],5,'#6f807a');
segment([345,65.5],[365,65.5],1,'#8035a2');
segment([210,196.5],[410,196.5],1,'#0a9282');
segment([241.5,250],[241.5,318],2,'#078b9d');
ctx.fillStyle='#a1226a';
ctx.fillRect(330,245,9,9);
const found=detectFineLines(pixels(),[
  {x:210,y:196,w:200,h:1,fill:'0a9282'},
  {x:240,y:230,w:72,h:110,fill:'d7e8e7',stroke:'078b9d'},
],[{x:340,y:60,w:30,h:14}]);
assert.equal(found.length,4,'retain only isolated colored rules and omit OCR strokes, duplicates and squares');
for(const [color,x,y] of [['a2196f',50,41],['2659bf',141,74],['13834c',240,96],['6f807a',292,98]]) {
  const line=found.find(l=>l.stroke===color&&l.x<=x&&l.x+l.w>x&&l.y<=y&&l.y+l.h>y);
  assert.ok(line,color+' recovered in its original position');
  assert.equal(line.bg,'faf8f2');
  assert.deepEqual(line.commands.map(command=>command[0]),['M','L']);
  assert.ok(line.mask.some(value=>value===255));
}

console.log('Paired chart-track recovery and native horizontal, vertical, and diagonal fine lines passed.');
