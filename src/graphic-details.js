const area=box=>box.w*box.h;
const overlap=(a,b)=>Math.max(0,Math.min(a.x+a.w,b.x+b.w)-Math.max(a.x,b.x))*
  Math.max(0,Math.min(a.y+a.h,b.y+b.h)-Math.max(a.y,b.y));
const iou=(a,b)=>overlap(a,b)/(area(a)+area(b)-overlap(a,b));
const hex=n=>n.toString(16).padStart(6,'0');
const colorAt=({width,data},x,y)=>{
  const i=(y*width+x)*4;
  return (data[i]<<16)|(data[i+1]<<8)|data[i+2];
};
const distance=(a,b)=>Math.max(Math.abs((a>>16)-(b>>16)),Math.abs(((a>>8)&255)-((b>>8)&255)),Math.abs((a&255)-(b&255)));
const flatShape=shape=>shape.kind==='shape'&&shape.fill&&!shape.gradient&&!shape.layer;
const fillOf=shape=>parseInt(shape.fill,16);
const covers=(a,b,pad=0)=>b.x>=a.x-pad&&b.y>=a.y-pad&&b.x+b.w<=a.x+a.w+pad&&b.y+b.h<=a.y+a.h+pad;

function frequent(samples,tolerance=12) {
  let color=0,count=0;
  for(const sample of samples) {
    const hits=samples.filter(value=>distance(sample,value)<=tolerance).length;
    if(hits>count){color=sample;count=hits;}
  }
  return {color,ratio:count/samples.length};
}

function panelRadius(shape) {
  if(shape.radius)return shape.radius;
  if(!shape.vertices)return 0;
  // At an aligned overlap the two left corners may be the only original ones.
  const offsets=[shape.y,shape.y+shape.h].map(y=>Math.min(...shape.vertices.map(([a,b])=>Math.hypot(a-shape.x,b-y))));
  return offsets[0]>1.5&&offsets[1]>1.5&&Math.abs(offsets[0]-offsets[1])<5?
    Math.round((offsets[0]+offsets[1])/(2*(Math.SQRT2-1))):0;
}

function completeBands(pixels,shapes) {
  const {width}=pixels;
  return shapes.map(shape=>{
    if(!flatShape(shape)||!shape.vertices||shape.w<shape.h*1.75||shape.h<22||shape.occludedBy)return shape;
    const base=Number.parseInt(shape.bg,16),color=fillOf(shape);
    if(!Number.isFinite(base)||distance(color,base)<5||distance(color,base)>36)return shape;
    const radius=panelRadius(shape);
    if(radius<4||radius>shape.h*.29)return shape;
    const front=shapes.find(peer=>peer!==shape&&flatShape(peer)&&peer.type==='roundRect'&&
      peer.x-shape.x>=Math.max(48,shape.h*1.6)&&peer.x<=shape.x+shape.w+2&&
      shape.x+shape.w-peer.x<=Math.max(27,shape.h*.16)&&Math.abs(peer.y-shape.y)<=2&&
      Math.abs(peer.y+peer.h-shape.y-shape.h)<=2&&Math.abs((peer.radius||0)-radius)<=Math.max(6,radius*.35)&&
      peer.w>=shape.w*.80&&peer.w<=shape.w*1.36&&distance(fillOf(peer),color)>=75);
    if(!front||front.x+front.w>width-3)return shape;
    // Verify both long edges of the exposed portion and the common outside paint.
    const rows=Array.from({length:11},(_,i)=>shape.x+Math.round(shape.w*(.12+i*.067)));
    if(rows.filter(x=>[
      [shape.y-3,base],[shape.y+4,color],[shape.y+shape.h-5,color],[shape.y+shape.h+3,base]
    ].every(([y,expected])=>y>=0&&y<pixels.height&&distance(colorAt(pixels,x,y),expected)<=9)).length<9)return shape;
    const edge=Math.min(front.x+front.w+3,width-1);
    if([.28,.5,.72].some(t=>distance(colorAt(pixels,edge,front.y+Math.floor(front.h*t)),base)>13))return shape;
    const {vertices,mask,...rest}=shape;
    return {...rest,w:front.x+front.w-shape.x,type:'roundRect',radius,
      name:'Recovered aligned overlap',occludedBy:[front]};
  });
}

