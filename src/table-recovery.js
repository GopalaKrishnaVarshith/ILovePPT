const overlap=(a,b)=>Math.max(0,Math.min(a.x+a.w,b.x+b.w)-Math.max(a.x,b.x))*
  Math.max(0,Math.min(a.y+a.h,b.y+b.h)-Math.max(a.y,b.y));
const area=box=>box.w*box.h;
const channels=color=>[0,2,4].map(i=>parseInt(color.slice(i,i+2),16));
const rgbHex=values=>values.map(n=>n.toString(16).padStart(2,'0')).join('');
const contentKey=text=>text.normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu,'').toLowerCase();
const sameBaseline=(a,b)=>{
  // A small superscript or short word may have a different top, but still overlap the text band.
  const shared=Math.min(a.y+a.h,b.y+b.h)-Math.max(a.y,b.y);
  return shared>=Math.min(a.h,b.h)*.55&&Math.abs(a.y+a.h-b.y-b.h)<=Math.max(a.h,b.h)*.62;
};

function joinEdges(edges,minDistance) {
  const groups=[];
  for(const n of edges.sort((a,b)=>a-b)) {
    const previous=groups.at(-1);
    if(previous&&n-previous[0]<=minDistance)previous.push(n);
    else groups.push([n]);
  }
  return groups.map(list=>Math.round(list.reduce((a,b)=>a+b,0)/list.length));
}

