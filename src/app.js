import { readPresentation, fromImages, exportPresentation } from './package.js';
import { sourceCanvas } from './layers.js';
import { processGraphics, releaseGraphicsFrame } from './vision.js';
import { recognizeEnglish, refineGraphicText, refineTableText } from './ocr.js';
import { openPdf } from './pdf.js';
import { textLayout } from './text-recovery.js';
import { inputKind, validateFiles } from './input-limits.js';
import { prepareSlide, releaseSlideCanvases } from './batch-assets.js';

const measure=document.createElement('canvas').getContext('2d');

function fit(item) {
  if(Number.isFinite(item.powerPointTop)) return item;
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

export async function convertFiles(files,includeText,report,{signal}={}) {
  const invalid=validateFiles(files);
  if(invalid) throw Object.assign(Error(invalid.description),{title:invalid.title});
  const options={signal};
  const timings=[];
  const check=()=>signal?.throwIfAborted();
  async function timed(phase,progress,operation) {
    check();
    report({...progress,phase});
    const start=performance.now();
    try {
      const value=await operation();
      check();
      return value;
    } finally {
      const end=performance.now();
      timings.push({phase,done:progress.done,total:progress.total,ms:end-start});
      performance.measure('ILovePPT:'+phase,{start,end});
    }
  }
  const reading={message:'Reading your files…'};
  report(reading);
  let pdf;
  try {
    const [first]=files;
    const format=inputKind(first);
    const original=format==='pptx'?await timed('read',reading,()=>readPresentation(first,options)):null;
    if(format==='pdf') await timed('read',reading,async()=>{pdf=await openPdf(first,options);});
    const inputs=pdf?Array.from({length:pdf.count},(_,i)=>({page:i+1}))
      :original?original.slides.filter(item=>item.input):files.map((input,i)=>({input,page:i+1,label:input.name}));
    if(!inputs.length) throw Object.assign(Error('Choose an image, a PDF, or a deck that contains image-only slides.'),{title:'This deck has no flattened slides'});
    const pages=[];
    const unreadable=[];
    let failedOcr=0,failedGraphics=0;
    for(const [i,input] of inputs.entries()) {
      const position=(pdf?'page ':'slide ')+(i+1)+' of '+inputs.length;
      const progress={done:i,total:inputs.length};
      const opening={...progress,message:'Opening '+position+'…'};
      let canvas;
      let recovered;
      let missingText=false,graphicsFailed=false;
      try {
        try {
          await timed('decode',opening,async()=>{canvas=pdf?await pdf.render(input.page):await sourceCanvas(input.input,options);});
        } catch(error) {
          check();
          if(format!=='image')throw error;
          unreadable.push({page:input.page,label:input.label,skipped:true,skipReason:error.title,skipDetail:error.title?error.message:undefined});
          continue;
        }
        if(pdf?.reconstruct) await timed('native',opening,async()=>{recovered=await pdf.reconstruct(input.page,canvas,includeText);});
        const native=Boolean(recovered);
        if(!native) {
          let lines=[];
          if(includeText) {
            try {lines=await timed('ocr',{...progress,message:'Recovering text on '+position+'…'},()=>recognizeEnglish(canvas,options));}
            catch {check();failedOcr++;missingText=true;}
          }
          const rebuilding={...progress,message:'Rebuilding '+position+'…'};
          try {await timed('graphics',rebuilding,async()=>{recovered=await processGraphics(canvas,lines,options);});}
          catch(error) {
            check();
            console.warn('Slide reconstruction kept source:',error?.message||String(error));
            failedGraphics++;
            graphicsFailed=true;
            recovered={objects:[],texts:[]};
          }
          if(includeText&&recovered.objects.length) {
            const refined=await timed('refine',{...progress,message:'Checking text on '+position+'…'},async()=>{
              const graphic=await refineGraphicText(canvas,lines,recovered.objects,options).catch(()=>lines);
              check();
              return refineTableText(canvas,graphic,recovered.objects,options).catch(()=>graphic);
            });
            if(refined!==lines) await timed('graphics-retry',rebuilding,async()=>{
              const retry=await processGraphics(canvas,refined,options).catch(()=>null);
              if(!retry)return;
              // A second OCR attempt must keep the native table and its text coverage.
              if(retry.objects.length&&retry.texts.length>=recovered.texts.length&&
                retry.objects.filter(o=>o.kind==='table').length>=recovered.objects.filter(o=>o.kind==='table').length) {
                releaseSlideCanvases(null,recovered);
                recovered=retry;
              } else releaseSlideCanvases(null,retry);
            });
          }
          recovered.texts=recovered.texts.map(fit);
        }
        releaseGraphicsFrame(canvas);
        const outputPage=original?input.page:pages.length+1;
        const prepared=await timed('encode',{...progress,message:'Saving layers on '+position+'…'},()=>prepareSlide(recovered,canvas,outputPage,{keepSource:!original,signal}));
        pages.push({...prepared,sourcePage:input.page,label:input.label,missingText,graphicsFailed});
      } finally {
        releaseGraphicsFrame(canvas);
        releaseSlideCanvases(canvas,recovered);
      }
    }
    if(!pages.length) {
      const reason=unreadable[0]?.skipReason;
      if(reason&&unreadable.every(item=>item.skipReason===reason)) {
        throw Object.assign(Error(unreadable[0].skipDetail),{title:reason});
      }
      throw Object.assign(Error('Check that the files open in an image viewer and choose them again.'),{title:'No images could be opened'});
    }
    const exporting={done:inputs.length,total:inputs.length,message:'Creating your .pptx…'};
    const tableText=page=>page.objects.some(o=>o.kind==='table'&&o.cells.some(row=>row.some(cell=>cell.lines?.length)));
    const remaining=pages.filter(page=>!page.objects.length&&!page.texts.length).length;
    const nativeCharts=new Map();
    const file=await timed('export',exporting,async()=>{
      const deck=original||await fromImages(pages,options);
      return exportPresentation(deck,pages,{...options,nativeCharts});
    });
    const pageResults=pages.map(({page,sourcePage,label,objects,texts,missingText,graphicsFailed})=>{
      const chart=nativeCharts.get(page);
      return {page,sourcePage,label,
        shapes:objects.filter(o=>o.kind==='shape'&&!o.png).length-(chart?.shapes||0),
        pictures:objects.filter(o=>o.kind==='picture'||o.kind==='shape'&&o.png).length,
        tables:objects.filter(o=>o.kind==='table').length,
        charts:chart?1:0,
        texts:texts.length-(chart?.texts||0),
        imageOnly:!objects.length&&!texts.length,
        hasTableText:tableText({objects}),
        missingText,graphicsFailed};
    });
    const sum=field=>pageResults.reduce((total,page)=>total+page[field],0);
    const [shapes,pictures,tables,charts,texts]=['shapes','pictures','tables','charts','texts'].map(sum);
    const counts=[
      shapes?shapes+' native '+(shapes===1?'shape':'shapes'):'',
      pictures?pictures+' movable '+(pictures===1?'picture':'pictures'):'',
      tables?tables+' editable '+(tables===1?'table':'tables'):'',
      charts?charts+' editable '+(charts===1?'chart':'charts'):'',
      texts?texts+' editable text '+(texts===1?'box':'boxes'):''
    ].filter(Boolean).join(' · ')||'No separate objects recovered';
    const notes=[];
    if(unreadable.length) notes.push(unreadable.length+' '+(unreadable.length===1?'image was skipped because it couldn’t be opened.':'images were skipped because they couldn’t be opened.'));
    if(remaining) notes.push(remaining+' '+(remaining===1?'slide was kept':'slides were kept')+' as '+(remaining===1?'an image.':'images.'));
    if(failedGraphics) notes.push('Reconstruction couldn’t finish on '+failedGraphics+' '+(failedGraphics===1?'slide.':'slides.'));
    if(failedOcr) notes.push('Text recovery couldn’t finish on '+failedOcr+' '+(failedOcr===1?'slide.':'slides.'));
    else if(includeText&&!texts&&!charts&&!remaining&&!pages.some(tableText)) notes.push('No editable text recovered.');
    if(original)for(const {page,input} of original.slides)if(!input)pageResults.push({page,sourcePage:page,unchanged:true});
    pageResults.push(...unreadable.map(row=>({...row,sourcePage:row.page,page:null})));
    pageResults.sort((a,b)=>a.sourcePage-b.sourcePage);
    const outputName=pages[0].label||first.name;
    return {file,name:outputName.replace(/\.[^.]+$/,'')+'-editable.pptx',
      description:counts,note:notes.join(' '),timings,pageResults};
  } finally {
    try { await pdf?.close(); }
    catch (reason) { console.warn('PDF worker cleanup:',String(reason)); }
  }
}

