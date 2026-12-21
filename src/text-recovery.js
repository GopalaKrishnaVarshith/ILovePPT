const clamp=(value,low,high)=>Math.min(high,Math.max(low,value));
const rgbHex=rgb=>[...rgb].map(n=>Math.round(n).toString(16).padStart(2,'0')).join('').toUpperCase();

export function normalizeLines(blocks,width,height) {
  const lines=(blocks||[]).flatMap(block=>block.paragraphs||[]).flatMap(paragraph=>paragraph.lines||[]);
  return lines.flatMap(({text,confidence,bbox})=>{
    text=text?.trim();
    if(!text||!/\p{L}|\p{N}/u.test(text)||!bbox||!Number.isFinite(confidence)||
      ![bbox.x0,bbox.y0,bbox.x1,bbox.y1].every(Number.isFinite)) return [];
    const x=clamp(Math.floor(bbox.x0),0,width),y=clamp(Math.floor(bbox.y0),0,height);
    const w=clamp(Math.ceil(bbox.x1),x,width)-x,h=clamp(Math.ceil(bbox.y1),y,height)-y;
    if(w<3||h<4) return [];
    return [{text,confidence,x,y,w,h,fontPx:Math.max(6,Math.round(h*1.22))}];
  }).sort((a,b)=>a.y-b.y||a.x-b.x);
}

function overlap(a,b,padding=0) {
  const w=Math.min(a.x+a.w,b.x+b.w+padding)-Math.max(a.x,b.x-padding);
  const h=Math.min(a.y+a.h,b.y+b.h+padding)-Math.max(a.y,b.y-padding);
  return Math.max(0,w)*Math.max(0,h)/(a.w*a.h);
}

export function matchText(lines,box) {
  return lines.filter(line=>line.confidence>=45&&overlap(line,box,3)>=.73);
}

// Repair lettering on a plain or smoothly varying surface. Leave patterned areas for review.
export function cleanText(pixels,lines,objects,{padding=2,wideGlyphs=false}={}) {
  const { data,width,height }=pixels, result=[];
  const read=(x,y)=>data.subarray((y*width+x)*4,(y*width+x)*4+3);
  for(const line of lines) {
    if(line.confidence<55||objects.some(object=>overlap(line,object)>.08)) continue;
    const x0=Math.max(0,line.x-padding),x1=Math.min(width,line.x+line.w+padding);
    const y0=line.y-padding-1,y1=line.y+line.h+padding+1;
    if(y0<0||y1>=height) continue;
    const boundary=[];
    for(let x=x0;x<x1;x++) boundary.push([...read(x,y0)],[...read(x,y1)]);
    const lows=[0,1,2].map(c=>Math.min(...boundary.map(p=>p[c])));
    const highs=[0,1,2].map(c=>Math.max(...boundary.map(p=>p[c])));
    if(highs.some((value,c)=>value-lows[c]>56)) continue;
    const changed=[];
    let bestDistance=0,color;
    for(let y=y0+1;y<y1;y++) for(let x=x0;x<x1;x++) {
      const a=boundary[2*(x-x0)],b=boundary[2*(x-x0)+1],t=(y-y0)/(y1-y0);
      const ambient=a.map((value,c)=>value+(b[c]-value)*t);
      const p=read(x,y), distance=Math.max(...ambient.map((value,c)=>Math.abs(value-p[c])));
      if(distance>=(wideGlyphs?54:10)) changed.push(p);
      if(distance>bestDistance) { bestDistance=distance;color=rgbHex(p); }
    }
    if(bestDistance<38||changed.length>line.w*line.h*.65) continue;
    const repaired=new Set();
    for(const pixel of changed) {
      const at=pixel.byteOffset,step=width*4;
      if(wideGlyphs) {
        const range=padding>3?5:2;
        for(let dy=-range;dy<=range;dy++) for(let dx=-range;dx<=range;dx++) {
          if(Math.hypot(dx,dy)<=range) repaired.add(at+dy*step+dx*4);
        }
      } else {
        for(const offset of [at,at-4,at+4,at-step,at+step]) repaired.add(offset);
      }
    }
    for(let y=y0+1;y<y1;y++) for(let x=x0;x<x1;x++) {
      const p=read(x,y), at=p.byteOffset;
      if(!repaired.has(at)) continue;
      const a=boundary[2*(x-x0)],b=boundary[2*(x-x0)+1],t=(y-y0)/(y1-y0);
      p.set(a.map((value,c)=>Math.round(value+(b[c]-value)*t)));
    }
    result.push({...line,color});
  }
  return result;
}

export function textLayout(line,measure) {
  const w=Math.max(line.w+5,8);
  const fit=line.fontPx*w/Math.max(w,measure(line.fontPx));
  const fontPx=Math.max(6,Math.floor(fit));
  return {...line,w,fontPx,h:Math.max(line.h+5,Math.ceil(fontPx*1.18))};
}
