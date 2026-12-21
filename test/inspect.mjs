import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { unzipSync, strFromU8 } from 'fflate';

const read = async path => unzipSync(new Uint8Array(await readFile(path)));
const old = await read(process.argv[2]);
const next = await read(process.argv[3]);
const ns = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const slide1 = strFromU8(next['ppt/slides/slide1.xml']);
const rels = strFromU8(next['ppt/slides/_rels/slide1.xml.rels']);
const imageId = slide1.match(/r:embed="(rIdRecovery[\da-f]+)"/)?.[1];
assert.ok(imageId, 'Recovered slide should reference the cleaned slide image');
const target = rels.match(new RegExp('Id="' + imageId + '"[^>]*Type="' + ns + '/image"[^>]*Target="/([^"]+)"'))?.[1];
assert.ok(next[target], 'Recovered picture target should exist in the output ZIP');
assert.doesNotMatch(slide1, /<p:txBody\b/);
for (const path of Object.keys(old).filter(p => !['ppt/slides/slide1.xml','ppt/slides/_rels/slide1.xml.rels','[Content_Types].xml'].includes(p))) {
  assert.deepEqual(next[path], old[path], 'Original part changed: ' + path);
}
console.log('Native slide, notes, and all unaffected package parts are byte-identical.');
console.log('Converted slide references a valid cleaned image and contains graphics only.');
