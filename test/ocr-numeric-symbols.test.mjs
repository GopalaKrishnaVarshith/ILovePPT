import assert from 'node:assert/strict';
import { recoverNumericSymbols, recoverRangeDashes } from '../src/ocr-numeric-symbols.js';

const photo=(w,h,background)=>({width:w,height:h,data:new Uint8ClampedArray(w*h*4).fill(background)});
const rect=(x,y,w,h)=>({x,y,w,h});
function paint(image,box,tone) {
  for(let y=box.y;y<box.y+box.h;y++)for(let x=box.x;x<box.x+box.w;x++){
    image.data.set([tone,tone,tone,255],(y*image.width+x)*4);
  }
}
const plus=rect(44,17,9,12);
const separators=[rect(4,16,9,13),rect(18,16,9,13),rect(34,27,3,2),rect(60,16,9,13),rect(74,16,9,13),rect(87,16,11,13)];
const values={text:'3.4 £ 0.8 V',confidence:82,inkBoxes:[separators[0],separators[2],separators[1],plus,
  separators[3],separators[2],separators[4],separators[5]]};
for(const [background,ink] of [[230,30],[25,242]]) {
  const pixels=photo(105,55,background);
  paint(pixels,rect(48,17,1,9),ink);
  paint(pixels,rect(44,22,9,1),ink);
  paint(pixels,rect(44,28,9,1),ink);
  const result=recoverNumericSymbols(pixels,values);
  assert.equal(result.text,'3.4 ± 0.8 V');
  assert.equal(result.confidence,82);
  assert.deepEqual(result.inkBoxes,values.inkBoxes);
  paint(pixels,rect(44,28,9,1),background);
  assert.equal(recoverNumericSymbols(pixels,values),values,'an ordinary cross lacks the independent bottom rule');
}

const pixels=photo(200,60,245);
const minus=rect(6,22,9,2),firstV=rect(153,16,7,14),lastV=rect(153,16,13,14);
const text='-8.35 / 21.5 Vv';
const boxes=[minus,rect(20,16,9,14),rect(33,27,3,3),rect(42,16,9,14),rect(55,16,9,14),rect(77,15,9,15),
  rect(102,16,9,14),rect(115,16,9,14),rect(129,27,3,3),rect(139,16,9,14),firstV,lastV];
paint(pixels,minus,30);
for(let y=0;y<14;y++) {
  const inset=Math.floor(y*5/13);
  paint(pixels,rect(153+inset,16+y,2,1),35);
  paint(pixels,rect(164-inset,16+y,2,1),35);
}
const accepted=recoverNumericSymbols(pixels,{text,inkBoxes:boxes});
assert.equal(accepted.text,'−8.35 / 21.5 V');
assert.equal(accepted.inkBoxes.length,boxes.length-1);
assert.deepEqual(accepted.inkBoxes.at(-1),lastV);
assert.equal(recoverNumericSymbols(pixels,{text,inkBoxes:boxes.slice(0,-1)}).text,text,'missing per-character evidence blocks repair');
assert.equal(recoverNumericSymbols(pixels,{text:'-8.35 / 21.5 Vv',inkBoxes:[{...minus,w:4},...boxes.slice(1,-1),rect(169,16,7,14)]}).text,text,
  'a short hyphen and nonoverlapping letters are not normalized blindly');

const signedSum={text:'-8.35 + 21.5 V',inkBoxes:boxes.slice(0,-1)};
assert.equal(recoverNumericSymbols(pixels,signedSum).text,'−8.35 + 21.5 V');
const narrowSum={...signedSum,inkBoxes:[{...minus,w:4},...signedSum.inkBoxes.slice(1)]};
assert.equal(recoverNumericSymbols(pixels,narrowSum),narrowSum,'preserve a true hyphen even before addition');

const micro=photo(105,55,240),microBox=rect(49,18,10,15),voltBox=rect(62,15,13,14);
const measurement={text:'7.8 pv',inkBoxes:[rect(5,15,9,14),rect(17,26,2,3),rect(23,15,9,14),microBox,voltBox]};
paint(micro,rect(50,18,2,15),35);
paint(micro,rect(56,18,2,11),35);
paint(micro,rect(52,27,4,2),35);
for(let y=0;y<14;y++) {
  const inset=Math.floor(y*5/13);
  paint(micro,rect(62+inset,15+y,2,1),35);
  paint(micro,rect(73-inset,15+y,2,1),35);
}
assert.equal(recoverNumericSymbols(micro,measurement).text,'7.8 µV');
const pico={...measurement,text:'7.8 pV'};
paint(micro,rect(52,18,4,2),35);
assert.equal(recoverNumericSymbols(micro,pico),pico,'a closed p stays a pico unit');
paint(micro,rect(52,18,4,2),240);
paint(micro,rect(50,29,2,4),240);
const lower={...measurement,text:'7.8 uv'};
assert.equal(recoverNumericSymbols(micro,lower),lower,'a lower-case u lacks a descender');