function outlinedPlates(pixels,shapes) {
  const borders=shapes.filter(s=>flatShape(s)&&s.h<=4&&s.w>=120&&s.w>=s.h*20&&/^(Divider|Recovered divider|Graphic rule)$/.test(s.name||''));
  const replaced=new Set(),plates=[];
  for(const top of borders) {
    if(replaced.has(top))continue;
    for(const bottom of borders) {
      const h=bottom.y+bottom.h-top.y, stroke=fillOf(top);
      if(replaced.has(bottom)||h<42||h>pixels.height*.53||distance(stroke,fillOf(bottom))>18||
        Math.abs(top.x-bottom.x)>6||Math.abs(top.w-bottom.w)>8)continue;
      const parent=shapes.filter(p=>flatShape(p)&&p.type==='roundRect'&&covers(p,top)&&covers(p,bottom))
        .sort((a,b)=>area(a)-area(b))[0];
      if(!parent||distance(fillOf(parent),stroke)<16||distance(fillOf(parent),stroke)>64)continue;
      const margin=Math.min(64,Math.ceil(h*.28)),rightOf=top.x+top.w-1;
      const straight=(start,end)=>{
        let best=null;
        for(let x=start;x<=end;x++) {
          let hits=0,longest=0,run=0;
          for(let y=top.y+Math.round(h*.06);y<bottom.y-Math.round(h*.06);y++) {
            if(distance(colorAt(pixels,x,y),stroke)<=22){hits++;longest=Math.max(longest,++run);}
            else run=0;
          }
          if(!best||best.hits<hits)best={x,hits,longest};
        }
        return best;
      };
      const left=straight(Math.max(parent.x+3,top.x-margin),top.x-3);
      const right=straight(rightOf+3,Math.min(parent.x+parent.w-4,rightOf+margin));
      if(!left||!right||left.hits<h*.29||right.hits<h*.095||left.longest<h*.19||right.longest<h*.085)continue;
      const radius=Math.round((top.x-left.x+bottom.x-left.x)/2);
      if(radius<5||radius>h*.29||Math.abs(right.x-rightOf-radius)>Math.max(8,radius*.70))continue;
      const box={x:left.x,y:top.y,w:right.x-left.x+1,h};
      if(!covers(parent,box)||shapes.some(s=>flatShape(s)&&iou(s,box)>.83)||plates.some(s=>iou(s,box)>.83))continue;
      const inside=[];
      for(let y=1;y<=10;y++)for(let x=1;x<=11;x++)inside.push(colorAt(pixels,box.x+Math.round(box.w*x/12),box.y+Math.round(box.h*y/11)));
      const {color,ratio}=frequent(inside,2),bg=fillOf(parent);
      if(ratio<.77||distance(color,bg)>16||distance(color,stroke)<16)continue;
      // The horizontals and both surviving vertical edges belong to one border.
      // Hold the observed stroke inside the inferred rounded silhouette.
      plates.push({...box,kind:'shape',type:'roundRect',radius,fill:hex(color),bg:hex(bg),
        stroke:hex(stroke),strokeWidth:Math.max(1,(top.h+bottom.h)/2),name:'Recovered muted plate',graphicDetail:true});
      replaced.add(top);
      replaced.add(bottom);
      break;
    }
  }
  return [...shapes.filter(s=>!replaced.has(s)),...plates];
}

function pointInPanel(shape,x,y) {
  if(x<shape.x||y<shape.y||x>=shape.x+shape.w||y>=shape.y+shape.h)return false;
  const r=shape.type==='roundRect'?(shape.radius||Math.min(shape.w,shape.h)/6):0;
  if(!r)return true;
  const dx=Math.max(shape.x+r-x,0,x-shape.x-shape.w+r+1);
  const dy=Math.max(shape.y+r-y,0,y-shape.y-shape.h+r+1);
  return dx*dx+dy*dy<=r*r;
}

function boundsOfUniformPaint(pixels,colors) {
  const {width,height}=pixels, stats=[];
  for(const color of colors) {
    const rows=new Uint32Array(height),cols=new Uint32Array(width);
    let count=0;
    for(let y=0;y<height;y++)for(let x=0;x<width;x++) {
      if(distance(colorAt(pixels,x,y),color)>1)continue;
      rows[y]++;cols[x]++;count++;
    }
    const span=(values,min)=>{
      let first=values.findIndex(n=>n>=min),last=values.length-1;
      while(last>first&&values[last]<min)last--;
      return [first,last+1];
    };
    const [x,right]=span(cols,Math.max(9,height*.021)),[y,bottom]=span(rows,Math.max(14,width*.027));
    const box={x,y,w:right-x,h:bottom-y};
    if(x>=0&&y>=0&&box.w>=width*.27&&box.h>=height*.19&&count/area(box)>=.25)stats.push({...box,color});
  }
  return stats;
}

