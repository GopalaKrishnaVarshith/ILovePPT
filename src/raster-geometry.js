const at = (data, i) => (data[i * 4] << 16) | (data[i * 4 + 1] << 8) | data[i * 4 + 2];
const channels = c => [c >>> 16, (c >>> 8) & 255, c & 255];
const distance = (a, b) => Math.max(
  Math.abs((a >>> 16) - (b >>> 16)),
  Math.abs(((a >>> 8) & 255) - ((b >>> 8) & 255)),
  Math.abs((a & 255) - (b & 255))
);
const hex = c => c.toString(16).padStart(6, '0');
const saturation = c => Math.max(c >>> 16, (c >>> 8) & 255, c & 255) -
  Math.min(c >>> 16, (c >>> 8) & 255, c & 255);
const median = values => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
const intersection = (a,b) => Math.max(0,Math.min(a.x+a.w,b.x+b.w)-Math.max(a.x,b.x))*
  Math.max(0,Math.min(a.y+a.h,b.y+b.h)-Math.max(a.y,b.y));

function adjacentColor(pixels, x, y, w, above, below) {
  const samples = [];
  for (let j = 1; j < 10; j++) {
    const sx = x + Math.floor((w - 1) * j / 10);
    for (const sy of [y - above, y + below]) {
      if (sy >= 0 && sy < pixels.height) samples.push(at(pixels.data, sy * pixels.width + sx));
    }
  }
  let color, votes = 0;
  for (const sample of samples) {
    const n = samples.filter(other => distance(sample, other) <= 8).length;
    if (n > votes) { color = sample; votes = n; }
  }
  return votes >= samples.length * .75 ? color : undefined;
}

function collectBands(pixels) {
  const { width, height, data } = pixels;
  const minWidth = Math.max(20, Math.round(width * .018));
  const maxHeight = Math.max(10, Math.round(height * .065));
  const maxDrift = Math.max(3, Math.round(width * .004));
  let active = [];
  const bands = [];
  for (let y = 0; y < height; y++) {
    const row = y * width;
    const next = [];
    const continued = new Set();
    for (let x = 0; x < width;) {
      const start = x, color = at(data, row + x++);
      while (x < width && distance(at(data, row + x), color) <= 7) x++;
      if (x - start < minWidth || x - start > width * .96) continue;
      const previous = active.find(b => !continued.has(b) &&
        Math.abs(b.lastLeft - start) <= maxDrift &&
        Math.abs(b.lastRight - x) <= maxDrift &&
        distance(b.color, color) <= 9);
      if (previous) {
        continued.add(previous);
        previous.lastLeft = start;
        previous.lastRight = x;
        previous.h++;
        previous.left = Math.min(previous.left, start);
        previous.right = Math.max(previous.right, x);
        next.push(previous);
      } else next.push({ y, h: 1, left: start, right: x, lastLeft: start, lastRight: x, color });
    }
    for (const b of active) if (!continued.has(b) && b.h <= maxHeight) bands.push(b);
    active = next;
  }
  return bands;
}

function recoverRun(pixels, band) {
  const { left: x, right, y, h, color } = band;
  const w = right - x;
  if (x <= 1 || right >= pixels.width - 1 || y < 3 || y + h >= pixels.height - 2) return null;
  const bg = adjacentColor(pixels, x, y, w, 2, h + 1);
  if (bg === undefined || distance(bg, color) < 9) return null;
  return { x, y, w, h, color, bg };
}

