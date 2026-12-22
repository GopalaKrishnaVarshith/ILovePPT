import assert from 'node:assert/strict';
import test from 'node:test';
import openCv from '@techstark/opencv-js';
import { estimateOcclusionBackdrop, orderOccludedShapes, recoverOccludedShapes } from '../src/occluded-shapes.js';

const {cv}=await new Promise((resolve,reject)=>openCv.then(cv=>resolve({cv}),reject));

const white=0xeceef4, blue=0x31638e, mint=0x82cbb0, yellow=0xe4b865;
const colors={ slate:0x34394f, cream:0xf1eadf };

function slide(width=480,height=320,background=()=>white) {
  const data=new Uint8ClampedArray(width*height*4);
  function pixel(x,y,color) {
    data.set([color>>16,(color>>8)&255,color&255,255],(y*width+x)*4);
  }
  function paint(poly,color) {
    for (let y=0;y<height;y++)for (let x=0;x<width;x++) {
      let inside=false;
      for(let i=0;i<poly.length;i++) {
        const [a,b]=poly[i], [c,d]=poly.at(i-1);
        if((b>y)!==(d>y)&&x<(c-a)*(y-b)/(d-b)+a)inside=!inside;
      }
      if(inside)pixel(x,y,color);
    }
  }
  for(let y=0;y<height;y++)for (let x=0;x<width;x++)pixel(x,y,background(x,y));
  return {width,height,data,paint,pixel};
}

test('completes a partly covered tilted polygon under its taller foreground rectangle',()=>{
  const image=slide();
  image.paint([[54,130],[252,82],[273,210],[75,258]],blue);
  image.paint([[182,117],[421,117],[421,279],[182,279]],mint);
  const result=recoverOccludedShapes(cv,image,[],{palette:[white,blue,mint]});
  const ordered=orderOccludedShapes(result);
  assert.equal(ordered.length,2);
  const [base,front]=ordered;
  assert.equal(base.fill,'31638e');
  assert.equal(front.fill,'82cbb0');
  assert.equal(base.occludedBy.length,1);
  assert.ok(base.vertices.some(([x,y])=>Math.hypot(x-273,y-210)<6),'infer the hidden corner from visible segments');
  assert.ok(base.vertices.some(([x,y])=>Math.hypot(x-54,y-130)<4),'keep the observed corner');
});

test('does not bridge a deliberate cutout between flat colored objects',()=>{
  const image=slide();
  image.paint([[44,84],[277,84],[277,133],[128,133],[128,225],[44,225]],blue);
  image.paint([[192,112],[340,112],[340,221],[192,221]],yellow);
  const result=recoverOccludedShapes(cv,image,[],{palette:[white,blue,yellow]});
  assert.equal(result.length,0);
});

test('estimates the color ramp beneath artwork that touches the slide edge',()=>{
  const image=slide(480,320,(x)=>{
    const t=x/479;
    return (Math.round(248-17*t)<<16)|(Math.round(242-16*t)<<8)|Math.round(225+6*t);
  });
  image.paint([[0,0],[130,0],[112,87],[0,94]],colors.slate);
  image.paint([[395,104],[480,104],[480,243],[374,210]],colors.cream);
  const color=estimateOcclusionBackdrop(image);
  assert.ok(color);
  assert.equal(color(0,26),0xf8f2e1);
  assert.equal(color(479,170),0xe7e2e7);
  assert.equal(estimateOcclusionBackdrop(slide()),null);
});
