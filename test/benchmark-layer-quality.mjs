// Local benchmark. Put candidate PPTXs in test-output before running.
// node test/benchmark-layer-quality.mjs [--render] [--probe] [--only public|supplied]
//   [--public-suffix -layer-up] [--supplied-prefix layer-up-] [--render-dir directory]
//   --gate requires a fresh public PowerPoint render and checks all release thresholds.
//   --supplied-manifest points to a local array of {name, source, expect, moveProbe?}.
// --render uses desktop PowerPoint on Windows. Python 3 is required for
// OOXML inspection; Pillow and NumPy enable optional visual comparisons.
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const args=process.argv.slice(2);
const option=(name,fallback)=>args.includes(name)?args[args.indexOf(name)+1]:fallback;
const root=resolve(option('--root','test-output'));
const publicDir=resolve(root,'market-public-bench');
const renders=resolve(option('--render-dir',resolve(root,'quality-benchmark')));
const publicSuffix=option('--public-suffix','-layer-up');
const suppliedPrefix=option('--supplied-prefix','layer-up-');
const only=option('--only','all');
const shouldRender=args.includes('--render');
const shouldProbe=args.includes('--probe');
const shouldGate=args.includes('--gate');
const publicCase=(name,expect,highlights)=>({
  name,public:true,expect,highlights,
  source:resolve(publicDir,name+'-source.webp'),
  candidate:resolve(publicDir,name+publicSuffix+'.pptx'),
  reference:resolve(publicDir,name+'.pptx'),
  before:resolve(publicDir,name+'-iloveppt.pptx'),
  referenceRender:resolve(publicDir,name+'-render.png'),
  beforeRender:resolve(publicDir,name+'-iloveppt-render.png')
});
const suppliedManifest=resolve(option('--supplied-manifest',resolve(root,'supplied-benchmark.json')));
function suppliedCases() {
  if(!existsSync(suppliedManifest)) {
    if(only==='supplied')throw Error('Create a local supplied benchmark manifest and pass --supplied-manifest.');
    return [];
  }
  return JSON.parse(readFileSync(suppliedManifest,'utf8')).map(entry=>{
    const {name,expect,source,moveProbe,highlights}=entry;
    if(!/^[a-zA-Z0-9_-]+$/.test(name)||!Array.isArray(expect)||typeof source!=='string') {
      throw Error('Each supplied benchmark case needs a simple name, a source path, and expected objects.');
    }
    const stem=resolve(root,suppliedPrefix+name);
    return {
      name,expect,highlights,moveProbe,source:resolve(dirname(suppliedManifest),source),
      candidate:stem+'.pptx',candidateRender:stem+'-original.png',before:resolve(root,'graphics-gap-'+name+'.pptx')
    };
  });
}
const cases=[
  publicCase('nlm-bench-1-solar-grid',[
    ['Left panel can be recolored','fill',[.18,.41],.125,.28],
    ['Center panel can be recolored','fill',[.50,.41],.125,.28],
    ['Right panel can be recolored','fill',[.82,.41],.125,.28],
    ['Forecast badge is a separate shape','fill',[.82,.10],.02,.08]
  ],['Grid-Scale Solar Storage Overview','Q4 2024 Target: 420 GWh','31.5%','86.4%','6.8%','Peak Load Shaving','5.4 Years']),
  publicCase('nlm-bench-2-clinical-workflow',[
    ['First panel can be recolored','fill',[.18,.40],.125,.27],
    ['Second panel can be recolored','fill',[.50,.40],.125,.27],
    ['Third panel can be recolored','fill',[.81,.40],.125,.27],
    ['Accuracy card is a separate shape','fill',[.78,.80],.043,.115],
    ['Long blue chart bar is a separate shape','fill',[.29,.855],.003,.028]
  ],['Emergency Triage: Intake to Discharge','Wait Time: 18 min','Rapid Vitals Capture','Clinican Review','Bed Assignment','94.2% Acuracy','Target Window: 3–12 minutes']),
  publicCase('nlm-bench-3-cold-chain',[
    ['Chart panel can be recolored','fill',[.23,.57],.215,.39],
    ['Controls panel can be recolored','fill',[.77,.57],.175,.29],
    ['Longest green chart bar is a separate shape','fill',[.27,.329],.008,.035],
    ['Total spend badge is a separate shape','fill',[.87,.112],.007,.04]
  ],['Cold-Chain Freight: Annual Cost Breakdown','Total Spend: $11.4M','$4.8M','$3.2M','$2.1M','$1.3M','On-Time Delivry: 91%']),
  ...(only==='public'?[]:suppliedCases())
].filter(c=>only==='all'||(only==='public'?c.public:only==='supplied'&&!c.public));