function detectBandTracks(pixels, shapes, knownBands) {
  const bands = knownBands ?? collectBands(pixels).map(b => recoverRun(pixels, b)).filter(Boolean);
  for (const shape of shapes) {
    const { x, y, w, h, fill, bg } = shape;
    if (!fill || !bg || h < 4 || h > pixels.height * .06 || w < h * 2) continue;
    const color = parseInt(fill, 16);
    const entry = { x, y, w, h, color, bg: parseInt(bg, 16) };
    if (!bands.some(b => Math.abs(b.x - x) <= 2 && Math.abs(b.y - y) <= 3 &&
      Math.abs(b.w - w) <= 4 && distance(b.color, color) <= 8)) bands.push(entry);
  }
  const height = pixels.height;
  const rails = [];
  const seen = new Set();
  for (const bar of bands) {
    if (bar.h < 4 || bar.h > height * .06 || bar.w < bar.h * 2.5 || saturation(bar.color) < 15) continue;
    const rest = bands.find(tail => !seen.has(tail) && tail !== bar &&
      Math.abs(tail.y + tail.h / 2 - bar.y - bar.h / 2) <= Math.max(3, bar.h * .15) &&
      Math.abs(tail.h - bar.h) <= Math.max(3, bar.h * .22) &&
      Math.abs(tail.x - (bar.x + bar.w)) <= Math.max(5, bar.h * .42) &&
      distance(tail.bg, bar.bg) <= 14 && distance(tail.color, bar.color) > 38 &&
      saturation(tail.color) + 7 < saturation(bar.color) && saturation(tail.color) < 30 &&
      tail.w >= tail.h);
    if (!rest) continue;
    seen.add(rest);
    rails.push({
      rail: {
        x: bar.x, y: Math.min(bar.y, rest.y),
        w: rest.x + rest.w - bar.x, h: Math.max(bar.y + bar.h, rest.y + rest.h) - Math.min(bar.y, rest.y),
        fill: hex(rest.color), bg: hex(bar.bg), radius: Math.min(bar.h, rest.h) / 2,
        type: 'roundRect', kind: 'shape', name: 'Chart track'
      },
      bar: { x: bar.x, y: bar.y, w: bar.w, h: bar.h, radius: bar.h / 2,
        type: 'roundRect', kind: 'shape', fill: hex(bar.color), bg: hex(rest.color), name: 'Chart bar' }
    });
  }
  return rails;
}

function dominantColor(samples) {
  return samples.reduce((best,color)=>{
    const votes=samples.filter(sample=>distance(color,sample)<=10).length;
    return votes>best.votes?{color,votes}:best;
  },{votes:0}).color;
}

