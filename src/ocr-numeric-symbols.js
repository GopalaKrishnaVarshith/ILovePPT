const area=box=>box.w*box.h;
const common=(a,b)=>Math.max(0,Math.min(a.x+a.w,b.x+b.w)-Math.max(a.x,b.x))*
  Math.max(0,Math.min(a.y+a.h,b.y+b.h)-Math.max(a.y,b.y));
const union=(a,b)=>{
  const x=Math.min(a.x,b.x),y=Math.min(a.y,b.y);
  return {x,y,w:Math.max(a.x+a.w,b.x+b.w)-x,h:Math.max(a.y+a.h,b.y+b.h)-y};
};
const median=items=>[...items].sort((a,b)=>a-b)[Math.floor(items.length/2)];
const numericTail=String.raw`(?:\s*(?:[/±]\s*\d|\p{L}|[%°]|\+\s*\d+(?:[.,]\d+)?\s+\p{L}))`;
const signedReading=new RegExp(String.raw`^\s*[-–]\d+[.,]\d+`+numericTail,'u');
const unsignedReading=new RegExp(String.raw`^\s*\d+[.,]\d+`+numericTail,'u');

function glyphInk(pixels,box,minContrast=37,clearance=1) {
  const {width,height,data}=pixels,{x,y,w,h}=box;
  if(![x,y,w,h].every(Number.isInteger)||w<1||h<1||w*h>4600||x<0||y<0||x+w>width||y+h>height)return null;
  const luma=(u,v)=>{
    const i=(v*width+u)*4;
    return (77*data[i]+150*data[i+1]+29*data[i+2])>>8;
  };
  const edges=[];
  for(let i=x;i<x+w;i++) {
    if(y>=clearance)edges.push(luma(i,y-clearance));
    if(y+h+clearance<=height)edges.push(luma(i,y+h+clearance-1));
  }
  for(let j=y;j<y+h;j++) {
    if(x>=clearance)edges.push(luma(x-clearance,j));
    if(x+w+clearance<=width)edges.push(luma(x+w+clearance-1,j));
  }
  if(!edges.length)return null;
  const ambient=median(edges);
  if(edges.filter(value=>Math.abs(value-ambient)<=17).length<edges.length*.63)return null;
  const values=Array.from({length:w*h},(_,i)=>luma(x+i%w,y+Math.floor(i/w)));
  const light=Math.max(...values)-ambient,dark=ambient-Math.min(...values);
  if(Math.max(light,dark)<minContrast)return null;
  const direction=light>dark?1:-1,cut=Math.max(17,Math.max(light,dark)*.28);
  return Array.from({length:h},(_,j)=>values.slice(j*w,(j+1)*w).map(value=>(value-ambient)*direction>=cut));
}

function plusMinus(ink) {
  const h=ink.length,w=ink[0].length;
  if(w<5||h<7||h>w*2.2)return false;
  const broad=[];
  for(let row=0;row<h;row++)if(ink[row].filter(Boolean).length>=w*.6)broad.push(row);
  if(broad.length<2)return false;
  const bar=broad.find(y=>y>=h*.19&&y<=h*.54),base=broad.find(y=>y>=h*.75);
  if(bar===undefined||base===undefined||base-bar<h*.30)return false;
  const stem=ink.reduce((counts,row)=>row.map((hit,x)=>counts[x]+Number(hit)),new Array(w).fill(0));
  const center=stem.findIndex((count,x)=>x>=w*.3&&x<=w*.68&&count>=h*.56);
  if(center<0)return false;
  const thin=ink.slice(bar+2,base-1).filter(row=>row[center]&&row.filter(Boolean).length<w*.46);
  return thin.length>=Math.max(1,(base-bar)*.30)&&ink.slice(0,bar).some(row=>row[center]&&row.filter(Boolean).length<w*.41);
}

