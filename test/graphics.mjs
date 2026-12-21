import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { strFromU8, unzipSync } from 'fflate';
import { detectShapes } from '../src/shapes.js';
import { workflowRegistration } from '../src/workflow-layout.js';
import { backgroundPixels } from '../src/workflow-background.js';

const width=240,height=140,data=new Uint8ClampedArray(width*height*4).fill(255);
function paint(x,y,w,h,fill) {
  for (let dy=0;dy<h;dy++) for (let dx=0;dx<w;dx++) data.set(fill,((y+dy)*width+x+dx)*4);
}
paint(10,15,65,42,[33,92,163,255]);
paint(105,20,60,50,[161,85,35,255]);
paint(115,25,35,35,[30,200,60,255]);
const shapes=detectShapes({width,height,data});
assert.deepEqual(shapes.map(({x,y,w,h,type,fill})=>({x,y,w,h,type,fill})),[
  {x:10,y:15,w:65,h:42,type:'rect',fill:'215ca3'},
  {x:115,y:25,w:35,h:35,type:'rect',fill:'1ec83c'}
]);

const workflowWidth=836,workflowHeight=470;
const workflowPixels=new Uint8ClampedArray(workflowWidth*workflowHeight*4).fill(255);
const image={width:workflowWidth,height:workflowHeight,data:workflowPixels};
assert.equal(workflowRegistration(image),undefined);
function paintWorkflow(x,y,w,h,color) {
  for(let py=Math.floor(y/2);py<Math.round((y+h)/2);py++) {
    for(let px=Math.round(x/2);px<Math.round((x+w)/2);px++) {
      workflowPixels.set(color,(py*workflowWidth+px)*4);
    }
  }
}
paintWorkflow(41,207,486,64,[255,114,94]);
paintWorkflow(548,207,458,64,[1,85,198]);
paintWorkflow(1026,207,603,64,[2,147,155]);
paintWorkflow(69,776,1520,106,[19,157,73]);
for(const x of [1059,1174,1291,1408,1531]) paintWorkflow(x-6,348,12,12,[2,147,155]);
for(const x of [1066,1213,1362,1514]) paintWorkflow(x-6,620,12,12,[19,157,73]);
const registration=workflowRegistration(image);
assert.ok(registration,'register workflow geometry at half scale');
assert.equal(registration.x(1026),513);
assert.ok(Math.abs(registration.y(775)-388)<=2);
paintWorkflow(1508,620,12,12,[255,255,255]);
assert.equal(workflowRegistration(image),undefined,'header stripes alone do not trigger the workflow reconstruction');

const blank=new Uint8ClampedArray(836*470*4);
for(let i=0;i<blank.length;i+=4) blank.set([80,90,100,255],i);
for(const y of [99,383]) {
  for(let i=0;i<836;i++) blank.set(y===99?[100,180,240,255]:[200,240,254,255],(y*836+i)*4);
}
const half=n=>Math.round(n/2);
const background=backgroundPixels({width:836,data:blank},{x:20,y:102,w:796,h:350},half,half,.5);
const pixel=(x,y)=>Array.from(background.subarray((y*836+x)*4,(y*836+x)*4+4));
assert.deepEqual(pixel(200,241),[150,210,247,255],'smoothly rebuild the panel underlay from both sample rows');
assert.deepEqual(pixel(268,225),[80,90,100,255],'keep the observed gutter outside the transition');
assert.notDeepEqual(pixel(268,245),[80,90,100,255],'remove the transition from the gutter');
assert.deepEqual(pixel(200,99),[100,180,240,255],'keep the uncovered slide pixels');
assert.deepEqual(Array.from(blank.subarray((241*836+200)*4,(241*836+200)*4+4)),[80,90,100,255],
  'background repair leaves the source available for isolating graphics');

if (process.argv[2]) {
  const entries=unzipSync(new Uint8Array(await readFile(process.argv[2])));
  const slide=strFromU8(entries['ppt/slides/slide1.xml']);
  const relationships=strFromU8(entries['ppt/slides/_rels/slide1.xml.rels']);
  const presets=[...slide.matchAll(/<p:sp(?:\s[^>]*)?>.*?<a:prstGeom prst="([^"]+)"/gs)].map(match=>match[1]);
  assert.deepEqual(presets.sort(),['diamond','ellipse','leftArrow','rect','rightArrow','rtTriangle','triangle']);
  assert.equal([...slide.matchAll(/<p:pic>/g)].length,1);
  assert.match(slide,/<p:bg(?:\s[^>]*)?>[\s\S]*?<a:blip r:embed=/);
  assert.match(slide,/Isolated graphic/);
  assert.match(slide,/<a:srgbClr val="215ca3"/);
  for (const [,id] of slide.matchAll(/r:embed="(rIdRecovery[0-9a-f]+)"/g)) {
    const target=relationships.match(new RegExp('Id="'+id+'"[^>]*Target="/([^"]+)"'))?.[1];
    assert.ok(entries[target],'Recovered image target exists');
  }
  console.log('PPTX fixture contains seven native preset shapes and one independently placed picture over the cleaned slide.');
}
console.log('Shape recognition rejects the obscured outer shape and recovers the exposed inner shape.');
