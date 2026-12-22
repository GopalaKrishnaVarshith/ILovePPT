import test from 'node:test';
import assert from 'node:assert/strict';
import { detectBarChart } from '../src/chart-recovery.js';

const canvas={width:960,height:540};
const fill='1168A5',color='16324D';
const rows=[
  {label:'North',value:30,width:150,center:180},
  {label:'South',value:48,width:240,center:230},
  {label:'East',value:62,width:310,center:280}
];
const fixture=()=>({
  objects:rows.map(({width,center})=>({kind:'shape',type:'rect',x:330,y:center-13,w:width,h:26,fill})),
  texts:rows.flatMap(({label,value,width,center},index)=>[
    {x:282-index*2,y:center-9,w:40+index*2,h:18,fontPx:19,font:'Arial',text:label,color},
    {x:340+width,y:center-9,w:24,h:18,fontPx:19,font:'Arial',text:String(value),color}
  ])
});
const detect=({objects,texts})=>detectBarChart(objects,texts,canvas);

test('uses exact printed labels and values corroborated by three zero-aligned bars',()=>{
  const chart=detect(fixture());
  assert.deepEqual(chart.values,[30,48,62]);
  assert.deepEqual(chart.labels,['North','South','East']);
  assert.deepEqual(chart.bars,[0,1,2]);
  assert.deepEqual(chart.texts,[0,1,2,3,4,5]);
  assert.equal(chart.barColor,fill);
  assert.equal(chart.labelColor,color);
  assert.ok(chart.maxValue>62);
});

test('does not guess a series from length, rounded rails, or ambiguous overlaps',()=>{
  const missing=fixture();
  missing.texts.pop();
  assert.equal(detect(missing),null);

  const inaccurate=fixture();
  inaccurate.texts[3].text='49';
  assert.equal(detect(inaccurate),null);

  const rounded=fixture();
  rounded.objects[1]={...rounded.objects[1],type:'roundRect'};
  assert.equal(detect(rounded),null);

  const blocked=fixture();
  blocked.objects.push({kind:'picture',x:500,y:214,w:74,h:35});
  assert.equal(detect(blocked),null);

  const ambiguous=fixture();
  ambiguous.texts.push({...ambiguous.texts[3],text:'41'});
  assert.equal(detect(ambiguous),null);
});

test('retains repeated percentages as numeric spreadsheet percentages',()=>{
  const fixtureData=fixture();
  for(const text of fixtureData.texts) if(/^\d+$/.test(text.text))text.text+='%';
  const chart=detect(fixtureData);
  assert.deepEqual(chart.values,[.3,.48,.62]);
  assert.equal(chart.numberFormat,'0%');
});

test('an enclosing card is compatible with the chart, and conflicting reading order is excluded',()=>{
  const fixtureData=fixture();
  fixtureData.objects.unshift({kind:'shape',type:'roundRect',x:245,y:130,w:475,h:180,fill:'E5EFFA'});
  assert.deepEqual(detect(fixtureData).bars,[1,2,3]);

  const paintedOver=fixture();
  paintedOver.objects.push({kind:'shape',type:'roundRect',x:245,y:130,w:475,h:180,fill:'E5EFFA'});
  assert.equal(detect(paintedOver),null);
});