function singleV(ink) {
  const h=ink.length,w=ink[0].length;
  if(w<5||h<6||w>h*1.25)return false;
  const spread=ink.map((row,i)=>{
    const left=row.indexOf(true),right=row.lastIndexOf(true);
    return {width:right-left+1,arms:left>=0&&row.slice(left,right).includes(false),center:(left+right)/2,i};
  });
  const top=spread.filter(row=>row.i<h*.36&&row.arms&&row.width>=w*.6&&Math.abs(row.center-w/2)<=w*.24);
  const bottom=spread.filter(row=>row.i>=h*.70&&row.width<=w*.46&&Math.abs(row.center-w/2)<=w*.24);
  return top.length>=Math.max(2,h*.15)&&bottom.length>=Math.max(2,h*.15);
}

function capitalF(ink) {
  const h=ink.length,w=ink[0].length;
  if(w<5||h<7||w>h*1.12)return false;
  const fill=row=>row.filter(Boolean).length;
  const stem=ink.reduce((counts,row)=>row.map((hit,x)=>counts[x]+Number(hit)),new Array(w).fill(0));
  if(!stem.slice(0,Math.ceil(w*.46)).some(count=>count>=h*.68))return false;
  const top=ink.slice(0,Math.ceil(h*.29));
  const middle=ink.slice(Math.floor(h*.32),Math.ceil(h*.68));
  const bottom=ink.slice(Math.ceil(h*.68),Math.floor(h*.9));
  return top.some(row=>fill(row)>=w*.72)&&middle.some(row=>fill(row)>=w*.49)&&bottom.length>=2&&
    bottom.every(row=>!row.slice(Math.ceil(w*.56)).some(Boolean));
}

function capitalA(ink) {
  const h=ink.length,w=ink[0].length;
  if(w<5||h<7||w>h*1.23)return false;
  const spans=ink.map(row=>({left:row.indexOf(true),right:row.lastIndexOf(true),hits:row.filter(Boolean).length}));
  const slope=spans.slice(Math.floor(h*.20),Math.ceil(h*.59))
    .filter(({left,right,hits})=>left>=0&&hits<=right-left-1&&right-left>=w*.22);
  const bar=spans.slice(Math.floor(h*.45),Math.ceil(h*.79))
    .some(({left,right,hits})=>left>=0&&right-left>=w*.46&&hits>=.85*(right-left+1));
  const legs=spans.slice(Math.floor(h*.74),Math.ceil(h*.93))
    .filter(({left,right,hits})=>left>=0&&right-left>=w*.62&&hits<=right-left-2);
  return slope.length>=2&&bar&&legs.length>=2;
}

function horizontalMark(pixels,box,digits,minRatio) {
  const h=median(digits.map(digit=>digit.h)),w=median(digits.map(digit=>digit.w));
  if(box.h>Math.max(3,h*.24)||box.w<Math.max(6,h*minRatio,w*.93)||box.w/box.h<3.6)return false;
  const mid=median(digits.map(digit=>digit.y+digit.h*.52));
  if(Math.abs(box.y+box.h*.5-mid)>Math.max(2,h*.19))return false;
  const ink=glyphInk(pixels,box,29,2);
  return ink?.some(row=>row.filter(Boolean).length>=box.w*.8);
}

function longMinus(pixels,box,digits) {
  return box.w/box.h>=4.1&&horizontalMark(pixels,box,digits,.61);
}

function missingMinus(pixels,digits) {
  if(digits.length<3)return null;
  const first=digits[0],h=median(digits.map(digit=>digit.h));
  const middle=median(digits.map(digit=>digit.y+digit.h*.52));
  const left=first.x-Math.ceil(h*1.18),right=first.x-Math.max(1,Math.floor(h*.08));
  const top=Math.floor(middle-h*.34),bottom=Math.ceil(middle+h*.34);
  const ink=glyphInk(pixels,{x:left,y:top,w:right-left,h:bottom-top},29);
  if(!ink)return null;
  const rows=ink.map((row,y)=>({y,start:row.indexOf(true),end:row.lastIndexOf(true)})).filter(row=>row.start>=0);
  if(!rows.length)return null;
  const start=Math.min(...rows.map(row=>row.start)),end=Math.max(...rows.map(row=>row.end))+1;
  // Require quiet pixels on both sides of the mark and above and below it.
  if(start<1||end>=right-left||rows[0].y===0||rows.at(-1).y>=ink.length-1)return null;
  const box={x:left+start,y:top+rows[0].y,w:end-start,h:rows.at(-1).y-rows[0].y+1};
  const gap=first.x-box.x-box.w;
  if(gap<h*.08||gap>h*.43||box.w>h*.96||!longMinus(pixels,box,digits))return null;
  return box;
}