function trackAt(read, start, join, end, v, length, depth, first, last, transposed, third) {
  const span=(u,color)=>{
    let top=v,bottom=v+1;
    while(top>1&&v-top<depth&&distance(read(u,top-1),color)<=15)top--;
    while(bottom<depth&&distance(read(u,bottom),color)<=15)bottom++;
    return [top,bottom];
  };
  const tailStart=third?.start??end;
  const [frontLength,backLength]=[join-start,tailStart-join];
  const firstSamples=[.36,.5,.64].map(t=>start+Math.floor(frontLength*t));
  const lastSamples=[.36,.5,.64].map(t=>join+Math.floor(backLength*t));
  const tailSamples=third?[.36,.5,.64].map(t=>tailStart+Math.floor((end-tailStart)*t)):[];
  const boundaries=[...firstSamples.map(u=>span(u,first)),...lastSamples.map(u=>span(u,last)),
    ...tailSamples.map(u=>span(u,third.color))];
  const top=median(boundaries.map(pair=>pair[0])),bottom=median(boundaries.map(pair=>pair[1]));
  const height=bottom-top;
  if(height<4||height>depth*.08||v<top+height*.30||v>bottom-height*.30||
    boundaries.some(([a,b])=>Math.abs(a-top)>2||Math.abs(b-bottom)>2))return null;
  if(Math.min(frontLength,backLength,third?end-tailStart:Infinity)<height*.75||end-start<height*3)return null;
  if(top<2||bottom+2>=depth)return null;
  const outside=[...firstSamples,...lastSamples,...tailSamples].flatMap(u=>[read(u,top-2),read(u,bottom+1)]);
  const bg=dominantColor(outside);
  if(outside.filter(n=>distance(n,bg)<=12).length<outside.length*.82||distance(bg,first)<10||distance(bg,last)<10)return null;
  const reversed=saturation(last)>saturation(first),barColor=reversed?last:first,railColor=reversed?first:last;
  if(third&&!reversed)return null;
  // The exposed piece should share the parent surface on both long sides.
  // This keeps differently colored table cells out of the reconstructed rails.
  if(distance(railColor,bg)>=distance(barColor,bg)*.83)return null;
  const ends=[read(start-2,v),read(end+1,v)];
  if(ends.some(n=>distance(n,bg)>13))return null;
  const center=Math.floor((top+bottom)/2);
  const middleColor=(a,b)=>dominantColor([.34,.5,.66].flatMap(t=>[-1,0,1].map(d=>read(a+Math.floor((b-a)*t),center+d))));
  first=middleColor(start,join);
  last=middleColor(join,tailStart);
  const coreBar=reversed?last:first,coreRail=reversed?first:last;
  while(start>2&&distance(read(start-1,center),first)<=20)start--;
  while(end<length-2&&distance(read(end,center),third?coreRail:last)<=20)end++;
  if(reversed)while(join>start+2&&distance(read(join-1,center),last)<=20)join--;
  else while(join<end-2&&distance(read(join,center),first)<=20)join++;
  let barRight=reversed?end:join;
  if(third) {
    barRight=tailStart;
    while(barRight>join+2&&distance(read(barRight-1,center),last)>20)barRight--;
    while(barRight<end-1&&distance(read(barRight,center),last)<=20)barRight++;
  }
  const extent=(a,b)=>transposed?{x:top,y:a,w:height,h:b-a}:{x:a,y:top,w:b-a,h:height};
  const radiusAt=(u,direction,color)=>{
    const estimates=[];
    for(const d of [1,2,3]) {
      if(top+d>=center)continue;
      let inset=0;
      while(inset<height/2&&distance(read(u+direction*inset,top+d),color)>20)inset++;
      const dist=d+.5;
      estimates.push(inset<2?0:inset+dist+Math.sqrt(2*inset*dist));
    }
    return Math.round(Math.min(height/2,median(estimates)||0));
  };
  const railRadius=radiusAt(reversed?start:end-1,reversed?1:-1,coreRail);
  const outerRadius=radiusAt(reversed?barRight-1:start,reversed?-1:1,coreBar);
  const sharedRadius=radiusAt(reversed?join:join-1,reversed?1:-1,coreBar);
  const shape=(box,fill,underlay,name,headRadius,tailRadius)=>{
    const basic={...box,kind:'shape',type:'rect',fill:hex(fill),bg:hex(underlay),name};
    if(Math.max(headRadius,tailRadius)<2)return basic;
    if(Math.abs(headRadius-tailRadius)<3)return {...basic,type:'roundRect',radius:Math.max(2,Math.round((headRadius+tailRadius)/2))};
    const [a,b]=transposed?[box.y,box.y+box.h]:[box.x,box.x+box.w];
    const p=(u,v)=>transposed?[v,u]:[u,v];
    const cmd=(type,...positions)=>[type,...positions.flatMap(([u,v])=>p(u,v))];
    return {...basic,commands:[
      cmd('M',[a+headRadius,top]),cmd('L',[b-tailRadius,top]),
      cmd('Q',[b,top],[b,top+tailRadius]),cmd('L',[b,bottom-tailRadius]),
      cmd('Q',[b,bottom],[b-tailRadius,bottom]),cmd('L',[a+headRadius,bottom]),
      cmd('Q',[a,bottom],[a,bottom-headRadius]),cmd('L',[a,top+headRadius]),
      cmd('Q',[a,top],[a+headRadius,top]),['Z']
    ]};
  };
  return {
    rail:shape(extent(start,end),coreRail,bg,'Chart track',railRadius,railRadius),
    bar:shape(extent(reversed?join:start,barRight),coreBar,coreRail,'Chart bar',
      reversed?sharedRadius:outerRadius,reversed?outerRadius:sharedRadius)
  };
}