const millivolts={...measurement,text:'7.8 mv',inkBoxes:[...measurement.inkBoxes.slice(0,3),rect(49,18,12,11),voltBox]};
assert.equal(recoverNumericSymbols(micro,millivolts).text,'7.8 mV');
const lowercaseV={...millivolts,inkBoxes:[...millivolts.inkBoxes.slice(0,-1),rect(62,18,13,11)]};
assert.equal(recoverNumericSymbols(micro,lowercaseV),lowercaseV,'a V-shaped glyph at lowercase height keeps its original case');
const identifier={...millivolts,text:'tag mv 7.8'};
assert.equal(recoverNumericSymbols(micro,identifier),identifier,'a voltage suffix rule never rewrites identifiers');

const capacitance=photo(110,55,240),faradBox=rect(63,15,11,14);
const farads={...measurement,text:'7.8 pF',inkBoxes:[...measurement.inkBoxes.slice(0,-1),faradBox]};
paint(capacitance,rect(50,18,2,15),35);
paint(capacitance,rect(57,18,2,11),35);
paint(capacitance,rect(52,27,5,2),35);
paint(capacitance,rect(64,15,2,14),35);
paint(capacitance,rect(64,15,10,2),35);
paint(capacitance,rect(64,21,7,2),35);
assert.equal(recoverNumericSymbols(capacitance,farads).text,'7.8 µF','recover the visible descending micro prefix and measured F');
paint(capacitance,rect(52,18,5,2),35);
assert.equal(recoverNumericSymbols(capacitance,farads),farads,'retain a genuine pF unit with the closed top of p');

console.log('Numeric signs, duplicate unit glyphs and microvolt recovery passed.');

const ammeter=photo(135,55,240),ampereBox=rect(63,15,14,14);
const amperes={...measurement,text:'7.8 pA',inkBoxes:[...measurement.inkBoxes.slice(0,-1),ampereBox]};
paint(ammeter,rect(50,18,2,15),80);
paint(ammeter,rect(57,18,2,11),80);
paint(ammeter,rect(52,27,5,2),80);
for(let y=0;y<14;y++) {
  const slant=Math.floor((13-y)*6/13);
  paint(ammeter,rect(63+slant,15+y,2,1),80);
  paint(ammeter,rect(75-slant,15+y,2,1),80);
}
paint(ammeter,rect(66,24,8,2),80);
assert.equal(recoverNumericSymbols(ammeter,amperes).text,'7.8 µA');
paint(ammeter,rect(52,18,5,2),80);
assert.equal(recoverNumericSymbols(ammeter,amperes),amperes,'genuine picoamperes stay pA');

const missedSign={text:'8.35 / 21.5 mV',confidence:91,x:20,y:16,w:170,h:14,
  inkBoxes:[...boxes.slice(1,-2),rect(153,19,12,11),rect(169,16,13,14)]};
const signedPixels=photo(200,60,245);
for(const symbol of missedSign.inkBoxes)paint(signedPixels,symbol,30);
paint(signedPixels,minus,100);
const restoredMinus=recoverNumericSymbols(signedPixels,missedSign);
assert.equal(restoredMinus.text,'−8.35 / 21.5 mV');
assert.deepEqual(restoredMinus.inkBoxes[0],minus);
assert.equal(restoredMinus.x,minus.x);
paint(signedPixels,rect(2,22,12,2),100);
assert.equal(recoverNumericSymbols(signedPixels,missedSign),missedSign,'a long connected decoration lacks a clear boundary');

const rangeLine={text:'Range 3-12 V',confidence:92,x:5,y:11,w:108,h:15,
  inkBoxes:[rect(5,11,10,15),rect(16,15,9,11),rect(26,15,9,11),rect(36,15,9,14),rect(46,15,9,11),
    rect(61,11,8,14),rect(71,17,9,2),rect(82,11,5,14),rect(89,11,8,14),rect(103,11,10,14)]};
for(const [bg,ink] of [[230,30],[25,242]]) {
  const range=photo(141,55,bg),rangeDash=rangeLine.inkBoxes[6];
  paint(range,rangeDash,ink);
  assert.equal(recoverRangeDashes(range,rangeLine).text,'Range 3–12 V');
  paint(range,rangeDash,bg);
  const shortDash={...rangeDash,w:4};
  const shortLine={...rangeLine,inkBoxes:rangeLine.inkBoxes.map((box,i)=>i===6?shortDash:box)};
  paint(range,shortDash,ink);
  assert.equal(recoverRangeDashes(range,shortLine),shortLine,'ambiguous or genuinely short hyphen remains');
}
