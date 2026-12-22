const area=box=>box.w*box.h;
const overlap=(a,b)=>Math.max(0,Math.min(a.x+a.w,b.x+b.w)-Math.max(a.x,b.x))*
  Math.max(0,Math.min(a.y+a.h,b.y+b.h)-Math.max(a.y,b.y));
const maxDifference=(data,i,r,g,b)=>Math.max(Math.abs(data[i]-r),Math.abs(data[i+1]-g),Math.abs(data[i+2]-b));
const clamp=value=>Math.max(0,Math.min(255,value));

function error(point,planes) {
  return Math.max(...planes.map(([base,dx,dy],c)=>Math.abs(point[c+2]-base-dx*point[0]-dy*point[1])));
}

function interpolate(a,b,c) {
  const u=b[0]-a[0],v=b[1]-a[1],p=c[0]-a[0],q=c[1]-a[1],det=u*q-v*p;
  if(Math.abs(det)<.05)return null;
  return [2,3,4].map(channel=>{
    const first=b[channel]-a[channel],second=c[channel]-a[channel];
    const dx=(first*q-second*v)/det,dy=(u*second-p*first)/det;
    return [a[channel]-dx*a[0]-dy*a[1],dx,dy];
  });
}

function refit(points) {
  const n=points.length;
  const center=points.reduce(([x,y],p)=>[x+p[0],y+p[1]],[0,0]).map(v=>v/n);
  let xx=0,xy=0,yy=0;
  const channel=[[0,0,0],[0,0,0],[0,0,0]];
  for(const [a,b,...rgb] of points) {
    const x=a-center[0],y=b-center[1];
    xx+=x*x;xy+=x*y;yy+=y*y;
    rgb.forEach((value,i)=>{
      channel[i][0]+=value;
      channel[i][1]+=x*value;
      channel[i][2]+=y*value;
    });
  }
  const det=xx*yy-xy*xy;
  if(det<1)return null;
  return channel.map(([sum,u,v])=>{
    const dx=(u*yy-v*xy)/det,dy=(v*xx-u*xy)/det;
    return [sum/n-dx*center[0]-dy*center[1],dx,dy];
  });
}

// Fit the substrate from exposed pixels. The sample consensus survives a photo
// or a ribbon reaching the border and excludes the region to be cut out.
export function fitPhotoBackdrop({width,height,data}) {
  if(Math.min(width,height)<120)return null;
  const samples=[];
  for(let row=0;row<26;row++)for(let column=0;column<34;column++) {
    const x=Math.round(2+(width-5)*column/33),y=Math.round(2+(height-5)*row/25),i=(y*width+x)*4;
    samples.push([x/(width-1),y/(height-1),data[i],data[i+1],data[i+2]]);
  }
  let random=173,fit=null,best=0;
  const randomPoint=()=>{
    random=(Math.imul(random,1664525)+1013904223)>>>0;
    return samples[Math.floor(random*samples.length/4294967296)];
  };
  for(let attempt=0;attempt<112;attempt++) {
    const a=randomPoint(),b=randomPoint(),c=randomPoint();
    const planes=interpolate(a,b,c);
    if(!planes||planes.some(([,dx,dy])=>Math.abs(dx)+Math.abs(dy)>160))continue;
    let hits=0,cost=0;
    for(const p of samples) {
      const distance=error(p,planes);
      if(distance<=7){hits++;cost+=distance;}
    }
    const score=hits-cost*.09;
    if(score>best){fit=planes;best=score;}
  }
  if(!fit)return null;
  let known=samples.filter(p=>error(p,fit)<=7);
  if(known.length<samples.length*.44)return null;
  fit=refit(known);
  if(!fit)return null;
  known=samples.filter(p=>error(p,fit)<=7);
  const quadrants=[0,0,0,0];
  for(const [u,v] of known)quadrants[Number(u>=.5)+2*Number(v>=.5)]++;
  if(quadrants.some(count=>count<samples.length*.034))return null;
  const perimeter=known.filter(([u,v])=>u<.06||u>.94||v<.07||v>.93);
  if(perimeter.length<35)return null;
  return (x,y)=>fit.map(([base,dx,dy])=>Math.round(clamp(base+dx*x/(width-1)+dy*y/(height-1))));
}

