const rgb=value=>[value>>16,(value>>8)&255,value&255];
const hex=value=>value.toString(16).padStart(6,'0');
const colorAt=({width,data},x,y)=>{
  const i=(y*width+x)*4;
  return data[i]*65536+data[i+1]*256+data[i+2];
};
const distance=(a,b)=>Math.max(Math.abs((a>>16)-(b>>16)),
  Math.abs(((a>>8)&255)-((b>>8)&255)),Math.abs((a&255)-(b&255)));
const area=box=>box.w*box.h;
const intersect=(a,b)=>Math.max(0,Math.min(a.x+a.w,b.x+b.w)-Math.max(a.x,b.x))*
  Math.max(0,Math.min(a.y+a.h,b.y+b.h)-Math.max(a.y,b.y));

function inside(vertices,x,y) {
  let within=false;
  for(let i=0,j=vertices.length-1;i<vertices.length;j=i++){
    const [a,b]=vertices[i],[c,d]=vertices[j];
    if((b>y)!==(d>y)&&x<(c-a)*(y-b)/(d-b)+a)within=!within;
  }
  return within;
}

function expand({x,y,w,h},{width,height},amount) {
  const left=Math.max(0,x-amount),top=Math.max(0,y-amount);
  return {x:left,y:top,w:Math.min(width,x+w+amount)-left,h:Math.min(height,y+h+amount)-top};
}

function edgeRuns(pixels) {
  const {width,height}=pixels,proposals=[];
  for(const vertical of [true,false])for(const far of [false,true]){
    const depth=vertical?width:height,length=vertical?height:width;
    const outside=far?depth-1:0;
    const at=n=>vertical?colorAt(pixels,outside,n):colorAt(pixels,n,outside);
    for(let n=0;n<length;){
      const begin=n++,ink=at(begin);
      while(n<length&&distance(at(n),ink)<=5)n++;
      if(n-begin<13||n-begin>length*.24||begin<6||n>length-6)continue;
      const color=at(Math.floor((begin+n)/2));
      if(Math.max(...rgb(color))-Math.min(...rgb(color))<10)continue;
      if(distance(color,at(begin-4))<18||distance(color,at(n+3))<18)continue;
      const spill=Math.round(Math.min(length*.23,Math.max(45,(n-begin)*2.8)));
      const before=Math.max(0,begin-spill),after=Math.min(length,n+spill);
      const reach=Math.min(Math.round(depth*.30),Math.max(Math.round(Math.min(width,height)*.26),Math.round((n-begin)*2.85)));
      const box=vertical?{x:far?width-reach:0,y:before,w:reach,h:after-before}
        :{x:before,y:far?height-reach:0,w:after-before,h:reach};
      proposals.push({box,color,vertical,far,begin,end:n,length:n-begin});
    }
  }
  return proposals.sort((a,b)=>b.length-a.length).slice(0,16);
}

function outlines(cv,pixels,box,color,threshold,visit){
  const mask=new cv.Mat(box.h,box.w,cv.CV_8UC1),contours=new cv.MatVector(),tree=new cv.Mat();
  try{
    for(let y=0;y<box.h;y++)for(let x=0;x<box.w;x++)
      mask.data[y*box.w+x]=distance(color,colorAt(pixels,x+box.x,y+box.y))<=threshold?255:0;
    cv.findContours(mask,contours,tree,cv.RETR_CCOMP,cv.CHAIN_APPROX_SIMPLE);
    for(let i=0;i<contours.size();i++){
      if(tree.data32S[4*i+3]>=0)continue;
      const contour=contours.get(i);
      try {
        const r=cv.boundingRect(contour),bounds={x:box.x+r.x,y:box.y+r.y,w:r.width,h:r.height};
        visit(contour,bounds,contours,tree.data32S,i);
      } finally {contour.delete();}
    }
  } finally {mask.delete();contours.delete();tree.delete();}
}

function polygon(cv,contour,origin,tolerance){
  const simple=new cv.Mat();
  try {
    cv.approxPolyDP(contour,simple,tolerance,true);
    const points=simple.data32S,vertices=[];
    for(let i=0;i<points.length;i+=2) vertices.push([origin.x+points[i]+.5,origin.y+points[i+1]+.5]);
    return vertices;
  } finally {simple.delete();}
}

