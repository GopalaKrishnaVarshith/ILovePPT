const area=box=>box.w*box.h;
const intersection=(a,b)=>Math.max(0,Math.min(a.x+a.w,b.x+b.w)-Math.max(a.x,b.x))*
  Math.max(0,Math.min(a.y+a.h,b.y+b.h)-Math.max(a.y,b.y));
const contains=(a,b,slack=0)=>b.x>=a.x-slack&&b.y>=a.y-slack&&
  b.x+b.w<=a.x+a.w+slack&&b.y+b.h<=a.y+a.h+slack;
const channel=(n,c)=>(n>>((2-c)*8))&255;
const colorAt=(pixels,x,y)=>{
  const i=(y*pixels.width+x)*4;
  return pixels.data[i]*65536+pixels.data[i+1]*256+pixels.data[i+2];
};
const difference=(a,b)=>Math.max(Math.abs((a>>>16)-(b>>>16)),
  Math.abs(((a>>>8)&255)-((b>>>8)&255)),Math.abs((a&255)-(b&255)));
const luminance=n=>(77*channel(n,0)+150*channel(n,1)+29*channel(n,2))>>8;

function panelInterior(box,pixels) {
  const inset=Math.max(2,Math.min(9,Math.round(Math.min(box.w,box.h)*.09)));
  const x=Math.max(0,Math.ceil(box.x)+inset),y=Math.max(0,Math.ceil(box.y)+inset);
  const right=Math.min(pixels.width,Math.floor(box.x+box.w)-inset);
  const bottom=Math.min(pixels.height,Math.floor(box.y+box.h)-inset);
  return {x,y,w:right-x,h:bottom-y};
}

function sampleFill(pixels,box,expected) {
  const samples=[];
  for(let iy=1;iy<=5;iy++)for(let ix=1;ix<=9;ix++)
    samples.push(colorAt(pixels,box.x+Math.floor(ix*box.w/10),box.y+Math.floor(iy*box.h/6)));
  const close=samples.filter(c=>difference(c,expected)<=22);
  if(close.length<samples.length*.54)return null;
  return [0,1,2].map(c=>{
    const values=close.map(n=>channel(n,c)).sort((a,b)=>a-b);
    return values[Math.floor(values.length/2)];
  }).reduce((rgb,n)=>rgb*256+n,0);
}

function textComponents(pixels,box,fill,exclusions,corner) {
  const {x,y,w,h}=box;
  const classified=new Uint8Array(w*h);
  const backgroundTone=luminance(fill);
  for(let j=0;j<h;j++)for(let i=0;i<w;i++) {
    const u=x+i,v=y+j;
    const dx=Math.max(0,corner-i,i-(w-1-corner)),dy=Math.max(0,corner-j,j-(h-1-corner));
    if(dx*dx+dy*dy>corner*corner)continue;
    const color=colorAt(pixels,u,v);
    const contrast=luminance(color)-backgroundTone;
    if(difference(color,fill)>=31&&Math.abs(contrast)>=18)classified[j*w+i]=contrast>0?2:1;
  }
  for(const omitted of exclusions) {
    const left=Math.max(0,Math.floor(omitted.x)-x),right=Math.min(w,Math.ceil(omitted.x+omitted.w)-x);
    const top=Math.max(0,Math.floor(omitted.y)-y),bottom=Math.min(h,Math.ceil(omitted.y+omitted.h)-y);
    if(left>=right)continue;
    for(let j=top;j<bottom;j++)classified.fill(0,j*w+left,j*w+right);
  }
  const members=new Int32Array(w*h),parts=[];
  for(let k=0;k<classified.length;k++) {
    if(!classified[k])continue;
    const polarity=classified[k];
    let left=w,top=h,right=0,bottom=0,count=1;
    members[0]=k;classified[k]=0;
    for(let n=0;n<count;n++) {
      const u=members[n]%w,v=Math.floor(members[n]/w);
      left=Math.min(left,u);right=Math.max(right,u);top=Math.min(top,v);bottom=Math.max(bottom,v);
      for(let b=Math.max(0,v-1);b<=Math.min(h-1,v+1);b++)for(let a=Math.max(0,u-1);a<=Math.min(w-1,u+1);a++) {
        const j=b*w+a;
        if(classified[j]===polarity) {classified[j]=0;members[count++]=j;}
      }
    }
    const width=right-left+1,height=bottom-top+1;
    if(count<3||height<3||height>Math.min(58,h*.85)||width>height*4||width>w*.65)continue;
    // The top edge and side of a border should stay with the card.
    if(left===0||right===w-1||top===0||bottom===h-1)continue;
    parts.push({x:x+left,y:y+top,w:width,h:height,inkIsLight:polarity===2});
  }
  return parts;
}