function paintedContour(contour,box,holes=[]) {
  const {x,y,w,h}=box,layer=new OffscreenCanvas(w,h);
  const ctx=layer.getContext('2d',{willReadFrequently:true});
  ctx.translate(.5-x,.5-y);
  const paint=points=>{
    ctx.beginPath();
    ctx.moveTo(points[0],points[1]);
    for(let i=2;i<points.length;i+=2)ctx.lineTo(points[i],points[i+1]);
    ctx.closePath();
    ctx.fill();
  };
  paint(contour.data32S);
  ctx.globalCompositeOperation='destination-out';
  for(const hole of holes)paint(hole);
  ctx.resetTransform();
  return {layer,ctx,contourAlpha:ctx.getImageData(0,0,w,h).data};
}

function backdropHoles(cv,source,plate,contours,parents,index,box) {
  const holes=[];
  const {width,data}=source;
  for(let child=parents[index*4+2];child>=0;child=parents[child*4]) {
    const contour=contours.get(child);
    try {
      const covered=Math.abs(cv.contourArea(contour));
      if(covered<Math.max(45,area(box)*.0006)||covered>area(box)*.55)continue;
      const rect=cv.boundingRect(contour),candidate={x:rect.x,y:rect.y,w:rect.width,h:rect.height};
      if(Math.min(candidate.w,candidate.h)<9)continue;
      const {contourAlpha}=paintedContour(contour,candidate);
      let pixels=0,background=0;
      for(let y=0;y<candidate.h;y+=2)for(let x=0;x<candidate.w;x+=2) {
        if(contourAlpha[(y*candidate.w+x)*4+3]<245)continue;
        const u=x+candidate.x,v=y+candidate.y;
        if(maxDifference(data,(v*width+u)*4,...plate(u,v))<=10)background++;
        pixels++;
      }
      if(pixels>=15&&background>=pixels*.70)holes.push(contour.data32S.slice());
    } finally {contour.delete();}
  }
  return holes;
}

function pointInShape(shape,x,y,pixels) {
  if(!shape.fill||!shape.mask||x<shape.x||y<shape.y||x>=shape.x+shape.w||y>=shape.y+shape.h)return false;
  if(shape.mask[(y-shape.y)*shape.w+x-shape.x]<230)return false;
  const value=parseInt(shape.fill,16),i=(y*pixels.width+x)*4;
  return maxDifference(pixels.data,i,value>>16,(value>>8)&255,value&255)<15;
}

function photoTexture({data,width},{x,y,w,h},contourAlpha,shapes) {
  const votes=new Map(),inside=(a,b)=>contourAlpha[(b*w+a)*4+3]>=245;
  const step=Math.max(2,Math.ceil(Math.sqrt(w*h/3400)));
  let samples=0,details=0,shapePixels=0;
  for(let v=3;v<h-3;v+=step)for(let u=3;u<w-3;u+=step) {
    if(!inside(u,v)||!inside(u-2,v)||!inside(u+2,v)||!inside(u,v-2)||!inside(u,v+2))continue;
    const i=((y+v)*width+x+u)*4;
    const key=(data[i]>>4)*256+(data[i+1]>>4)*16+(data[i+2]>>4);
    votes.set(key,(votes.get(key)||0)+1);
    samples++;
    if(shapes.some(shape=>pointInShape(shape,x+u,y+v,{width,data})))shapePixels++;
    const offsets=[8,8*width];
    if(offsets.some(offset=>maxDifference(data,i-offset,data[i+offset],data[i+offset+1],data[i+offset+2])>=14))details++;
  }
  const counts=[...votes.values()].sort((a,b)=>b-a);
  return samples>=60&&details>=samples*.02&&shapePixels<samples*.43&&
    counts.slice(0,3).reduce((a,b)=>a+b,0)<samples*.84&&counts.filter(n=>n>=Math.max(2,samples*.009)).length>=9;
}

