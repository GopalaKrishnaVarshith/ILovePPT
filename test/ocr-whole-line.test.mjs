import assert from 'node:assert/strict';
import { acceptWholeReading, planWholeLineCrops } from '../src/ocr-whole-line.js';

const image=(width,height,tone)=>({width,height,data:new Uint8ClampedArray(width*height*4).fill(tone)});
function paint(pixels,x,y,w,h,tone) {
  for(let j=y;j<y+h;j++)for(let i=x;i<x+w;i++)pixels.data.set([tone,tone,tone,255],(j*pixels.width+i)*4);
}
const fragment=(x,y,w,text,confidence)=>({x,y,w,h:16,text,confidence});
const first=fragment(37,39,23,'64',97),uncertain=fragment(64,39,34,'037',41),last=fragment(145,39,81,'1.14 N',96);
const retained=fragment(330,39,87,'ID B-16',96);
const unrelated=fragment(39,75,50,'6.02 V',92),otherColumn=fragment(125,75,87,'21.04 mV',93);
const lines=[first,uncertain,last,retained,unrelated,otherColumn];
const pixels=image(480,120,241);
paint(pixels,114,41,2,11,37);
paint(pixels,110,46,10,2,37);
paint(pixels,110,53,10,2,37);
const [crop,...remaining]=planWholeLineCrops(pixels,lines);
assert.equal(remaining.length,0,'blank column gutters refuse a merge even when row baselines align');
assert.deepEqual(crop.group,[first,uncertain,last]);
assert.equal(crop.tone,241);
assert.ok(crop.x<first.x&&crop.x+crop.w>last.x+last.w);

const xes=[38,51,64,74,87,110,146,159,165,177,213];
const text='64.37 ± 1.14 N';
const inkBoxes=xes.map(x=>({x,y:39,w:8,h:16}));
const replacement={x:37,y:39,w:189,h:16,text,confidence:90,inkBoxes};
assert.equal(acceptWholeReading(crop,replacement),true,'accept all aligned high-quality anchors and one uncertain fused decimal');
assert.equal(acceptWholeReading(crop,{...replacement,text:'65.37 ± 1.14 N'}),false,'reject changes to a trusted digit at its source position');
assert.equal(acceptWholeReading(crop,{...replacement,text:'64.77 ± 1.14 N'}),false,'reject more than one uncertain symbol edit');
assert.equal(acceptWholeReading(crop,{...replacement,text:'64.37 ± 1.17 N'}),false,'do not change a trusted trailing decimal');
assert.equal(acceptWholeReading(crop,{...replacement,text:'64.37 ± 1.14 A'}),false,'do not change a trusted source unit');
assert.equal(acceptWholeReading(crop,{...replacement,text:'64.37 ± 1.14 N'}),true);
assert.equal(acceptWholeReading(crop,{...replacement,confidence:62}),false,'preserve the fragments if a full crop is uncertain');
assert.equal(acceptWholeReading(crop,{...replacement,inkBoxes:inkBoxes.slice(1)}),false,'require per-glyph source alignment');
assert.equal(acceptWholeReading(crop,{...replacement,y:61}),false,'reject a neighbor row');
assert.equal(acceptWholeReading(crop,{...replacement,x:46,w:180}),false,'reject a cropped leading value');

const leader=image(480,120,241);
for(let x=106;x<142;x+=5)paint(leader,x,48,1,2,25);
assert.deepEqual(planWholeLineCrops(leader,lines),[],'dotted leaders do not satisfy the visible operator check');
const noMarks=image(480,120,241);
assert.deepEqual(planWholeLineCrops(noMarks,lines),[]);
const corrupted=fragment(83,104,164,'=13.6 J 28.0 2a',53),large=image(480,160,241);
const [single]=planWholeLineCrops(large,[corrupted]);
assert.ok(single,'a damaged text box with two surviving decimal operands can be recropped');
const complete={...corrupted,text:'−13.6 / 28.0 kPa',confidence:88};
assert.equal(acceptWholeReading(single,complete),true);
assert.equal(acceptWholeReading(single,{...complete,text:'−13.5 / 28.0 kPa'}),false,'preserve both complete decimal operands');
assert.equal(acceptWholeReading(single,{...complete,confidence:80}),false,'a whole-box substitution requires higher confidence');

const unitFirst=fragment(40,59,60,'15.7 +',96),unitSecond=fragment(114,59,32,'2.9',95);
const unit=fragment(158,59,39,'MHz',94),wrongRow=fragment(161,88,36,'GHz',97);
const [unitCrop]=planWholeLineCrops(large,[unitFirst,unitSecond,unit,wrongRow]);
assert.deepEqual(unitCrop.group,[unitFirst,unitSecond,unit],'attach a tight measured unit without touching a nearby row');
const unitText='15.7 + 2.9 MHz';
const unitBoxes=[44,56,66,73,87,116,126,133,160,171,184].map(x=>({x,y:59,w:7,h:16}));
const unitReading={x:40,y:59,w:157,h:16,text:unitText,confidence:92,inkBoxes:unitBoxes};
assert.equal(acceptWholeReading(unitCrop,unitReading),true);
assert.equal(acceptWholeReading(unitCrop,{...unitReading,text:'15.7 + 2.9 mHz'}),false,'preserve case-sensitive technical units');
assert.equal(acceptWholeReading(unitCrop,{...unitReading,text:'15.7 / 2.9 MHz'}),false,'preserve the trusted inline operator');
assert.deepEqual(planWholeLineCrops(large,[unitFirst,unitSecond,{...unit,x:199},wrongRow]),[],
  'a separated unit cannot trigger a merge across the gutter');

