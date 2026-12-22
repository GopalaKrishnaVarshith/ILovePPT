import { barRows, detectBarChart } from './chart-recovery.js';
import { normalizeLines } from './text-recovery.js';

const mid=box=>box.y+box.h/2;
const end=box=>box.x+box.w;
const number=/^[0-9]{1,7}(?:\.[0-9]{1,3})?%?$/;
const category=/^[A-Za-z][A-Za-z0-9 &/.-]{0,27}$/;

async function readSide(canvas,bar,left,engine) {
  const reach=Math.round(bar.h*(left?5.5:3.4));
  const x=left?Math.max(0,bar.x-reach):end(bar)+2;
  const y=Math.max(0,Math.round(bar.y-bar.h*.24));
  const w=Math.min(left?bar.x-2-x:reach,canvas.width-x);
  const h=Math.min(Math.round(bar.h*1.48),canvas.height-y);
  if(w<12||h<10)return null;
  const pad=14,scale=2;
  const crop=Object.assign(document.createElement('canvas'),{width:w*scale+2*pad,height:h*scale+2*pad});
  const ctx=crop.getContext('2d');
  ctx.fillStyle='#ffffff';
  ctx.fillRect(0,0,crop.width,crop.height);
  ctx.drawImage(canvas,x,y,w,h,pad,pad,w*scale,h*scale);
  const {data}=await (await engine()).recognize(crop,{tessedit_pageseg_mode:'7'},{blocks:true});
  const [line,...rest]=normalizeLines(data.blocks,crop.width,crop.height);
  const pattern=left?category:number;
  if(rest.length||!line||line.confidence<88||!pattern.test(line.text.trim())||
    line.x<=pad||line.x+line.w>=crop.width-pad||line.y<=pad||line.y+line.h>=crop.height-pad)return null;
  const move=box=>({x:x+Math.round((box.x-pad)/scale),y:y+Math.round((box.y-pad)/scale),
    w:Math.max(1,Math.round(box.w/scale)),h:Math.max(1,Math.round(box.h/scale))});
  return {...line,...move(line),fontPx:Math.round(line.fontPx/scale),
    inkBoxes:line.inkBoxes?.map(move),local:true};
}

export async function refineChartText(canvas,lines,objects,getEngine) {
  if(detectBarChart(objects,lines,canvas))return lines;
  // This pass requires three equal-height, equally spaced source bars before running any OCR.
  // Use one narrow source neighborhood per side; text read across a solid bar is unreliable.
  const [group]=barRows(objects,canvas).filter(rows=>rows.length<=6);
  if(!group)return lines;
  const bars=group.map(entry=>entry.object);
  const independent=lines.filter(line=>!bars.some(bar=>Math.abs(mid(line)-mid(bar))<=bar.h*.42&&
    line.x<bar.x-1&&end(line)>end(bar)+1));
  const recovered=[];
  for(const bar of bars) {
    const sameRow=independent.filter(line=>Math.abs(mid(line)-mid(bar))<=bar.h*.38&&line.confidence>=88);
    const left=sameRow.find(line=>end(line)<=bar.x&&bar.x-end(line)<=bar.h*.7&&category.test(line.text.trim()))||
      await readSide(canvas,bar,true,getEngine);
    const right=sameRow.find(line=>line.x>=end(bar)&&line.x-end(bar)<=bar.h*.7&&number.test(line.text.trim()))||
      await readSide(canvas,bar,false,getEngine);
    if(!left||!right)return lines;
    recovered.push(left,right);
  }
  const replace=independent.filter(line=>!recovered.some(item=>item===line||
    Math.abs(mid(line)-mid(item))<=2&&Math.abs(line.x-item.x)<=3&&Math.abs(end(line)-end(item))<=3));
  const corrected=[...replace,...recovered].sort((a,b)=>a.y-b.y||a.x-b.x);
  // Traced lettering belongs to the old raster candidate. Ignore these paths when
  // validating a text retry, then let reconstruction remove them from the new plate.
  const nextObjects=objects.filter(object=>!['Traced lettering','Fine artwork detail'].includes(object.name));
  return detectBarChart(nextObjects,corrected,canvas)?corrected:lines;
}