function roundedOutline(pixels,box,color,bg,front) {
  const {width,height}=pixels,clear=(x,y)=>!front.some(s=>pointInPanel(s,x,y));
  for(const side of [0,1,2,3]) {
    if(side===0&&box.x===0||side===1&&box.x+box.w===width||
      side===2&&box.y===0||side===3&&box.y+box.h===height)continue;
    const horizontal=side>=2,length=horizontal?box.w:box.h;
    let available=0,hits=0,occluded=0;
    for(let k=Math.floor(length*.075);k<length*.925;k+=Math.max(3,Math.floor(length/70))) {
      const xy=offset=>horizontal?[box.x+k,side===2?box.y+offset:box.y+box.h-1-offset]:
        [side===0?box.x+offset:box.x+box.w-1-offset,box.y+k];
      const inside=xy(4),outside=xy(-4);
      if(![inside,outside].every(([x,y])=>x>=0&&y>=0&&x<width&&y<height&&clear(x,y)))continue;
      available++;
      const inner=colorAt(pixels,...inside),outer=colorAt(pixels,...outside);
      if(distance(inner,color)<=2&&distance(outer,bg)<=2)hits++;
      else if(distance(inner,color)>36&&distance(outer,bg)>36&&distance(inner,outer)<=12)occluded++;
    }
    if(hits<3||hits<available*.40||hits<(available-occluded)*.67)return 0;
  }
  let bestRadius=0,bestScore=-Infinity;
  const seen=[];
  const [xs,ys]=[[box.x,box.x+box.w-1],[box.y,box.y+box.h-1]];
  for(const [i,x] of xs.entries())for(const [j,y] of ys.entries()) {
    const dx=i===0?1:-1,dy=j===0?1:-1;
    for(let u=1;u<=55;u+=3)for(let v=1;v<=55;v+=3) {
      const px=x+dx*u,py=y+dy*v;
      if(!clear(px,py))continue;
      const sample=colorAt(pixels,px,py);
      if(distance(sample,color)<=1)seen.push([u,v,true]);
      else if(distance(sample,bg)<=1)seen.push([u,v,false]);
    }
  }
  if(seen.filter(p=>!p[2]).length<10)return 0;
  for(let r=5;r<=Math.min(54,Math.floor(Math.min(box.w,box.h)*.21));r++) {
    const score=seen.reduce((n,[u,v,isFill])=>n+Number(isFill===(Math.hypot(Math.max(0,r-u),Math.max(0,r-v))<=r)),0);
    if(score>bestScore){bestScore=score;bestRadius=r;}
  }
  return bestScore>=seen.length*.91?bestRadius:0;
}