const dark=image(480,120,38);
const leftMissing=fragment(78,40,8,'0',88),twoDigits=fragment(108,40,23,'10',96);
const untrustedOperator=fragment(150,41,12,'a',18),rightMissing=fragment(178,40,75,'0.04 m',91);
const neighbor=fragment(328,40,50,'23.05 V',96);
for(const x of [61,78,96,108,123,148,176,191,209,225,247,259])paint(dark,x,40,8,14,230);
const [projected]=planWholeLineCrops(dark,[leftMissing,twoDigits,untrustedOperator,rightMissing,neighbor]);
assert.equal(projected.projected,true);
assert.deepEqual(projected.group,[leftMissing,twoDigits,untrustedOperator,rightMissing]);
assert.ok(projected.invert&&projected.x<61&&projected.x+projected.w<neighbor.x);
const projectedLine={x:61,y:40,w:206,h:16,text:'20.10 ± 0.04 mV',confidence:89,
  inkBoxes:[61,78,96,108,123,148,176,191,209,225,247,259].map(x=>({x,y:40,w:8,h:14}))};
assert.equal(acceptWholeReading(projected,projectedLine),true);
assert.equal(acceptWholeReading(projected,{...projectedLine,text:'20.11 ± 0.04 mV'}),false,
  'projection cannot replace an anchored digit even with intact geometry');

console.log('Whole-line technical crop, gutter and leader protection, and anchored digit checks passed.');
const clock=image(480,120,230);
const hour=fragment(41,38,61,'08:25',97),zone=fragment(118,38,40,'UTC',95),nearby=fragment(208,38,39,'PST',94);
const points=[41,54,68,80,93,118,131,149];
for(const x of points)paint(clock,x,38,8,15,41);
for(const x of [208,221,234])paint(clock,x,38,8,15,41);
const [clockCrop]=planWholeLineCrops(clock,[hour,zone,nearby]);
assert.equal(clockCrop.exactClock,'08:25 UTC');
assert.deepEqual(clockCrop.group,[hour,zone]);
const clockReading={x:41,y:38,w:117,h:16,text:'08:25 UTC',confidence:96,
  inkBoxes:points.map(x=>({x,y:38,w:8,h:15}))};
assert.equal(acceptWholeReading(clockCrop,clockReading),true);
assert.equal(acceptWholeReading(clockCrop,{...clockReading,text:'08:25 PST'}),false);
const serial=image(480,120,230),damaged=fragment(61,36,133,'F1oo Q=08',4),nearer=fragment(281,36,75,'ID 17',96);
const serialPoints=[61,74,87,100,115,129,144,160,176,186];
for(const x of serialPoints)paint(serial,x,36,8,16,41);
const serialBad={...damaged,text:'Oo VV=08'};
const [serialCrop]=planWholeLineCrops(serial,[serialBad,nearer]);
assert.equal(serialCrop.identifier,true);
const serialRead={x:61,y:36,w:133,h:16,text:'Seal VV-08',confidence:93,
  inkBoxes:[61,74,87,100,115,129,144,176,186].map(x=>({x,y:36,w:8,h:16}))};
assert.equal(acceptWholeReading(serialCrop,serialRead),true);
assert.equal(acceptWholeReading(serialCrop,{...serialRead,text:'Seal VV-09'}),false,'preserve the observed serial digits');
assert.equal(acceptWholeReading(serialCrop,{...serialRead,text:'Seal VV-08',confidence:79}),false);
const rangeFirst=fragment(51,40,50,'2.07',96),rangeLast=fragment(105,40,62,'-8.21',85);
const rangeCrop={x:45,y:33,w:155,h:30,projected:true,group:[rangeFirst,rangeLast]};
const rangeReading={x:51,y:40,w:143,h:16,confidence:75,text:'2.07-8.21 V',
  inkBoxes:[51,67,76,88,105,118,130,142,154,183].map(x=>({x,y:40,w:9,h:16}))};
assert.equal(acceptWholeReading(rangeCrop,rangeReading),true,'keep a directly observed range with exact decimal fragments and a separate native unit');
assert.equal(acceptWholeReading(rangeCrop,{...rangeReading,confidence:73}),false);
assert.equal(acceptWholeReading(rangeCrop,{...rangeReading,text:'2,07-8.21 V'}),false,'keep decimal punctuation as read');
assert.equal(acceptWholeReading(rangeCrop,{...rangeReading,text:'2.07-8.22 V'}),false,'keep each endpoint');
assert.equal(acceptWholeReading(rangeCrop,{...rangeReading,text:'2.07-8.21 Q'}),false,'do not add unsupported units at this threshold');
assert.equal(acceptWholeReading({...rangeCrop,group:[rangeFirst,{...rangeLast,y:48}]},rangeReading),false,'do not join adjacent rows');
assert.equal(acceptWholeReading({...rangeCrop,group:[rangeFirst,rangeLast,fragment(169,40,22,'V',92)]},rangeReading),false,
  'specialized fallback only validates exactly two already anchored range fragments');
assert.equal(acceptWholeReading(rangeCrop,{...rangeReading,inkBoxes:rangeReading.inkBoxes.slice(1)}),false,'require source glyph boxes');
