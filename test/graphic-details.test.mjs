import assert from 'node:assert/strict';
import test from 'node:test';
import { createCanvas } from '@napi-rs/canvas';
import cvModule from '@techstark/opencv-js';
import { photoDuplicatesGraphicDetail, recoverGraphicDetails } from '../src/graphic-details.js';

const {cv}=await new Promise((resolve,reject)=>cvModule.then(cv=>resolve({cv}),reject));
const w=520,h=352;
const surface='f4eeeb', plate='e5dadd', band='eee2ef', deep='302b53', accent='a46083', mark='694078';
const geometry=(x,y,w,h,fill,bg,type='rect',radius)=>({x,y,w,h,kind:'shape',type,fill,bg,radius});
const bounds=(name,x,y,w,h)=>({name,x,y,w,h,kind:'picture',mask:new Uint8Array(w*h).fill(255)});
const fixture=()=>{
  const canvas=createCanvas(w,h),ctx=canvas.getContext('2d');
  ctx.fillStyle='#'+surface;
  ctx.fillRect(0,0,w,h);
  function paint(x,y,rw,rh,color,r=0) {
    ctx.fillStyle='#'+color;
    ctx.beginPath();ctx.roundRect(x,y,rw,rh,r);ctx.fill();
  }
  function polygon(color,points) {
    ctx.fillStyle='#'+color;
    ctx.beginPath();points.forEach(p=>ctx.lineTo(...p));ctx.closePath();ctx.fill();
  }
  return {ctx,paint,polygon,pixels:()=>ctx.getImageData(0,0,w,h)};
};

test('recovers an aligned pale panel beneath a corresponding dark panel',()=>{
  const {paint,pixels}=fixture();
  paint(22,33,464,74,band,16);
  paint(244,33,242,74,deep,16);
  const back={...geometry(22,33,231,74,band,surface),vertices:[[22,49],[27,39],[37,33],[249,33],[244,49],[244,91],[251,107],[38,107],[27,102],[22,91]]};
  const front=geometry(244,33,242,74,deep,surface,'roundRect',16);
  const result=recoverGraphicDetails(cv,pixels(),[front,back]);
  assert.equal(result[0],front);
  assert.equal(result[1].name,'Recovered aligned overlap');
  assert.equal(result[1].w,464);
  assert.equal(result[1].occludedBy[0],front);
  assert.equal(Object.hasOwn(result[1],'vertices'),false);
  const shifted=geometry(244,39,242,74,deep,surface,'roundRect',16);
  assert.equal(recoverGraphicDetails(cv,pixels(),[back,shifted])[0],back,'do not extend a panel through a merely nearby overlay');
});

test('promotes a disk with internal check artwork and a geometric mark while excluding OCR glyphs',()=>{
  const {ctx,paint,polygon,pixels}=fixture();
  paint(26,48,464,245,plate,20);
  const parent=geometry(26,48,464,245,plate,surface,'roundRect',20);
  ctx.fillStyle='#'+accent;
  ctx.beginPath();ctx.ellipse(386,109,18,18,0,0,Math.PI*2);ctx.fill();
  polygon('fff8ee',[[376,108],[381,113],[395,100],[397,103],[381,118],[374,111]]);
  polygon(mark,[[107,210],[144,161],[181,210],[170,210],[144,174],[119,210]]);
  polygon(mark,[[212,210],[245,164],[278,210],[271,210],[245,177],[218,210]]);
  const ocr=[{x:211,y:154,w:168,h:66,confidence:90,inkBoxes:[{x:211,y:162,w:30,h:49},{x:241,y:163,w:36,h:48},{x:285,y:161,w:30,h:49}]}];
  const data=pixels();
  const found=recoverGraphicDetails(cv,data,[parent],ocr).filter(s=>s.graphicDetail);
  const disk=found.find(s=>s.type==='ellipse');
  const logo=found.find(s=>s.name==='Recovered geometric mark');
  assert.ok(disk&&Math.abs(disk.x-368)<2&&disk.fill===accent);
  assert.ok(logo&&Math.abs(logo.x-107)<3&&logo.fill===mark);
  assert.equal(found.some(s=>s.x>=210&&s.x<300),false,'recognized letters do not become shapes');
  assert.equal(photoDuplicatesGraphicDetail(data,bounds('Circular graphic 1',367,90,38,38),found),true);
  assert.equal(photoDuplicatesGraphicDetail(data,bounds('Clipped picture',98,156,130,84),found),false);
});

test('removes a false photo matching a native brand backplate only when the interior remains mostly its fill',()=>{
  const {paint,polygon,pixels}=fixture();
  paint(51,88,234,77,plate,28);
  const parent=geometry(51,88,234,77,plate,surface,'roundRect',28);
  polygon(mark,[[68,150],[107,103],[144,150],[134,150],[107,116],[81,150]]);
  paint(172,111,17,27,mark,3);
  paint(194,111,17,27,mark,3);
  const image=bounds('Clipped picture',50,87,236,79);
  const before=pixels();
  const shapes=recoverGraphicDetails(cv,before,[parent]);
  assert.ok(shapes.length>1);
  assert.equal(photoDuplicatesGraphicDetail(before,image,shapes),true);
  paint(155,93,125,65,'3370ae',15);
  assert.equal(photoDuplicatesGraphicDetail(pixels(),image,shapes),false,'a richer photograph remains independently movable');
});

