import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { decodeDrawPath, extractPdfObjects, recoverNativePdf } from '../src/pdf-native.js';

const symbols=[
  'dependency','setRenderingIntent','setFlatness','setMiterLimit','beginText','endText','setTextMatrix',
  'moveText','setLeading','setLeadingMoveText','nextLine','save','restore','transform','setFillRGBColor',
  'setStrokeRGBColor','setFillTransparent','setStrokeTransparent','setLineWidth','setLineJoin',
  'setLineCap','setDash','setGState','clip','eoClip','setFont','setTextRenderingMode','setHScale',
  'setCharSpacing','setWordSpacing','setTextRise','showText','constructPath','fill','eoFill','fillStroke',
  'eoFillStroke','closeFillStroke','closeEOFillStroke','stroke','closeStroke','endPath','paintImageXObject',
  'paintInlineImageXObject','paintFormXObjectBegin','paintFormXObjectEnd',
  'beginMarkedContent','endMarkedContent','shadingFill'
];
const OPS=Object.fromEntries(symbols.map((name,i)=>[name,i+1]));
const viewport={transform:[1,0,0,-1,0,300],scale:1};
const canvas={width:500,height:300};
const rect=[0,20,25,1,220,25,1,220,80,1,20,80,4];
const curve=[0,80,180,2,100,100,150,160,180,200,4];
const text={items:[{str:'Editable',dir:'ltr',fontName:'font0',width:48,transform:[12,0,0,12,28,55]}],
  styles:{font0:{fontFamily:'sans-serif'}}};
const op=(name,...args)=>[OPS[name],args];
const execute=(ops,settings={})=>extractPdfObjects({
  opList:{fnArray:ops.map(([id])=>id),argsArray:ops.map(([,args])=>args)},OPS,viewport,canvas,
  includeText:true,text,commonObjs:{get:()=>({name:'Helvetica-Bold'})},...settings
});

assert.equal(decodeDrawPath([0,40],viewport.transform),null,'truncated packed commands produce no partial shape');
assert.equal(decodeDrawPath([0,40,60,19,40,80],viewport.transform),null,'unknown packed operator is rejected');
const paths=[
  op('setFillRGBColor','#228844'),
  op('constructPath',OPS.fill,[rect]),
  op('setStrokeRGBColor','#a13024'),
  op('setLineWidth',2),
  op('constructPath',OPS.stroke,[curve])
];
const input=[...paths,op('setFillRGBColor','#ffffff'),op('setFont','font0',12),
  op('showText',Array.from('Editable',unicode=>({unicode})))];
const result=execute(input);
assert.equal(result.objects[0].fill,'228844');
const repeatedClose=execute([op('constructPath',OPS.fill,[[0,0,0,1,500,0,1,500,300,1,0,300,4,4]]),
  op('constructPath',OPS.fillStroke,[[...rect,4]])]);
assert.equal(repeatedClose.backgroundColor,'000000','redundant PDF close operators cannot hide the page fill');
assert.equal(repeatedClose.objects[0].name,'PDF rectangle','a closed rectangle retains its preset geometry in PowerPoint');
assert.deepEqual(result.objects[1].commands,[['M',80,120],['C',100,200,150,140,180,100],['Z']]);
assert.equal(result.texts[0].font,'Arial');
assert.equal(result.texts[0].bold,true);
assert.equal(result.texts[0].color,'FFFFFF');
assert.equal(result.texts[0].text,'Editable');
const textDisabled=execute(input,{includeText:false});
assert.equal(textDisabled.texts.length,0,'OCR opt-out retains text without an editable textbox');
assert.equal(textDisabled.rasterRegions.length,1);
assert.equal(textDisabled.objects[0].name,'PDF vector path','the unaffected vector stays native with OCR disabled');
assert.ok(execute(paths,{includeText:false}),'shape-only PDF pages can preserve their vectors with text extraction off');
assert.equal(execute([...input,op('constructPath',OPS.fill,[rect])]),null,'later graphics that occlude text use raster fallback');
assert.equal(execute([...paths,op('shadingFill','gradient')]),null,'unsupported paint invalidates the entire native candidate');
assert.equal(execute([op('paintImageXObject','img0')],{images:()=>({width:500,height:300})}),null,
  'image-only scans still use the reconstruction pipeline');
