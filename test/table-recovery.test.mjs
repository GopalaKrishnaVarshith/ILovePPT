import assert from 'node:assert/strict';
import { findTable, findTables, fitTableCell } from '../src/table-recovery.js';

const width=400,height=250;
const data=new Uint8ClampedArray(width*height*4).fill(255);
const pixels={width,height,data};
const line=(text,x,y,w,extra={})=>({text,x,y,w,h:12,fontPx:15,color:'183253',confidence:96,...extra});
const box={x:20,y:24,w:164,h:56};
const pieces=[
  line('Total',35,31,35),line('amount',75,31,76),line('amount',75,32,75,{confidence:82}),
  line('USD 1,200.00',30,52,121)
];
const fit=fitTableCell(box,pieces);
assert.deepEqual(fit.lines.map(item=>item.text),['Total amount','USD 1,200.00'],
  'same-baseline fragments merge in reading order, duplicate readings do not');
assert.equal(fit.ownedText.length,3,'only the winning source regions are owned');
assert.ok(fit.marginTopPx<10&&fit.lines[0].lineHeightPx<=21);
assert.equal(fit.lines[0].indentPx,5,'paragraph indent follows the original left edge');
assert.ok(fit.lines.every(item=>item.fontPx<=15&&Number.isFinite(item.lineHeightPx)));
const bothPasses=fitTableCell(box,[
  line('Total',35,31,35),line('amount',75,31,76),line('Total amount',35,31,116,{confidence:94})
]);
assert.deepEqual(bothPasses.lines.map(item=>item.text),['Total amount'],
  'a complete second-pass reading replaces partially overlapping tokens');
assert.deepEqual(bothPasses.ownedText.map(item=>item.text),['Total amount']);

const shapes=[];
for(let r=0;r<3;r++) for(let c=0;c<3;c++) {
  if(r===2&&c===2)continue;
  shapes.push({x:15+c*106,y:20+r*52,w:r===2&&c===1?210:104,h:50,fill:r===0?'E0E9F6':'F4F7FC',type:'rect'});
}
const recognized=[
  line('First column',24,32,89),line('Second column',129,32,88),
  line('Total',150,135,35),line('for all departments',194,136,130),
  line('Ignore this low confidence line',29,89,110,{confidence:18})
];
const table=findTable(pixels,shapes,recognized,recognized);
assert.ok(table,'aligned adjacent rectangles form a native grid');
assert.equal(table.rows.length,3);
assert.equal(table.cols.length,3);
assert.equal(table.cells[2][1].span,2);
assert.equal(table.cells[2][2].merged,true);
assert.deepEqual(table.cells[2][1].lines.map(item=>item.text),['Total for all departments']);
assert.ok(table.ownedText.every(item=>item.confidence>=52),'low confidence text is left to the visual layer');
assert.equal(findTable(pixels,shapes,[],[]),null,'do not clear a source grid with no established editable text');
const graphicOnly=findTable(pixels,shapes,[],[],{allowRasterLabels:true});
assert.ok(graphicOnly,'a well-supported grid can become shapes with intentionally preserved raster labels');
assert.equal(graphicOnly.ownedText.length,0);

console.log('Table text ownership, fit, same-baseline grouping and merged cells passed.');

const paired={
  width:480,height:260,
  data:new Uint8ClampedArray(480*260*4).fill(255)
};
const pairedShapes=[],pairedLabels=[];
for(const origin of [16,259]) {
  for(let row=0;row<3;row++)for(let col=0;col<3;col++) {
    const x=origin+col*68,y=28+row*47;
    pairedShapes.push({x,y,w:66,h:45,type:'rect',fill:row===0?'D6E9F2':'F2F7FC'});
    if(col<2)pairedLabels.push(line(row===0?'Heading':'Amount',x+6,y+12,49));
  }
}
assert.equal(findTables(paired,pairedShapes,pairedLabels).length,2,'two separated grids are each native tables');

const [{createCanvas,ImageData},{default:cvModule},{reconstructLayers}] = await Promise.all([
  import('@napi-rs/canvas'), import('@techstark/opencv-js'), import('../src/layered-shapes.js')
]);
globalThis.ImageData=ImageData;
globalThis.OffscreenCanvas=class {constructor(w,h){return createCanvas(w,h)}};
const {cv}=await new Promise((resolve,reject)=>cvModule.then(cv=>resolve({cv}),reject));
const grid=createCanvas(790,440),ctx=grid.getContext('2d');
ctx.fillStyle='#fdfcfb';
ctx.fillRect(0,0,grid.width,grid.height);
ctx.font='18px Arial';
const sourceLabels=[];
for(let r=0;r<3;r++)for(let c=0;c<3;c++) {
  const x=80+c*198,y=70+r*85;
  ctx.fillStyle=r%2?'#e1ecf3':'#d3e1ec';
  ctx.fillRect(x,y,195,82);
  ctx.fillStyle='#24384b';
  if(r===1&&c===1) {
    ctx.fillText('Unresolved',x+25,y+49);
    continue;
  }
  ctx.fillText('Channel '+(c+1),x+25,y+49);
  sourceLabels.push(line('Channel '+(c+1),x+24,y+35,80,{h:16,fontPx:18}));
}
const reconstructed=reconstructLayers(cv,ctx.getImageData(0,0,grid.width,grid.height),grid,sourceLabels);
const native=reconstructed.objects.find(object=>object.kind==='table');
assert.ok(native,'the partially recognized grid is exported as a native table');
const imageFill=reconstructed.objects.find(object=>object.kind==='tableDetail'&&object.row===1&&object.col===1);
assert.ok(imageFill,'unresolved glyph pixels belong to the correct native table cell');
assert.equal(imageFill.tableX,native.x);
assert.equal(imageFill.tableY,native.y);
const tableDetailPixels=imageFill.layer.getContext('2d').getImageData(0,0,imageFill.w,imageFill.h).data;
assert.equal(tableDetailPixels[3],255,'the texture also contains the native cell base color');
assert.ok(tableDetailPixels.filter((byte,index)=>index%4===0&&byte<110).length>=24,'the unresolved source text is preserved');
