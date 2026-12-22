import assert from 'node:assert/strict';
import { createCanvas } from '@napi-rs/canvas';
import { selectOcrCrops } from '../src/ocr-crop-selection.js';

const canvas=createCanvas(800,430),ctx=canvas.getContext('2d');
ctx.fillStyle='#fbfcff';
ctx.fillRect(0,0,canvas.width,canvas.height);

function panel(x,y,w,h,fill,name='Recovered panel') {
  ctx.beginPath();ctx.roundRect(x,y,w,h,7);
  ctx.fillStyle='#'+fill;ctx.fill();
  return {x,y,w,h,fill,kind:'shape',name,radius:7};
}
function letters(text,x,y,color) {
  ctx.fillStyle=color;ctx.font='bold 22px Arial';
  ctx.fillText(text,x,y);
}

const parent=panel(36,46,535,122,'f6f1e2');
const amber=panel(57,78,207,50,'dd8d32');
const night=panel(289,78,240,50,'243752');
const green=panel(55,222,215,54,'265d48');
const yellow=panel(304,222,220,54,'f4d360');
const rail=panel(60,328,185,44,'d6e7e1','Chart track');
const photo=panel(310,315,215,54,'ddd5e8');
photo.kind='picture';
letters('5.4 Years',73,109,'#191812');
letters('BLUE SAFETY',311,109,'#60c9f8');
letters('Total spend',72,255,'#ffffff');
letters('Target 91%',325,255,'#222637');
letters('Bar fill',74,358,'#173729');
letters('In picture',325,346,'#252136');
const objects=[parent,amber,night,green,yellow,rail,photo];
const pixels=ctx.getImageData(0,0,canvas.width,canvas.height);
const ocr=[{x:72,y:88,w:393,h:24,confidence:99,text:'5.4 Years BLUE SAFETY'}];
const candidates=selectOcrCrops(pixels,objects,ocr);
assert.equal(candidates.length,4,'skip chart decoration and pictures, and split two regions sharing a baseline');
for(const [card,isLight,tone] of [[amber,false,150],[night,true,51],[green,true,74],[yellow,false,207]]) {
  const actual=candidates.find(c=>c.x>card.x&&c.x+c.w<card.x+card.w&&c.y>card.y&&c.y+c.h<card.y+card.h);
  assert.ok(actual,card.fill);
  assert.equal(actual.inkIsLight,isLight);
  assert.ok(Math.abs(actual.tone-tone)<9);
  assert.ok(actual.priority>0);
}
const known=candidates.find(c=>c.x>green.x&&c.x+c.w<green.x+green.w&&c.y>green.y);
const withKnown=selectOcrCrops(pixels,objects,[...ocr,{...known,confidence:91,text:'Total spend'}]);
assert.equal(withKnown.length,3,'skip a credible previously owned line');

console.log('Local OCR crop ownership, solid-panel checks and per-line polarity passed.');