assert.equal(execute([op('clip'),op('constructPath',OPS.endPath,[curve]),...paths]),null,
  'nonrectangular clipping cannot silently disappear');
assert.equal(execute([op('paintFormXObjectBegin',[1,0,0,1,20,0],[0,0,250,250]),
  ...paths,op('paintFormXObjectEnd')]).objects[0].x,40,'form transforms affect native positions');
assert.equal(execute([op('paintFormXObjectBegin',[1,0,0,1,0,0],[0,0,150,200]),
  ...paths,op('paintFormXObjectEnd')]),null,'partially clipped paths route to raster');
const window=[0,50,30,1,180,30,1,180,90,1,50,90,4];
const diamond=[0,140,55,1,200,100,1,140,145,1,80,100,4];
const clipped=execute([op('save'),op('clip'),op('constructPath',OPS.endPath,[window]),
  ...paths.slice(0,2),op('constructPath',OPS.eoFill,[diamond]),
  op('restore'),op('constructPath',OPS.fill,[rect])]);
assert.deepEqual(clipped.objects.map(({x,y,w,h})=>[x,y,w,h]),[
  [50,220,130,50],[93.33333333333333,210,86.66666666666667,35],[20,220,200,55]
]);
assert.equal(clipped.objects[0].commands,undefined,'clipped axis-aligned rectangles remain preset rectangles');
assert.ok(clipped.objects[1].commands.flat().includes(180),'convex clip intersects the actual edge');
assert.equal(execute([op('clip'),op('constructPath',OPS.endPath,[window]),
  op('constructPath',OPS.stroke,[rect])]),null,'clipped stroke cannot acquire an outline at the clip boundary');
const crossed=[0,50,30,1,180,90,1,180,30,1,50,90,4];
assert.equal(execute([op('clip'),op('constructPath',OPS.endPath,[crossed]),...paths]),null,
  'the four rectangle corners are insufficient to establish a rectangular clip');
const simultaneous=execute([op('clip'),op('constructPath',OPS.stroke,[window]),...paths.slice(0,2)]);
assert.equal(simultaneous.objects[0].stroke,'000000','the pending clip does not shave the path that defines it');
assert.equal(simultaneous.objects[1].w,130);
const dashed=[0,300,170,1,420,170];
const translucent=[0,320,35,1,390,35,1,390,82,1,320,82,4];
const mixed=execute([...input,
  op('save'),op('setDash',[6,3],0),op('setLineWidth',2),op('constructPath',OPS.stroke,[dashed]),op('restore'),
  op('save'),op('setGState',[['ca',.55]]),op('constructPath',OPS.fill,[translucent]),op('restore')]);
assert.equal(mixed.objects.length,2,'isolated dashed and translucent graphics leave the other vectors editable');
assert.equal(mixed.texts[0].text,'Editable');
assert.equal(mixed.rasterRegions.length,2,'unsupported effects are bounded to two independent regions');
const overlapping=execute([...input,op('save'),op('setGState',[['ca',.5]]),
  op('constructPath',OPS.fill,[[0,50,50,1,130,50,1,130,80,1,50,80,4]]),op('restore')]);
assert.deepEqual(overlapping.objects.map(item=>item.name),['PDF vector path']);
assert.equal(overlapping.texts.length,0,'partially overlapped text is retained with the composited appearance');
assert.ok(overlapping.rasterRegions[0].w>=200,'a region retains the whole overlapping native appearance');
console.log('PDF-native paths, editable text and fidelity fallbacks passed.');

