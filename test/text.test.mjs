import assert from 'node:assert/strict';
import { normalizeLines, matchText, cleanText, textLayout } from '../src/text-recovery.js';

const input = [{ paragraphs: [{ lines: [
  { text: ' Ready for review \n', confidence: 91, bbox: { x0: 10, y0: 10, x1: 92, y1: 24 } },
  { text: ' Uncertain ', confidence: 12, bbox: { x0: 10, y0: 28, x1: 82, y1: 40 } },
  { text: '?', confidence: 100, bbox: { x0: 5, y0: 5, x1: 7, y1: 14 } }
] }] }];
const lines = normalizeLines(input, 100, 50);
assert.equal(lines.length, 2, 'retain uncertain words for advisory review and ignore lone graphic marks');
assert.equal(lines[0].text, 'Ready for review');
assert.deepEqual(matchText(lines,{x:8,y:8,w:90,h:36}).map(line=>line.text),['Ready for review']);
assert.equal(matchText(lines,{x:90,y:10,w:7,h:18}).length,0,'a sliver of a text box does not own the line');
const pixels={width:100,height:50,data:new Uint8ClampedArray(100*50*4).fill(255)};
const ink=4*(12*100+25), other=4*(10*100+95);
pixels.data.fill(0,ink,ink+3);
pixels.data.fill(0,other,other+3);
const restored=cleanText(pixels,lines,[]);
assert.equal(restored.length,1,'skip low confidence text in the background');
assert.deepEqual([...pixels.data.slice(ink,ink+3)],[255,255,255]);
assert.deepEqual([...pixels.data.slice(other,other+3)],[0,0,0]);
assert.equal(restored[0].color,'000000');
assert.equal(textLayout({...lines[0],text:'longer correction'},size=>size*12).fontPx,7);
console.log('OCR geometry, ownership, background repair, and fit checks passed.');
