const MAX_PAGES=30;
const MAX_WIDTH=1672;
const MAX_HEIGHT=2000;

export async function openPdf(file) {
  const asset=new URL('./pdf/',document.baseURI);
  const {getDocument,GlobalWorkerOptions,PasswordResponses}=await import(new URL('pdf.min.mjs',asset).href);
  GlobalWorkerOptions.workerSrc=new URL('pdf.worker.min.mjs',asset).href;
  const task=getDocument({
    data:new Uint8Array(await file.arrayBuffer()),
    cMapUrl:new URL('cmaps/',asset).href,
    cMapPacked:true,
    standardFontDataUrl:new URL('standard_fonts/',asset).href,
    wasmUrl:new URL('wasm/',asset).href,
    iccUrl:new URL('iccs/',asset).href,
    enableXfa:false,
    isEvalSupported:false,
    canvasMaxAreaInBytes:32*1024*1024
  });
  let passwordRequired=false;
  task.onPassword=(_update,reason)=>{
    passwordRequired=reason===PasswordResponses.NEED_PASSWORD||reason===PasswordResponses.INCORRECT_PASSWORD;
    task.destroy().catch(()=>{});
  };
  let pdf;
  try { pdf=await task.promise; }
  catch(error) {
    await task.destroy().catch(()=>{});
    if(passwordRequired) throw Object.assign(Error('Remove its password and choose the unlocked copy.'),{title:'This PDF is password-protected'});
    if(error?.name==='InvalidPDFException') throw Object.assign(Error('Open it in your PDF reader, save a new copy, and try again.'),{title:'This file couldn’t be read as a PDF'});
    throw Object.assign(Error('Try saving a fresh copy and selecting it again.'),{title:'This PDF couldn’t be opened'});
  }
  if(pdf.numPages>MAX_PAGES) {
    await task.destroy();
    throw Object.assign(Error('Split the PDF and convert it in parts.'),{title:'This PDF exceeds the '+MAX_PAGES+'-page limit'});
  }
  return {
    count:pdf.numPages,
    async render(number) {
      const page=await pdf.getPage(number);
      try {
        const pageSize=page.getViewport({scale:1});
        const scale=Math.min(MAX_WIDTH/pageSize.width,MAX_HEIGHT/pageSize.height);
        const viewport=page.getViewport({scale});
        const canvas=document.createElement('canvas');
        canvas.width=Math.max(1,Math.ceil(viewport.width));
        canvas.height=Math.max(1,Math.ceil(viewport.height));
        await page.render({canvas,viewport,background:'#ffffff'}).promise;
        return canvas;
      } finally {page.cleanup();}
    },
    close:()=>task.destroy()
  };
}
