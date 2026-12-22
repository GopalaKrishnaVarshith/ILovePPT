const centerY=box=>box.y+box.h/2;
const right=box=>box.x+box.w;
const bottom=box=>box.y+box.h;
const median=values=>[...values].sort((a,b)=>a-b)[Math.floor(values.length/2)];
const overlaps=(a,b,gap=0)=>a.x<right(b)-gap&&b.x<right(a)-gap&&a.y<bottom(b)-gap&&b.y<bottom(a)-gap;
const contains=(outer,inner)=>outer.x<=inner.x&&outer.y<=inner.y&&right(outer)>=right(inner)&&bottom(outer)>=bottom(inner);
const plainRect=object=>object.kind==='shape'&&object.type==='rect'&&/^[0-9a-f]{6}$/i.test(object.fill)&&
  !object.png&&!object.commands&&!object.vertices&&!object.stroke&&!object.gradient&&!object.shadow&&!object.enamelGroup;
const validFont=(item)=>['Arial Narrow','Times New Roman','Courier New','Calibri','Aptos'].includes(item.font)?item.font:'Arial';
const colorOf=item=>/^[0-9a-f]{6}$/i.test(item.color)?item.color:'191621';
const compatibleStyle=(sample,items)=>items.every(item=>Math.abs((item.fontPx||item.h)-(sample.fontPx||sample.h))<=2&&
  Boolean(item.bold)===Boolean(sample.bold)&&Boolean(item.italic)===Boolean(sample.italic)&&
  validFont(item)===validFont(sample)&&colorOf(item)===colorOf(sample));
const numberPattern=/^([0-9]{1,7})(?:\.([0-9]{1,3}))?(%)?$/;
const labelPattern=/^[A-Za-z][A-Za-z0-9 &/.-]{0,27}$/;