function overlappingDisks(cv,source,box,contourAlpha,plate,shapes) {
  const {x,y,w,h}=box,{width,height,data}=source,colors=new Map();
  const inside=(u,v)=>u>=0&&v>=0&&u<w&&v<h&&contourAlpha[(v*w+u)*4+3]>=180;
  for(let v=2;v<h-2;v+=2)for(let u=2;u<w-2;u+=2) {
    if(!inside(u,v)||inside(u-8,v)&&inside(u+8,v)&&inside(u,v-8)&&inside(u,v+8))continue;
    const i=((v+y)*width+u+x)*4;
    const key=Math.round(data[i]/10)*1024+Math.round(data[i+1]/10)*32+Math.round(data[i+2]/10);
    const vote=colors.get(key)??{count:0,rgb:[0,0,0]};
    vote.count++;
    for(let channel=0;channel<3;channel++)vote.rgb[channel]+=data[i+channel];
    colors.set(key,vote);
  }
  const palette=[...colors.values()].filter(({count})=>count>=9).sort((a,b)=>b.count-a.count).slice(0,12);
  if(!palette.length)return [];
  const flat=new cv.Mat(h,w,cv.CV_8UC1),sealed=new cv.Mat();
  const kernel=cv.getStructuringElement(cv.MORPH_ELLIPSE,new cv.Size(3,3));
  const contours=new cv.MatVector(),hierarchy=new cv.Mat();
  const result=[];
  try {
    for(const {rgb:sum,count} of palette) {
      const rgb=sum.map(value=>Math.round(value/count));
      const map=flat.data;
      for(let v=0;v<h;v++)for(let u=0;u<w;u++) {
        const i=((v+y)*width+u+x)*4;
        map[v*w+u]=inside(u,v)&&maxDifference(data,i,...rgb)<=9?255:0;
      }
      cv.morphologyEx(flat,sealed,cv.MORPH_CLOSE,kernel);
      cv.findContours(sealed,contours,hierarchy,cv.RETR_EXTERNAL,cv.CHAIN_APPROX_SIMPLE);
      for(let index=0;index<contours.size();index++) {
        const contour=contours.get(index);
        try {
          const rect=cv.boundingRect(contour);
          const a=rect.width,b=rect.height;
          if(Math.min(a,b)<25||Math.max(a,b)>Math.min(w,h)*.38||a/b<.79||a/b>1.26||
            Math.abs(cv.contourArea(contour))<a*b*.60||contour.rows<5)continue;
          const centerX=x+rect.x+(a-1)/2,centerY=y+rect.y+(b-1)/2;
          const probe=(theta,radius)=>[Math.round(centerX+Math.cos(theta)*a*.5*radius),
            Math.round(centerY+Math.sin(theta)*b*.5*radius)];
          let fillRim=0,edgeRim=0,againstPhoto=0,againstPlate=0;
          for(let k=0;k<40;k++) {
            const theta=k*Math.PI/20,[u,v]=probe(theta,.80),[ox,oy]=probe(theta,1.14);
            if(ox<0||oy<0||ox>=width||oy>=height)continue;
            if(maxDifference(data,(v*width+u)*4,...rgb)<=13)fillRim++;
            const i=(oy*width+ox)*4;
            if(maxDifference(data,i,...rgb)>15)edgeRim++;
            if(maxDifference(data,i,...plate(ox,oy))<=12)againstPlate++;
            else againstPhoto++;
          }
          const disk={x:x+rect.x,y:y+rect.y,w:a,h:b};
          if(fillRim<34||edgeRim<35||againstPlate<10||againstPhoto<5||
            result.some(earlier=>overlap(earlier,disk)>.7*area(disk)))continue;
          const hex=channels=>channels.map(n=>n.toString(16).padStart(2,'0')).join('');
          result.push({...disk,type:'ellipse',kind:'shape',fill:hex(rgb),bg:hex(plate(centerX,centerY)),
            name:'Recovered overlapping disk',existing:shapes.find(shape=>overlap(shape,disk)>.78*area(disk)&&
              overlap(shape,disk)>.78*area(shape))});
        } finally {contour.delete();}
      }
    }
  } finally {for(const mat of [flat,sealed,kernel,contours,hierarchy])mat.delete();}
  return result;
}