function substrate(pixels,box,color,gradient) {
  const {x,y,w,h}=box,{width,height}=pixels,samples=[];
  for(let u=Math.max(0,x-5);u<Math.min(width,x+w+5);u+=2)for(const v of [y-6,y-3,y+h+2,y+h+5]){
    if(v>=0&&v<height)samples.push([u,v,colorAt(pixels,u,v)]);
  }
  for(let v=Math.max(0,y-5);v<Math.min(height,y+h+5);v+=2)for(const u of [x-6,x-3,x+w+2,x+w+5]){
    if(u>=0&&u<width)samples.push([u,v,colorAt(pixels,u,v)]);
  }
  const bins=new Map();
  for(const [,,sample] of samples)if(distance(sample,color)>=24)bins.set(sample,(bins.get(sample)||0)+1);
  const palette=[];
  for(const [sample] of [...bins].sort((a,b)=>b[1]-a[1])){
    if(!palette.some(c=>distance(c,sample)<=3))palette.push(sample);
    if(palette.length===3)break;
  }
  const score=sample=>samples.reduce((sum,[u,v,c])=>sum+Math.min(18,distance(sample(u,v),c)),0)/samples.length;
  let best=null,error=Infinity;
  const use=sample=>{
    const cost=score(sample);
    if(cost<error){best=sample;error=cost;}
  };
  for(const foreground of palette)use(()=>foreground);
  if(gradient)use(gradient);
  for(let left=0;left<palette.length;left++)for(let right=0;right<palette.length;right++){
    if(left===right)continue;
    const a=palette[left],b=palette[right];
    for(let axis=0;axis<2;axis++){
      const start=axis?y:x,span=axis?h:w;
      // Confirm the same color transition at both opposing rims. A neighboring
      // object visible on only one side must not become the inferred backing.
      for(let split=start+3;split<start+span-3;split++){
        const rims=[0,0];
        for(const p of samples){
          if(Math.abs(p[axis]-split)>13||distance(p[2],p[axis]<split?a:b)>2)continue;
          if(p[1-axis]< (axis?x:y))rims[0]++;
          if(p[1-axis]>= (axis?x+w:y+h))rims[1]++;
        }
        if(Math.min(...rims)<6)continue;
        use((u,v)=>(axis?v:u)<split?a:b);
      }
    }
  }
  return error<=3.4?best:null;
}

function fittedFill(cv,pixels,origin,contour,body,outerColor,underlay) {
  const boundary=polygon(cv,contour,origin,1.3);
  if(boundary.length<3||boundary.length>23)return null;
  const native=cv.boundingRect(contour),box={x:origin.x+native.x,y:origin.y+native.y,w:native.width,h:native.height};
  if(Math.min(box.w,box.h)<9||area(box)>area(body)*.67)return null;
  const bins=new Map();
  let count=0;
  for(let y=box.y+1;y<box.y+box.h-1;y+=2)for(let x=box.x+1;x<box.x+box.w-1;x+=2) {
    if(!inside(boundary,x+.5,y+.5))continue;
    const color=colorAt(pixels,x,y);
    if(distance(color,outerColor)<=12||distance(color,underlay(x,y))<=13)continue;
    count++;
    bins.set(color,(bins.get(color)||0)+1);
  }
  const peak=[...bins].sort((a,b)=>b[1]-a[1])[0]?.[0];
  if(peak===undefined||count<25)return null;
  let winner=null;
  outlines(cv,pixels,box,peak,Math.min(15,Math.max(7,Math.floor(distance(peak,outerColor)*.38))),(ink,bounds)=>{
    const vertices=polygon(cv,ink,box,Math.min(1.7,Math.max(.85,Math.min(bounds.w,bounds.h)*.011)));
    const strength=Math.abs(cv.contourArea(ink));
    if(strength<Math.abs(cv.contourArea(contour))*.66||vertices.length<3||vertices.length>23||
      vertices.some(([x,y])=>!inside(body.vertices,x,y))||winner&&winner.strength>=strength)return;
    winner={...bounds,kind:'shape',type:'rect',vertices,fill:hex(peak),bg:hex(outerColor),
      name:'Recovered enamel highlight',graphicDetail:true,strength};
  });
  return winner;
}

