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
import { convertFiles, save, validateFiles } from './app.js';
import './style.css';

const formats='PNG, JPG, WebP, PDF or flattened PPTX · Up to 40 MB total';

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

function Converter() {
  const [files,setFiles]=useState([]);
  const [includeText,setIncludeText]=useState(false);
  const [progress,setProgress]=useState(null);
  const [feedback,setFeedback]=useState(null);
  const pending=useRef(false);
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
    pending.current=true;
    setFeedback(null);
    setProgress({message:'Reading your files…'});
    try {
      const result=await convertFiles(files,includeText,setProgress);
      save(result.file,result.name);
      setFiles([]);
      setFeedback({status:result.note?'info':'success',title:'Your PowerPoint is ready',
        description:result.description,note:result.note});
    } catch(error) {
      setFeedback({status:'error',title:error.title||'The file couldn’t be converted',
        description:error.title?error.message:'Try opening the file and saving a fresh copy, then choose it again.'});
    } finally {
      pending.current=false;
      setProgress(null);
    }
  }

  return <Theme theme={neutralTheme} mode="light">
    <section className="converter-shell" aria-label="PowerPoint converter">
      <Card className="converter" aria-busy={busy}>
        <FileInput id="files" label="Choose source files" isLabelHidden mode="dropzone"
          placeholder="Choose files or drop them here" controlClassName="file-drop"
          value={files.length?files:null} onChange={choose} isMultiple isDisabled={busy}
          aria-describedby="supported-files" accept=".png,.jpg,.jpeg,.webp,.pdf,.pptx"
          maxFiles={30} maxSize={40*1024*1024} width="100%"/>
        <p className="formats" id="supported-files">{formats}</p>
        <div className="actions">
          <Switch label="Recover editable English text" value={includeText} onChange={setIncludeText}
            size="sm" isDisabled={busy}/>
          <Button id="download" className="download" label={busy?'Preparing PowerPoint…':'Download PowerPoint'}
            variant="primary" size="lg" endContent={<DownloadIcon/>}
            isDisabled={!busy&&!files.length} isLoading={busy} onClick={download}/>
        </div>
      </Card>
      {progress&&<div id="status" className="feedback status-progress" role="status">
        <p>{progress.message}</p>
        <ProgressBar label="Slide conversion progress" isLabelHidden
          isIndeterminate={!progress.total||progress.done===progress.total}
          value={progress.done} max={progress.total}/>
      </div>}
      {feedback&&<div className="feedback" role={feedback.status==='error'?'alert':'status'}>
        <Banner status={feedback.status} title={feedback.title} description={feedback.description}/>
        {feedback.note&&<p className="completion-note">{feedback.note}</p>}
      </div>}
      <div className="privacy">
        <LockIcon/>
        <div><strong>Private by design</strong><p>We never upload your files or save them to browser storage.</p></div>
      </div>
    </section>
  </Theme>;
}

createRoot(document.getElementById('converter-root')).render(<Converter/>);

