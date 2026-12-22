import { recoverNativePdf } from './pdf-native.js';

const MAX_PAGES=30;
const MAX_WIDTH=1672;
const MAX_HEIGHT=2000;

export async function openPdf(file,{signal}={}) {
  signal?.throwIfAborted();
  const asset=new URL('./pdf/',document.baseURI);
  const {getDocument,GlobalWorkerOptions,PasswordResponses,OPS,AnnotationMode}=await import(new URL('pdf.min.mjs',asset).href);
  GlobalWorkerOptions.workerSrc=new URL('pdf.worker.min.mjs',asset).href;
  const data=new Uint8Array(await file.arrayBuffer());
  signal?.throwIfAborted();
  const task=getDocument({
    data,
    cMapUrl:new URL('cmaps/',asset).href,
    cMapPacked:true,
    standardFontDataUrl:new URL('standard_fonts/',asset).href,
    wasmUrl:new URL('wasm/',asset).href,
    iccUrl:new URL('iccs/',asset).href,
    fontExtraProperties:true,
    enableXfa:false,
    isEvalSupported:false,
    canvasMaxAreaInBytes:32*1024*1024
  });
  let destruction;
  const destroy=()=>destruction??=task.destroy();
  const abort=()=>{destroy().catch(()=>{});};
  const close=()=>{
    signal?.removeEventListener('abort',abort);
    return destroy();
  };
  signal?.addEventListener('abort',abort,{once:true});
  let passwordRequired=false;
  task.onPassword=(_update,reason)=>{
    passwordRequired=reason===PasswordResponses.NEED_PASSWORD||reason===PasswordResponses.INCORRECT_PASSWORD;
    destroy().catch(()=>{});
  };
  let pdf;
  try { pdf=await task.promise; }
  catch(error) {
    await close().catch(()=>{});
    signal?.throwIfAborted();
    if(passwordRequired) throw Object.assign(Error('Remove its password and choose the unlocked copy.'),{title:'This PDF is password-protected'});
    if(error?.name==='InvalidPDFException') throw Object.assign(Error('Open it in your PDF reader, save a new copy, and try again.'),{title:'This file couldn’t be read as a PDF'});
    throw Object.assign(Error('Try saving a fresh copy and selecting it again.'),{title:'This PDF couldn’t be opened'});
  }
  if(pdf.numPages>MAX_PAGES) {
    await close();
    throw Object.assign(Error('Split the PDF and convert it in parts.'),{title:'This PDF exceeds the '+MAX_PAGES+'-page limit'});
  }
  const renderedPages=new WeakMap();
  return {
    count:pdf.numPages,
    async render(number) {
      signal?.throwIfAborted();
      const page=await pdf.getPage(number);
      try {
        const pageSize=page.getViewport({scale:1});
        const scale=Math.min(MAX_WIDTH/pageSize.width,MAX_HEIGHT/pageSize.height);
        const viewport=page.getViewport({scale});
        const canvas=document.createElement('canvas');
        canvas.width=Math.max(1,Math.ceil(viewport.width));
        canvas.height=Math.max(1,Math.ceil(viewport.height));
        await page.render({canvas,viewport,background:'#ffffff'}).promise;
        signal?.throwIfAborted();
        renderedPages.set(canvas,{number,page,viewport});
        return canvas;
      } catch(error) {page.cleanup();throw error;}
    },
    async reconstruct(number,canvas,includeText) {
      signal?.throwIfAborted();
      const rendered=renderedPages.get(canvas);
      if(!rendered||rendered.number!==number)return null;
      renderedPages.delete(canvas);
      try {
        const result=await recoverNativePdf(rendered.page,rendered.viewport,canvas,includeText,OPS,AnnotationMode.DISABLE);
        signal?.throwIfAborted();
        return result;
      } finally {rendered.page.cleanup();}
    },
    close
  };
}
