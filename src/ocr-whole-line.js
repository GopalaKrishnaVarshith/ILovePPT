const area=box=>box.w*box.h;
const end=box=>box.x+box.w;
const intersection=(a,b)=>Math.max(0,Math.min(end(a),end(b))-Math.max(a.x,b.x))*
  Math.max(0,Math.min(a.y+a.h,b.y+b.h)-Math.max(a.y,b.y));
const median=values=>[...values].sort((a,b)=>a-b)[Math.floor(values.length/2)];
const bare=value=>value.toLowerCase().replace(/[^\p{L}\p{N}.,]/gu,'');
const digits=value=>value.replace(/[^0-9]/g,'');
const numericStart=/^\s*[-−+~=]?[.,]?\d/u;
const alphabeticTail=/\p{L}{1,4}\s*$/u;
const number='[−+\\-]?\\d+(?:[.,]\\d+)?';
const fullReading=new RegExp('^'+number+'\\s*[+±/−×÷]\\s*'+number+'\\s*[µμ%°\\p{L}]{1,5}$','u');
const measuredRange=/^(\d+[.,]\d+)\s*([-–])\s*(\d+[.,]\d+)\s+([µμ%°\p{L}]{1,5})$/u;
const decimalAnchors=value=>value.match(/\d+[.,]\d+/g)||[];
const standaloneUnit=/^(?:[kMGTmunpµμ]?(?:Hz|Pa|bar|V|A|W|J|N|F|Ω|g|m|s)|dB|rpm|[°][CF]|%)$/u;
const clockTime=/^(?:[01]?\d|2[0-3]):[0-5]\d$/u;
const clockZone=/^(?:UTC|GMT|[ECMP][SD]T|CET|CEST|JST|AEST|AEDT)$/u;
const serialIdentifier=/^\p{L}{2,18}\s+\p{L}{1,5}-\d{2,6}$/u;
const uncertainSerial=line=>line.confidence<25&&/^\D+\d{2,6}$/u.test(line.text.trim());

function sameBand(a,b) {
  const h=Math.max(a.h,b.h);
  return Math.min(a.h,b.h)>=h*.63&&Math.abs(a.y+a.h-b.y-b.h)<=h*.32&&
    Math.min(a.y+a.h,b.y+b.h)-Math.max(a.y,b.y)>=h*.56;
}

const luma=(pixels,x,y)=>{
  const i=(y*pixels.width+x)*4;
  return (77*pixels.data[i]+150*pixels.data[i+1]+29*pixels.data[i+2])>>8;
};

function backdrop(pixels,box) {
  const samples=[];
  for(let i=0;i<16;i++) {
    const x=box.x+Math.floor(box.w*(i+.5)/16);
    samples.push(luma(pixels,x,box.y),luma(pixels,x,box.y+box.h-1));
  }
  const tone=median(samples);
  return samples.filter(value=>Math.abs(value-tone)<16).length>=samples.length*.8?tone:null;
}

function gapMark(pixels,left,right,tone,invert) {
  const h=Math.max(left.h,right.h),gap=right.x-end(left);
  if(gap<=h*1.28)return true;
  const margin=Math.max(1,Math.floor(h*.12)),x0=end(left)+margin,x1=right.x-margin;
  const y0=Math.max(left.y,right.y),y1=Math.min(left.y+left.h,right.y+right.h);
  const columns=[];
  for(let x=x0;x<x1;x++) {
    let count=0;
    for(let y=y0;y<y1;y++)if((luma(pixels,x,y)-tone)*(invert?1:-1)>=38)count++;
    if(count)columns.push(x);
  }
  // A wide space is part of a reading only if it contains an isolated, narrow
  // operator. Blank gutters and dotted leaders stay separate.
  if(columns.length<2||columns.at(-1)-columns[0]+1>h*1.22)return false;
  return columns.every((x,i)=>i===0||x-columns[i-1]<=2);
}

