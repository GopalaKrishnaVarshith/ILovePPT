import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { unzipSync, strFromU8 } from 'fflate';

const file=process.argv[2];
const entries=unzipSync(new Uint8Array(await readFile(file)));
const paths=Object.keys(entries).filter(p=>/^ppt\/slides\/slide\d+\.xml$/.test(p)).sort();
assert.ok(paths.length>0);
let graphics=0;
for(const path of paths) {
  const slide=strFromU8(entries[path]);
  const rels=strFromU8(entries[path.replace(/(slide\d+\.xml)$/,'_rels/$1.rels')]);
  const frames=[...slide.matchAll(/<p:(sp|pic)(?:\s[^>]*)?>[\s\S]*?<\/p:\1>/g)];
  const ids=frames.map(frame=>frame[0].match(/<p:cNvPr id="(\d+)"/)?.[1]);
  assert.equal(new Set(ids).size,frames.length,'each object has an independent id');
  assert.doesNotMatch(slide,/<p:txBody\b/);
  const bg=slide.match(/<p:bg(?:\s[^>]*)?>[\s\S]*?<\/p:bg>/)?.[0];
  assert.ok(bg && /r:embed="/.test(bg),'slide image is in the true PowerPoint background');
  assert.ok(frames.length);
  const presentation=strFromU8(entries['ppt/presentation.xml']);
  const slideSize=presentation.match(/<p:sldSz\b[^>]*\bcx="(\d+)"[^>]*\bcy="(\d+)"/);
  assert.ok(slideSize,'presentation contains slide dimensions');
  for(const [record] of [[bg],...frames]) {
    const size=record.match(/<a:ext cx="(\d+)" cy="(\d+)"/);
    if(record!==bg) assert.ok(size && +size[1]>0 && +size[2]>0,'object has positive extents');
    if(record.startsWith('<p:pic')) {
      assert.ok(+size[1]<+slideSize[1]*.98 || +size[2]<+slideSize[2]*.98,'no slide-sized picture in the editable object list');
    }
    const embedded=record.match(/r:embed="([^"]+)"/);
    if(embedded) {
      const target=rels.match(new RegExp('Id="'+embedded[1]+'"[^>]*Target="/([^"]+)"'))?.[1];
      assert.ok(entries[target],'the placed image exists in the export');
    }
  }
  graphics+=frames.length;
  console.log(path+': '+frames.length+' separate objects and a PowerPoint background');
}
if(process.argv[3]) assert.equal(graphics,Number(process.argv[3]));
console.log('Validated '+graphics+' independent graphic objects, placement and image relationships.');
