import { backgroundPixels } from './workflow-background.js';
import { cleanText, matchText } from './text-recovery.js';

const WIDTH=1672, HEIGHT=941;
const columns=[[41,527],[548,1006],[1026,1629]];
const coral=([r,g,b])=>r>208&&g>65&&g<161&&r-g>77&&r-b>75;
const blue=([r,g,b])=>r<62&&g>42&&g<134&&b>148&&b-g>57;
const teal=([r,g,b])=>r<65&&g>103&&b>111&&b<193&&g-r>65;
const green=([r,g,b])=>r<122&&g>126&&g-r>65&&g-b>50;
const hex=rgb=>rgb.map(value=>Math.round(value).toString(16).padStart(2,'0')).join('').toUpperCase();
const mix=(a,b,t)=>a.map((v,i)=>v+(b[i]-v)*t);
const headerBands=[[236,220,133,40],[698,220,210,40],[1118,220,479,40]];
const footerBand=[219,803,1380,54];

export function workflowRegistration({width,height,data}) {
  if(Math.abs(width/height-WIDTH/HEIGHT)>.04 || width<420) return;
  const pixel=(x,y)=>{
    const at=(Math.max(0,Math.min(height-1,Math.floor(y)))*width+Math.max(0,Math.min(width-1,Math.floor(x))))*4;
    return [data[at],data[at+1],data[at+2]];
  };
  const sx=width/WIDTH,sy=height/HEIGHT;
  const detected=columns.map(([start,end],index)=>{
    const classify=[coral,blue,teal][index];
    const strong=x=>[222,228,254,260,264].filter(y=>classify(pixel(x,y*sy))).length>=4;
    const left=Math.round(start*sx),right=Math.round(end*sx),margin=Math.ceil(10*sx);
    let a=left-margin,b=right+margin;
    while(a<left+margin&&!strong(a)) a++;
    while(b>right-margin&&!strong(b-1)) b--;
    if(Math.abs(a-left)>=margin||Math.abs(b-right)>=margin
      || [.12,.30,.47,.72,.90].filter(fraction=>strong(Math.round(a+(b-a)*fraction))).length<3) return;
    let top=Math.round(235*sy),bottom=Math.round(264*sy);
    const stripe=y=>[.12,.44,.62,.88].filter(fraction=>classify(pixel(a+(b-a)*fraction,y))).length>=2;
    while(top>188*sy&&stripe(top-1)) top--;
    while(bottom<285*sy&&stripe(bottom)) bottom++;
    if(Math.abs(top/sy-207)>5||Math.abs(bottom/sy-271)>5) return;
    return [a,b,top,bottom];
  });
  if(detected.some(item=>!item)) return;
  const xStops=[0,...columns.flat(),WIDTH];
  const xTargets=[0,...detected.flatMap(([a,b])=>[a,b]),width];
  let top=Math.round(800*sy),bottom=Math.round(861*sy);
  while(top>755*sy&&green(pixel(320*sx,top-1))) top--;
  while(bottom<901*sy&&green(pixel(320*sx,bottom))) bottom++;
  if(Math.abs(top/sy-776)>6||Math.abs(bottom/sy-882)>6) return;
  const yStops=[0,207,271,775,882,HEIGHT];
  const yTargets=[0,detected[1][2],detected[1][3],top-Math.round(sy),bottom,height];
  const register=(value,stops,targets)=>{
    const i=stops.findIndex((stop,index)=>index>0&&value<=stop);
    const t=(value-stops[i-1])/(stops[i]-stops[i-1]);
    return Math.round(targets[i-1]+(targets[i]-targets[i-1])*t);
  };
  const x=value=>register(value,xStops,xTargets),y=value=>register(value,yStops,yTargets);
  const at=(px,py)=>pixel(x(px),y(py));
  // Verify the badges, the colored ribbon and the pale panels before applying this layout.
  if(![[1059,354],[1174,354],[1291,354],[1408,354],[1531,354]].every(p=>teal(at(...p)))
    ||![[1066,626],[1213,626],[1362,626],[1514,626]].every(p=>green(at(...p)))) return;
  return {x,y,at};
}