function paleNestedPanels(pixels,shapes) {
  if(Math.min(pixels.width,pixels.height)<240)return shapes;
  const {width,height}=pixels,corners=[[4,4],[width-5,4],[4,height-5],[width-5,height-5]];
  const paper=colorAt(pixels,...corners[0]);
  if(Math.min(paper>>16,(paper>>8)&255,paper&255)<222||corners.some(p=>distance(colorAt(pixels,...p),paper)>2))return shapes;
  const counts=new Map();
  let sampled=0;
  for(let y=4;y<height;y+=7)for(let x=4;x<width;x+=7) {
    sampled++;
    const n=colorAt(pixels,x,y),difference=distance(n,paper);
    if(difference>=5&&difference<=18)counts.set(n,(counts.get(n)||0)+1);
  }
  const colors=[...counts].sort((a,b)=>b[1]-a[1]).filter(([,n])=>n>sampled*.065).slice(0,5).map(([color])=>color);
  if(colors.length<2||!shapes.some(flatShape))return shapes;
  const plates=boundsOfUniformPaint(pixels,colors);
  for(const field of plates) {
    const edgeCount=Number(field.x===0)+Number(field.y===0)+Number(field.x+field.w===width)+Number(field.y+field.h===height);
    if(edgeCount!==1||field.w<width*.43||field.h<height*.29||area(field)>width*height*.72||
      shapes.some(s=>flatShape(s)&&iou(s,field)>.85))continue;
    const inside=plates.find(p=>{
      const difference=distance(p.color,field.color);
      return p!==field&&difference>=5&&difference<=9&&covers(field,p)&&area(p)<=area(field)*.62&&
        p.x>=field.x+9&&p.y>=field.y+9&&p.x+p.w<=field.x+field.w-9&&p.y+p.h<=field.y+field.h-9&&
        !shapes.some(s=>flatShape(s)&&iou(s,p)>.85);
    });
    if(!inside)continue;
    const front=shapes.filter(s=>flatShape(s)&&overlap(s,field)>area(field)*.07&&
      overlap(s,field)<area(field)*.48&&distance(fillOf(s),field.color)>=6&&Math.min(s.w,s.h)>=55);
    if(!front.some(s=>overlap(s,inside)>=area(inside)*.04))continue;
    const radius=roundedOutline(pixels,field,field.color,paper,[...front,inside]);
    const innerRadius=roundedOutline(pixels,inside,inside.color,field.color,front);
    if(!radius||!innerRadius)continue;
    const surface=(s,r,bg,occludedBy)=>({x:s.x,y:s.y,w:s.w,h:s.h,kind:'shape',type:'roundRect',
      radius:r,fill:hex(s.color),bg:hex(bg),name:'Recovered pale panel',graphicDetail:true,verifiedFlatBacking:true,occludedBy});
    const panel=surface(inside,innerRadius,field.color,front);
    return [...shapes,surface(field,radius,paper,[...front,panel]),panel];
  }
  return shapes;
}

function isolatedMarkerContext(dot,parent,shapes) {
  const y=dot.y+dot.h/2;
  const chip=shapes.some(s=>s!==parent&&flatShape(s)&&s.type==='roundRect'&&s.w>=dot.w*3&&
    s.h>=dot.h*1.3&&s.h<=dot.h*3.2&&parent&&covers(parent,s,3)&&
    Math.abs(s.y+s.h*.5-y)<=dot.h*.36&&dot.x-s.x-s.w>=dot.w&&dot.x-s.x-s.w<=dot.w*5);
  return chip&&shapes.some(s=>s!==parent&&s.kind==='shape'&&s.w>=dot.w*2.5&&s.w<=dot.w*7&&s.h<=dot.h*.52&&
    !!(s.fill||s.stroke)&&covers(parent,s,3)&&Math.abs(s.y+s.h*.5-y)<=dot.h*.36&&
    s.x-dot.x-dot.w>=dot.w*.55&&s.x-dot.x-dot.w<=dot.w*4);
}

function surfaceFor(pixels,box,shapes,gradient) {
  if(box.x<3||box.y<3||box.x+box.w+2>=pixels.width||box.y+box.h+2>=pixels.height)return null;
  const ring=[];
  for(let j=1;j<=13;j++) {
    const x=box.x+Math.floor(box.w*j/14),y=box.y+Math.floor(box.h*j/14);
    ring.push([x,Math.max(0,box.y-4)],[x,Math.min(pixels.height-1,box.y+box.h+3)],
      [Math.max(0,box.x-4),y],[Math.min(pixels.width-1,box.x+box.w+3),y]);
  }
  const loc=ring.map(([x,y])=>colorAt(pixels,x,y));
  for(const parent of [...shapes].sort((a,b)=>area(a)-area(b))) {
    if(!flatShape(parent)||area(parent)<area(box)*1.55||!covers(parent,box))continue;
    const color=fillOf(parent);
    if(loc.filter(n=>distance(n,color)<=12).length>=loc.length*.85)return color;
  }
  if(gradient&&ring.filter(([x,y],i)=>distance(loc[i],gradient(x,y))<=12).length>=ring.length*.89)
    return gradient(box.x+Math.floor(box.w/2),box.y+Math.floor(box.h/2));
  const {color,ratio}=frequent(loc,9);
  return ratio>=.92?color:null;
}

function detachContour(cv,contour,tolerance) {
  const approx=new cv.Mat();
  try {
    cv.approxPolyDP(contour,approx,tolerance,true);
    const vertices=[];
    for(let i=0;i<approx.data32S.length;i+=2)vertices.push([approx.data32S[i]+.5,approx.data32S[i+1]+.5]);
    return vertices;
  } finally {approx.delete();}
}