function ownsBlend(pixel,paint,base) {
  const value=rgb(pixel),ink=rgb(paint),back=rgb(base);
  const axis=ink.map((c,i)=>c-back[i]);
  const length=axis.reduce((sum,v)=>sum+v*v,0);
  const blend=value.reduce((sum,c,i)=>sum+(c-back[i])*axis[i],0)/length;
  return blend>.038&&blend<=1.12&&value.every((c,i)=>Math.abs(c-back[i]-axis[i]*blend)<=12);
}

function primaryMask(pixels,body,ink,backdrop) {
  const box=expand(body,pixels,2),mask=new Uint8Array(area(box)),enamelBacking=new Uint8ClampedArray(area(box)*3);
  const vertices=body.vertices;
  for(let y=0;y<box.h;y++)for(let x=0;x<box.w;x++) {
    const i=y*box.w+x,u=x+box.x,v=y+box.y,under=backdrop(u,v);
    enamelBacking.set(rgb(under),i*3);
    if(inside(vertices,u+.5,v+.5)){
      mask[i]=255;
      continue;
    }
    if(!ownsBlend(colorAt(pixels,u,v),ink,under))continue;
    if(inside(vertices,u-1,v+.5)||inside(vertices,u+2,v+.5)||inside(vertices,u+.5,v-1)||inside(vertices,u+.5,v+2))
      mask[i]=255;
  }
  return {...body,...box,mask,enamelBacking};
}

export function recoverEnamelGraphics(cv,pixels,shapes,lines=[],{gradient}={}) {
  const found=[];
  for(const {box,color,vertical,far,begin,end} of edgeRuns(pixels)){
    outlines(cv,pixels,box,color,23,(contour,bounds,contours,tree,index)=>{
      const {x,y,w,h}=bounds,{width,height}=pixels;
      const atEdge=vertical?(far?x+w>=width-1:x<=1):(far?y+h>=height-1:y<=1);
      if(!atEdge||w<25||h<25||area(bounds)>width*height*.065||
        (vertical?y>begin+3||y+h<end-3:x>begin+3||x+w<end-3))return;
      const coverage=Math.abs(cv.contourArea(contour))/area(bounds);
      if(coverage<.24||coverage>.87||tree[index*4+2]<0||
        found.some(body=>body.enamelPrimary&&intersect(body,bounds)>.65*area(bounds))||
        lines.some(line=>line.confidence>=76&&intersect(line,bounds)>.23*area(bounds)))return;
      const vertices=polygon(cv,contour,box,Math.min(2,Math.max(.8,Math.min(w,h)*.013)));
      if(vertices.length<5||vertices.length>28)return;
      // A visible edge clipped by the page continues to the actual slide edge.
      for(const point of vertices){
        const axis=vertical?0:1,edge=vertical?width:height;
        if(far?point[axis]>=edge-.51:point[axis]<=.51)point[axis]=far?edge:0;
      }
      const backing=substrate(pixels,bounds,color,gradient);
      if(!backing)return;
      if(shapes.some(s=>s.fill&&!s.layer&&distance(parseInt(s.fill,16),color)<=8&&intersect(s,bounds)>.80*area(bounds)
        &&intersect(s,bounds)>.80*area(s)))return;
      const group='emblem-'+x+'-'+y,body={...bounds,vertices,kind:'shape',type:'rect',fill:hex(color),bg:hex(backing(x,y)),
        name:'Recovered clipped emblem',graphicDetail:true,enamelGroup:group,enamelPrimary:true};
      const highlights=[];
      for(let child=tree[index*4+2];child>=0;child=tree[child*4]){
        const opening=contours.get(child);
        try{
          if(Math.abs(cv.contourArea(opening))<90)continue;
          const detail=fittedFill(cv,pixels,box,opening,body,color,backing);
          if(!detail)return;
          const {strength,...shape}=detail;
          highlights.push({...shape,enamelGroup:group});
        } finally {opening.delete();}
      }
      if(highlights.length)found.push(primaryMask(pixels,body,color,backing),...highlights);
    });
  }
  return found;
}
