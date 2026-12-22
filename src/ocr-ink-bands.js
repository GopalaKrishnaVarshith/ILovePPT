const luminance=(data,i)=>(77*data[i]+150*data[i+1]+29*data[i+2])>>8;
const overlap=(a,b)=>Math.max(0,Math.min(a.x+a.w,b.x+b.w)-Math.max(a.x,b.x))*
  Math.max(0,Math.min(a.y+a.h,b.y+b.h)-Math.max(a.y,b.y));

// Look for ink on a locally coherent surface, in either contrast polarity.
// Connected edges of a panel and broad photographic texture do not form glyph rows.
export function findInkBands({width,height,data},lines=[]) {
  const size=width*height;
  if(width<70||height<50)return [];
  const tone=new Uint8Array(size),ink=new Int8Array(size),queue=new Int32Array(size);
  for(let i=0;i<size;i++)tone[i]=luminance(data,i*4);
  const unit=Math.max(1,Math.round(Math.min(width,height)/820));
  const offsets=[5*unit,10*unit,16*unit];
  for(let y=1;y<height-1;y++)for(let x=1;x<width-1;x++) {
    const i=y*width+x,p=tone[i];
    let best=0;
    for(const d of offsets) {
      if(y>=d&&y+d<height) {
        const a=tone[i-d*width],b=tone[i+d*width];
        if(Math.abs(a-b)<11&&Math.abs((a+b)/2-p)>Math.abs(best))best=(a+b)/2-p;
      }
      if(x>=d&&x+d<width) {
        const a=tone[i-d],b=tone[i+d];
        if(Math.abs(a-b)<11&&Math.abs((a+b)/2-p)>Math.abs(best))best=(a+b)/2-p;
      }
    }
    if(Math.abs(best)>=35)ink[i]=best>0?1:-1;
  }
  const glyphs=[];
  for(let i=0;i<size;i++) {
    const polarity=ink[i];
    if(!polarity)continue;
    let n=1,left=width,right=0,top=height,bottom=0,sum=0;
    ink[i]=0;
    queue[0]=i;
    for(let k=0;k<n;k++) {
      const p=queue[k],x=p%width,y=Math.floor(p/width);
      left=Math.min(left,x);right=Math.max(right,x);top=Math.min(top,y);bottom=Math.max(bottom,y);
      sum+=tone[p];
      for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++) {
        const q=p+dy*width+dx;
        if(x+dx<0||x+dx>=width||ink[q]!==polarity)continue;
        queue[n++]=q;
        ink[q]=0;
      }
    }
    const w=right-left+1,h=bottom-top+1;
    if(h<4||h>65*unit||w>h*1.85||n<7||n>w*h*.88&&w>h*.60)continue;
    glyphs.push({x:left,y:top,w,h,tone:sum/n,polarity});
    if(glyphs.length>4000)return [];
  }
  const groups=[];
  for(const glyph of glyphs.sort((a,b)=>a.x-b.x)) {
    const row=groups.find(({last,first})=>glyph.polarity===last.polarity&&Math.abs(glyph.tone-first.tone)<=35&&
      Math.abs(glyph.y+glyph.h-last.y-last.h)<=Math.max(glyph.h,last.h)*.43&&
      Math.min(glyph.h,last.h)>=Math.max(glyph.h,last.h)*.48&&
      glyph.x-last.x-last.w<Math.max(glyph.h,last.h)*1.6);
    if(row) {row.items.push(glyph);row.last=glyph;}
    else groups.push({first:glyph,last:glyph,items:[glyph]});
  }
  const result=[];
  for(const {items,first,last} of groups) {
    if(items.length<4)continue;
    const y=Math.min(...items.map(g=>g.y)),bottom=Math.max(...items.map(g=>g.y+g.h));
    const x=first.x,w=last.x+last.w-x,h=bottom-y;
    if(w<18||h<5||w/h<2.0||w>width*.75)continue;
    const band={x,y,w,h};
    if(lines.some(line=>line.confidence>=64&&overlap(line,band)>=w*h*.68))continue;
    const margin=Math.max(3,Math.round(h*.38));
    const bx=Math.max(0,x-margin),by=Math.max(0,y-Math.max(2,Math.round(h*.16)));
    result.push({x:bx,y:by,w:Math.min(width,x+w+margin)-bx,h:Math.min(height,bottom+Math.max(3,Math.round(h*.25)))-by,
      invert:first.polarity===-1,priority:items.length+Math.min(24,h)*.6});
  }
  return result.sort((a,b)=>b.priority-a.priority).slice(0,10);
}