function projectedReading(pixels,seed,lines) {
  const {width,height}=pixels,h=seed.h,top=seed.y-Math.ceil(h*.42),bottom=seed.y+h+Math.ceil(h*.43);
  let left=Math.max(0,Math.floor(seed.x-Math.min(145,h*7))),right=Math.min(width,Math.ceil(end(seed)+Math.min(190,h*11)));
  if(top<0||bottom>=height||right-left<h*4)return null;
  const tone=backdrop(pixels,{x:seed.x,y:top,w:seed.w,h:bottom-top});
  if(tone===null)return null;
  const sameSurface=x=>Math.abs(luma(pixels,x,top)-tone)<17||Math.abs(luma(pixels,x,bottom-1)-tone)<17;
  // Stop the probe at the boundary of the surface that owns the seed line.
  for(let x=seed.x-1;x>=left;x--)if(!sameSurface(x)&&!sameSurface(Math.max(left,x-1))){left=x+1;break;}
  for(let x=end(seed);x<right;x++)if(!sameSurface(x)&&!sameSurface(Math.min(right-1,x+1))){right=x;break;}
  const contrast=x=>{
    let strongest=0;
    for(let y=Math.max(top+1,seed.y-3);y<Math.min(bottom-1,seed.y+h+4);y++) {
      const value=luma(pixels,x,y)-tone;
      if(Math.abs(value)>Math.abs(strongest))strongest=value;
    }
    return strongest;
  };
  const own=Array.from({length:seed.w},(_,i)=>contrast(seed.x+i));
  const light=own.filter(value=>value>=36).length,dark=own.filter(value=>value<=-36).length;
  if(Math.max(light,dark)<2)return null;
  const invert=light>dark;
  const groups=[];
  for(let x=left;x<right;x++) {
    if(contrast(x)*(invert?1:-1)<41)continue;
    const last=groups.at(-1);
    if(last&&x-last[1]<h*1.36)last[1]=x;
    else groups.push([x,x]);
  }
  const ownBand=groups.find(([a,b])=>a<=end(seed)-1&&b>=seed.x);
  if(!ownBand||ownBand[0]<=left+2||ownBand[1]>=right-2)return null;
  const [a,b]=ownBand,length=b-a+1;
  if(length<h*7||length>h*19)return null;
  const pad=Math.max(3,Math.ceil(h*.37)),x=Math.max(0,a-pad),y=top;
  const box={x,y,w:Math.min(width,b+1+pad)-x,h:bottom-top};
  const primary=lines.filter(line=>intersection(line,box)>=area(line)*.75&&line.h>=h*.59&&
    (sameBand(seed,line)||Math.abs(line.y+line.h/2-seed.y-seed.h/2)<=h*.43&&line.h>=h*.61)).sort((a,b)=>a.x-b.x);
  const nested=lines.filter(line=>!primary.includes(line)&&line.h<h*.5&&line.w<=h*3.4&&
    primary.some(owner=>line.x>=owner.x&&end(line)<=end(owner)&&intersection(owner,line)>=area(line)*.65));
  const group=[...primary,...nested];
  const leftOmitted=a<seed.x-Math.max(4,h*.44),rightOmitted=b+1>end(seed)+Math.max(4,h*.44);
  if(group.length<1||group.length>6||!group.includes(seed)||
    (primary.length===1?!leftOmitted&&!rightOmitted&&seed.confidence>=65:
      primary.every(line=>line.confidence>=84&&numericStart.test(line.text))&&!rightOmitted&&
        !primary.some(line=>fullReading.test(line.text.trim())||!numericStart.test(line.text))))return null;
  if(lines.some(line=>!group.includes(line)&&intersection(line,box)>area(line)*.35))return null;
  const exactClock=primary.length===2&&primary.every(line=>line.confidence>=90)&&clockTime.test(primary[0].text)&&
    clockZone.test(primary[1].text)&&primary[1].x-end(primary[0])<=h*1.25?primary.map(line=>line.text).join(' '):null;
  const identifier=primary.length===1&&uncertainSerial(seed);
  if(primary.length===1&&seed.confidence<65&&length<8*h)return null;
  return {...box,tone,invert,group,projected:true,exactClock,identifier};
}

