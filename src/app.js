import { readPresentation, fromImages, exportPresentation } from './package.js';
import { sourceCanvas } from './layers.js';
import { processGraphics } from './vision.js';
import { recognizeEnglish } from './ocr.js';
import { openPdf } from './pdf.js';
import { textLayout } from './text-recovery.js';

const measure=document.createElement('canvas').getContext('2d');
const kind=file=>/\.pptx$/i.test(file.name)?'pptx':/\.pdf$/i.test(file.name)?'pdf':'image';

export function validateFiles(selected) {
  if(selected.some(file=>!/\.(pptx|pdf|png|jpe?g|webp)$/i.test(file.name))||
     selected.length>1&&selected.some(file=>kind(file)!=='image')) {
    return {title:'Choose one PDF, one PPTX, or a batch of images',
      description:'Use PNG, JPG or WebP for image batches. Select PDFs and flattened PowerPoint files one at a time.'};
  }
  if(selected.length>30||selected.reduce((sum,file)=>sum+file.size,0)>40*1024*1024) {
    return {title:'This selection is too large',description:'Choose up to 30 images and keep the total under 40 MB.'};
  }
  return '';
}

function fit(item) {
  return textLayout(item,size=>{
    measure.font=(item.bold?'bold ':'')+size+'px "'+(item.font||'Arial')+'"';
    return measure.measureText(item.text).width;
  });
}

export function save(result,name) {
  const link=document.createElement('a');
  link.href=URL.createObjectURL(result);
  link.download=name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(()=>URL.revokeObjectURL(link.href),30000);
}

export async function convertFiles(files,includeText,report) {
  report({message:'Reading your files…'});
  let pdf;
  try {
    const [first]=files;
    const format=kind(first);
    const original=format==='pptx'?await readPresentation(first):null;
    if(format==='pdf') pdf=await openPdf(first);
    const inputs=pdf?Array.from({length:pdf.count},(_,i)=>({page:i+1}))
      :original?original.slides.filter(item=>item.input):files.map((input,i)=>({input,page:i+1}));
    if(!inputs.length) throw Object.assign(Error('Choose an image, a PDF, or a deck that contains image-only slides.'),{title:'This deck has no flattened slides'});
    const pages=[];
    let failedOcr=0;
    for(const [i,input] of inputs.entries()) {
      const position=(pdf?'page ':'slide ')+(i+1)+' of '+inputs.length;
      const progress={done:i,total:inputs.length};
      report({...progress,message:'Opening '+position+'…'});
      const canvas=pdf?await pdf.render(input.page):await sourceCanvas(input.input);
      let lines=[];
      if(includeText) {
        report({...progress,message:'Recovering text on '+position+'…'});
        try {lines=await recognizeEnglish(canvas);}
        catch {failedOcr++;}
      }
      report({...progress,message:'Rebuilding '+position+'…'});
      const recovered=await processGraphics(canvas,lines);
      pages.push({...recovered,page:input.page,canvas,texts:recovered.texts.map(fit)});
    }
    report({done:inputs.length,total:inputs.length,message:'Creating your .pptx…'});
    const deck=original||await fromImages(pages);
    const graphics=pages.reduce((sum,page)=>sum+page.objects.length,0);
    const texts=pages.reduce((sum,page)=>sum+page.texts.length,0);
    const remaining=pages.filter(page=>!page.objects.length&&!page.texts.length).length;
    const file=await exportPresentation(deck,pages);
    const counts=graphics+' editable '+(graphics===1?'graphic':'graphics')+
      (texts?' · '+texts+' editable text '+(texts===1?'box':'boxes'):'');
    const notes=[];
    if(remaining) notes.push(remaining+' '+(remaining===1?'slide was kept':'slides were kept')+' as '+(remaining===1?'an image.':'images.'));
    if(failedOcr) notes.push('Text recovery couldn’t finish on '+failedOcr+' '+(failedOcr===1?'slide.':'slides.'));
    else if(includeText&&!texts&&!remaining) notes.push('The original lettering was kept on the slide.');
    return {file,name:first.name.replace(/\.[^.]+$/,'')+'-editable.pptx',
      description:counts,note:notes.join(' ')};
  } finally {
    try { await pdf?.close(); }
    catch (reason) { console.warn('PDF worker cleanup:',String(reason)); }
  }
}