function microPrefix(ink,box,baseline,capHeight) {
  const h=ink.length,w=ink[0].length;
  const body=baseline-box.y;
  if(w<5||body<h*.55||body>h*.83||body<capHeight*.5||body>capHeight*.92)return false;
  const middle=row=>row.slice(Math.ceil(w*.36),Math.floor(w*.61));
  // A micro sign has an open cup at the top and a left-hand descender.
  // A lower-case p closes its top and a lower-case u has no descender.
  if(middle(ink[0]).some(Boolean))return false;
  const upper=ink.slice(0,Math.max(2,Math.floor(body*.4)));
  const open=upper.filter(row=>row.slice(0,Math.ceil(w*.4)).some(Boolean)&&
    row.slice(Math.floor(w*.60)).some(Boolean)&&!middle(row).some(Boolean));
  const tail=ink.slice(Math.ceil(body)+1).filter(row=>row.some(Boolean));
  return open.length>=Math.max(2,upper.length*.68)&&tail.length>=2&&
    tail.filter(row=>row.slice(0,Math.ceil(w*.40)).some(Boolean)&&
      !row.slice(Math.ceil(w*.55)).some(Boolean)).length>=tail.length*.72;
}

function agreesWithDigitHeight(box,digits) {
  if(digits.length<2)return false;
  const baseline=median(digits.map(digit=>digit.y+digit.h)),height=median(digits.map(digit=>digit.h));
  return Math.abs(box.y+box.h-baseline)<=height*.14&&box.h>=height*.86&&box.h<=height*1.16;
}