function detectPairedTracks(pixels) {
  const {width,height,data}=pixels;
  const tracks=[];
  for(const transposed of [false,true]) {
    const [length,depth]=transposed?[height,width]:[width,height];
    const read=(u,v)=>at(data,transposed?u*width+v:v*width+u);
    const scanned=new Set();
    for(let v=3;v<depth-3;v+=2) {
      let before,prior;
      for(let u=2;u<length-2;) {
        const start=u,color=read(u++,v);
        while(u<length-2&&distance(read(u,v),color)<=10)u++;
        const size=u-start;
        if(size<4)continue;
        if(prior&&size>=9&&prior.size>=9&&size+prior.size>=34&&start-prior.end<=3&&
          distance(prior.color,color)>=28&&Math.max(saturation(prior.color),saturation(color))>=22&&
          Math.abs(saturation(prior.color)-saturation(color))>=8&&Math.min(saturation(prior.color),saturation(color))<=37) {
          const key=[prior.start,start,u,prior.color,color,Math.floor(v/3)].join(':');
          if(!scanned.has(key)) {
            scanned.add(key);
            const middle=before&&prior.start-before.end<=3&&before.size>=9&&distance(before.color,color)<=15&&
              saturation(prior.color)>saturation(color)+8;
            const pair=middle?trackAt(read,before.start,prior.start,u,v,length,depth,before.color,prior.color,transposed,{start,color}):
              trackAt(read,prior.start,start,u,v,length,depth,prior.color,color,transposed);
            if(pair&&!tracks.some(t=>intersection(t.rail,pair.rail)>pair.rail.w*pair.rail.h*.7))tracks.push(pair);
          }
          if(tracks.length>=36)return tracks;
        }
        before=prior;
        prior={start,end:u,size,color};
      }
    }
  }
  return tracks;
}

export function detectBarTracks(pixels,shapes=[],knownBands) {
  const tracks=detectPairedTracks(pixels);
  const secondary=detectBandTracks(pixels,shapes,knownBands);
  return [...tracks,...secondary.filter(t=>!tracks.some(pair=>intersection(pair.rail,t.rail)>.6*t.rail.w*t.rail.h))];
}

export function detectDividers(pixels, knownBands) {
  const minWidth = pixels.width * .22;
  const bands = knownBands ?? collectBands(pixels).map(b => recoverRun(pixels, b)).filter(Boolean);
  return bands
    .filter(band => band.h <= 5 && band.w >= minWidth &&
      band.y > pixels.height * .04 && band.y < pixels.height * .96)
    .slice(0, 16)
    .map(({ x, y, w, h, color, bg }) => ({
      x, y, w, h, bg: hex(bg), fill: hex(color),
      type: 'rect', kind: 'shape', name: 'Divider'
    }));
}

export function detectGraphicRuns(pixels, shapes) {
  const bands = collectBands(pixels).map(b => recoverRun(pixels, b)).filter(Boolean);
  return { dividers: detectDividers(pixels, bands), tracks: detectBarTracks(pixels, shapes, bands) };
}

function isLetterStem(colors,width,height,box,ink) {
  const {x,y,w,h}=box;
  // Tall straight glyphs can survive as isolated components. Adjacent irregular
  // glyph ink on the same baseline distinguishes most of these from short rules.
  if(h<w*3||h>Math.min(42,height*.07))return false;
  const radius=Math.ceil(h*.85),right=Math.min(width,x+w+radius);
  const profiles=[];
  for(let row=y;row<y+h;row++) {
    let n=0,first=right,last=-1;
    for(let col=Math.max(0,x-radius);col<right;col++) {
      if(col>=x-2&&col<x+w+2||distance(colors[row*width+col],ink)>30)continue;
      n++;first=Math.min(first,col);last=Math.max(last,col);
    }
    if(n)profiles.push([n,first,last]);
  }
  if(profiles.length<h*.45)return false;
  const counts=profiles.map(row=>row[0]);
  const middle=median(counts);
  const irregular=profiles.filter(([n,a,b])=>Math.abs(n-middle)>=2||b-a>n+3);
  return middle>=2&&irregular.length>=Math.ceil(h*.22)&&profiles.length>=h*.44;
}