export function planWholeLineCrops(pixels,lines) {
  const {width,height}=pixels;
  const candidates=lines.filter(line=>line.h>=7&&line.h<=57&&line.w<=width*.48&&
    numericStart.test(line.text)&&digits(line.text).length>=1).sort((a,b)=>a.x-b.x||a.y-b.y);
  const groups=[];
  for(const line of candidates) {
    const group=groups.find(items=>{
      const last=items.at(-1),h=Math.max(line.h,last.h),distance=line.x-end(last);
      return sameBand(line,last)&&distance>=-1&&distance<=Math.min(63,h*3.15);
    });
    if(group)group.push(line);
    else groups.push([line]);
  }
  const regions=[];
  for(const group of groups) {
    const single=group.length===1;
    if(group.length>5||group.some(line=>fullReading.test(line.text.trim())))continue;
    const numericEnd=group.at(-1);
    if(!single&&/\d\s*$/u.test(numericEnd.text)) {
      const unit=lines.filter(line=>line.confidence>=84&&standaloneUnit.test(line.text.trim())&&
        sameBand(numericEnd,line)&&line.x>=end(numericEnd)&&line.x-end(numericEnd)<=Math.max(line.h,numericEnd.h)*1.4);
      // A dimension by itself can be an adjacent field. Only extend a row that
      // already contains a recognizable operator or a large marked interior gap.
      const hasOperator=group.slice(0,-1).some((item,i)=>/[+±/−×÷]\s*$/u.test(item.text)||
        group[i+1].x-end(item)>Math.max(item.h,group[i+1].h)*1.28);
      if(unit.length===1&&hasOperator)group.push(unit[0]);
    }
    const last=group.at(-1),first=group[0],h=median(group.map(l=>l.h));
    if(single&&(first.confidence>=66||decimalAnchors(first.text).length!==2))continue;
    if((!alphabeticTail.test(last.text)&&!/[°%]$/u.test(last.text))||!group.some(line=>/[.,][0-9]/.test(line.text)))continue;
    if(group.some(line=>line.text.length>29)||end(last)-first.x>h*24)continue;
    const x=Math.max(0,Math.floor(first.x)-Math.ceil(h*.58)),endX=Math.min(width,Math.ceil(end(last))+Math.ceil(h*.48));
    const top=Math.min(...group.map(line=>line.y)),bottom=Math.max(...group.map(line=>line.y+line.h));
    const y=Math.max(0,Math.floor(top)-Math.ceil(h*.28)),endY=Math.min(height,Math.ceil(bottom)+Math.ceil(h*.29));
    const box={x,y,w:endX-x,h:endY-y};
    if(lines.some(other=>!group.includes(other)&&(sameBand(other,first)&&intersection(other,box)>area(other)*.2||
      intersection(other,box)>.5*area(other))))continue;
    const tone=backdrop(pixels,box);
    if(tone===null)continue;
    const probes=group.flatMap(line=>(line.inkBoxes||[line]).slice(0,8).map(g=>{
      const x=Math.min(width-1,Math.floor(g.x+g.w/2)),y=Math.min(height-1,Math.floor(g.y+g.h/2));
      return luma(pixels,x,y);
    }));
    const invert=probes.some(value=>value-tone>=45)&&!probes.some(value=>tone-value>=45);
    if(group.some((line,i)=>i!==0&&!gapMark(pixels,group[i-1],line,tone,invert)))continue;
    regions.push({...box,tone,invert,group});
  }
  const projectedSeeds=lines.filter(line=>line.h>=11&&line.h<=37&&line.w<width*.36&&
    (line.confidence<65||/[-−+]?\d[\d.,]*(?:\s+\p{L}{1,4})?$/u.test(line.text.trim()))).sort((a,b)=>a.w-b.w||a.y-b.y);
  for(const seed of projectedSeeds) {
    if(regions.length>=10||regions.some(crop=>crop.group.includes(seed)))continue;
    const region=projectedReading(pixels,seed,lines);
    if(region&&!regions.some(crop=>intersection(crop,region)>=area(region)*.7))regions.push(region);
  }
  const priority=region=>region.group.length+(region.identifier?1.25:0)+(region.exactClock?1:0)+(region.projected&&
    region.group.some(line=>line.confidence<31)&&region.w/region.group[0].h>=10?1.5:0);
  return regions.sort((a,b)=>priority(b)-priority(a)||a.y-b.y).slice(0,7);
}

function readingInsideGlyphs(line,fragment) {
  const chars=Array.from(line.text).filter(char=>!/\s/u.test(char));
  if(chars.length!==line.inkBoxes?.length)return '';
  return chars.filter((char,i)=>{
    const box=line.inkBoxes[i],center=box.x+box.w/2;
    return center>=fragment.x-2&&center<=end(fragment)+2;
  }).join('');
}

function coversProjectedRange(crop,line,reading) {
  const range=measuredRange.exec(reading);
  if(!range||!crop.projected||crop.group.length!==2||line.confidence<74||line.w<crop.w*.89)return false;
  const [first,last]=crop.group;
  const [,start,separator,finish,unit]=range;
  const priorEnd=/^([-–])\s*(\d+[.,]\d+)(?:\s+([µμ%°\p{L}]{1,5}))?$/u.exec(last.text.trim());
  const gap=last.x-end(first),h=Math.max(first.h,last.h);
  if(!priorEnd||first.text.trim()!==start||priorEnd[2]!==finish||first.confidence<82||last.confidence<82||
    !sameBand(first,last)||gap< -1||gap>h*.52||!crop.group.every(old=>intersection(old,line)>=area(old)*.89))return false;
  const [leftInk,rightInk]=crop.group.map(old=>readingInsideGlyphs(line,old));
  if(leftInk!==start||rightInk!==separator+finish+(priorEnd[3]||''))return false;
  if(priorEnd[3])return priorEnd[3]===unit;
  if(!standaloneUnit.test(unit))return false;
  const unitInk=line.inkBoxes.slice(-Array.from(unit).length),firstUnit=unitInk[0];
  return unitInk.every(box=>box.h>=h*.56&&box.h<=h*1.29&&box.w>=2&&box.x>end(last)&&end(box)<=end(line)&&
    Math.abs(box.y+box.h-last.y-last.h)<=h*.22)&&firstUnit.x-end(last)<=h*1.55;
}

