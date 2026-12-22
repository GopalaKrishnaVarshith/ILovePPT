import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { deflateSync } from 'node:zlib';
import { createCanvas } from '@napi-rs/canvas';
import { strFromU8, unzipSync } from 'fflate';

const root=resolve('test-output/site-smoke');
await mkdir(root,{recursive:true});
const canvas=createCanvas(960,540),ctx=canvas.getContext('2d');
ctx.fillStyle='#fbfaf7';
ctx.fillRect(0,0,960,540);
ctx.fillStyle='#dae8ed';
ctx.fillRect(72,150,816,312);
ctx.fillStyle='#213c50';
ctx.font='bold 44px Arial';
ctx.fillText('Local browser check',72,98);
ctx.font='28px Arial';
ctx.fillText('The source stays on this device.',108,227);
await writeFile(resolve(root,'release-smoke.png'),canvas.toBuffer('image/png'));
await writeFile(resolve(root,'release-jpeg.jpg'),canvas.toBuffer('image/jpeg',90));

function mixedPdf(bitmap) {
  const rgb=Buffer.alloc(bitmap.width*bitmap.height*3);
  const rgba=bitmap.getContext('2d').getImageData(0,0,bitmap.width,bitmap.height).data;
  for(let input=0,output=0;output<rgb.length;input+=4,output+=3) {
    rgb[output]=rgba[input];
    rgb[output+1]=rgba[input+1];
    rgb[output+2]=rgba[input+2];
  }
  const packed=deflateSync(rgb).toString('hex')+'>';
  const stream=(dictionary,text)=>`<< ${dictionary} /Length ${text.length} >>\nstream\n${text}\nendstream`;
  const objects=[
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 960 540] /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 960 540] /Resources << /XObject << /Scan 7 0 R >> >> /Contents 8 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    stream('',[
      '0.14 0.39 0.66 rg 88 105 776 255 re f',
      '0 0 0 rg BT /F1 38 Tf 60 430 Td (Native PDF text) Tj ET',
    ].join('\n')),
    stream(`/Type /XObject /Subtype /Image /Width ${bitmap.width} /Height ${bitmap.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter [/ASCIIHexDecode /FlateDecode]`,packed),
    stream('','q 960 0 0 540 0 0 cm /Scan Do Q'),
  ];
  let bytes='%PDF-1.7\n';
  const offsets=[];
  for(const [index,object] of objects.entries()) {
    offsets.push(bytes.length);
    bytes+=`${index+1} 0 obj\n${object}\nendobj\n`;
  }
  const xref=bytes.length;
  bytes+=`xref\n0 ${objects.length+1}\n0000000000 65535 f \n`;
  bytes+=offsets.map(offset=>String(offset).padStart(10,'0')+' 00000 n \n').join('');
  bytes+=`trailer\n<< /Size ${objects.length+1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return bytes;
}

await writeFile(resolve(root,'release-mixed.pdf'),mixedPdf(canvas));
const fixtures=[
  {id:'release-smoke',file:'release-smoke.png'},
  {id:'release-jpeg',file:'release-jpeg.jpg'},
  {id:'release-mixed',file:'release-mixed.pdf'},
];
await writeFile(resolve(root,'manifest.json'),JSON.stringify(fixtures));

const env={...process.env,IMAGE_TO_PPT_PORT:'0'};
const server=spawn(process.execPath,['preview.mjs'],{env,stdio:['ignore','pipe','inherit'],windowsHide:true});
try {
  const origin=await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('Local preview did not start.')),10000);
    server.once('error',error=>{clearTimeout(timer);reject(error);});
    server.once('exit',code=>{clearTimeout(timer);reject(Error('Local preview exited: '+code));});
    let output='';
    server.stdout.on('data',chunk=>{
      output+=chunk;
      const match=output.match(/http:\/\/127\.0\.0\.1:\d+/);
      if(match){clearTimeout(timer);resolve(match[0]);}
    });
  });
  const run=spawn(process.execPath,['test/unseen-run.mjs',origin+'/ILovePPT/','--ocr','--network-audit',
    '--fixture-dir='+root,'--exports='+root],{stdio:'inherit',windowsHide:true});
  const [exit]=await once(run,'exit');
  assert.equal(exit,0,'browser conversion and its network audit must succeed');
  for(const fixture of fixtures) {
    const parts=unzipSync(new Uint8Array(await readFile(resolve(root,fixture.id+'.pptx'))));
    const slides=Object.keys(parts).filter(part=>/^ppt\/slides\/slide\d+\.xml$/.test(part));
    const mixed=fixture.id==='release-mixed';
    assert.equal(slides.length,mixed?2:1,`expected slide count for ${fixture.file}`);
    const reconstructed=strFromU8(parts[`ppt/slides/slide${mixed?2:1}.xml`]);
    assert.match(reconstructed,/<a:t[^>]*>Local browser check<\/a:t>/i);
    assert.match(reconstructed,/<p:cNvPr[^>]*name="Recovered rectangle"/,'a source card is a native editable shape');
    const palette=[...reconstructed.matchAll(/<a:srgbClr val="([0-9a-f]{6})"/gi)];
    assert.ok(palette.some(([,color])=>[0xda,0xe8,0xed].every((channel,index)=>
      Math.abs(Number.parseInt(color.slice(index*2,index*2+2),16)-channel)<=4)),'the card keeps its source fill');
    const network=JSON.parse(await readFile(resolve(root,fixture.id+'-network.json'),'utf8'));
    assert.deepEqual(network.unexpected,[]);
    assert.ok(network.observed.some(({url})=>url.includes('/ocr/eng.traineddata.gz')),'the browser used the bundled OCR model');
    if(mixed) {
      const native=strFromU8(parts['ppt/slides/slide1.xml']);
      assert.match(native,/<a:t[^>]*>Native PDF text<\/a:t>/);
      assert.match(native,/<p:cNvPr[^>]*name="PDF rectangle"/,'vector page kept its native card');
      assert.ok(network.observed.some(({url})=>url.includes('/pdf/pdf.worker.min.mjs')),'the PDF worker loaded locally');
    }
  }
  console.log('Built Pages site exported editable PNG, JPEG, native PDF, and scanned PDF content with local-only processing.');
} finally {
  server.kill();
  await Promise.race([once(server,'exit'),delay(1000)]);
}