// Exercise the real PDF.js operator stream and bitmap reconstruction. The
// image is asymmetric so a flipped/rotated crop cannot pass by coincidence.
const {getDocument,OPS:realOps,AnnotationMode}=await import('pdfjs-dist/legacy/build/pdf.mjs');
const {createCanvas}=await import('@napi-rs/canvas');
const contents=[
  '0.9 0.9 0.9 rg 0 0 160 120 re f',
  'q 16 24 72 80 re W n 1 0.5 0 rg 2 12 42 32 re f',
  '0.25 0.5 0.75 rg 14 92 m 116 70 l 14 48 l h f Q',
  'q 56 36 75 70 re W n 26 60 -62 7 137 18 cm /Photo Do Q'
].join('\n');
const image='ff000000ff00ffcc000000ff>';
const pdfObjects=[
  '<< /Type /Catalog /Pages 2 0 R >>',
  '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
  '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 160 120] /Rotate 90 /Resources << /XObject << /Photo 5 0 R >> >> /Contents 4 0 R >>',
  `<< /Length ${contents.length} >>\nstream\n${contents}\nendstream`,
  `<< /Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /ASCIIHexDecode /Length ${image.length} >>\nstream\n${image}\nendstream`
];
function makePdf(objects) {
  let source='%PDF-1.7\n';
  const offsets=[];
  for(const [i,object] of objects.entries()) {
    offsets.push(source.length);
    source+=`${i+1} 0 obj\n${object}\nendobj\n`;
  }
  const xref=source.length;
  source+=`xref\n0 ${objects.length+1}\n0000000000 65535 f \n`;
  source+=offsets.map(offset=>String(offset).padStart(10,'0')+' 00000 n \n').join('');
  source+=`trailer\n<< /Root 1 0 R /Size ${objects.length+1} >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(source);
}

const task=getDocument({data:makePdf(pdfObjects),isOffscreenCanvasSupported:false});
try {
  const actualPage=await (await task.promise).getPage(1);
  const actualViewport=actualPage.getViewport({scale:2});
  const original=createCanvas(actualViewport.width,actualViewport.height);
  await actualPage.render({canvas:original,viewport:actualViewport,background:'#ffffff'}).promise;
  globalThis.document={createElement:()=>createCanvas(1,1)};
  const native=await recoverNativePdf(actualPage,actualViewport,original,false,realOps,AnnotationMode.DISABLE);
  assert.ok(native,'real PDF with clipped and transformed artwork stays native');
  assert.deepEqual(native.objects.map(item=>item.name),['PDF rectangle','PDF vector path','PDF picture']);
  const reconstructed=createCanvas(original.width,original.height);
  const ctx=reconstructed.getContext('2d');
  ctx.drawImage(native.background,0,0);
  for(const item of native.objects) {
    if(item.kind==='picture')ctx.drawImage(item.layer,item.x,item.y,item.w,item.h);
    else {
      ctx.fillStyle='#'+item.fill;
      if(!item.commands)ctx.fillRect(item.x,item.y,item.w,item.h);
      else {
        ctx.beginPath();
        for(const [type,x,y] of item.commands) {
          if(type==='M')ctx.moveTo(x,y);
          else if(type==='L')ctx.lineTo(x,y);
          else ctx.closePath();
        }
        ctx.fill();
      }
    }
  }
  const before=original.getContext('2d').getImageData(0,0,original.width,original.height).data;
  const after=ctx.getImageData(0,0,original.width,original.height).data;
  let difference=0;
  for(let i=0;i<before.length;i++)difference+=Math.abs(before[i]-after[i]);
  const meanError=difference/before.length;
  assert.ok(meanError<1,`pixel mean absolute error was ${meanError.toFixed(3)}`);
  const picture=native.objects.find(item=>item.kind==='picture');
  assert.equal(picture.layer.getContext('2d').getImageData(0,0,1,1).data[3],0,
    'transformed picture does not contain the background outside its silhouette');
  console.log(`Real rotated PDF: three independent editable objects, mean pixel error ${meanError.toFixed(3)}/255.`);
} finally {
  delete globalThis.document;
  await task.destroy();
}

const mixedContents=[
  '0.2 0.6 0.4 rg 12 67 62 19 re f',
  'q [5 3] 0 d 2 w 0.2 0.3 0.8 RG 11 18 m 81 18 l S Q',
  'q /Half gs 0.9 0.2 0.3 rg 117 14 42 22 re f Q',
  '0 0 0 rg BT /Sans 13 Tf 117 68 Td (Exact label) Tj ET'
].join('\n');
const mixedPdf=makePdf([
  '<< /Type /Catalog /Pages 2 0 R >>',
  '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
  '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Resources << /Font << /Sans 5 0 R >> /ExtGState << /Half 6 0 R >> >> /Annots [7 0 R 8 0 R] /Contents 4 0 R >>',
  `<< /Length ${mixedContents.length} >>\nstream\n${mixedContents}\nendstream`,
  '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  '<< /Type /ExtGState /ca 0.5 >>',
  '<< /Type /Annot /Subtype /Link /Rect [116 62 181 84] /Border [0 0 0] /A << /S /URI /URI (https://example.com) >> >>',
  '<< /Type /Annot /Subtype /Square /Rect [84 40 103 59] /C [0 0 1] /IC [0.6 0.7 1] /BS << /W 2 >> >>'
]);
const mixedTask=getDocument({data:mixedPdf.slice(),fontExtraProperties:true,standardFontDataUrl:'./node_modules/pdfjs-dist/standard_fonts/',
  isOffscreenCanvasSupported:false});
try {
  const page=await (await mixedTask.promise).getPage(1);
  const viewport=page.getViewport({scale:3});
  const source=createCanvas(viewport.width,viewport.height);
  await page.render({canvas:source,viewport,background:'#ffffff'}).promise;
  globalThis.document={createElement:()=>createCanvas(1,1)};
  globalThis.OffscreenCanvas=class { constructor(width,height){return createCanvas(width,height);} };
  const hybrid=await recoverNativePdf(page,viewport,source,true,realOps,AnnotationMode.DISABLE);
  assert.ok(hybrid,'real mixed PDF recovers independently editable content');
  assert.deepEqual(hybrid.objects.map(item=>item.name),
    ['PDF rectangle','Preserved PDF region','Preserved PDF region','Preserved PDF region']);
  assert.equal(hybrid.texts[0].text,'Exact label','a link annotation does not hide its underlying native text');
  const off=await recoverNativePdf(page,viewport,source,false,realOps,AnnotationMode.DISABLE);
  assert.equal(off.texts.length,0);
  assert.equal(off.objects.filter(item=>item.kind==='shape').length,1,'vector survives OCR opt-out');
  assert.equal(off.objects.filter(item=>item.kind==='picture').length,4,'visible letters and annotations are retained as local layers');
  assert.equal(off.background.getContext('2d').getImageData(100,57,1,1).data.join(','),'255,255,255,255',
    'moving a native vector exposes the original page color underneath');
  console.log('Real mixed PDF: local dashed paint, transparency, and annotation layers with editable vector and text.');
  if(process.env.ILOVEPPT_PDF_FIXTURES) {
    const output=process.env.ILOVEPPT_PDF_FIXTURES;
    const manifest=[{id:'local-pdf-effects',file:'local-pdf-effects.pdf',pages:[{
      reference:'local-pdf-effects.png',size:[source.width,source.height],
      objects:[{name:'editable green vector',bounds:[36,42,222,99],kind:'shape',fill:'339966'}],
      text:['Exact label'],probes:[{target:'editable green vector',shift:[0,.25],sample:[100,70],
        underColor:'FFFFFF'}]
    }]}];
    await mkdir(output,{recursive:true});
    await Promise.all([
      writeFile(join(output,'local-pdf-effects.pdf'),mixedPdf),
      writeFile(join(output,'local-pdf-effects.png'),source.toBuffer('image/png')),
      writeFile(join(output,'manifest.json'),JSON.stringify(manifest,null,2))
    ]);
  }
} finally {
  delete globalThis.document;
  delete globalThis.OffscreenCanvas;
  await mixedTask.destroy();
}
