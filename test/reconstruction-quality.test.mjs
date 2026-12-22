import assert from 'node:assert/strict';
import { measureDifference, preservesSource, preferEditable } from '../src/reconstruction-quality.js';

const width=100,height=60;
const source=new Uint8ClampedArray(width*height*4).fill(255);
const reference=measureDifference(source,source,width,height);
assert.deepEqual(reference,{error:0,strong:0,local:0});
assert.ok(preservesSource(reference));

const damaged=source.slice();
for(let y=20;y<40;y++)for(let x=40;x<60;x++) {
  const i=(y*width+x)*4;
  damaged.fill(60,i,i+3);
}
const missingPanel=measureDifference(source,damaged,width,height);
assert.equal(missingPanel.strong,1/15);
assert.ok(!preservesSource(missingPanel),'a single unusable region makes a candidate unsafe');
assert.ok(!preferEditable(reference,missingPanel,40),'additional native shapes cannot justify severe damage');
assert.ok(preferEditable(missingPanel,reference,0),'recover a safe candidate when the base failed');
const close={error:1,strong:.005,local:12};
assert.ok(preferEditable(reference,close,9),'retain a useful editability gain within the variation budget');
assert.ok(!preferEditable(reference,close,0),'extra variation without an editability gain is unnecessary');
console.log('Reconstruction fidelity and editability checks passed.');