function fitFineLine(pixels, colors, members, count, bounds, existing, ocrLines) {
  const {width,height}=pixels, {x,y,w,h}=bounds;
  const minLength=Math.max(9,Math.round(Math.min(width,height)*.009));
  if(Math.max(w,h)<minLength||count>Math.hypot(w,h)*8||w>width*.98||h>height*.98)return null;
  if(ocrLines.some(box=>intersection(box,bounds)>.38*w*h))return null;
  let sumX=0,sumY=0,xx=0,yy=0,xy=0;
  for(let i=0;i<count;i++) {
    const u=members[i]%width+.5,v=Math.floor(members[i]/width)+.5;
    sumX+=u;sumY+=v;xx+=u*u;yy+=v*v;xy+=u*v;
  }
  const cx=sumX/count,cy=sumY/count,theta=.5*Math.atan2(2*(xy/count-cx*cy),xx/count-cx*cx-yy/count+cy*cy);
  const dx=Math.cos(theta),dy=Math.sin(theta);
  let start=Infinity,end=-Infinity,edge=0;
  for(let i=0;i<count;i++) {
    const u=members[i]%width+.5-cx,v=Math.floor(members[i]/width)+.5-cy;
    const t=u*dx+v*dy;
    start=Math.min(start,t);end=Math.max(end,t);edge=Math.max(edge,Math.abs(dx*v-dy*u));
  }
  const length=end-start+1;
  if(length<minLength||edge>3.7||length/(2*edge+1)<3.4||count<length*.52)return null;
  const sample=(t,d)=>{
    const px=Math.floor(cx+t*dx-d*dy),py=Math.floor(cy+t*dy+d*dx);
    return px>=0&&px<width&&py>=0&&py<height?colors[py*width+px]:null;
  };
  const outside=[];
  for(let k=1;k<9;k++) {
    const t=start+(k/9)*(end-start);
    outside.push(sample(t,-edge-2.4),sample(t,edge+2.4));
  }
  outside.push(sample(start-2.7,0),sample(end+2.7,0));
  const verified=outside.filter(color=>color!==null);
  if(verified.length<14)return null;
  const bg=dominantColor(verified);
  if(verified.filter(color=>distance(bg,color)<=15).length<verified.length*.88)return null;
  const seed=dominantColor(Array.from({length:Math.min(21,count)},(_,i)=>colors[members[Math.floor(i*count/Math.min(21,count))]]));
  if(distance(bg,seed)<20)return null;
  const underlay=channels(bg),vector=channels(seed).map((n,i)=>n-underlay[i]);
  const squared=vector.reduce((a,b)=>a+b*b,0),peaks=[];
  // If the first component is an antialias fringe, take the more opaque ink
  // from the same color direction before estimating width and removing pixels.
  for(let k=1;k<10;k++) {
    const t=start+(k/10)*(end-start);
    let best=seed,maxAlpha=1;
    for(let d=-edge-3;d<edge+3;d+=.6) {
      const color=sample(t,d);
      if(color===null)continue;
      const actual=channels(color);
      const alpha=actual.reduce((n,c,i)=>n+(c-underlay[i])*vector[i],0)/squared;
      if(alpha>maxAlpha&&actual.every((n,i)=>Math.abs(n-underlay[i]-alpha*vector[i])<=12)) {
        maxAlpha=alpha;
        best=color;
      }
    }
    peaks.push(best);
  }
  const ink=dominantColor(peaks);
  if(distance(bg,ink)<24||h>w*4&&h<26&&saturation(ink)<31||isLetterStem(colors,width,height,bounds,ink))return null;
  if(existing.some(item=>duplicatesStroke(item,bounds,ink)))return null;
  const rgb=channels(ink),delta=rgb.map((n,i)=>n-underlay[i]);
  const norm=delta.reduce((a,b)=>a+b*b,0);
  const box={x:Math.max(0,x-2),y:Math.max(0,y-2),w:0,h:0};
  box.w=Math.min(width,x+w+2)-box.x;
  box.h=Math.min(height,y+h+2)-box.y;
  const mask=new Uint8Array(box.w*box.h);
  let coverage=0, weightedDistance=0;
  for(let j=0;j<box.h;j++)for(let i=0;i<box.w;i++) {
    const px=box.x+i+.5-cx,py=box.y+j+.5-cy;
    const t=px*dx+py*dy;
    const fromCenter=dx*py-dy*px;
    if(t<start-1.05||t>end+1.05||Math.abs(fromCenter)>edge+2.3)continue;
    const p=channels(colors[(box.y+j)*width+box.x+i]);
    const alpha=Math.min(1,p.reduce((n,c,k)=>n+(c-underlay[k])*delta[k],0)/norm);
    if(alpha<.06||p.some((n,k)=>Math.abs(n-underlay[k]-alpha*delta[k])>14))continue;
    coverage+=alpha;
    weightedDistance+=alpha*fromCenter;
    mask[j*box.w+i]=255;
  }
  const strokeWidth=coverage/length;
  if(strokeWidth<.52||strokeWidth>7||length/strokeWidth<3.4)return null;
  const move=weightedDistance/coverage;
  const point=t=>[cx+t*dx-move*dy,cy+t*dy+move*dx];
  return {...box,kind:'shape',type:'rect',stroke:hex(ink),strokeWidth,strokeCap:'flat',
    bg:hex(bg),name:'Recovered fine line',commands:[['M',...point(start-.5)],['L',...point(end+.5)]],mask};
}