if(!cases.length)throw Error('Choose --only all, public, or supplied.');
if(shouldGate&&(only!=='public'||!shouldRender))throw Error('--gate requires --only public --render.');
if(shouldRender&&process.platform!=='win32')throw Error('--render needs desktop PowerPoint on Windows.');
if(shouldProbe&&!shouldRender)throw Error('--probe needs --render so the benchmark can compare fresh PowerPoint renders.');
mkdirSync(renders,{recursive:true});
const jobs=[];
for(const item of cases) {
  for(const variant of ['candidate','before','reference']) {
    if(!item[variant]||!existsSync(item[variant]))continue;
    if(shouldRender) {
      const out=resolve(renders,item.name+'--'+variant+'.png');
      item[variant+'Render']=out;
      const test=shouldProbe&&variant==='candidate'?item.moveProbe:undefined;
      if(test) {
        const editOut=resolve(renders,item.name+'--edit.png');
        const statusOut=resolve(renders,item.name+'--edit.json');
        item.probe={...test,editOut,statusOut};
      }
      jobs.push({src:item[variant],out,probe:item.probe&&variant==='candidate'?item.probe:undefined});
    }
  }
}

function run(command,args,input) {
  const result=spawnSync(command,args,{encoding:'utf8',input,maxBuffer:8*1024*1024,windowsHide:true});
  if(result.error)throw result.error;
  if(result.status!==0)throw Error(result.stderr||result.stdout||command+' exited '+result.status);
  if(result.stderr)process.stderr.write(result.stderr);
  return result.stdout;
}
if(jobs.length) {
  const ps=String.raw`
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
[Console]::InputEncoding=[System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.IO.Compression.FileSystem
$batch=[Console]::In.ReadToEnd() | ConvertFrom-Json
$ppt=New-Object -ComObject PowerPoint.Application
function Get-Part($archive,$path) {
  $reader=[System.IO.StreamReader]::new($archive.GetEntry($path).Open())
  try { [xml]$reader.ReadToEnd() }finally{$reader.Dispose()}
}
function Set-Background($slide,$path) {
  $zip=[System.IO.Compression.ZipFile]::OpenRead($path)
  try {
    $xml=Get-Part $zip 'ppt/slides/slide1.xml'
    $bg=$xml.SelectSingleNode("//*[local-name()='bg']")
    if(!$bg){return}
    $slide.FollowMasterBackground=0
    $solid=$bg.SelectSingleNode(".//*[local-name()='solidFill']/*[local-name()='srgbClr']")
    if($solid){
      $n=[Convert]::ToInt32($solid.GetAttribute('val'),16)
      $slide.Background.Fill.Solid()
      $slide.Background.Fill.ForeColor.RGB=(($n -band 255)*65536)+($n -band 65280)+(($n -shr 16) -band 255)
      return
    }
    $blip=$bg.SelectSingleNode(".//*[local-name()='blip']")
    if(!$blip){return}
    $id=$blip.GetAttribute('embed','http://schemas.openxmlformats.org/officeDocument/2006/relationships')
    $rels=Get-Part $zip 'ppt/slides/_rels/slide1.xml.rels'
    $target=($rels.DocumentElement.ChildNodes | Where-Object Id -EQ $id | Select-Object -First 1).Target
    if($target.StartsWith('/')){$target=$target.TrimStart('/')}
    elseif($target.StartsWith('../')){$target='ppt/'+$target.Substring(3)}
    else {return}
    $picturePath=[System.IO.Path]::ChangeExtension($path,[System.IO.Path]::GetExtension($target))
    try {
      [System.IO.Compression.ZipFileExtensions]::ExtractToFile($zip.GetEntry($target),$picturePath,$true)
      $slide.Background.Fill.UserPicture($picturePath)
    } finally {
      if(Test-Path -LiteralPath $picturePath){Remove-Item -LiteralPath $picturePath}
    }
  } finally {$zip.Dispose()}
}
foreach($job in $batch){
  $temp=Join-Path ([System.IO.Path]::GetTempPath()) (([guid]::NewGuid()).ToString()+'.pptx')
  try {
    Copy-Item -LiteralPath $job.src -Destination $temp
    $p=$ppt.Presentations.Open($temp,-1,0,0)
    try{
      $w=$p.PageSetup.SlideWidth
      $h=$p.PageSetup.SlideHeight
      $scale=1600.0/[Math]::Max($w,$h)
      $slide=$p.Slides.Item(1)
      $slide.Export($job.out,'PNG',[int]($w*$scale),[int]($h*$scale))
    }finally{$p.Close()}
    # Reopen the slide in a fresh editable deck. This avoids changing the
    # source PPTX and works where COM-opened files are read-only.
    if($job.probe){
      $p=$ppt.Presentations.Add(0)
      try {
        $p.PageSetup.SlideWidth=$w
        $p.PageSetup.SlideHeight=$h
        [void]$p.Slides.InsertFromFile($temp,0,1,1)
        $slide=$p.Slides.Item(1)
        Set-Background $slide $temp
        $test=$job.probe
        $px=$test.point[0]*$w
        $py=$test.point[1]*$h
        $shape=$null
        $smallest=[double]::MaxValue
        for($i=1;$i -le $slide.Shapes.Count;$i++) {
          $item=$slide.Shapes.Item($i)
          $area=$item.Width*$item.Height/($w*$h)
          $type=[int]$item.Type
          $matchType=switch($test.mode){
            'picture'{$type -eq 11 -or $type -eq 13}
            'shape'{($type -eq 1 -or $type -eq 5) -and $item.HasTextFrame -ne 0 -and $item.TextFrame.HasText -eq 0}
            'table'{$item.HasTable -eq -1}
          }
          if($matchType -and $area -ge $test.area[0] -and $area -le $test.area[1] -and $area -lt $smallest -and
            $item.Left -le $px -and $item.Top -le $py -and ($item.Left+$item.Width) -ge $px -and ($item.Top+$item.Height) -ge $py){
            $shape=$item
            $smallest=$area
          }
        }
        if($shape) {
          $status=@{matched=$true;type=[int]$shape.Type;recolored=[bool]$test.recolor}
          if($test.mode -eq 'table'){
            $cell=$shape.Table.Cell(2,2).Shape
            $cell.TextFrame.TextRange.Text='Benchmark cell'
            $cell.Fill.Solid()
            $cell.Fill.ForeColor.RGB=65535
            $status.cellTextChanged=$cell.TextFrame.TextRange.Text -eq 'Benchmark cell'
            $status.cellFillChanged=$cell.Fill.ForeColor.RGB -eq 65535
          } else {
            if($test.shift[0]){$shape.Left+=$test.shift[0]*$w}
            if($test.shift[1]){$shape.Top+=$test.shift[1]*$h}
            if($test.recolor){$shape.Fill.Solid();$shape.Fill.ForeColor.RGB=65535}
          }
          $slide.Export($test.editOut,'PNG',[int]($w*$scale),[int]($h*$scale))
          $status | ConvertTo-Json -Compress | Set-Content -Encoding UTF8 -LiteralPath $test.statusOut
        } else {
          @{matched=$false} | ConvertTo-Json -Compress | Set-Content -Encoding UTF8 -LiteralPath $test.statusOut
        }
      }finally{$p.Saved=-1; $p.Close()}
    }
  }finally{
    if(Test-Path -LiteralPath $temp){Remove-Item -LiteralPath $temp}
  }
}
`;
  run('powershell.exe',['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(ps,'utf16le').toString('base64')],JSON.stringify(jobs));
}

const python=String.raw`
import json, math, re, sys, unicodedata
from pathlib import Path
from xml.etree import ElementTree as E
from zipfile import ZipFile
try:
    import numpy as np
    from PIL import Image, ImageOps
except ImportError:
    np = None

NS={'a':'http://schemas.openxmlformats.org/drawingml/2006/main',
    'p':'http://schemas.openxmlformats.org/presentationml/2006/main'}

def tidy(text):
    return re.sub(r'[^\w%$]+',' ',unicodedata.normalize('NFKC',text).casefold()).strip()

def paragraph_text(node):
    text = ''.join(''.join(item.itertext()) if item.tag.endswith('}t') else
                   ' ' if item.tag.endswith('}br') else ''
                   for child in node for item in child.iter())
    return ' '.join(text.split())

def strict_hit(phrase, paragraphs):
    # Match word boundaries inside one editable paragraph, without case or
    # Unicode punctuation normalization. A phrase may span runs of one line.
    verbatim = ' '.join(phrase.split())
    pattern = r'(?<!\w)' + re.escape(verbatim) + r'(?!\w)'
    return bool(verbatim) and any(re.search(pattern, text) for text in paragraphs)

def read_shapes(deck):
    with ZipFile(deck) as z:
        slide=E.fromstring(z.read('ppt/slides/slide1.xml'))
        size=E.fromstring(z.read('ppt/presentation.xml')).find('p:sldSz',NS)
        width,height=(int(size.attrib[k]) for k in ('cx','cy'))
    items=[]
    def walk(parent, tx=0,ty=0,sx=1,sy=1):
        for node in parent:
            kind=node.tag.split('}')[-1]
            if kind=='grpSp':
                form=node.find('p:grpSpPr/a:xfrm',NS)
                if form is not None:
                    def pair(tag,keys):
                        data=form.find('a:'+tag,NS).attrib
                        return tuple(float(data[k]) for k in keys)
                    (px,py),(pw,ph)=pair('off',('x','y')),pair('ext',('cx','cy'))
                    (cx,cy),(cw,ch)=pair('chOff',('x','y')),pair('chExt',('cx','cy'))
                    ax,ay=pw/(cw or 1),ph/(ch or 1)
                    walk(node,tx+sx*(px-cx*ax),ty+sy*(py-cy*ay),sx*ax,sy*ay)
                else: walk(node,tx,ty,sx,sy)
                continue
            if kind not in ('sp','pic','cxnSp','graphicFrame'): continue
            prop=node.find('p:spPr',NS)
            transform=node.find('p:xfrm',NS) if kind=='graphicFrame' else node.find('p:spPr/a:xfrm',NS)
            if transform is None: continue
            off,ext=transform.find('a:off',NS),transform.find('a:ext',NS)
            if off is None or ext is None:continue
            x,y=(float(off.attrib.get(k,0)) for k in ('x','y'))
            w,h=(float(ext.attrib.get(k,0)) for k in ('cx','cy'))
            box=[(tx+sx*x)/width,(ty+sy*y)/height,sx*w/width,sy*h/height]
            text=' '.join(t.text or '' for t in node.findall('.//a:t',NS)).strip()
            # A textbox with a fill is typography metadata here, not a panel.
            geom=None if prop is None else prop.find('a:prstGeom',NS)
            fill=bool(prop is not None and (prop.find('a:solidFill',NS) is not None or prop.find('a:gradFill',NS) is not None))
            stroke=bool(prop is not None and prop.find('a:ln/a:solidFill',NS) is not None)
            picture=kind=='pic' or bool(prop is not None and prop.find('a:blipFill',NS) is not None)
            table=node.find('.//a:tbl',NS)
            if table is not None:
                cells=table.findall('a:tr/a:tc',NS)
                dimensions=[len(table.findall('a:tr',NS)),len(table.findall('a:tblGrid/a:gridCol',NS))]
            else: cells=[]; dimensions=None
            paragraphs=[paragraph_text(p) for p in node.findall('p:txBody/a:p',NS)]
            paragraphs.extend(paragraph_text(p) for cell in cells for p in cell.findall('a:txBody/a:p',NS))
            items.append(dict(kind=kind,box=box,text=text,paragraphs=paragraphs,picture=picture,fill=fill,stroke=stroke,
                rounded=geom is not None and geom.get('prst')=='roundRect',table=dimensions,
                cells=len(cells),textCells=sum(bool(c.findall('.//a:t',NS)) for c in cells)))
    walk(slide.find('.//p:spTree',NS))
    return items

def iou(a,b):
    overlap=max(0,min(a[0]+a[2],b[0]+b[2])-max(a[0],b[0]))*max(0,min(a[1]+a[3],b[1]+b[3])-max(a[1],b[1]))
    return overlap/max(1e-9,a[2]*a[3]+b[2]*b[3]-overlap)

def assess(items,expect,highlights):
    shapes=[s for s in items if s['kind'] in ('sp','cxnSp') and not s['text'] and not s['picture']]
    texts=[s for s in items if s['text'] and s['kind']=='sp']
    pics=[s for s in items if s['picture']]
    tables=[s for s in items if s['table']]
    def task(test):
        label,mode,(px,py),low,high=test
        def match(s):
            x,y,w,h=s['box']; area=w*h
            contains=x-.012<=px<=x+w+.012 and y-.012<=py<=y+h+.012
            if not contains or not low<=area<=high:return False
            if mode in ('one-picture','picture'):return s['picture']
            if mode=='table':return s['table'] and min(s['table'])>=2
            if s not in shapes:return False
            if mode=='fill':return s['fill']
            if mode=='outline':return s['stroke']
            return mode=='rounded' and s['rounded'] and s['fill']
        matches=[s for s in items if match(s)]
        if mode=='one-picture':return label,len(matches)==1 and len(pics)==1
        return label,bool(matches)
    spans=[tidy(s['text']) for s in texts+tables]
    editable=' '.join(spans)
    hits={phrase:bool(tidy(phrase)) and (' '+tidy(phrase)+' ') in (' '+editable+' ') for phrase in highlights}
    paragraphs=[p for s in texts+tables for p in s['paragraphs']]
    strict={phrase:strict_hit(phrase,paragraphs) for phrase in highlights}
    duplicates=sum(1 for i,a in enumerate(texts) for b in texts[i+1:]
        if tidy(a['text'])==tidy(b['text']) and iou(a['box'],b['box'])>.45)
    return dict(nativeGraphics=len(shapes),editableFills=sum(s['fill'] for s in shapes),editableOutlines=sum(s['stroke'] for s in shapes),
        textBoxes=len(texts),pictures=len(pics),fullSlidePictures=sum(s['box'][2]*s['box'][3]>.91 for s in pics),
        nativeTables=[s['table'] for s in tables],tableCells=sum(s['cells'] for s in tables),cellsWithEditableText=sum(s['textCells'] for s in tables),
        overlappingDuplicateTextPairs=duplicates,taskChecks=dict(map(task,expect)),
        exactEditablePhrases=hits,normalizedEditablePhrases=hits,strictEditablePhrases=strict)

def visual(source,render):
    if np is None:return {'skipped':'Install Pillow and NumPy for visual scores'}
    if not source or not render or not Path(source).exists() or not Path(render).exists():
        return {'skipped':'Source or render missing; pass --render for fresh exports'}
    with Image.open(source) as obj: src=ImageOps.exif_transpose(obj).convert('RGB')
    with Image.open(render) as obj: out=obj.convert('RGB')
    if abs((src.width/src.height)/(out.width/out.height)-1)>.02:return {'skipped':'Source and rendered aspect ratios differ by more than 2%'}
    factor=min(1.0,1280/max(src.size))
    size=tuple(max(1,round(v*factor)) for v in src.size)
    a,b=(np.asarray(img.resize(size,Image.Resampling.LANCZOS),dtype=np.float32) for img in (src,out))
    diff=np.abs(a-b); mse=np.mean(diff**2)
    # Windowed luminance SSIM. Block averages prevent blank page area from
    # hiding all local layout damage, while PSNR remains a color error measure.
    weights=np.array([.2126,.7152,.0722],dtype=np.float32)
    g1,g2=a@weights,b@weights
    h,w=g1.shape
    n=8
    def blocks(g):
        return g[:h//n*n,:w//n*n].reshape(h//n,n,w//n,n).transpose(0,2,1,3).reshape(-1,n*n)
    ss=None
    if h>=n and w>=n:
        f1,f2=blocks(g1),blocks(g2)
        u1,u2=f1.mean(1),f2.mean(1)
        v1,v2=f1.var(1),f2.var(1)
        cov=((f1-u1[:,None])*(f2-u2[:,None])).mean(1)
        c1,c2=(255*.01)**2,(255*.03)**2
        ss=((2*u1*u2+c1)*(2*cov+c2)/((u1**2+u2**2+c1)*(v1+v2+c2))).mean()
    return dict(psnrDb=round(10*math.log10(255**2/float(mse)),2) if mse else None,
        identicalPixels=not bool(mse),ssim=round(float(ss),4) if ss is not None else None,
        meanAbsRgb=round(float(diff.mean()),2),pctPixelsOver32=round(float((diff.max(2)>32).mean())*100,2))

def edit_probe(test,original):
    status=json.loads(Path(test['statusOut']).read_text(encoding='utf-8-sig'))
    if not status['matched'] or not test.get('sample') or np is None:return status
    def load(path):
        with Image.open(path) as im:return np.asarray(im.convert('RGB')).astype('float32')
    before,after=load(original),load(test['editOut'])
    h,w=before.shape[:2]
    x,y,rx,ry=test['sample']
    bounds=(slice(round(y*h),round((y+ry)*h)),slice(round(x*w),round((x+rx)*w)))
    expected=np.asarray(test['expected'],dtype='float32')
    before_error=float(np.abs(before[bounds]-expected).mean())
    after_error=float(np.abs(after[bounds]-expected).mean())
    status.update(vacatedPatchErrorBefore=round(before_error,2),vacatedPatchErrorAfter=round(after_error,2),
        cleanVacatedPatch=after_error<=25 and after_error < before_error*.5)
    if test.get('recolor'):
        px,py=test['recolor']
        rgb=after[round(py*h),round(px*w)].astype('int').tolist()
        status.update(recolorPixel=rgb,recolorVisible=rgb[0]>=220 and rgb[1]>=220 and rgb[2]<=45)
    return status

results=[]
for case in json.load(sys.stdin):
    result={'fixture':case['name']}
    for variant in ('candidate','before','reference'):
        deck=case.get(variant)
        if deck and Path(deck).is_file():
            result[variant]=assess(read_shapes(deck),case['expect'],case.get('highlights',[]))
            result[variant]['visual']=visual(case.get('source'),case.get(variant+'Render'))
    if 'candidate' not in result:result['candidate']={'skipped':'Candidate PPTX missing'}
    elif case.get('probe'):
        result['candidate']['powerPointEditProbe']=edit_probe(case['probe'],case['candidateRender'])
    results.append(result)
print(json.dumps(results,ensure_ascii=True,indent=2))
`;
const json=run('python',['-X','utf8','-c',python],JSON.stringify(cases));
process.stdout.write(json);
if(shouldGate) {
  const results=JSON.parse(json);
  const candidates=results.map(item=>item.candidate);
  const normalized=candidates.flatMap(item=>Object.values(item.normalizedEditablePhrases??{}));
  const strict=candidates.flatMap(item=>Object.values(item.strictEditablePhrases??{}));
  const graphics=candidates.flatMap(item=>Object.values(item.taskChecks??{}));
  const ssim=candidates.map(item=>item.visual?.ssim);
  const mean=ssim.length===3&&ssim.every(Number.isFinite)
    ? ssim.reduce((sum,score)=>sum+score,0)/ssim.length : null;
  const passed=results.length===3&&normalized.length===21&&normalized.every(Boolean)
    &&strict.length===21&&strict.every(Boolean)&&graphics.length===13&&graphics.every(Boolean)
    &&mean!==null&&mean>=0.9335&&candidates.every(item=>item.overlappingDuplicateTextPairs===0);
  const score=items=>items.filter(Boolean).length+'/'+items.length;
  console.error(`PowerPoint release gate ${passed?'passed':'failed'}. Normalized ${score(normalized)}, strict ${score(strict)}, graphics ${score(graphics)}, mean SSIM ${mean?.toFixed(5)??'missing'}.`);
  if(!passed)process.exitCode=1;
}