// Only repair a numeric label when the reading order includes one source
// box per non-space character and the original glyph supports the change.
export function recoverNumericSymbols(pixels,line) {
  const source=line?.text;
  if(typeof source!=='string'||!/[£+\-–]|Vv|[pu][vVfFA]\s*$|mv\s*$/.test(source)&&!unsignedReading.test(source)||
    !/[0-9]/.test(source))return line;
  const chars=[...source],boxes=[...(line.inkBoxes||[])];
  let count=0;
  const indexes=chars.map(char=>/\s/u.test(char)?-1:count++);
  if(count!==boxes.length)return line;
  const boxAt=index=>boxes[indexes[index]];
  const texts=source.match(/^\s*([0-9]+(?:[.,][0-9]+)?)\s*([£+])\s*([0-9]+(?:[.,][0-9]+)?)(?:\s|$)/u);
  const digitBoxes=(value,offset=0)=>[...value].flatMap((char,i)=>/\d/.test(char)?[boxAt(i+offset)]:[]);
  let changed=false;
  if(texts) {
    const index=chars.findIndex(char=>char===texts[2]);
    const ink=glyphInk(pixels,boxAt(index));
    if(ink&&plusMinus(ink)) {
      chars[index]='±';
      changed=true;
    }
  }
  if(signedReading.test(source)) {
    const first=chars.findIndex(char=>/[-–]/u.test(char));
    const digits=[];
    for(let i=first+1;i<chars.length&&/[0-9.,]/.test(chars[i]);i++)if(/\d/.test(chars[i]))digits.push(boxAt(i));
    if(digits.length>=2&&longMinus(pixels,boxAt(first),digits)) {
      chars[first]='−';
      changed=true;
    }
  }
  const unit=source.match(/^[\d\s.,+±£/−–-]+\d\s+([pu])([vVfFA])\s*$/u);
  if(unit) {
    const first=chars.lastIndexOf(unit[1]),prefix=boxAt(first),symbol=boxAt(first+1);
    const digits=chars.flatMap((char,i)=>/\d/.test(char)?[boxAt(i)]:[]);
    const baseline=median(digits.map(box=>box.y+box.h)),capHeight=median(digits.map(box=>box.h));
    const ink=glyphInk(pixels,prefix),symbolInk=glyphInk(pixels,symbol),capital=unit[2].toUpperCase();
    const identify={V:singleV,F:capitalF,A:capitalA}[capital];
    if(ink&&symbolInk&&Math.abs(symbol.y+symbol.h-baseline)<=capHeight*.14&&symbol.h>=capHeight*.83&&
       symbol.h<=capHeight*1.19&&prefix.y>=symbol.y+capHeight*.11&&
       microPrefix(ink,prefix,baseline,capHeight)&&identify(symbolInk)) {
      chars[first]='µ';
      chars[first+1]=capital;
      changed=true;
    }
  }
  if(/^[\d\s.,+±£/−–-]+\d\s+mv\s*$/u.test(source)) {
    const last=chars.lastIndexOf('v'),symbol=boxAt(last),prefix=boxAt(last-1);
    const digits=chars.flatMap((char,i)=>/\d/.test(char)?[boxAt(i)]:[]);
    const ink=glyphInk(pixels,symbol);
    if(ink&&prefix.h<=symbol.h*.83&&agreesWithDigitHeight(symbol,digits)&&singleV(ink)) {
      chars[last]='V';
      changed=true;
    }
  }
  if(/\d\s+Vv\s*$/u.test(source)) {
    const first=chars.lastIndexOf('V'),capital=boxAt(first),duplicate=boxAt(first+1);
    if(common(capital,duplicate)>.82*Math.min(area(capital),area(duplicate))) {
      const glyph=union(capital,duplicate),ink=glyphInk(pixels,glyph);
      if(ink&&singleV(ink)) {
        chars[first+1]='';
        boxes[indexes[first]]=glyph;
        boxes.splice(indexes[first+1],1);
        changed=true;
      }
    }
  }
  const number=source.match(/^\s*(\d+[.,]\d+)/u);
  if(number&&unsignedReading.test(source)&&Number.isFinite(line.x)&&Number.isFinite(line.w)&&line.confidence>=72) {
    const first=source.indexOf(number[1]),digits=digitBoxes(number[1],first),sign=missingMinus(pixels,digits);
    if(sign) {
      const x=Math.min(sign.x,line.x);
      chars[first]='−'+chars[first];
      boxes.unshift(sign);
      return {...line,text:chars.join(''),x,w:line.x+line.w-x,inkBoxes:boxes};
    }
  }
  return changed?{...line,text:chars.join(''),inkBoxes:boxes}:line;
}

// Consider a long, isolated stroke between two readings with a visible unit.
// Short hyphens and identifiers stay as read.
export function recoverRangeDashes(pixels,line) {
  const range=/(?<![\p{L}\p{N}.,-])(\d+(?:[.,]\d+)?)\s*(-)\s*(\d+(?:[.,]\d+)?)(?:\s*%|\s+(?:min(?:ute)?s?|hours?|days?|weeks?|months?|years?|[munpµμkMG]?(?:V|A|W|F|Hz|Pa|Ω|m|s)))(?![\p{L}\p{N}])/dgu;
  const source=line?.text;
  if(typeof source!=='string'||!source.includes('-'))return line;
  const chars=[...source],boxes=line.inkBoxes||[],offsets=[];
  let count=0;
  for(const char of chars)offsets.push(/\s/u.test(char)?-1:count++);
  if(count!==boxes.length)return line;
  const glyphIndex=textIndex=>[...source.slice(0,textIndex)].length;
  function digitBoxes([start,end]) {
    const offset=glyphIndex(start);
    return [...source.slice(start,end)].flatMap((char,i)=>/\d/.test(char)?[boxes[offsets[offset+i]]]:[]);
  }
  let changed=false;
  for(const match of source.matchAll(range)) {
    const [,low,,high]=match;
    const [,left,dash,right]=match.indices,index=glyphIndex(dash[0]);
    const digits=[...digitBoxes(left),...digitBoxes(right)];
    if(Number(low.replace(',','.'))>=Number(high.replace(',','.'))||
      !horizontalMark(pixels,boxes[offsets[index]],digits,.61))continue;
    chars[index]='–';
    changed=true;
  }
  return changed?{...line,text:chars.join('')}:line;
}