function withinDisk(disk,x,y) {
  const u=(2*(x-disk.x)+1)/disk.w-1,v=(2*(y-disk.y)+1)/disk.h-1;
  return u*u+v*v<=1.04;
}

function makeMatte(source,box,drawn,plate) {
  const {x,y,w,h}=box,{data,width}=source,{ctx,layer,contourAlpha}=drawn;
  const out=ctx.createImageData(w,h),mask=new Uint8Array(w*h);
  const matteBackground=new Uint8ClampedArray(w*h*3);
  const inside=(u,v)=>u>=0&&v>=0&&u<w&&v<h&&contourAlpha[(v*w+u)*4+3]>=125;
  const strong=new Uint8Array(w*h);
  for(let v=0;v<h;v++)for(let u=0;u<w;u++) {
    // A slide edge is a genuine clipping boundary.
    strong[v*w+u]=inside(u,v)&&(x+u<2||inside(u-2,v))&&(x+u>=width-2||inside(u+2,v))&&
      (y+v<2||inside(u,v-2))&&(y+v>=source.height-2||inside(u,v+2));
  }
  const core=(u,v)=>u>=0&&v>=0&&u<w&&v<h&&strong[v*w+u];
  for(let v=0;v<h;v++) {
    const left=plate(x,y+v),right=plate(x+w-1,y+v);
    for(let u=0;u<w;u++)for(let c=0;c<3;c++)
      matteBackground[(v*w+u)*3+c]=Math.round(left[c]+(right[c]-left[c])*u/(w-1));
  }
  for(let v=0;v<h;v++)for(let u=0;u<w;u++) {
    const p=v*w+u,i=((y+v)*width+x+u)*4;
    if(strong[p]) {
      out.data[p*4]=data[i];
      out.data[p*4+1]=data[i+1];
      out.data[p*4+2]=data[i+2];
      out.data[p*4+3]=mask[p]=255;
      continue;
    }
    const under=matteBackground.subarray(p*3,p*3+3);
    const distance=maxDifference(data,i,...under);
    if(distance<=4)continue;
    let foreground=-1,closest=Infinity;
    for(let dy=-5;dy<=5;dy++)for(let dx=-5;dx<=5;dx++) {
      const distance=dx*dx+dy*dy;
      if(distance>=closest||distance>25||!core(u+dx,v+dy))continue;
      const j=((y+v+dy)*width+x+u+dx)*4;
      if(maxDifference(data,j,...under)<22)continue;
      closest=distance;foreground=j;
    }
    if(foreground<0&&!inside(u,v))continue;
    let alpha=1;
    if(foreground>=0) {
      let dot=0,energy=0,minimum=0;
      for(let c=0;c<3;c++) {
        const sourceInk=data[i+c]-under[c],fullInk=data[foreground+c]-under[c];
        dot+=sourceInk*fullInk;energy+=fullInk*fullInk;
        minimum=Math.max(minimum,sourceInk>=0?sourceInk/Math.max(1,255-under[c]):-sourceInk/Math.max(1,under[c]));
      }
      const projected=dot/energy;
      if(!inside(u,v)&&(projected<.04||closest>16||distance<8))continue;
      alpha=Math.min(1,Math.max(minimum,projected,.04));
    }
    for(let c=0;c<3;c++)out.data[p*4+c]=under[c]+(data[i+c]-under[c])/alpha;
    out.data[p*4+3]=mask[p]=Math.round(alpha*255);
  }
  ctx.putImageData(out,0,0);
  return {...box,layer,mask,matteBackground,kind:'picture',name:'Clipped picture'};
}

// A native proposal fully inside a verified matte describes the picture's
// artwork. Detected foreground overlays have already been cut from its mask.
export function matteOwnsShape(matte,shape) {
  const covered=overlap(matte,shape);
  if(!shape.mask||covered<area(shape)*.65||area(shape)>area(matte)*.8)return false;
  const step=Math.max(1,Math.floor(Math.sqrt(area(shape)/1600)));
  let total=0,owned=0;
  for(let y=0;y<shape.h;y+=step)for(let x=0;x<shape.w;x+=step) {
    if(shape.mask[y*shape.w+x]<190)continue;
    total++;
    const u=x+shape.x-matte.x,v=y+shape.y-matte.y;
    if(u>=0&&u<matte.w&&v>=0&&v<matte.h&&matte.mask[v*matte.w+u]>=220)owned++;
  }
  return total>0&&owned>=total*.96;
}

