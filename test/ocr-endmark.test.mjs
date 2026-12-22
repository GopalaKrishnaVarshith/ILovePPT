import assert from 'node:assert/strict';
import { excludeDecorativePrefix, recoverTerminalPeriod } from '../src/ocr-endmark.js';

const line={x:19,y:15,w:58,h:25,text:'Reading',confidence:96,inkBoxes:[
  {x:20,y:15,w:9,h:20},{x:30,y:21,w:7,h:14},{x:38,y:21,w:7,h:14},
  {x:46,y:15,w:8,h:20},{x:56,y:21,w:2,h:14},{x:62,y:21,w:7,h:14},{x:70,y:21,w:7,h:19}
]};

for(const [background,foreground] of [[[50,45,88],[252,233,164]],[[242,235,225],[76,41,53]]]) {
  const width=140,height=65,data=new Uint8ClampedArray(width*height*4);
  const pixels={width,height,data};
  const paint=(x,y,w,h,color)=>{
    for(let v=y;v<y+h;v++)for(let u=x;u<x+w;u++)data.set([...color,255],(v*width+u)*4);
  };
  paint(0,0,width,height,background);
  for(const b of line.inkBoxes)paint(b.x,b.y,b.w,b.h,foreground);
  assert.equal(recoverTerminalPeriod(pixels,line),line,'a clean margin stays unpunctuated');
  paint(80,32,3,3,foreground);
  const found=recoverTerminalPeriod(pixels,line);
  assert.equal(found.text,'Reading.');
  assert.equal(found.inkBoxes.length,line.inkBoxes.length+1);
  assert.ok(found.x+found.w>=83,'the dot is included in the editable box');
  assert.equal(recoverTerminalPeriod(pixels,found),found,'existing punctuation is left untouched');
  paint(86,32,3,3,foreground);
  assert.equal(recoverTerminalPeriod(pixels,line),line,'two components cannot be recovered as one period');
  paint(79,32,11,3,background);
  paint(80,25,3,3,foreground);
  assert.equal(recoverTerminalPeriod(pixels,line),line,'a dot above the baseline belongs to the artwork');
  paint(80,25,3,3,background);
  paint(80,31,15,2,foreground);
  assert.equal(recoverTerminalPeriod(pixels,line),line,'a graphic line is too long to be a period');
}

const accent={kind:'shape',name:'Recovered callout accent',x:3,y:2,w:5,h:37};
const reading={...line,text:'( Reading',x:3,w:74,y:2,h:38,
  inkBoxes:[{x:3,y:2,w:5,h:37},...line.inkBoxes]};
const withoutAccent=excludeDecorativePrefix(reading,[accent]);
assert.equal(withoutAccent.text,'Reading');
assert.equal(withoutAccent.x,line.inkBoxes[0].x);
assert.equal(withoutAccent.h,25);
assert.equal(excludeDecorativePrefix(reading,[]),reading,'without native accent evidence keep the OCR punctuation');
const balanced={...reading,text:'( Reading)' };
assert.equal(excludeDecorativePrefix(balanced,[accent]),balanced,'keep a balanced textual parenthesis');

console.log('Terminal dot detection preserves baseline, color, and distinct graphics.');
