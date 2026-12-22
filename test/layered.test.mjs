import assert from 'node:assert/strict';
import { dominantPalette, fitPanel, shapeOrder } from '../src/layered-shapes.js';
import { findTable } from '../src/table-recovery.js';

const width=280,height=180,data=new Uint8ClampedArray(width*height*4).fill(255);
function paint(x,y,w,h,rgb) {
  for(let j=y;j<y+h;j++) for(let i=x;i<x+w;i++) data.set(rgb,(j*width+i)*4);
}
paint(18,23,212,116,[234,243,250,255]);
paint(70,55,66,40,[19,142,78,255]);
const palette=dominantPalette({width,height,data});
assert.ok(palette.includes(0xeaf3fa),'pale layout fills must not be discarded');
assert.ok(palette.includes(0x138e4e),'foreground color remains its own palette entry');
const pale={x:18,y:23,w:212,h:116};
const green={x:70,y:55,w:66,h:40};
assert.equal(fitPanel([[18,23],[229,23],[229,138],[18,138]],pale).type,'rect');
const corners=[[18,42],[22,31],[31,25],[39,23],[209,23],[221,27],[227,34],[229,44],
  [229,117],[226,128],[220,134],[208,138],[39,138],[29,135],[22,130],[18,118]];
assert.equal(fitPanel(corners,pale).type,'roundRect');
assert.deepEqual(shapeOrder([green,pale]),[pale,green],'place parent surface below its child');

const cells=[];
for(let r=0;r<3;r++) for(let c=0;c<3;c++) cells.push({
  x:12+c*82,y:12+r*42,w:80,h:40,type:'rect',fill:r%2?'D9E5F4':'C4D7F2'
});
const labels=[{x:18,y:21,w:32,h:11,text:'Header',fontPx:13,color:'25334F'},
  {x:103,y:65,w:38,h:11,text:'Value',fontPx:13,color:'25334F'}];
const table=findTable({width,height,data},cells,labels);
assert.ok(table,'aligned fills produce a native grid candidate');
assert.equal(table.rows.length,3);
assert.equal(table.cols.length,3);
assert.equal(table.cells[1][1].lines[0].text,'Value');