export function detectPhotoMattes(cv,source,{shapes=[],lines=[]}={}) {
  const plate=fitPhotoBackdrop(source);
  if(!plate)return [];
  const {width,height,data}=source,size=width*height;
  const separated=new cv.Mat(height,width,cv.CV_8UC1),opened=new cv.Mat();
  const kernel=cv.getStructuringElement(cv.MORPH_ELLIPSE,new cv.Size(3,3));
  const contours=new cv.MatVector(),hierarchy=new cv.Mat();
  try {
    const foreground=separated.data;
    for(let y=0;y<height;y++) {
      const left=plate(0,y),right=plate(width-1,y);
      for(let x=0;x<width;x++) {
        const t=x/(width-1),i=y*width+x;
        foreground[i]=maxDifference(data,4*i,left[0]+t*(right[0]-left[0]),left[1]+t*(right[1]-left[1]),
          left[2]+t*(right[2]-left[2]))>=24?255:0;
      }
    }
    cv.morphologyEx(separated,opened,cv.MORPH_OPEN,kernel);
    cv.findContours(opened,contours,hierarchy,cv.RETR_CCOMP,cv.CHAIN_APPROX_SIMPLE);
    const parents=hierarchy.data32S;
    const candidates=[];
    for(let index=0;index<contours.size();index++) {
      if(parents[index*4+3]>=0)continue;
      const contour=contours.get(index);
      try {
        const {x,y,width:w,height:h}=cv.boundingRect(contour),box={x,y,w,h};
        const covered=Math.abs(cv.contourArea(contour));
        if(w<35||h<26||area(box)>size*.62||covered<Math.max(450,size*.004)||covered/area(box)<.36||
          cv.arcLength(contour,true)/Math.sqrt(covered)>8.5||
          lines.some(line=>overlap(line,box)>area(box)*.37))continue;
        candidates.push({index,box,covered});
      } finally {contour.delete();}
    }
    const results=[];
    for(const {index,box} of candidates.sort((a,b)=>b.covered-a.covered).slice(0,18)) {
      const contour=contours.get(index);
      try {
        const x=Math.max(0,box.x-3),y=Math.max(0,box.y-3);
        const padded={x,y,w:Math.min(width,box.x+box.w+3)-x,h:Math.min(height,box.y+box.h+3)-y};
        const holes=backdropHoles(cv,source,plate,contours,parents,index,box);
        const drawn=paintedContour(contour,padded,holes);
        const nearby=shapes.filter(shape=>overlap(shape,box)>area(box)*.06);
        if(!photoTexture(source,padded,drawn.contourAlpha,nearby))continue;
        const disks=overlappingDisks(cv,source,padded,drawn.contourAlpha,plate,shapes);
        for(const disk of disks)for(let v=disk.y;v<disk.y+disk.h;v++)for(let u=disk.x;u<disk.x+disk.w;u++) {
          if(withinDisk(disk,u,v))drawn.contourAlpha[((v-padded.y)*padded.w+u-padded.x)*4+3]=0;
        }
        const picture=makeMatte(source,padded,drawn,plate);
        for(const disk of disks) {
          const context=picture.layer.getContext('2d');
          const patch=context.getImageData(disk.x-padded.x,disk.y-padded.y,disk.w,disk.h);
          for(let y=0;y<disk.h;y++)for(let x=0;x<disk.w;x++)if(withinDisk(disk,disk.x+x,disk.y+y)) {
            patch.data[(y*disk.w+x)*4+3]=0;
            picture.mask[(disk.y-padded.y+y)*padded.w+disk.x-padded.x+x]=0;
          }
          context.putImageData(patch,disk.x-padded.x,disk.y-padded.y);
        }
        picture.matteOverlays=disks.filter(disk=>!disk.existing).map(({existing,...disk})=>disk);
        results.push(picture);
      } finally {contour.delete();}
    }
    return results;
  } finally {for(const mat of [separated,opened,kernel,contours,hierarchy])mat.delete();}
}