function verifyDisk(pixels,box,color,bg) {
  if(Math.min(box.w,box.h)<12||Math.max(box.w,box.h)>64||Math.min(box.w,box.h)/Math.max(box.w,box.h)<.89)return false;
  const sample=(i,r)=>{
    const a=i*Math.PI/16;
    return colorAt(pixels,box.x+Math.floor(box.w*(.5+.5*r*Math.cos(a))),box.y+Math.floor(box.h*(.5+.5*r*Math.sin(a))));
  };
  let core=0,edge=0;
  for(let i=0;i<32;i++) {
    if(distance(sample(i,.79),color)<=13)core++;
    if(distance(sample(i,1.12),bg)<=16)edge++;
  }
  return core>=29&&edge>=(Math.max(box.w,box.h)<21?23:28);
}

// A native mark must be a coherent color region on a verified uniform surface.
function canPromotePolygon(vertices,box,density,outline) {
  const {w,h}=box;
  if(vertices.length<3||vertices.length>8||density<.15)return false;
  if(w>=h*3.2&&w>=95&&h>=13)return density>=.59&&vertices.length<=6;
  if(w<25||h<20||w/h<1.25||w/h>3.2||density>.74||outline<1.8*Math.hypot(w,h))return false;
  const left=vertices.filter(p=>p[0]<box.x+w*.23),right=vertices.filter(p=>p[0]>box.x+w*.77);
  // The long diagonal(s) and narrow tip distinguish geometric marks from letters.
  return left.some(([x,y])=>y>box.y+h*.77)&&right.some(([x,y])=>y>box.y+h*.77)&&
    vertices.some(([x,y])=>x>box.x+w*.24&&x<box.x+w*.79&&y<box.y+h*.17);
}

function colorsToInspect(pixels) {
  const {width,height,data}=pixels, colors=new Uint32Array(width*height);
  const bins=new Map();
  for(let i=0;i<colors.length;i++) {
    const j=i*4,color=(data[j]<<16)|(data[j+1]<<8)|data[j+2];
    colors[i]=color;
    // Skip sampled white/gray paper, while preserving colored ink and accents.
    if((i&3)!==0||Math.max(data[j],data[j+1],data[j+2])-Math.min(data[j],data[j+1],data[j+2])<25)continue;
    const key=color&0xf8f8f8;
    let bin=bins.get(key);
    if(!bin){bin={n:0,colors:new Map()};bins.set(key,bin);}
    bin.n++;
    bin.colors.set(color,(bin.colors.get(color)||0)+1);
  }
  const palette=[];
  for(const {colors:counts,n} of [...bins.values()].sort((a,b)=>b.n-a.n)) {
    if(n<20)break;
    const [color]=[...counts].reduce((best,next)=>next[1]>best[1]?next:best);
    if(palette.some(prior=>distance(prior,color)<=14))continue;
    palette.push(color);
    if(palette.length>=17)break;
  }
  return {colors,palette};
}