function duplicatesStroke(item,box,ink) {
  const {x,y,w,h}=box,hit=intersection(item,box);
  if(hit>.64*w*h&&[item.fill,item.stroke].some(color=>color&&distance(parseInt(color,16),ink)<25))return true;
  if(!item.fill&&!item.stroke||item.w<=w*1.15||item.h<=h*1.15)return false;
  const vertical=h>w*5&&y>=item.y-2&&y+h<=item.y+item.h+2;
  const horizontal=w>h*5&&x>=item.x-2&&x+w<=item.x+item.w+2;
  const near=(a,b,c)=>Math.min(Math.abs(a-b),Math.abs(a-c))<=5;
  return vertical&&near(x+w/2,item.x,item.x+item.w)||horizontal&&near(y+h/2,item.y,item.y+item.h);
}

export function detectFineLines(pixels, existing=[], ocrLines=[]) {
  const {width,height,data}=pixels,size=width*height;
  const colors=new Uint32Array(size), visited=new Uint8Array(size), members=new Int32Array(size);
  const lines=[];
  for(let i=0;i<size;i++)colors[i]=at(data,i);
  for(let seed=0;seed<size;seed++) {
    const ink=colors[seed];
    if(visited[seed]||saturation(ink)<13)continue;
    visited[seed]=1;
    members[0]=seed;
    let count=1,left=width,top=height,right=0,bottom=0;
    for(let i=0;i<count;i++) {
      const px=members[i]%width,py=Math.floor(members[i]/width);
      left=Math.min(left,px);top=Math.min(top,py);right=Math.max(right,px);bottom=Math.max(bottom,py);
      for(let y=Math.max(0,py-1);y<=Math.min(height-1,py+1);y++) {
        for(let x=Math.max(0,px-1);x<=Math.min(width-1,px+1);x++) {
          const j=y*width+x;
          if(visited[j]||distance(ink,colors[j])>16)continue;
          members[count++]=j;
          visited[j]=1;
        }
      }
    }
    if(count<8)continue;
    const line=fitFineLine(pixels,colors,members,count,{x:left,y:top,w:right-left+1,h:bottom-top+1},existing,ocrLines);
    if(!line||lines.some(other=>intersection(line,other)>.65*line.w*line.h&&distance(parseInt(line.stroke,16),parseInt(other.stroke,16))<37))continue;
    lines.push(line);
    if(lines.length>=96)break;
  }
  return lines.sort((a,b)=>b.strokeWidth-a.strokeWidth).filter((line,i,ordered)=>
    !ordered.slice(0,i).some(other=>intersection(line,other)>.47*line.w*line.h&&
      distance(parseInt(line.stroke,16),parseInt(other.stroke,16))<35));
}
