function colorOf(data, index) {
  const i = index * 4;
  return (data[i] << 16) | (data[i+1] << 8) | data[i+2];
}

function closeColor(a, b, tolerance) {
  return Math.max(Math.abs((a >> 16) - (b >> 16)), Math.abs(((a >> 8) & 255) - ((b >> 8) & 255)), Math.abs((a & 255) - (b & 255))) <= tolerance;
}

function hex(color) {
  return color.toString(16).padStart(6, '0');
}

const contains = {
  rect: () => true,
  ellipse: (x,y) => (2*x-1)**2 + (2*y-1)**2 <= 1,
  triangle: (x,y) => Math.abs(2*x-1) <= y,
  rtTriangle: (x,y) => x <= y,
  diamond: (x,y) => Math.abs(2*x-1) + Math.abs(2*y-1) <= 1,
  rightArrow: (x,y) => x <= .5 ? y >= .25 && y <= .75 : Math.abs(2*y-1) <= 2*(1-x),
  leftArrow: (x,y) => x >= .5 ? y >= .25 && y <= .75 : Math.abs(2*y-1) <= 2*x
};

function fitShape(labels, width, id, box) {
  const {x,y,w,h} = box;
  const models = Object.keys(contains);
  const intersection = models.map(() => 0), union = models.map(() => 0);
  const stride = Math.max(1, Math.floor(Math.min(w,h) / 64));
  for (let dy=0; dy<h; dy+=stride) for (let dx=0; dx<w; dx+=stride) {
    const member = labels[(y+dy)*width+x+dx] === id;
    for (const [i,type] of models.entries()) {
      const inside = contains[type]((dx+.5)/w,(dy+.5)/h);
      if (member && inside) intersection[i]++;
      if (member || inside) union[i]++;
    }
  }
  const scores = intersection.map((n,i) => n/union[i]);
  const best = scores.indexOf(Math.max(...scores));
  return scores[best] >= .94 ? models[best] : null;
}

function surroundingColor(read, width, height, {x,y,w,h}, fill) {
  const x0=x-2, x1=x+w+1, y0=y-2, y1=y+h+1;
  if (x0<0 || y0<0 || x1>=width || y1>=height) return null;
  const samples=[];
  const step=Math.max(1,Math.floor(Math.min(w,h)/20));
  for (let px=x0; px<=x1; px+=step) samples.push(read(px,y0),read(px,y1));
  for (let py=y0; py<=y1; py+=step) samples.push(read(x0,py),read(x1,py));
  const sorted=samples.toSorted((a,b)=>a-b);
  const bg=sorted[Math.floor(sorted.length/2)];
  if (closeColor(fill,bg,32) || samples.some(color=>!closeColor(color,bg,15))) return null;
  return bg;
}

export function detectShapes({data,width,height}) {
  const labels = new Int32Array(width*height);
  const queue = new Int32Array(labels.length);
  const read = (x,y) => colorOf(data,y*width+x);
  const found = [];
  let id=0;
  for (let origin=0; origin<labels.length; origin++) {
    if (labels[origin]) continue;
    const fill=colorOf(data,origin);
    let x0=width, y0=height, x1=0, y1=0, head=0, tail=0;
    id++;
    const visit=index=>{
      if (labels[index] || !closeColor(colorOf(data,index),fill,12)) return;
      queue[tail++]=index;
      labels[index]=id;
    };
    visit(origin);
    while (head<tail) {
      const index=queue[head++], x=index%width, y=Math.floor(index/width);
      x0=Math.min(x,x0); x1=Math.max(x,x1); y0=Math.min(y,y0); y1=Math.max(y,y1);
      if (x) visit(index-1);
      if (x+1<width) visit(index+1);
      if (y) visit(index-width);
      if (y+1<height) visit(index+width);
    }
    const w=x1-x0+1, h=y1-y0+1, box={x:x0,y:y0,w,h};
    if (tail<180 || Math.min(w,h)<12 || w*h>labels.length*.55) continue;
    const bg=surroundingColor(read,width,height,box,fill);
    if (bg===null) continue;
    const type=fitShape(labels,width,id,box);
    if (!type) continue;
    // Reject a bounding box containing additional artwork before clearing it.
    let foreign=0;
    for (let y=y0; y<=y1; y++) for (let x=x0; x<=x1; x++) {
      const color=read(x,y);
      const between=[16,8,0].every(shift=>{
        const a=(fill>>shift)&255,b=(bg>>shift)&255,k=(color>>shift)&255;
        return k>=Math.min(a,b)-15 && k<=Math.max(a,b)+15;
      });
      if (!between) foreign++;
    }
    if (foreign>w*h*.005 || found.some(s=>s.x<x0+w && s.x+s.w>x0 && s.y<y0+h && s.y+s.h>y0)) continue;
    found.push({...box,type,fill:hex(fill),bg:hex(bg),enabled:true});
    if (found.length===100) break;
  }
  return found;
}

