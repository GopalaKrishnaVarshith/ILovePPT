import React, { useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Theme } from '@astryxdesign/core/theme';
import { Button } from '@astryxdesign/core/Button';
import { Switch } from '@astryxdesign/core/Switch';
import { Banner } from '@astryxdesign/core/Banner';
import { FileInput } from '@astryxdesign/core/FileInput';
import { ProgressBar } from '@astryxdesign/core/ProgressBar';
import { Card } from '@astryxdesign/core/Card';
import { neutralTheme } from '@astryxdesign/theme-neutral/built';
import '@astryxdesign/core/reset.css';
import '@astryxdesign/core/astryx.css';
import '@astryxdesign/theme-neutral/theme.css';
import '@fontsource-variable/instrument-sans/wght.css';
import { convertFiles, save } from './app.js';
import { MAX_IMAGES, MAX_INPUT_MB, validateFiles } from './input-limits.js';
import './style.css';

const formats='PNG, JPG, WebP, PDF or flattened PPTX · Up to '+MAX_INPUT_MB+' MB total';

function DownloadIcon() {
  return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 3v12m-4-4 4 4 4-4M5 16v4h14v-4"/>
  </svg>;
}
function LockIcon() {
  return <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="5" y="10" width="14" height="10" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3m-4 4v2"/>
  </svg>;
}

function SlideDetails({slides,includeText}) {
  return <details className="conversion-details">
    <summary>Slide details</summary>
    <ul>{slides.map(slide=>{
      const recovered=[['shape','shapes',slide.shapes],['picture','pictures',slide.pictures],
        ['table','tables',slide.tables],['chart','charts',slide.charts],['text box','text boxes',slide.texts]]
        .filter(([, ,count])=>count).map(([singular,plural,count])=>count+' '+(count===1?singular:plural));
      const status=slide.skipped?('Skipped — '+(slide.skipReason||'image couldn’t be opened')):slide.unchanged?'Original slide kept':
        slide.imageOnly?'Kept as an image':recovered.join(', ');
      const textNote=slide.missingText?'Text recovery couldn’t finish':
        includeText&&!slide.texts&&!slide.charts&&!slide.hasTableText&&!slide.skipped&&!slide.unchanged&&!slide.imageOnly?'No editable text recovered':'';
      return <li key={slide.sourcePage}>
        <span>{slide.page!==null&&<strong>Slide {slide.page}</strong>}{slide.label&&<span className="conversion-filename" title={slide.label}>{slide.label}</span>}</span>
        <span>{status}{textNote&&<small>{textNote}</small>}</span>
      </li>;
    })}</ul>
  </details>;
}

function Converter() {
  const [files,setFiles]=useState([]);
  const [includeText,setIncludeText]=useState(false);
  const [progress,setProgress]=useState(null);
  const [feedback,setFeedback]=useState(null);
  const pending=useRef(null);
  const busy=progress!==null;

  function choose(value) {
    if(pending.current)return;
    const next=value===null?[]:Array.isArray(value)?value:[value];
    const error=validateFiles(next);
    setFeedback(error?{status:'error',...error}:null);
    setFiles(error?[]:next);
  }

  async function download() {
    if(pending.current||!files.length)return;
    const job=new AbortController();
    pending.current=job;
    setFeedback(null);
    setProgress({message:'Reading your files…'});
    try {
      const result=await convertFiles(files,includeText,value=>{
        if(pending.current===job&&!job.signal.aborted)setProgress(value);
      },{signal:job.signal});
      if(pending.current!==job||job.signal.aborted)return;
      save(result.file,result.name);
      setFiles([]);
      setFeedback({status:result.note?'info':'success',title:'Your PowerPoint is ready',
        description:result.description,note:result.note,slides:result.pageResults,includeText});
    } catch(error) {
      if(pending.current!==job||job.signal.aborted)return;
      setFeedback({status:'error',title:error.title||'The file couldn’t be converted',
        description:error.title?error.message:'Try opening the file and saving a fresh copy, then choose it again.'});
    } finally {
      if(pending.current===job) {
        pending.current=null;
        setProgress(null);
      }
    }
  }

  function cancel() {
    const job=pending.current;
    if(!job)return;
    pending.current=null;
    job.abort();
    setProgress(null);
    setFeedback({status:'info',title:'Conversion canceled',description:'Your files are ready to try again.'});
    queueMicrotask(()=>document.getElementById('download')?.focus());
  }

  return <Theme theme={neutralTheme} mode="light">
    <section className="converter-shell" aria-label="PowerPoint converter">
      <Card className="converter" aria-busy={busy}>
        <FileInput id="files" label="Choose source files" isLabelHidden mode="dropzone"
          placeholder="Choose files or drop them here" controlClassName="file-drop"
          value={files.length?files:null} onChange={choose} isMultiple isDisabled={busy}
          aria-describedby="supported-files" accept=".png,.jpg,.jpeg,.webp,.pdf,.pptx"
          maxFiles={MAX_IMAGES} width="100%"/>
        <p className="formats" id="supported-files">{formats}</p>
        <div className="actions">
          <Switch label="Recover editable English text" value={includeText} onChange={setIncludeText}
            size="sm" isDisabled={busy}/>
          <Button id="download" className="download" label={busy?'Preparing PowerPoint…':'Download PowerPoint'}
            variant="primary" size="lg" endContent={<DownloadIcon/>}
            isDisabled={!busy&&!files.length} isLoading={busy} onClick={download}/>
        </div>
      </Card>
      {progress&&<div id="status" className="feedback status-progress" data-phase={progress.phase}>
        <div role="status"><p>{progress.message}</p>
          <ProgressBar label="Slide conversion progress" isLabelHidden
            isIndeterminate={!progress.total||progress.done===progress.total}
            value={progress.done} max={progress.total}/>
        </div>
        <Button id="cancel" label="Cancel" variant="secondary" size="sm" onClick={cancel}/>
      </div>}
      {feedback&&<>
        <div className="feedback" role={feedback.status==='error'?'alert':'status'}>
          <Banner status={feedback.status} title={feedback.title} description={feedback.description}/>
          {feedback.note&&<p className="completion-note">{feedback.note}</p>}
        </div>
        {feedback.slides&&(feedback.slides.length>1||feedback.note)&&
          <SlideDetails slides={feedback.slides} includeText={feedback.includeText}/>}
      </>}
      <div className="privacy">
        <LockIcon/>
        <div><strong>Private by design</strong><p>We never upload your files or save them to browser storage.</p></div>
      </div>
    </section>
  </Theme>;
}

createRoot(document.getElementById('converter-root')).render(<Converter/>);