function detectContours(cv,pixels,shapes,lines,gradient) {
  const {width,height}=pixels;
  const {colors,palette}=colorsToInspect(pixels);
  const mask=new cv.Mat(height,width,cv.CV_8UC1);
  const findings=[],smallDisks=[];
  try {
    for(const color of palette) {
      const data=mask.data;
      for(let i=0;i<data.length;i++)data[i]=distance(color,colors[i])<=13?255:0;
      const contours=new cv.MatVector(),hierarchy=new cv.Mat();
      try {
        cv.findContours(mask,contours,hierarchy,cv.RETR_EXTERNAL,cv.CHAIN_APPROX_SIMPLE);
        for(let k=0;k<contours.size();k++) {
          const contour=contours.get(k);
          try {
            const {x,y,width:w,height:h}=cv.boundingRect(contour),box={x,y,w,h};
            if(w<12||h<11||w*h>width*height*.045||w>width*.51||h>height*.23||x<3||y<3||
              x+w+3>=width||y+h+3>=height||shapes.some(s=>flatShape(s)&&iou(s,box)>.64&&distance(fillOf(s),color)<18))continue;
            const covered=Math.abs(cv.contourArea(contour)),density=covered/(w*h);
            const small=Math.max(w,h)<21;
            if(covered<(small?75:145)||density<.15||lines.some(line=>(line.confidence??100)>=76&&
              (line.inkBoxes?.length?line.inkBoxes:[line]).filter(glyph=>overlap(box,glyph)>area(glyph)*.45).length>=2&&
              overlap(line,box)>.24*area(box)))continue;
            const bg=surfaceFor(pixels,box,shapes,gradient);
            if(bg===null||distance(bg,color)<24)continue;
            const disk=density>=(small?.56:.60)&&density<=.88&&verifyDisk(pixels,box,color,bg);
            const vertices=disk?null:detachContour(cv,contour,Math.max(1.2,Math.min(w,h)*.032));
            const edgeMark=!disk&&shapes.some(p=>p.name==='Recovered muted plate'&&
              area(p)>area(box)*4&&overlap(p,box)>area(box)*.64&&overlap(p,box)<area(box)*.94)&&
              w>=34&&h>=23&&w/h>=1.2&&w/h<3.5&&density>=.22&&density<.53&&vertices.length>=7&&vertices.length<=12&&
              cv.arcLength(contour,true)>2*Math.hypot(w,h);
            if(!disk&&!edgeMark&&!canPromotePolygon(vertices,box,density,cv.arcLength(contour,true)))continue;
            if(!disk&&w<h*3.2&&!shapes.some(shape=>flatShape(shape)&&covers(shape,box,2)))continue;
            const target=small?smallDisks:findings;
            if(target.some(shape=>iou(shape,box)>.65)||small&&!disk)continue;
            const shape={...box,kind:'shape',type:disk?'ellipse':'rect',...(vertices?{vertices}:{}),
              fill:hex(color),bg:hex(bg),name:small?'Recovered status dot':disk?'Recovered accent disk':'Recovered geometric mark',graphicDetail:true};
            if(small)shape.parent=shapes.filter(p=>flatShape(p)&&covers(p,box,3)&&distance(fillOf(p),bg)<=9).sort((a,b)=>area(a)-area(b))[0];
            target.push(shape);
          } finally {contour.delete();}
        }
      } finally {contours.delete();hierarchy.delete();}
    }
  } finally {mask.delete();}
  // Small coincident circles need a repeated, widely spaced placement outside recognized ink.
  for(const {parent,...dot} of smallDisks) {
    if(!parent||lines.some(l=>(l.confidence??100)>=68&&overlap(l,dot)>.2*area(dot)))continue;
    if(isolatedMarkerContext(dot,parent,shapes)||smallDisks.some(peer=>{
      const dx=Math.abs(dot.x-peer.x),dy=Math.abs(dot.y-peer.y),diameter=Math.max(dot.w,dot.h);
      return peer.parent===parent&&distance(fillOf(peer),fillOf(dot))<=4&&Math.abs(dot.w-peer.w)<=2&&Math.abs(dot.h-peer.h)<=2&&
        ((dx<=2&&dy>=diameter*3.5&&dy<parent.h*.55)||(dy<=2&&dx>=diameter*3.5&&dx<parent.w*.55));
    }))findings.push(dot);
  }
  return findings.slice(0,12);
}

export function recoverGraphicDetails(cv,pixels,shapes,lines=[],{gradient}={}) {
  const completed=paleNestedPanels(pixels,outlinedPlates(pixels,completeBands(pixels,shapes)));
  return [...completed,...detectContours(cv,pixels,completed,lines,gradient)];
}

export function photoDuplicatesGraphicDetail(pixels,image,shapes) {
  if(!/^(Circular graphic|Clipped picture)/.test(image.name||''))return false;
  const marks=shapes.filter(shape=>shape.graphicDetail);
  if(marks.some(mark=>iou(mark,image)>=.67))return true;
  const parent=shapes.find(shape=>flatShape(shape)&&iou(shape,image)>.86&&marks.some(mark=>covers(shape,mark,2)));
  if(!parent||!image.mask)return false;
  const fill=fillOf(parent);
  let inside=0, matching=0;
  for(let y=1;y<image.h;y+=2)for(let x=1;x<image.w;x+=2) {
    if(image.mask[y*image.w+x]<170)continue;
    inside++;
    if(distance(colorAt(pixels,image.x+x,image.y+y),fill)<=12)matching++;
  }
  return inside>0&&matching/inside>=.69;
}
