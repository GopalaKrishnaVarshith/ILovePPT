import assert from 'node:assert/strict';
import { fitRasterText } from '../src/raster-text-style.js';

const ctx={
  letterSpacing:'20px',
  measureText(text) {
    const size=Number(this.font.match(/[\d.]+(?=px)/)?.[0]);
    assert.equal(this.letterSpacing,'0px','Measure natural advances rather than carrying spacing between lines');
    const width=text.length*size*(this.font.endsWith('monospace')?.8:.56);
    return {width,actualBoundingBoxAscent:size*.72,actualBoundingBoxDescent:size*.18,
      actualBoundingBoxLeft:-size*.03,actualBoundingBoxRight:(text.length*.56-.01)*size,fontBoundingBoxAscent:size*.91};
  }
};

const original={x:30,y:100,w:109,h:29,text:'Check in',fontPx:35,bold:true,color:'122433'};
const style=fitRasterText(original,ctx);
assert.ok(Math.abs(style.fontPx-32.222)<.01,'Measure font size from ink height including descenders');
assert.ok(Math.abs(style.baselinePx-123.2)<.01,'Retain the ink top while calculating the baseline');
assert.ok(style.powerPointTop<93&&style.powerPointTop>92);
assert.ok(style.powerPointLeft>29&&style.powerPointLeft<30);
assert.ok(style.characterSpacingPx<0&&style.characterSpacingPx>-6);
assert.equal(style.text,original.text);
assert.equal(original.fontPx,35);

const authored=fitRasterText({...original,font:'Arial Narrow'},ctx);
assert.equal(authored.font,'Arial Narrow');
assert.equal(authored.powerPointTop,undefined);
const tiny=fitRasterText({...original,h:5,w:4,text:'A',fontPx:6},ctx);
assert.equal(tiny.characterSpacingPx,undefined);

const narrow=fitRasterText({...original,w:36},ctx);
assert.equal(narrow.characterSpacingPx,undefined,'Skip poor measurements rather than tightly squeezing letters');

const width=150,height=144,data=new Uint8Array(width*height*4).fill(255);
for(let y=original.y;y<original.y+original.h;y++)for(let x=original.x;x<original.x+original.w;x++) {
  if(x%6>1)continue;
  data.set([18,36,51],(y*width+x)*4);
}
let offeredCalibri=false;
const measure=ctx.measureText;
ctx.measureText=function(text) {
  if(this.font.endsWith('"Calibri"'))offeredCalibri=true;
  return measure.call(this,text);
};
fitRasterText(original,ctx,{width,height,data});
assert.equal(offeredCalibri,false,'Skip Calibri if generic fallback metrics differ');
console.log('Raster text sizing, baseline and letter spacing passed.');