function recoverRows(bars,texts,objects,canvas) {
  if(bars.length<3||bars.length>10)return null;
  const frames=bars.map(entry=>entry.object);
  const barHeight=median(frames.map(frame=>frame.h));
  const gaps=frames.slice(1).map((frame,i)=>centerY(frame)-centerY(frames[i]));
  const rowHeight=median(gaps);
  if(rowHeight<barHeight*1.3||rowHeight>barHeight*4||gaps.some(gap=>Math.abs(gap-rowHeight)>2))return null;
  const rows=[];
  for(const bar of frames) {
    const near=texts.map((line,i)=>({line,i})).filter(({line})=>
      Math.abs(centerY(line)-centerY(bar))<=Math.max(3,line.h*.23)&&line.h>=barHeight*.35&&line.h<=rowHeight*.78);
    const candidates=near.filter(({line})=>bar.x-right(line)>=-1&&bar.x-right(line)<=line.h*1.25&&labelPattern.test(line.text.trim()));
    const values=near.filter(({line})=>line.x-right(bar)>=1&&line.x-right(bar)<=line.h*1.25&&numberPattern.test(line.text.trim()));
    if(candidates.length!==1||values.length!==1)return null;
    const category=candidates[0],measurement=values[0];
    const match=measurement.line.text.trim().match(numberPattern);
    const percent=Boolean(match[3]),decimals=match[2]?.length||0;
    const value=Number(match[1]+(decimals?'.'+match[2]:''))/(percent?100:1);
    if(!value||percent&&value>1)return null;
    rows.push({category,measurement,percent,decimals,value});
  }
  const labels=rows.map(row=>row.category.line.text.trim()),values=rows.map(row=>row.value);
  if(new Set(labels.map(label=>label.toLowerCase())).size!==rows.length||new Set(values).size<3)return null;
  const indexList=rows.flatMap(row=>[row.category.i,row.measurement.i]);
  if(new Set(indexList).size!==indexList.length)return null;
  if(rows.some(row=>row.percent!==rows[0].percent||row.decimals!==rows[0].decimals))return null;
  const categories=rows.map(row=>row.category.line),measurements=rows.map(row=>row.measurement.line);
  if(!compatibleStyle(categories[0],categories)||!compatibleStyle(measurements[0],measurements))return null;

  // The chart values come from visible lettering. Widths only corroborate a linear scale.
  const pixelsPerValue=median(frames.map((bar,i)=>bar.w/values[i]));
  if(frames.some((bar,i)=>Math.abs(bar.w-values[i]*pixelsPerValue)>Math.max(2.5,bar.w*.008)))return null;
  const plotX=median(frames.map(bar=>bar.x)),plotY=centerY(frames[0])-rowHeight/2;
  const maxWidth=Math.max(...frames.map(bar=>bar.w)),plotWidth=maxWidth+Math.max(12,maxWidth*.045);
  const plotHeight=rowHeight*frames.length;
  const x=Math.floor(Math.min(...categories.map(line=>line.x))-8),y=Math.floor(plotY-2);
  const w=Math.ceil(Math.max(plotX+plotWidth,...measurements.map(right))+8-x);
  const h=Math.ceil(plotY+plotHeight+3-y);
  const chart={x,y,w,h};
  if(x<0||y<0||right(chart)>canvas.width||bottom(chart)>canvas.height)return null;

  const barIndices=bars.map(bar=>bar.index),firstBar=Math.min(...barIndices);
  if(objects.some((object,index)=>!barIndices.includes(index)&&overlaps(object,chart,1)&&
    !(index<firstBar&&object.kind==='shape'&&!object.png&&contains(object,chart))))return null;
  if(texts.some((line,index)=>!indexList.includes(index)&&overlaps(line,chart,2)))return null;
  const zeroes='0'.repeat(rows[0].decimals);
  return {...chart,labels,values,bars:barIndices,texts:indexList,barColor:frames[0].fill,
    labelColor:colorOf(categories[0]),valueColor:colorOf(measurements[0]),
    labelStyle:categories[0],valueStyle:measurements[0],
    maxValue:plotWidth/pixelsPerValue,
    numberFormat:'0'+(zeroes?'.'+zeroes:'')+(rows[0].percent?'%':''),
    gapPercent:Math.round((rowHeight/barHeight-1)*100),
    layout:{x:(plotX-x)/w,y:(plotY-y)/h,w:plotWidth/w,h:plotHeight/h}
  };
}

export function barRows(objects,canvas) {
  const candidates=objects.map((object,index)=>({object,index})).filter(({object})=>
    !object.layer&&plainRect(object)&&object.w>=object.h*2&&object.w>=canvas.width*.045&&
    object.h>=8&&object.h<=canvas.height*.083
  ).sort((a,b)=>a.object.y-b.object.y);
  const groups=[];
  for(const [i,seed] of candidates.entries()) {
    const bar=seed.object;
    const others=candidates.slice(i+1).filter(({object})=>Math.abs(object.x-bar.x)<=2&&
      Math.abs(object.h-bar.h)<=2&&object.fill===bar.fill);
    const rows=[seed];
    for(const next of others) {
      if(centerY(next.object)-centerY(rows.at(-1).object)>bar.h*4)break;
      rows.push(next);
    }
    const gaps=rows.slice(1).map(({object},i)=>centerY(object)-centerY(rows[i].object));
    const pitch=median(gaps);
    if(rows.length>=3&&rows.length<=10&&pitch>=1.3*bar.h&&gaps.every(gap=>Math.abs(gap-pitch)<=2)&&
      !groups.some(group=>group.some(entry=>entry.index===seed.index)))groups.push(rows);
  }
  return groups;
}

export function detectBarChart(objects,texts,canvas) {
  if(!texts?.length)return null;
  for(const rows of barRows(objects,canvas)) {
    const chart=recoverRows(rows,texts,objects,canvas);
    if(chart)return chart;
  }
  return null;
}