let measure;
function textWidth(text,fontPx) {
  if(typeof OffscreenCanvas!=='undefined'){
    measure||=new OffscreenCanvas(1,1).getContext('2d');
    measure.font=fontPx+'px Arial';
    return measure.measureText(text).width;
  }
  return [...text].reduce((w,c)=>w+(c===' '? .29:/[.,:'iIl|]/.test(c)? .27:/[MWQO0@%]/.test(c)? .86:.60),0)*fontPx;
}

export function fitTableCell(box,items) {
  const accepted=[];
  const valid=items.filter(item=>item.text?.trim()&&contentKey(item.text)&&(item.confidence??100)>=52);
  const score=line=>(line.confidence??100)+Math.min(12,line.w/Math.max(1,line.h));
  const ordered=[...valid].sort((a,b)=>score(b)-score(a)||b.w-a.w);
  for(const item of ordered){
    const duplicate=accepted.some(other=>{
      if(!sameBaseline(item,other))return false;
      const shared=overlap(item,other),confidence=(other.confidence??100)-(item.confidence??100);
      return shared>=Math.min(area(item),area(other))*.58&&
        (confidence>=18||shared>=area(item)*.72||
          contentKey(other.text)===contentKey(item.text));
    });
    if(!duplicate)accepted.push(item);
  }
  const bands=[];
  for(const item of accepted.sort((a,b)=>a.y-b.y||a.x-b.x)){
    const band=bands.find(band=>sameBaseline(band[0],item));
    if(band)band.push(item);
    else bands.push([item]);
  }
  const lines=bands.map(band=>{
    const parts=band.sort((a,b)=>a.x-b.x);
    const x=parts[0].x,y=Math.min(...parts.map(line=>line.y));
    const w=Math.max(...parts.map(line=>line.x+line.w))-x,h=Math.max(...parts.map(line=>line.y+line.h))-y;
    let text=parts[0].text.trim();
    for(let i=1;i<parts.length;i++){
      const next=parts[i].text.trim();
      const glue=/^[,.;:%!?)]/.test(next)||/[(\-/]$/.test(text)||parts[i].x-(parts[i-1].x+parts[i-1].w)<h*.09;
      text+=(glue?'':' ')+next;
    }
    const largest=parts.reduce((a,b)=>a.w>b.w?a:b);
    return {...largest,x,y,w,h,text,baseline:Math.max(...parts.map(line=>line.y+line.h))};
  }).sort((a,b)=>a.baseline-b.baseline);
  if(!lines.length)return {lines,ownedText:[]};

  const left=Math.min(...lines.map(line=>line.x-box.x)),right=Math.min(...lines.map(line=>box.x+box.w-line.x-line.w));
  const nearCentered=lines.every(line=>{
    const delta=Math.abs(line.x-box.x-(box.x+box.w-line.x-line.w));
    return delta<=Math.max(4,box.w*.09)&&line.w<box.w*.95;
  });
  const fixedRight=Math.max(...lines.map(line=>line.x+line.w))-Math.min(...lines.map(line=>line.x+line.w))<4;
  const fixedLeft=Math.max(...lines.map(line=>line.x))-Math.min(...lines.map(line=>line.x))<4;
  const align=nearCentered?'ctr':lines.length>=2&&fixedRight&&!fixedLeft&&right<box.w*.12?'r':'l';
  const marginLeftPx=align==='ctr'?3:Math.max(2,left);
  const marginRightPx=align==='ctr'?3:Math.max(2,right<box.w*.12?right:3);
  const marginTopPx=Math.max(0,lines[0].y-box.y-lines[0].h*.18);

  for(let i=0;i<lines.length;i++){
    const line=lines[i],next=lines[i+1];
    const bound=next?next.baseline-line.baseline:box.y+box.h-line.y;
    const available=Math.max(1,bound);
    line.indentPx=align==='l'?Math.max(0,line.x-box.x-marginLeftPx):align==='r'?Math.max(0,box.x+box.w-line.x-line.w-marginRightPx):0;
    const availableWidth=Math.max(1,box.w-marginLeftPx-marginRightPx-line.indentPx);
    const target=Math.min(line.fontPx||line.h*1.18,line.h*1.05,available*.83);
    const actual=textWidth(line.text,Math.max(1,target));
    const fit=target*Math.min(1,availableWidth/Math.max(1,actual)*.965);
    // Keep the original pixels when the fitted PowerPoint text would be too small to read.
    if(fit<Math.max(5,line.h*.5))return {lines:[],ownedText:[],align,marginTopPx,marginLeftPx,marginRightPx};
    line.fontPx=fit;
    line.lineHeightPx=Math.min(available,fit*1.17);
    const previous=lines[i-1];
    line.spaceBeforePx=previous?Math.max(0,line.baseline-previous.baseline-previous.lineHeightPx):0;
  }
  return {lines,ownedText:accepted,align,marginTopPx,marginLeftPx,marginRightPx};
}

function cellFill(pixels,box) {
  const colors=new Map();
  for(let fy=.2;fy<.9;fy+=.15)for(let fx=.1;fx<1;fx+=.16){
    const i=(Math.floor(box.y+box.h*fy)*pixels.width+Math.floor(box.x+box.w*fx))*4;
    const values=[...pixels.data.subarray(i,i+3)];
    if(values.length===3){
      const color=rgbHex(values);
      colors.set(color,(colors.get(color)||0)+1);
    }
  }
  return [...colors].sort((a,b)=>b[1]-a[1])[0]?.[0]||'ffffff';
}

function recoveredInk(pixels,box,fill,line) {
  const background=channels(fill),colors=new Map();
  const x0=Math.max(box.x+1,Math.floor(line.x),0),y0=Math.max(box.y+1,Math.floor(line.y),0);
  const x1=Math.min(box.x+box.w-1,Math.ceil(line.x+line.w),pixels.width),y1=Math.min(box.y+box.h-1,Math.ceil(line.y+line.h),pixels.height);
  let total=0;
  for(let y=y0;y<y1;y+=2)for(let x=x0;x<x1;x+=2){
    const i=(y*pixels.width+x)*4,values=[pixels.data[i],pixels.data[i+1],pixels.data[i+2]];
    if(Math.max(...values.map((n,c)=>Math.abs(n-background[c])))<55)continue;
    const key=values.map(n=>n&0xf0).join(',');
    let bin=colors.get(key);
    if(!bin){bin={n:0,values};colors.set(key,bin);}
    bin.n++;total++;
  }
  const size=Math.max(1,(x1-x0)*(y1-y0)/4);
  if(total<Math.max(4,size*.035)||total/size>.78)return null;
  return rgbHex([...colors.values()].sort((a,b)=>b.n-a.n)[0].values);
}

function mayHaveUnmatchedText(pixels,box,fill,ownedText) {
  const background=channels(fill);
  let run=0;
  for(let y=box.y+4;y<box.y+box.h-4;y++){
    let count=0;
    for(let x=box.x+4;x<box.x+box.w-4;x+=2){
      if(ownedText.some(line=>x>=line.x-2&&x<line.x+line.w+2&&y>=line.y-2&&y<line.y+line.h+2))continue;
      const i=(y*pixels.width+x)*4;
      if(background.some((color,c)=>Math.abs(pixels.data[i+c]-color)>54))count++;
    }
    run=count>=3?run+1:0;
    if(run>=4)return true;
  }
  return false;
}

function tableCells(pixels,cluster,cols,rows,texts,ocrLines) {
  const w=cols.length-1,h=rows.length-1,cells=Array.from({length:h},()=>Array(w));
  const population=new Set();
  let coveredCount=0;
  for(let r=0;r<h;r++)for(let c=0;c<w;c++){
    if(cells[r][c])continue;
    const nativeBox={x:cols[c],y:rows[r],w:cols[c+1]-cols[c],h:rows[r+1]-rows[r]};
    let container=null,match=0;
    for(const shape of cluster) {
      const ratio=overlap(shape,nativeBox)/area(nativeBox);
      // When a small cell and a merged panel cover the same area, use the tightest match.
      if(ratio>match+.01||(ratio>=match-.01&&(!container||area(shape)<area(container)))){container=shape;match=ratio;}
    }
    if(match<.72)container=null;
    let span=1,rowSpan=1;
    if(container){
      const slack=Math.max(4,Math.min(nativeBox.w,nativeBox.h)*.09);
      const side=container.x+container.w,bottom=container.y+container.h;
      const startsHere=Math.abs(container.x-nativeBox.x)<=slack&&Math.abs(container.y-nativeBox.y)<=slack;
      if(startsHere&&side>cols[c+1]+slack&&Math.abs(bottom-rows[r+1])<=slack) {
        for(let t=c+1;t<w;t++) {
          const contender={x:cols[t],y:nativeBox.y,w:cols[t+1]-cols[t],h:nativeBox.h};
          if(cells[r][t]||side<cols[t+1]-slack||cluster.some(s=>s!==container&&overlap(s,contender)>area(contender)*.82&&area(s)<area(container)*.86))break;
          span++;
        }
        if(Math.abs(side-cols[c+span])>slack)span=1;
      }
      if(startsHere&&bottom>rows[r+1]+slack&&Math.abs(side-cols[c+1])<=slack) {
        for(let t=r+1;t<h;t++) {
          const contender={x:nativeBox.x,y:rows[t],w:nativeBox.w,h:rows[t+1]-rows[t]};
          if(cells[t][c]||bottom<rows[t+1]-slack||cluster.some(s=>s!==container&&overlap(s,contender)>area(contender)*.82&&area(s)<area(container)*.86))break;
          rowSpan++;
        }
        if(Math.abs(bottom-rows[r+rowSpan])>slack)rowSpan=1;
      }
    }
    const box={...nativeBox,w:cols[c+span]-cols[c],h:rows[r+rowSpan]-rows[r]};
    if(box.w<16||box.h<11)return null;
    const fill=container?.fill||cellFill(pixels,box);
    if(container){population.add(container);coveredCount+=span*rowSpan;}
    const inCell=line=>{
      if(!line.w||!line.h)return false;
      const centerX=line.x+line.w/2,centerY=line.y+line.h/2;
      return centerX>=box.x&&centerX<box.x+box.w&&centerY>=box.y&&centerY<box.y+box.h;
    };
    const known=texts.filter(line=>inCell(line)&&overlap(line,box)>=area(line)*.86);
    for(const line of ocrLines) {
      if(!inCell(line)||line.confidence<66||overlap(line,box)<area(line)*.86||
        known.some(item=>overlap(item,line)>area(line)*.75))continue;
      const color=recoveredInk(pixels,box,fill,line);
      if(color)known.push({...line,color});
    }
    const fit=fitTableCell(box,known);
    const needsOcr=mayHaveUnmatchedText(pixels,box,fill,fit.ownedText)||
      fit.ownedText.length>fit.lines.length||fit.lines.some(line=>(line.confidence??100)<83)||fit.lines.length>=4;
    cells[r][c]={fill,sourceBox:box,span:span>1?span:undefined,rowSpan:rowSpan>1?rowSpan:undefined,
      needsOcr,...fit};
    for(let k=c+1;k<c+span;k++)cells[r][k]={fill,lines:[],merged:true};
    for(let k=r+1;k<r+rowSpan;k++)cells[k][c]={fill,lines:[],vertMerged:true};
  }
  return {cells,coveredCount,distinct:population.size};
}

export function findTables(pixels,shapes,texts,ocrLines=texts,{allowRasterLabels=false}={}) {
  const seam=Math.max(2,Math.min(pixels.width,pixels.height)*.007);
  const candidates=shapes.filter(s=>s.fill&&s.w>pixels.width*.055&&s.h>pixels.height*.021&&
    (s.type==='rect'&&!s.vertices||s.vertices?.length<=8)&&
    !(s.w>pixels.width*.94&&s.h>pixels.height*.37));
  const used=new Set();
  const tables=[];
  for(const first of candidates) {
    if(used.has(first))continue;
    const cluster=[first];used.add(first);
    for(const item of cluster)for(const peer of candidates) {
      if(used.has(peer))continue;
      const ox=Math.min(item.x+item.w,peer.x+peer.w)-Math.max(item.x,peer.x);
      const oy=Math.min(item.y+item.h,peer.y+peer.h)-Math.max(item.y,peer.y);
      if((ox>=-seam&&ox<=seam&&oy>Math.min(item.h,peer.h)*.75)||
         (oy>=-seam&&oy<=seam&&ox>Math.min(item.w,peer.w)*.75)) {
        cluster.push(peer);used.add(peer);
      }
    }
    if(cluster.length<6)continue;
    const cols=joinEdges(cluster.flatMap(s=>[s.x,s.x+s.w]),seam*1.6);
    const rows=joinEdges(cluster.flatMap(s=>[s.y,s.y+s.h]),seam*1.6);
    if(cols.length<3||rows.length<3||cols.length>13||rows.length>19)continue;
    const x=cols[0],y=rows[0],w=cols.at(-1)-x,h=rows.at(-1)-y;
    if(w<pixels.width*.22||h<pixels.height*.17)continue;
    const grid=tableCells(pixels,cluster,cols,rows,texts,ocrLines);
    if(!grid)continue;
    const {cells,coveredCount,distinct}=grid,count=(cols.length-1)*(rows.length-1);
    const recovered=cells.flat().filter(cell=>cell.lines.length).length;
    const textEvidence=recovered>=2||allowRasterLabels&&coveredCount/count>=.9&&distinct/count>=.72;
    const minimumCoverage=recovered>=3?.63:.74;
    if(coveredCount/count<minimumCoverage||distinct/count<.51||!textEvidence||
      w<pixels.width*.35&&(coveredCount/count<.85||recovered<4))continue;
    tables.push({kind:'table',x,y,w,h,cells,
      ownedText:cells.flat().flatMap(cell=>cell.ownedText||[]),
      cols:cols.slice(1).map((v,i)=>v-cols[i]),rows:rows.slice(1).map((v,i)=>v-rows[i]),name:'Recovered table'});
  }
  return tables.sort((a,b)=>area(b)-area(a));
}
export function findTable(...args) {
  return findTables(...args)[0]??null;
}
