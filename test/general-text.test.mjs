
import assert from 'node:assert/strict';
import { cleanText, normalizeLines } from '../src/text-recovery.js';
import { lightTextImage } from '../src/ocr.js';

const image=(width,height,fill)=>{
  const data=new Uint8ClampedArray(width*height*4);
  for(let i=0;i<data.length;i+=4)data.set([...fill,255],i);
  return {width,height,data};
};
const paint=(pixels,x,y,w,h,rgb)=>{
  for(let py=y;py<y+h;py++) for(let px=x;px<x+w;px++)
    pixels.data.set(rgb,(py*pixels.width+px)*4);
};
const read=(pixels,x,y)=>Array.from(pixels.data.slice((y*pixels.width+x)*4,(y*pixels.width+x)*4+3));

const render=image(180,140,[39,73,133]);
paint(render,0,73,180,67,[251,247,232]);
paint(render,30,39,2,15,[251,250,255]);
paint(render,42,39,2,15,[251,250,255]);
paint(render,29,46,16,1,[251,250,255]);
paint(render,30,95,2,10,[40,31,51]);
paint(render,42,95,2,10,[40,31,51]);
paint(render,30,99,14,1,[40,31,51]);
paint(render,0,103,180,1,[90,77,67]);

const dark=[39,73,133], paper=[251,247,232], rule=[90,77,67];
const text=(x,y,w,h,text='H')=>({x,y,w,h,text,confidence:96,fontPx:h*1.22});
const recovered=cleanText(render,[text(29,39,16,15),text(30,95,14,10)],[]);
assert.deepEqual(recovered.map(line=>line.color),['FBFAFF','281F33'],'sample the actual ink on different backgrounds');
assert.deepEqual(read(render,31,43),dark,'thin white source text has a clean backing');
assert.deepEqual(read(render,31,97),paper,'dark source text has a clean backing');
assert.deepEqual(read(render,31,103),rule,'protect a long grid rule that intersects the glyph');

const separated=image(180,66,[255,255,255]);
paint(separated,21,20,4,18,[34,32,61]);
paint(separated,60,20,8,8,[34,32,61]);
paint(separated,100,20,5,18,[34,32,61]);
const ocrSource=[{paragraphs:[{lines:[{text:'I I',confidence:98,bbox:{x0:21,x1:105,y0:20,y1:38},
  words:[{symbols:[{bbox:{x0:21,x1:25,y0:20,y1:38}}]},{symbols:[{bbox:{x0:100,x1:105,y0:20,y1:38}}]}]
}]}]}];
const recognized=normalizeLines(ocrSource,separated.width,separated.height);
assert.equal(cleanText(separated,recognized,[]).length,1);
assert.deepEqual(read(separated,63,24),[34,32,61],'geometry in a space between OCR words is retained');
assert.deepEqual(read(separated,22,24),[255,255,255]);

const picture=image(180,66,[255,255,255]);
paint(picture,0,30,180,36,[0,53,115]);
paint(picture,21,24,4,14,[150,0,70]);
const snapshot=picture.data.slice();
assert.equal(cleanText(picture,[text(21,24,8,14)],[]).length,0,'decline to erase text that crosses a hard background transition');
assert.deepEqual(picture.data,snapshot);

const inset=image(280,140,[252,251,254]);
paint(inset,35,23,208,60,dark);
for(let x=52;x<220;x+=12) {
  paint(inset,x,37,2,13,[244,248,255]);
  paint(inset,x+5,37,2,13,[244,248,255]);
  paint(inset,x,44,7,1,[244,248,255]);
}
paint(inset,42,95,150,3,[60,60,60]);
const alternate=lightTextImage(inset,[]);
assert.ok(alternate,'find light ink embedded in a dark panel');
assert.equal(read(alternate,60,44)[0],255,'the empty backdrop remains white');
assert.ok(read(alternate,65,40)[0]<50,'light lettering becomes dark glyphs for the OCR pass');
assert.equal(read(alternate,75,95)[0],255,'normal-polarity graphics are excluded from the retry');
assert.equal(Boolean(lightTextImage(inset,[text(49,35,181,17,'Established text')])),false,'avoid a second pass when all material reverse ink is already covered');
console.log('Mixed-polarity OCR, symbol ownership, shared rules and unsafe backgrounds passed.');
