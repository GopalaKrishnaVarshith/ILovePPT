import { build } from 'esbuild';
import { copyFile, cp, mkdir, writeFile } from 'node:fs/promises';

const dest='site-graphics';
await mkdir(dest,{recursive:true});
await build({entryPoints:['src/converter.jsx'],bundle:true,outfile:dest+'/app.js',minify:true,
  legalComments:'linked',target:'es2022',jsx:'automatic',loader:{'.woff2':'file'},assetNames:'fonts/[name]-[hash]'});
await build({entryPoints:['src/vision-worker.js'],bundle:true,outfile:dest+'/vision-worker.js',minify:true,format:'iife',target:'es2022'});
for(const file of ['index.html','logo.svg']) await copyFile('src/'+file,dest+'/'+file);
await writeFile(dest+'/.nojekyll','');
await copyFile('node_modules/@techstark/opencv-js/dist/opencv.js',dest+'/opencv.js');
for(const pkg of ['@techstark/opencv-js','fflate','pptxgenjs','react','react-dom']) {
  await copyFile('node_modules/'+pkg+'/LICENSE',dest+'/'+pkg.split('/').at(-1)+'-LICENSE.txt');
}
await mkdir(dest+'/ocr/core',{recursive:true});
await copyFile('node_modules/tesseract.js/dist/tesseract.esm.min.js',dest+'/ocr/tesseract.js');
await copyFile('node_modules/tesseract.js/dist/worker.min.js',dest+'/ocr/worker.min.js');
await copyFile('node_modules/tesseract.js/LICENSE.md',dest+'/ocr/tesseract-LICENSE.txt');
await copyFile('node_modules/tesseract.js-core/LICENSE',dest+'/ocr/core-LICENSE.txt');
await copyFile('node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz',dest+'/ocr/eng.traineddata.gz');
await writeFile(dest+'/ocr/model-source.txt','English model from @tesseract.js-data/eng 1.0.0. Upstream and license: https://github.com/tesseract-ocr/tessdata_best\n');
for(const target of ['lstm','simd-lstm','relaxedsimd-lstm']) {
  const file='tesseract-core-'+target+'.wasm.js';
  await copyFile('node_modules/tesseract.js-core/'+file,dest+'/ocr/core/'+file);
}
await copyFile('LOGO-LICENSE.md',dest+'/logo-LICENSE.md');
await copyFile('ASTRYX-LICENSE.txt',dest+'/ASTRYX-LICENSE.txt');
await copyFile('node_modules/@fontsource-variable/instrument-sans/LICENSE',dest+'/instrument-sans-LICENSE.txt');
await mkdir(dest+'/pdf',{recursive:true});
for(const file of ['pdf.min.mjs','pdf.worker.min.mjs']) {
  await copyFile('node_modules/pdfjs-dist/build/'+file,dest+'/pdf/'+file);
}
for(const folder of ['cmaps','standard_fonts','iccs','wasm']) {
  await cp('node_modules/pdfjs-dist/'+folder,dest+'/pdf/'+folder,{recursive:true,
    filter:path=>!path.includes('quickjs-eval')});
}
await copyFile('node_modules/pdfjs-dist/LICENSE',dest+'/pdf/LICENSE.txt');

const revision = /^[0-9a-f]{40}$/.test(process.env.GITHUB_SHA || '') ? process.env.GITHUB_SHA : null;
await writeFile(dest+'/release.json',JSON.stringify({revision})+'\n');