export function acceptWholeReading(crop,line) {
  if(!line||line.confidence<73)return false;
  const reading=line.text.trim();
  const identifier=crop.identifier&&serialIdentifier.test(reading);
  const {group}=crop,first=group[0],last=group.at(-1);
  if(!sameBand(first,line)||line.x>first.x+first.h*.24||end(line)<end(last)-last.h*.20||
    line.x<crop.x||end(line)>crop.x+crop.w||line.w<end(last)-first.x-6)return false;
  if(coversProjectedRange(crop,line,reading))return true;
  if(!fullReading.test(reading)&&crop.exactClock!==reading&&!identifier)return false;
  if(crop.projected) {
    // Preserve every trusted fragment inside the same projected ink run. A
    // malformed low-confidence box can be replaced but cannot anchor a value.
    if(line.confidence<81||line.w<crop.w*.86||!line.inkBoxes?.length)return false;
    if(crop.exactClock)return group.every(old=>readingInsideGlyphs(line,old)===old.text);
    if(identifier)return line.confidence>=83&&digits(first.text)===digits(reading)&&intersection(first,line)>=area(first)*.91;
    const primary=group.filter(old=>old.h>=first.h*.59);
    if(primary.length===1&&first.confidence<65)return line.confidence>=87&&line.w>=crop.w*.88&&intersection(first,line)>=area(first)*.88;
    let anchors=0;
    for(const old of primary) {
      const local=readingInsideGlyphs(line,old),prior=digits(old.text);
      if(old.confidence<73)continue;
      const found=digits(local);
      // Compare every existing digit. Extra digits are admissible only when
      // their own glyph centers precede the recognized fragment.
      if(!prior||prior!==found)return false;
      const operator=old.text.match(/[+±/×÷]/u)?.[0];
      if(operator&&!local.includes(operator)&&!(operator==='+'&&local.includes('±')))return false;
      const unit=old.text.match(/\p{L}+\s*$/u)?.[0].trim();
      if(unit&&!local.endsWith(unit)&&!(unit.length===1&&local.toLowerCase().includes(unit.toLowerCase()))&&
        !(unit.toLowerCase()===local.match(/\p{L}+$/u)?.[0].toLowerCase()&&line.confidence>=87))return false;
      anchors++;
    }
    return anchors>=2||anchors===1&&group.some(old=>old.confidence<48)&&line.confidence>=86;
  }
  if(group.length===1) {
    const prior=decimalAnchors(first.text),next=decimalAnchors(line.text);
    return line.confidence>=82&&intersection(first,line)>=area(first)*.88&&
      prior.length===next.length&&prior.every((value,i)=>value===next[i]);
  }
  return group.every(old=>{
    if(intersection(old,line)<area(old)*.76)return false;
    const local=readingInsideGlyphs(line,old),recognized=digits(local),prior=digits(old.text);
    if(old.confidence>=76) {
      // Compare the actual glyph positions within a trusted fragment. A digit
      // retained elsewhere in the line is insufficient to justify replacement.
      if(prior!==recognized)return false;
      const previous=bare(old.text),replacement=bare(local);
      const originalUnit=previous.match(/[a-z]+$/u)?.[0],newUnit=replacement.match(/[a-z]+$/u)?.[0];
      if(standaloneUnit.test(old.text.trim()))return local===old.text.trim();
      const originalOperator=old.text.match(/[+±/−×÷]\s*$/u)?.[0].trim();
      if(originalOperator&&!local.includes(originalOperator)&&!(originalOperator==='+'&&local.includes('±')))return false;
      return !originalUnit||originalUnit===newUnit||originalUnit==='vv'&&newUnit==='v';
    }
    if(prior===recognized)return true;
    if(old.confidence>=64||line.confidence<79||!prior||!recognized||Math.abs(prior.length-recognized.length)>1)return false;
    // Allow one uncertain OCR symbol to have joined a period or split digit.
    let matching=0,from=0;
    for(const d of prior) {
      const at=recognized.indexOf(d,from);
      if(at>=0){matching++;from=at+1;}
    }
    return matching>=Math.max(1,Math.max(prior.length,recognized.length)-1);
  });
}
