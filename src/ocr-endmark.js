const at=({width,data},x,y)=>{
  const i=(y*width+x)*4;
  return [data[i],data[i+1],data[i+2]];
};
const delta=(a,b)=>Math.max(Math.abs(a[0]-b[0]),Math.abs(a[1]-b[1]),Math.abs(a[2]-b[2]));
const luminance=([r,g,b])=>(77*r+150*g+29*b)/256;
const median=values=>[...values].sort((a,b)=>a-b)[values.length>>1];

export function excludeDecorativePrefix(line,objects) {
  const match=line.text.match(/^[(\[|]\s+(?=\p{L})/u);
  if(!match||line.text.endsWith(')')||line.text.endsWith(']')||!line.inkBoxes||line.inkBoxes.length<5)return line;
  const [first,...inkBoxes]=line.inkBoxes;
  const {x,y,w,h}=first;
  const glyphHeight=median(inkBoxes.map(box=>box.h));
  const right=x+w;
  if(h<glyphHeight*1.7||inkBoxes[0].x-right<glyphHeight*.4)return line;
  const isAccent=objects.some(shape=>shape.name==='Recovered callout accent'&&
    Math.min(right,shape.x+shape.w)-Math.max(x,shape.x)>=w*.55&&
    Math.min(y+h,shape.y+shape.h)-Math.max(y,shape.y)>=h*.72);
  if(!isAccent)return line;
  const left=Math.min(...inkBoxes.map(box=>box.x)),top=Math.min(...inkBoxes.map(box=>box.y));
  const end=Math.max(...inkBoxes.map(box=>box.x+box.w)),bottom=Math.max(...inkBoxes.map(box=>box.y+box.h));
  return {...line,text:line.text.slice(match[0].length),x:left,y:top,w:end-left,h:bottom-top,
    fontPx:Math.max(6,Math.round((bottom-top)*1.22)),inkBoxes};
}

export function recoverTerminalPeriod(pixels,line) {
  if(line.confidence<82||line.h<9||!/[\p{L}]$/u.test(line.text)||!line.inkBoxes?.length)return line;
  const symbols=line.inkBoxes.slice(-5).filter(b=>b.w>=2&&b.h>=line.h*.42);
  if(symbols.length<3)return line;
  const {width,height}=pixels,last=symbols.at(-1);
  const right=Math.max(line.x+line.w,last.x+last.w),glyphHeight=median(symbols.map(b=>b.h));
  const baseline=median(symbols.map(b=>b.y+b.h));
  const xa=right,xb=right+Math.max(7,Math.ceil(glyphHeight*.67)),
    ya=Math.floor(baseline-glyphHeight*.49),yb=Math.ceil(baseline+glyphHeight*.44);
  if(xb+3>=width||xa<2||ya<2||yb+2>=height)return line;

  const edge=[];
  for(let x=xa;x<xb;x++)edge.push(at(pixels,x,ya-1),at(pixels,x,yb));
  const background=[0,1,2].map(c=>median(edge.map(p=>p[c])));
  if(edge.filter(p=>delta(p,background)<=9).length<edge.length*.82)return line;
  const ink=[];
  for(const b of symbols)for(let y=b.y;y<b.y+b.h;y++)for(let x=b.x;x<b.x+b.w;x++) {
    const c=at(pixels,x,y);
    if(delta(c,background)>45)ink.push(c);
  }
  if(ink.length<10)return line;
  ink.sort((a,b)=>delta(b,background)-delta(a,background));
  const strong=ink.slice(0,Math.max(8,Math.ceil(ink.length*.30)));
  const color=[0,1,2].map(c=>median(strong.map(p=>p[c])));
  const polarity=Math.sign(luminance(color)-luminance(background));
  if(Math.abs(luminance(color)-luminance(background))<26)return line;

  const matches=[];
  for(let y=ya;y<yb;y++)for(let x=xa;x<xb;x++) {
    const c=at(pixels,x,y);
    if(polarity*(luminance(c)-luminance(background))>23&&delta(c,color)<=52)matches.push([x,y]);
  }
  if(matches.length<2)return line;
  const left=Math.min(...matches.map(p=>p[0])),top=Math.min(...matches.map(p=>p[1]));
  const end=Math.max(...matches.map(p=>p[0]))+1,bottom=Math.max(...matches.map(p=>p[1]))+1;
  const w=end-left,h=bottom-top,gap=left-right;
  if(gap<1||gap>glyphHeight*.29||w/h<.60||w/h>1.64||w<glyphHeight*.075||
     w>glyphHeight*.34||h>glyphHeight*.29||Math.abs(bottom-baseline)>Math.max(2,glyphHeight*.13)||
     matches.length<w*h*.57)return line;
  // An isolated dot matches terminal punctuation. A continuation or leader does not.
  for(let y=ya;y<yb;y++)for(let x=end;x<xb+3;x++) {
    const c=at(pixels,x,y),fringe=x<=end+1&&y>=top-1&&y<=bottom;
    if(delta(c,background)>25&&(!fringe||delta(c,background)>delta(color,background)*.54))return line;
  }
  const inkRight=Math.min(width,end+1);
  return {...line,text:line.text+'.',w:inkRight-line.x,
    inkBoxes:[...line.inkBoxes,{x:left,y:top,w:inkRight-left,h}]};
}