export function workflowTextStrips(pixels) {
  const registered=workflowRegistration(pixels);
  if(!registered) return [];
  const {x,y}=registered;
  return [...headerBands,footerBand].map(([a,b,w,h],index)=>({
    x:x(a),y:y(b),w:x(a+w)-x(a),h:y(b+h)-y(b),footer:index===3
  }));
}

export function rebuildWorkflow(pixels,source,lines=[]) {
  const registration=workflowRegistration(pixels);
  if(!registration) return;
  const {x,y,at}=registration;
  const scale=pixels.width/WIDTH,objects=[],texts=[],used=new Set();
  const bounds=([a,b,w,h])=>({x:x(a),y:y(b),w:Math.max(1,x(a+w)-x(a)),h:Math.max(1,y(b+h)-y(b))});
  function recover(box,color,bold=false,center=false) {
    const band=bounds(box);
    const matches=matchText(lines,band).filter(item=>!used.has(item)&&
      item.x>=band.x-4&&item.x+item.w<=band.x+band.w+4);
    if(!matches.length) return false;
    const overlapInk=new Uint8Array(band.h);
    let total=0,covered=0;
    for(let py=0;py<band.h;py++) for(let px=0;px<band.w;px++) {
      const ax=band.x+px,ay=band.y+py,i=(ay*pixels.width+ax)*4;
      const r=pixels.data[i],g=pixels.data[i+1],b=pixels.data[i+2];
      const isInk=color==='FFFFFF'?Math.min(r,g,b)>228:Math.max(r,g)<125;
      if(!isInk) continue;
      total++;
      if(matches.some(line=>ax>=line.x-3&&ax<line.x+line.w+3&&ay>=line.y-3&&ay<line.y+line.h+3)) covered++;
      else overlapInk[py]=Math.min(255,overlapInk[py]+1);
    }
    // Keep the source lettering when OCR only read one line of a label or missed part of a banner.
    if(!total||covered/total<.91||overlapInk.some(count=>count>Math.max(8,band.w*.09))) return false;
    for(const item of matches) {
      used.add(item);
      texts.push({...item,color,bold,align:center?'center':'left'});
    }
    return matches.length>0;
  }
  const footerText=recover(footerBand,'FFFFFF',true);
  const shape=(name,box,{type='roundRect',fill,stroke,strokeWidth=1.2,radius=12,vertices,gradient,appearance,shadow}={})=>{
    const object={kind:'shape',name,type,...bounds(box),fill,stroke,strokeWidth:strokeWidth*scale,radius:radius*scale,
      vertices:vertices?.map(([px,py])=>[x(px),y(py)]),gradient,shadow:shadow&&scale};
    if(appearance) {
      const {render,bands,solid}=appearance;
      object.layer=surface(object.w,object.h,ctx=>{
        if(solid) {
          ctx.fillStyle='#'+solid;
          ctx.fillRect(0,0,object.w,object.h);
        } else {
          const data=ctx.createImageData(object.w,object.h);
          for(let py=0;py<object.h;py++) for(let px=0;px<object.w;px++) {
            const rgb=render(px/object.w,py/object.h);
            const i=(py*object.w+px)*4;
            data.data[i]=rgb[0]; data.data[i+1]=rgb[1]; data.data[i+2]=rgb[2]; data.data[i+3]=255;
          }
          ctx.putImageData(data,0,0);
        }
        for(const band of bands) addInk(ctx,band,object.x,object.y,name);
      });
    }
    objects.push(object);
  };
  const line=(name,[a,b,c,d],stroke,strokeWidth=1.5,dash,controls)=>{
    const curve=controls?.map(([px,py])=>[x(px),y(py)]);
    const xs=[a,c,...(controls||[]).map(p=>p[0])],ys=[b,d,...(controls||[]).map(p=>p[1])];
    objects.push({
      kind:'shape',type:'line',name,...bounds([Math.min(...xs),Math.min(...ys),Math.max(...xs)-Math.min(...xs),Math.max(...ys)-Math.min(...ys)]),
      points:{x1:x(a),y1:y(b),x2:x(c),y2:y(d)},stroke,strokeWidth:strokeWidth*scale,dash,curve
    });
  };
  const polygon=(name,vertices,fill,appearance)=>{
    const xs=vertices.map(p=>p[0]),ys=vertices.map(p=>p[1]),minX=Math.min(...xs),minY=Math.min(...ys);
    shape(name,[minX,minY,Math.max(...xs)-minX,Math.max(...ys)-minY],{type:'rect',vertices,fill,appearance});
  };
  const read=(px,py)=>Array.from(pixels.data.subarray((py*pixels.width+px)*4,(py*pixels.width+px)*4+3));
  function surface(w,h,paint) {
    const canvas=new OffscreenCanvas(w,h),ctx=canvas.getContext('2d');
    paint(ctx);return canvas;
  }
  // Keep appearance bands as pixels inside the owning shape's fill or picture.
  function addInk(ctx,[box,mode],left,top,name) {
    const banner=name.startsWith('banner-');
    const color=mode==='light'?'FFFFFF':box[0]<500?'242027':'102757';
    if(banner?footerText:mode!=='coral'&&recover(box,color,mode==='light',name.startsWith('node-')||name.startsWith('outcome-card-'))) return;
    const {x:bx,y:by,w,h}=bounds(box),ink=ctx.createImageData(w,h);
    for(let py=0;py<h;py++) for(let px=0;px<w;px++) {
      const i=(py*w+px)*4,src=((by+py)*pixels.width+bx+px)*4;
      const r=pixels.data[src],g=pixels.data[src+1],b=pixels.data[src+2];
      const strength=mode==='light'?(Math.min(r,g,b)-200)/42
        :mode==='coral'?(r-g-20)/58:(219-Math.max(r,g))/65;
      const alpha=Math.max(0,Math.min(1,strength));
      ink.data[i]=r; ink.data[i+1]=g; ink.data[i+2]=b; ink.data[i+3]=Math.round(255*alpha);
    }
    const layer=surface(w,h,layerCtx=>layerCtx.putImageData(ink,0,0));
    ctx.drawImage(layer,bx-left,by-top);
  }
  const solid=(fill,bands)=>({solid:fill,bands});
  function picture(name,box,{ellipse,parts,mask,bands=[]}={}) {
    const b=bounds(box),layer=surface(b.w,b.h,ctx=>{
      ctx.save();
      if(ellipse||parts) {
        ctx.beginPath();
        for(const part of parts||[ellipse]) {
          if(typeof part[0]==='number') {
            const e=bounds(part),cx=e.x-b.x+e.w/2,cy=e.y-b.y+e.h/2;
            ctx.moveTo(cx+e.w/2,cy);
            ctx.ellipse(cx,cy,e.w/2,e.h/2,0,0,Math.PI*2);
          } else {
            const points=part.map(([px,py])=>[x(px)-b.x,y(py)-b.y]);
            ctx.moveTo(...points[0]);for(const point of points.slice(1)) ctx.lineTo(...point);
            ctx.closePath();
          }
        }
        ctx.clip();
      }
      ctx.drawImage(source,b.x,b.y,b.w,b.h,0,0,b.w,b.h);
      ctx.restore();
      if(mask) {
        const data=ctx.getImageData(0,0,b.w,b.h);
        for(let i=0;i<data.data.length;i+=4) data.data[i+3]=Math.round(255*mask(data.data[i],data.data[i+1],data.data[i+2]));
        ctx.putImageData(data,0,0);
      }
      for(const band of bands) addInk(ctx,band,b.x,b.y,name);
    });
    objects.push({kind:'picture',name,...b,layer});
  }
  const circle=(name,box)=>picture(name,box,{ellipse:box});

  // Recreate the surface under the panels from untouched perimeter and gutter pixels.
  const data=backgroundPixels(pixels,bounds([39,204,1594,699]),x,y,scale);
  const background=new ImageData(data,pixels.width,pixels.height);
  const title=lines.filter(line=>line.y<y(105)&&line.y+line.h<y(119));
  const subtitles=lines.filter(line=>line.y>=y(108)&&line.y+line.h<y(190));
  const topText=[
    ...cleanText(background,title,[],{padding:7,wideGlyphs:true}),
    ...cleanText(background,subtitles,[],{wideGlyphs:true})
  ];
  for(const line of topText) texts.push({...line,bold:line.y<y(105),font:line.y<y(105)?'Arial Narrow':'Arial'});

  const panels=[
    ['before','FFE8A5',509,505,[236,221,128,33],'FF735E'],
    ['challenge','CBE3FB',990,985,[700,221,203,34],'0155C6'],
    ['solved','BCE8E8',1614,1611,[1122,221,470,34],'02939B']
  ];
  for(const [[start,end],[name,stroke,sample,headSample,band,fill]] of columns.map((col,i)=>[col,panels[i]])) {
    const box=[start,207,end-start,549], gradient=[hex(at(sample,282)),hex(at(sample,740))];
    shape(name+'-panel',box,{stroke,gradient,radius:23});
    const headerBox=[start,207,end-start,63];
    // The lower strip keeps the two top corners rounded and the bottom edge square.
    const cap=[[start,270],[start,230],[start+2,221],[start+7,214],[start+14,209],[start+23,207],
      [end-23,207],[end-14,209],[end-7,214],[end-2,221],[end,230],[end,270]];
    const palette=[at(headSample,208),at(headSample,227),at(headSample,268)];
    const render=(_,t)=>t<.32?mix(palette[0],palette[1],t/.32):mix(palette[1],palette[2],(t-.32)/.68);
    shape(name+'-header',headerBox,{type:'rect',vertices:cap,fill,appearance:{render,bands:[[band,'light']]}});
    shape(name+'-header-bottom',[start,269,end-start,2],{type:'rect',fill});
  }

  for(const [i,[box,band]] of [
    [[750,303,205,74],[824,318,126,48]],[[753,405,218,75],[828,417,135,55]],
    [[753,509,217,76],[828,522,137,52]],[[753,613,218,110],[829,623,136,90]]
  ].entries()) shape('challenge-card-'+(i+1),box,{stroke:'C5D9EF',fill:'F7FBFF',shadow:true,appearance:solid('F7FBFF',[[band,'dark']])});
  for(const [i,left] of [1034,1180,1330,1480].entries()) shape('outcome-card-'+(i+1),[left,574,119,159],{
    stroke:'A7D6CD',fill:'EEF9F7',radius:15,appearance:solid('EEF9F7',[[[left+9,673,101,49],'dark']])
  });
  for(const [name,box,fill,stroke,bands] of [
    ['unclear-card',[65,553,184,93],'FFFFFF','E5E5E4',[[[119,564,118,22],'dark'],[[146,593,25,36],'coral']]],
    ['followup-card',[285,566,224,87],'FFFFFF','E5E5E4',[[[340,574,146,24],'dark']]],
    ['traceability-card',[65,665,433,68],'FFF1EC','FFB7AB',[[[135,672,200,25],'dark'],[[452,697,30,24],'dark']]]
  ]) shape(name,box,{fill,stroke,shadow:name!=='traceability-card',appearance:solid(fill,bands)});
  const banner=(start,width,band)=>({
    render:(u,v)=>{
      const position=start+u*width;
      const progress=Math.max(0,Math.min(1,(position-235)/1335));
      const upper=mix([19,157,73],[61,167,44],progress);
      const lower=mix([16,157,69],[143,210,59],progress);
      return mix(upper,lower,Math.max(0,(v-.70)/.30));
    },
    bands:[[band,'light']]
  });
  polygon('banner-arrow',[[1458,775],[1591,775],[1630,827],[1591,882],[1458,882]],'B6DE7F');
  shape('banner-body',[69,775,1516,107],{radius:52,fill:'109940',appearance:banner(69,1516,[222,804,997,53])});
  polygon('banner-main-arrow',[[1219,775],[1573,775],[1612,827],[1573,882],[1219,882]],
    '35A82F',banner(1219,393,[1219,804,382,53]));

  for(const [i,[a,b]] of [[1128,1164],[1245,1281],[1362,1398],[1479,1518]].entries()) {
    line('workflow-link-'+(i+1),[a,365,b-6,365],'07959F',2);
    polygon('workflow-arrow-'+(i+1),[[b-13,358],[b,365],[b-13,372]],'07959F');
  }
  for(const [name,points] of [['origin-trunk',[1320,442,1320,506]],['branch-trunk',[1093,506,1543,506]]])
    line(name,points,'0D9F9C',1.8,'sysDot');
  for(const [i,a] of [1093,1241,1388,1543].entries()) {
    line('branch-link-'+(i+1),[a,506,a,558],'0D9F9C',1.8,'sysDot');
    shape('branch-end-'+(i+1),[a-6,552,12,13],{type:'ellipse',fill:'07959F'});
  }
  for(const [i,[points,controls,color]] of [
    [[204,409,222,464],[[188,433],[201,458]],'FA8066'],
    [[327,389,298,438],[[309,398],[302,410]],'4DADAE'],
    [[326,464,383,463],[[343,448],[366,446]],'56AEB5'],
    [[157,479,187,554],[[220,464],[204,526]],'8EA4B7'],
    [[299,529,356,567],[[310,548],[348,541]],'8EA4B7'],
    [[387,535,365,566],[[374,543],[368,554]],'8EA4B7'],
    [[250,591,286,618],[[265,594],[277,605]],'8EA4B7']
  ].entries()) line('legacy-connector-'+(i+1),points,color,1.7,'dash',controls);
  for(const [i,[a,b,row]] of [
    [81,134,606],[81,128,618],[81,119,628],[182,235,606],[182,231,618],[182,218,628],
    [346,453,607],[346,445,619],[346,410,631],[143,190,712],[209,242,712],[263,293,712],[319,377,712],[398,433,712]
  ].entries()) line('document-line-'+(i+1),[a,row,b,row],i<9?'E2E5E7':'C9C9C9',i<9?3:6);

  for(const [name,box] of [
    ['before-warning',[171,215,48,48]],['challenge-question',[641,215,46,46]],['workflow-check',[1067,215,48,47]],
    ['question-owner',[758,312,55,55]],['question-country',[762,414,56,56]],['question-clock',[762,519,57,56]],['question-returned',[762,623,56,56]],
    ['outcome-lifecycle',[1053,586,79,79]],['outcome-notifications',[1201,586,78,78]],['outcome-audit',[1349,586,79,79]],
    ['outcome-operational',[1501,586,79,79]],['trace-magnifier',[78,674,50,50]],['closing-check',[100,783,90,90]],
    ['transition-coral',[504,465,65,65]],['transition-teal',[978,465,65,65]]
  ]) circle(name,box);
  for(const [name,box,band] of [
    ['node-globe',[1046,319,84,85],[1048,410,87,66]],['node-requestor',[1162,319,85,85],[1167,410,81,26]],
    ['node-processor',[1278,319,85,85],[1277,410,86,26]],['node-business',[1395,319,85,85],[1401,410,74,44]],
    ['node-admin',[1519,319,84,85],[1521,410,81,26]]
  ]) {
    const [a,b,w,h]=box,[cx,cy,cw,ch]=band;
    const left=Math.min(a,cx);
    picture(name,[left,b,Math.max(a+w,cx+cw)-left,cy+ch-b],{ellipse:box,bands:[[band,'dark']]});
  }
  picture('email-stack',[56,295,241,126],{parts:[
    [[58,312],[64,306],[64,300],[69,296],[270,296],[275,300],[275,367],[282,389],[278,397],[85,421],[78,420],[74,403],[64,403]],
    [263,339,32,34]
  ]});
  picture('spreadsheet',[325,290,186,124],{parts:[
    [[333,296],[337,291],[503,297],[509,301],[503,407],[498,413],[325,403],[328,326],[325,325],[326,302],[333,301]]
  ]});
  for(const [name,box,vertices,pin] of [
    ['note-us',[58,435,111,106],[[58,449],[153,440],[166,528],[66,538]],[93,435,17,21]],
    ['note-eu',[223,429,116,108],[[224,442],[325,435],[335,525],[229,535]],[261,429,17,21]],
    ['note-jp',[366,443,116,109],[[386,449],[480,463],[465,550],[367,533]],[421,443,17,21]]
  ]) picture(name,box,{parts:[vertices,pin]});
  picture('challenge-tangle',[570,326,181,344],{mask:(r,g,b)=>Math.max(0,Math.min(1,(b-r-11)/28,(230-r)/40))});
  picture('unclear-person',[89,561,25,31],{mask:(r,g,b)=>Math.max(0,Math.min(1,(r-b-18)/55))});
  picture('followup-envelope',[301,604,31,24],{mask:(r,g,b)=>Math.max(0,Math.min(1,(b-r-15)/55))});
  for(const [i,box] of [[463,605,32,14],[463,619,32,16]].entries())
    picture('followup-refresh-'+(i+1),box,{mask:(r,g,b)=>Math.max(0,Math.min(1,(200-(r+g+b)/3)/45))});
  return {objects,background,texts,structured:true};
}

