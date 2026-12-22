import { canvasFromPixels } from './layers.js';
import { paintShape } from './shape-drawing.js';
import { textLayout } from './text-recovery.js';

function paintText(ctx,line,fit=true) {
  const font=(size,style=line)=>(style.italic?'italic ':'')+(style.bold?'bold ':'')+size+'px "'+(line.font||'Arial')+'"';
  const text=fit&&!Number.isFinite(line.baselinePx)?textLayout(line,size=>{
    ctx.font=font(size);
    return ctx.measureText(line.text).width;
  }):line;
  ctx.textBaseline='alphabetic';
  ctx.textAlign=text.align==='center'?'center':'left';
  let x=(text.powerPointLeft??text.x)+(text.align==='center'?text.w/2:0);
  const y=text.baselinePx??(line.y+line.h*.90);
  const runs=text.runs||[text];
  for(const run of runs) {
    ctx.font=font(text.fontPx||text.h,run);
    ctx.fillStyle='#'+(run.color||'191621');
    if('letterSpacing' in ctx)ctx.letterSpacing=(run.characterSpacingPx||0)+'px';
    ctx.fillText(run.text,x,y);
    if(runs.length>1)x+=ctx.measureText(run.text).width;
  }
}

function paintTable(ctx,table,details) {
  let y=table.y;
  for(const [i,row] of table.cells.entries()) {
    let x=table.x;
    for(const [j,cell] of row.entries()) {
      const w=table.cols[j];
      if(!cell.merged&&!cell.vertMerged) {
        const width=table.cols.slice(j,j+(cell.span||1)).reduce((a,b)=>a+b,0);
        const height=table.rows.slice(i,i+(cell.rowSpan||1)).reduce((a,b)=>a+b,0);
        const detail=details.find(item=>item.tableX===table.x&&item.tableY===table.y&&item.row===i&&item.col===j);
        if(detail)ctx.drawImage(detail.layer,x,y,width,height);
        else {
          ctx.fillStyle='#'+(cell.fill||'ffffff');
          ctx.fillRect(x,y,width,height);
        }
        ctx.lineWidth=1;
        ctx.strokeStyle='#fff';
        ctx.strokeRect(x,y,width,height);
        for(const line of cell.lines) paintText(ctx,line,false);
      }
      x+=w;
    }
    y+=table.rows[i];
  }
}

export function measureDifference(source,rendered,width,height,lettering) {
  let error=0,strong=0,edge=0,edges=0;
  const columns=Math.ceil(width/20),rows=Math.ceil(height/20);
  const tiles=new Float64Array(columns*rows),counts=new Uint16Array(tiles.length);
  const luma=(data,i)=>(data[i]+data[i+1]*2+data[i+2])/4;
  for(let y=0;y<height;y++) for(let x=0;x<width;x++) {
    const i=(y*width+x)*4,tile=Math.floor(y/20)*columns+Math.floor(x/20);
    const weight=lettering?.[y*width+x] ? .30 : 1;
    const difference=weight*Math.max(Math.abs(source[i]-rendered[i]),Math.abs(source[i+1]-rendered[i+1]),Math.abs(source[i+2]-rendered[i+2]));
    error+=difference;
    if(difference>38) strong++;
    tiles[tile]+=difference;
    counts[tile]++;
    if(x&&y) {
      const before=luma(source,i),after=luma(rendered,i);
      for(const prior of [i-4,i-width*4]) {
        edge+=weight*Math.abs(before-luma(source,prior)-after+luma(rendered,prior));
        edges++;
      }
    }
  }
  const size=width*height;
  const local=Math.max(...tiles.map((value,i)=>value/counts[i]));
  return {error:error/size+.3*edge/Math.max(1,edges),strong:strong/size,local};
}

// Small typography and soft effects are approximated by the browser. Reserve rejection
// for substantial pixel loss or a visibly changed region, then compare safe candidates.
export const preservesSource=score=>score.error<=12&&score.strong<=.12&&score.local<=92;

export function preferEditable(baseScore,newScore,addedShapes) {
  if(!preservesSource(newScore))return false;
  if(!preservesSource(baseScore))return true;
  return newScore.error<baseScore.error-.2||
    (addedShapes>=5&&newScore.error<=baseScore.error+2&&newScore.local<=baseScore.local+24);
}

export function acceptsReconstruction(score,{objects}) {
  if(preservesSource(score))return true;
  // The preview draws table text at the source position, while PowerPoint
  // resolves margins internally. Allow a larger isolated text mismatch.
  return objects.some(o=>o.kind==='table')&&score.error<=9&&score.strong<=.055&&score.local<=118;
}

export function compareToSource(canvas) {
  const scale=Math.min(1,520/Math.max(canvas.width,canvas.height));
  const width=Math.max(1,Math.round(canvas.width*scale)),height=Math.max(1,Math.round(canvas.height*scale));
  const surface=new OffscreenCanvas(width,height),ctx=surface.getContext('2d',{willReadFrequently:true});
  ctx.drawImage(canvas,0,0,width,height);
  const source=ctx.getImageData(0,0,width,height).data;
  return ({objects,background,backgroundColor,texts})=>{
    ctx.setTransform(1,0,0,1,0,0);
    ctx.fillStyle='#'+(backgroundColor||'ffffff');
    ctx.fillRect(0,0,width,height);
    ctx.scale(width/canvas.width,height/canvas.height);
    if(!backgroundColor) {
      const base=background.data?canvasFromPixels(background):background;
      ctx.drawImage(base,0,0,canvas.width,canvas.height);
    }
    const cellDetails=objects.filter(object=>object.kind==='tableDetail');
    for(const object of objects) {
      if(object.kind==='shape') paintShape(ctx,object);
      else if(object.kind==='table') paintTable(ctx,object,cellDetails);
      else if(object.layer&&object.kind!=='tableDetail') ctx.drawImage(object.layer,object.x,object.y,object.w,object.h);
    }
    for(const line of texts) paintText(ctx,line);
    // Different fonts and baselines can move a letter several pixels. Discount
    // that error only within the small regions with replacement text in the deck.
    const lettering=new Uint8Array(width*height);
    const mark=({x,y,w,h})=>{
      const left=Math.max(0,Math.floor((x-2)*width/canvas.width));
      const right=Math.min(width,Math.ceil((x+w+4)*width/canvas.width));
      const top=Math.max(0,Math.floor((y-3)*height/canvas.height));
      const bottom=Math.min(height,Math.ceil((y+h+3)*height/canvas.height));
      if(right>left)for(let row=top;row<bottom;row++)lettering.fill(1,row*width+left,row*width+right);
    };
    for(const line of texts) mark(line);
    for(const object of objects) if(object.kind==='table')
      for(const row of object.cells)for(const cell of row)for(const line of cell.lines)mark(line);
    return measureDifference(source,ctx.getImageData(0,0,width,height).data,width,height,lettering);
  };
}
