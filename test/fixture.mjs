import { mkdir, readFile } from 'node:fs/promises';
import PptxGenJS from 'pptxgenjs';

await mkdir('test-output', { recursive: true });
const pptx = new PptxGenJS();
pptx.layout = 'LAYOUT_WIDE';
const flattened = pptx.addSlide();
const sample = await readFile(process.argv[2]);
flattened.addImage({data: 'image/png;base64,' + sample.toString('base64'), x:0,y:0,w:13.333333,h:7.5});
const editable = pptx.addSlide();
editable.addText('Native text must be preserved.', {x:1,y:1,w:8,h:1});
editable.addNotes('Speaker notes must be preserved.');
await pptx.writeFile({fileName:'test-output/mixed.pptx'});
