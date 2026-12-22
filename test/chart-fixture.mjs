import { createCanvas } from '@napi-rs/canvas';
import { mkdir,writeFile } from 'node:fs/promises';

const root='test-output/native-data-chart';
await mkdir(root,{recursive:true});
const chart=createCanvas(960,540);
const ctx=chart.getContext('2d');
ctx.fillStyle='#FFFFFF';
ctx.fillRect(0,0,960,540);
ctx.fillStyle='#16324D';
ctx.font='bold 36px Arial';
ctx.fillText('Capacity by region',186,120);
const rows=[
  {label:'North',value:30,w:150,center:180},
  {label:'South',value:48,w:240,center:230},
  {label:'East',value:62,w:310,center:280}
];
for(const {label,value,w,center} of rows) {
  ctx.fillStyle='#1168A5';
  ctx.fillRect(330,center-13,w,26);
  ctx.fillStyle='#16324D';
  ctx.font='bold 21px Arial';
  ctx.textAlign='right';
  ctx.fillText(label,320,center+7);
  ctx.textAlign='left';
  ctx.fillText(String(value),340+w,center+7);
}
await writeFile(root+'/regional-capacity.png',chart.toBuffer('image/png'));
await writeFile(root+'/manifest.json',JSON.stringify([{id:'regional-capacity',file:'regional-capacity.png'}]));