function lineGroups(parts) {
  const rows=[];
  for(const part of parts.sort((a,b)=>a.x-b.x||a.y-b.y)) {
    const row=rows.find(group=>{
      const tail=group.at(-1),height=Math.max(tail.h,part.h);
      return tail.inkIsLight===part.inkIsLight&&Math.abs(tail.y+tail.h-part.y-part.h)<=height*.40&&
        Math.max(tail.y,part.y)<Math.min(tail.y+tail.h,part.y+part.h)&&
        part.x-(tail.x+tail.w)<=height*1.16;
    });
    if(row)row.push(part);
    else rows.push([part]);
  }
  return rows.filter(group=>group.length>=2).map(group=>{
    const x=group[0].x,y=Math.min(...group.map(p=>p.y));
    const right=Math.max(...group.map(p=>p.x+p.w)),bottom=Math.max(...group.map(p=>p.y+p.h));
    return {x,y,w:right-x,h:bottom-y,count:group.length,inkIsLight:group[0].inkIsLight};
  }).filter(row=>row.w>=12&&row.h>=5&&row.w>=row.h*1.3);
}

export function selectOcrCrops(pixels,objects,lines=[]) {
  const {width,height}=pixels;
  const panels=objects.filter(o=>o.kind==='shape'&&!o.layer&&o.fill&&!o.gradient&&o.w>=27&&o.h>=14&&
    o.h<=height*.72&&o.w<width*.93&&area(o)<width*height*.36&&
    !/^(Chart (bar|track)|Traced lettering|Recovered color region|Graphic rule)/.test(o.name||''));
  const assets=objects.filter(o=>o.kind==='picture'&&!/^(Preserved|Circular graphic|Fine artwork detail)/.test(o.name||'')||
    o.kind==='table'||/^Chart (bar|track)/.test(o.name||''));
  const crops=[];
  let inspected=0,sampled=0;
  for(const panel of panels.sort((a,b)=>area(a)-area(b))) {
    if(inspected>=38)break;
    const box=panelInterior(panel,pixels);
    if(box.w<23||box.h<9||sampled+area(box)>width*height*1.5)continue;
    const fill=sampleFill(pixels,box,parseInt(panel.fill,16));
    if(fill===null)continue;
    inspected++;
    sampled+=area(box);
    const exclusions=[...panels.filter(child=>child!==panel&&area(child)<area(panel)*.70&&contains(panel,child,2)),...assets];
    const corner=Math.max(0,Math.min(box.w/2,box.h/2,Math.round((panel.radius||0)-(box.x-panel.x))));
    const groups=lineGroups(textComponents(pixels,box,fill,exclusions,corner));
    for(const group of groups) {
      const peers=lines.filter(line=>intersection(line,group)>.75*area(group));
      // A trusted same-card read already owns this ink. A slide-wide merged line
      // does not own its constituent cards and can still be recovered locally.
      if(peers.some(line=>line.confidence>=78&&contains(panel,line,3)&&line.w<=group.w*2.35))continue;
      const pad=Math.max(2,Math.min(7,Math.ceil(group.h*.18)));
      const x=Math.max(box.x,group.x-pad),y=Math.max(box.y,group.y-pad);
      const right=Math.min(box.x+box.w,group.x+group.w+pad),bottom=Math.min(box.y+box.h,group.y+group.h+pad);
      const crop={x,y,w:right-x,h:bottom-y,tone:luminance(fill),inkIsLight:group.inkIsLight,
        priority:Math.min(group.count,13)+Math.min(26,group.h)*.05-(peers.some(line=>line.confidence>=74)?1:0)};
      if(exclusions.some(child=>intersection(child,crop)>area(crop)*.08))continue;
      if(!crops.some(prior=>intersection(prior,crop)>.75*Math.min(area(prior),area(crop))))crops.push(crop);
    }
  }
  return crops.sort((a,b)=>b.priority-a.priority||a.y-b.y||a.x-b.x).slice(0,8);
}