test('recovers aligned small status dots outside text while leaving isolated punctuation alone',()=>{
  const {ctx,paint,pixels}=fixture();
  paint(26,48,464,270,plate,20);
  const parent=geometry(26,48,464,270,plate,surface,'roundRect',20);
  for(const [x,y] of [[419.5,109.5],[419.5,199.5],[370.5,250.5],[100.5,90.5],[100.5,170.5]]) {
    ctx.fillStyle='#'+accent;
    ctx.beginPath();ctx.ellipse(x,y,7.5,7.5,0,0,Math.PI*2);ctx.fill();
  }
  const text=[{x:82,y:76,w:92,h:26,confidence:87},{x:82,y:155,w:92,h:29,confidence:87}];
  const found=recoverGraphicDetails(cv,pixels(),[parent],text).filter(s=>s.name==='Recovered status dot');
  assert.equal(found.length,2);
  assert.ok(found.every(s=>Math.abs(s.x-412)<=1&&s.bg===plate));
});

test('recovers a partly obscured, low-contrast outlined plate and its edge-crossing emblem',()=>{
  const {ctx,paint,polygon,pixels}=fixture();
  const stroke='b7a5b0', pearl='e8dfd0', pale='e9dde6';
  paint(26,32,470,293,plate,20);
  paint(79,97,274,159,pale,16);
  ctx.beginPath();ctx.roundRect(79.5,97.5,273,158,16);ctx.lineWidth=2;ctx.strokeStyle='#'+stroke;ctx.stroke();
  paint(344,67,124,148,pearl,16);
  polygon(mark,[[65,184],[93,154],[119,183],[130,173],[151,195],[137,209],[108,189],[93,174],[73,194]]);
  const parent=geometry(26,32,470,293,plate,surface,'roundRect',20);
  const overlay=geometry(344,67,124,148,pearl,plate,'roundRect',16);
  const top={...geometry(94,97,247,2,stroke,plate),name:'Divider'};
  const bottom={...geometry(94,255,245,1,stroke,plate),name:'Divider'};
  const found=recoverGraphicDetails(cv,pixels(),[parent,overlay,top,bottom]);
  const ruled=found.find(s=>s.name==='Recovered muted plate');
  const emblem=found.find(s=>s.name==='Recovered geometric mark');
  assert.ok(ruled&&Math.abs(ruled.x-79)<=2&&Math.abs(ruled.w-274)<=4&&ruled.fill===pale);
  assert.ok(emblem&&Math.abs(emblem.x-65)<=2&&emblem.fill===mark);
  assert.ok(!found.includes(top)&&!found.includes(bottom),'replace the separately detected stroke pieces with the full panel');
  const noBottom=recoverGraphicDetails(cv,pixels(),[parent,overlay,top]);
  assert.equal(noBottom.some(s=>s.name==='Recovered muted plate'),false,'do not guess a hidden plate from a single rule');
});


test('recovers one low-chroma status marker only in a verified chip-and-rule row',()=>{
  const {ctx,paint,pixels}=fixture();
  paint(60,70,420,220,plate,20);
  const parent=geometry(60,70,420,220,plate,surface,'roundRect',20);
  paint(164,166,93,30,'d0d5cf',12);
  ctx.fillStyle='#859b9e';
  ctx.beginPath();ctx.ellipse(317,181,8,8,0,0,Math.PI*2);ctx.fill();
  paint(357,180,56,3,'9b9d8c');
  const chip=geometry(164,166,93,30,'d0d5cf',plate,'roundRect',12);
  const rule=geometry(357,180,56,3,'9b9d8c',plate);
  const native=recoverGraphicDetails(cv,pixels(),[parent,chip,rule]);
  const dot=native.find(s=>s.name==='Recovered status dot');
  assert.equal(dot?.fill,'859b9e');
  assert.ok(Math.abs(dot.x-309)<=1&&Math.abs(dot.y-173)<=1&&Math.abs(dot.w-16)<=1&&Math.abs(dot.h-16)<=1);
  assert.equal(recoverGraphicDetails(cv,pixels(),[parent]).some(s=>s.name==='Recovered status dot'),false);
  assert.equal(recoverGraphicDetails(cv,pixels(),[parent,chip,rule],[{x:304,y:165,w:52,h:30,confidence:92}]).some(s=>s.name==='Recovered status dot'),false);
});

test('recovers exact barely contrasting nested panels with an observed occluding card',()=>{
  const {paint,polygon,pixels}=fixture();
  const paper=surface,field='e7e7e5',inset='edeae5',front='f1dce9';
  paint(0,64,379,251,field,22);
  paint(48,89,239,174,inset,17);
  paint(268,125,234,195,front,19);
  polygon(mark,[[29,152],[57,153],[66,180],[61,207],[36,212],[30,195]]);
  const top=geometry(268,125,234,195,front,paper,'roundRect',19);
  const actual=recoverGraphicDetails(cv,pixels(),[top]);
  const lower=actual.find(s=>s.name==='Recovered pale panel'&&s.fill===field);
  const mid=actual.find(s=>s.name==='Recovered pale panel'&&s.fill===inset);
  assert.ok(lower&&mid);
  assert.deepEqual([lower.x,lower.y,lower.w,lower.h],[0,64,379,251]);
  assert.deepEqual([mid.x,mid.y,mid.w,mid.h],[48,89,239,174]);
  assert.equal(lower.bg,paper);
  assert.equal(mid.bg,field);
  assert.equal(lower.occludedBy[1],mid);
  assert.equal(lower.verifiedFlatBacking&&mid.verifiedFlatBacking,true);
  const noEvidence=recoverGraphicDetails(cv,pixels(),[geometry(270,12,234,27,front,paper,'roundRect',12)]);
  assert.equal(noEvidence.some(s=>s.name==='Recovered pale panel'),false);
});
