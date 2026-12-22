import { compareToSource } from './reconstruction-quality.js';

// PDF.js 6.5 emits packed DrawOPS inside constructPath. Unknown state changes
// use the page fallback. Paint operations with known bounds can stay local.
const PATH_OPS=[['M',2],['L',2],['C',6],['Q',4],['Z',0]];
const WHITE='FFFFFF',BLACK='000000';
const clipBox=(width,height)=>({x:0,y:0,w:width,h:height});
const hex=value=>typeof value==='string'&&/^#[0-9a-f]{6}$/i.test(value)?value.slice(1).toUpperCase():null;
const close=(a,b,tolerance=.001)=>Math.abs(a-b)<=tolerance;
const map=(m,x,y)=>[m[0]*x+m[2]*y+m[4],m[1]*x+m[3]*y+m[5]];
const multiply=(a,b)=>[
  a[0]*b[0]+a[2]*b[1],a[1]*b[0]+a[3]*b[1],a[0]*b[2]+a[2]*b[3],
  a[1]*b[2]+a[3]*b[3],a[0]*b[4]+a[2]*b[5]+a[4],a[1]*b[4]+a[3]*b[5]+a[5]
];
const bound=(pairs)=>{
  let x=Infinity,y=Infinity,right=-Infinity,bottom=-Infinity;
  for(const [a,b] of pairs){x=Math.min(x,a);y=Math.min(y,b);right=Math.max(right,a);bottom=Math.max(bottom,b);}
  return {x,y,w:right-x,h:bottom-y};
};
const inside=(a,b,tolerance=0)=>b.x>=a.x-tolerance&&b.y>=a.y-tolerance&&
  b.x+b.w<=a.x+a.w+tolerance&&b.y+b.h<=a.y+a.h+tolerance;
const hit=(a,b)=>Math.min(a.x+a.w,b.x+b.w)>Math.max(a.x,b.x)&&Math.min(a.y+a.h,b.y+b.h)>Math.max(a.y,b.y);
const intersect=(a,b)=>{
  const x=Math.max(a.x,b.x),y=Math.max(a.y,b.y);
  return {x,y,w:Math.max(0,Math.min(a.x+a.w,b.x+b.w)-x),h:Math.max(0,Math.min(a.y+a.h,b.y+b.h)-y)};
};
const padded=(box,pad)=>({x:box.x-pad,y:box.y-pad,w:box.w+2*pad,h:box.h+2*pad});
const union=(a,b)=>{
  const x=Math.min(a.x,b.x),y=Math.min(a.y,b.y);
  return {x,y,w:Math.max(a.x+a.w,b.x+b.w)-x,h:Math.max(a.y+a.h,b.y+b.h)-y};
};
const affine=value=>(Array.isArray(value)||ArrayBuffer.isView(value))&&value.length===6&&value.every(Number.isFinite);
const axesPreserved=matrix=>(Math.abs(matrix[1])<.001&&Math.abs(matrix[2])<.001)||
  (Math.abs(matrix[0])<.001&&Math.abs(matrix[3])<.001);

export function decodeDrawPath(data,matrix) {
  if(!data?.length||data.length>24000)return null;
  const commands=[],points=[];
  let active=false;
  for(let i=0;i<data.length;){
    const spec=PATH_OPS[data[i++]];
    if(!spec||i+spec[1]>data.length||(!active&&spec[0]!=='M'))return null;
    const command=[spec[0]];
    for(let j=0;j<spec[1];j+=2) {
      const xy=map(matrix,data[i++],data[i++]);
      if(!xy.every(Number.isFinite))return null;
      points.push(xy);command.push(...xy);
    }
    if(spec[0]==='M')active=true;
    if(spec[0]==='Z'&&commands.at(-1)?.[0]==='Z')continue;
    commands.push(command);
  }
  return {commands,points,box:bound(points)};
}

function rectangle(path) {
  let commands=path.commands.at(-1)[0]==='Z'?path.commands.slice(0,-1):path.commands;
  if(commands.length===5&&commands[4][0]==='L'&&commands[0][1]===commands[4][1]&&
    commands[0][2]===commands[4][2])commands=commands.slice(0,-1);
  if(commands.length!==4||commands[0][0]!=='M'||commands.slice(1).some(([type])=>type!=='L'))return false;
  const {x,y,w,h}=path.box;
  const corners=new Set();
  for(const [i,[,a,b]] of commands.entries()) {
    const [,c,d]=commands[(i+1)%4];
    if(close(a,c)===close(b,d))return false;
    if(!(close(a,x)||close(a,x+w))||!(close(b,y)||close(b,y+h)))return false;
    corners.add(Number(close(a,x))+2*Number(close(b,y)));
  }
  return corners.size===4&&w>0&&h>0;
}

function clipConvexPath(path,clip) {
  // A clipped concave or compound path can split or contain holes. Those
  // cases, and curves, stay with the existing raster reconstruction.
  const lines=path.commands.at(-1)[0]==='Z'?path.commands.slice(0,-1):path.commands;
  if(lines.length<3||lines.length>64||lines.slice(1).some(([type])=>type!=='L'))return null;
  let points=lines.map(([,x,y])=>[x,y]);
  if(close(points[0][0],points.at(-1)[0])&&close(points[0][1],points.at(-1)[1]))points.pop();
  // Every vertex must lie on the same interior side of every directed edge.
  // Checking just successive turns would also accept some self-intersections.
  const side=([ax,ay],[bx,by],[x,y])=>(bx-ax)*(y-ay)-(by-ay)*(x-ax);
  const winding=Math.sign(side(points[0],points[1],points[2]||points[0]));
  if(!winding||points.some((a,i)=>{
    const next=(i+1)%points.length,b=points[next];
    return points.some((point,j)=>j!==i&&j!==next&&side(a,b,point)*winding<=.001);
  }))return null;
  // Clip each edge of the polygon against the four half-planes of the box.
  for(const [axis,limit,direction] of [[0,clip.x,1],[1,clip.y,1],[0,clip.x+clip.w,-1],[1,clip.y+clip.h,-1]]) {
    if(!points.length)break;
    const clipped=[];
    for(const [i,b] of points.entries()) {
      const a=points.at(i-1);
      const before=(a[axis]-limit)*direction>=0,after=(b[axis]-limit)*direction>=0;
      if(before!==after) {
        const t=(limit-a[axis])/(b[axis]-a[axis]);
        const crossing=[a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t];
        crossing[axis]=limit;
        clipped.push(crossing);
      }
      if(after)clipped.push(b);
    }
    points=clipped;
  }
  return points;
}

const lineScale=matrix=>{
  const [a,b,c,d]=matrix,x=Math.hypot(a,b),y=Math.hypot(c,d);
  return x>0&&close(x,y,.01)&&Math.abs(a*c+b*d)<.0001*x*y?x:null;
};

function fontShape(font,style) {
  if(!font||font.isType3Font||font.vertical||style?.vertical)return null;
  const name=(font.name||'').replace(/^[A-Z]{6}\+/,'');
  const bold=/bold|black|demi/i.test(name)||font.bold===true;
  const italic=/italic|oblique/i.test(name)||font.italic===true;
  if(/^Arial.?Narrow/i.test(name))return {font:'Arial Narrow',bold,italic};
  if(/^(Arial|Helvetica|LiberationSans)(?:MT|[- ,].*|Bold|Italic|Oblique)?$/i.test(name))return {font:'Arial',bold,italic};
  if(/^(Times(?:NewRoman)?|LiberationSerif)(?:PS)?(?:MT|[- ,].*|Bold|Italic)?$/i.test(name))return {font:'Times New Roman',bold,italic};
  if(/^(Courier(?:New)?|LiberationMono)(?:PS)?(?:MT|[- ,].*|Bold|Italic|Oblique)?$/i.test(name))return {font:'Courier New',bold,italic};
  return null;
}

function matchText(items,styles,runs,viewport,commonObjs,includeText) {
  let step=0,at=0;
  const texts=[],regions=[],bounds=viewport.transform;
  const compact=value=>Array.from(value.replace(/\s/gu,''));
  for(const item of items) {
    const chars=compact(item.str);
    if(!chars.length)continue;
    const [sx,skewY,skewX,sy,x,baseline]=multiply(bounds,item.transform);
    const advance=item.width*viewport.scale;
    const fontPx=Math.hypot(skewX,sy),horizontalScale=Math.hypot(sx,skewY);
    if(![advance,fontPx,horizontalScale,x,baseline].every(Number.isFinite)||!fontPx||!horizontalScale||advance<=0)return null;
    let first,editable=includeText;
    let lastPaintedText=0;
    for(const char of chars) {
      while(step<runs.length&&at===runs[step].chars.length){step++;at=0;}
      const run=runs[step];
      if(!run||run.chars[at++]!==char||run.font!==item.fontName)return null;
      first??=run;
      if(first.color!==run.color||run.appearanceOnly||first.clip!==run.clip)editable=false;
      lastPaintedText=run.index;
    }
    const style=styles[item.fontName],meta=editable&&fontShape(commonObjs.get(item.fontName),style);
    const box={x,y:baseline-fontPx*1.01,w:advance+1,h:fontPx*1.2};
    if(meta&&item.dir==='ltr'&&!/[^\u0020-\u024f\u2000-\u206f\u20a0-\u20cf\u2190-\u21ff\u2200-\u22ff]/u.test(item.str)&&
      sx>0&&sy<0&&Math.abs(skewY)<=.005&&Math.abs(skewX)<=.005&&close(sx,-sy,.06*sx)&&
      fontPx>=2&&advance>=.5&&inside(first.clip,box,3)) {
      texts.push({...box,...meta,pdfNative:true,baselinePx:baseline,fontPx,color:first.color,text:item.str,index:lastPaintedText});
    } else {
      // TextContent exposes the baseline and advance in page units. A
      // generous glyph box accounts for overhang, descenders, and rotation.
      const points=[];
      for(const a of [-.16*fontPx,advance+.22*fontPx])for(const b of [-.42*fontPx,1.18*fontPx]) {
        points.push([x+a*sx/horizontalScale+b*skewX/fontPx,baseline+a*skewY/horizontalScale+b*sy/fontPx]);
      }
      regions.push(bound(points));
    }
  }
  while(step<runs.length&&at===runs[step].chars.length){step++;at=0;}
  return step===runs.length?{texts,regions}:null;
}

function separateRasterRegions(bounds,objects,texts,seeds) {
  const regions=seeds.filter(box=>box.w&&box.h).map(box=>intersect(bounds,padded(box,2))).filter(box=>box.w&&box.h);
  const layers=[
    ...objects.map(object=>({object,ink:padded(object,2+(object.strokeWidth||0)*Math.max(1,(object.miterLimit||0)/2))})),
    ...texts.map(item=>({object:item,ink:padded(item,2+item.fontPx*.08)}))
  ];
  const flattened=new Set();
  for(let i=0;i<regions.length;) {
    const region=regions[i];
    const j=regions.findIndex((other,index)=>index!==i&&hit(region,other));
    if(j!==-1) {
      regions[j]=union(region,regions[j]);regions.splice(i,1);i=0;
      continue;
    }
    const layer=layers.find(({object,ink})=>!flattened.has(object)&&hit(region,ink));
    if(layer) {
      const {object,ink}=layer;
      flattened.add(object);
      regions[i]=intersect(bounds,union(regions[i],ink));
      i=0;
    } else i++;
  }
  if(regions.reduce((sum,box)=>sum+box.w*box.h,0)>.64*bounds.w*bounds.h)return null;
  return {objects:objects.filter(item=>!flattened.has(item)),texts:texts.filter(item=>!flattened.has(item)),rasterRegions:regions};
}

export function extractPdfObjects({opList,OPS,viewport,canvas,includeText,text,commonObjs,images,annotations=[]}) {
  const bounds=clipBox(canvas.width,canvas.height);
  let backgroundColor=WHITE,graphicsState={matrix:viewport.transform,stroke:BLACK,fill:BLACK,
    strokeWidth:1,strokeCap:'flat',strokeJoin:'miter',miterLimit:10,clip:bounds,font:null,fillAlpha:1,strokeAlpha:1};
  const objects=[],runs=[],stack=[],formDepths=[];
  const raster=[];
  let pendingClip=false;
  const cap=['flat','rnd','sq'],join=['miter','round','bevel'];
  const fillOps=new Set([OPS.fill,OPS.eoFill,OPS.fillStroke,OPS.eoFillStroke,OPS.closeFillStroke,OPS.closeEOFillStroke]);
  const strokeOps=new Set([OPS.stroke,OPS.closeStroke,OPS.fillStroke,OPS.eoFillStroke,OPS.closeFillStroke,OPS.closeEOFillStroke]);
  const noEffect=new Set([OPS.dependency,OPS.setRenderingIntent,OPS.setFlatness,
    OPS.beginText,OPS.endText,OPS.setTextMatrix,OPS.moveText,OPS.setLeading,OPS.setLeadingMoveText,OPS.nextLine]);
  if(opList.fnArray.length>11000)return null;
  for(const [index,op] of opList.fnArray.entries()) {
    const args=opList.argsArray[index]||[];
    const g=graphicsState;
    if(noEffect.has(op))continue;
    switch(op) {
      case OPS.save: stack.push({...g}); break;
      case OPS.restore:
        if(stack.length<=(formDepths.at(-1)||0)||pendingClip)return null;
        graphicsState=stack.pop();
        break;
      case OPS.transform: {
        if(!affine(args))return null;
        g.matrix=multiply(g.matrix,args);
        break;
      }
      case OPS.paintFormXObjectBegin: {
        const [matrix,bbox]=args;
        if(pendingClip||matrix&&!affine(matrix)||formDepths.length>=20)return null;
        stack.push({...g});formDepths.push(stack.length);
        if(matrix)g.matrix=multiply(g.matrix,matrix);
        if(bbox) {
          if(bbox.length!==4||!bbox.every(Number.isFinite)||!axesPreserved(g.matrix))return null;
          g.clip=intersect(g.clip,bound([map(g.matrix,bbox[0],bbox[1]),map(g.matrix,bbox[2],bbox[3])]));
        }
        break;
      }
      case OPS.paintFormXObjectEnd:
        if(!formDepths.length||stack.length!==formDepths.pop()||pendingClip)return null;
        graphicsState=stack.pop();
        break;
      case OPS.setFillRGBColor:
      case OPS.setStrokeRGBColor: {
        const value=hex(args[0]);
        if(!value)return null;
        g[op===OPS.setFillRGBColor?'fill':'stroke']=value;
        break;
      }
      case OPS.setFillTransparent: g.fill=null; break;
      case OPS.setStrokeTransparent: g.stroke=null; break;
      case OPS.setLineWidth: g.strokeWidth=args[0]; break;
      case OPS.setLineJoin: g.strokeJoin=join[args[0]]; break;
      case OPS.setLineCap: g.strokeCap=cap[args[0]]; break;
      case OPS.setMiterLimit:
        if(!Number.isFinite(args[0])||args[0]<1)return null;
        g.miterLimit=args[0];break;
      case OPS.setDash: g.dashed=Boolean(args[0]?.length); break;
      case OPS.setGState: {
        if(!Array.isArray(args[0]))return null;
        for(const [key,value] of args[0]) {
          if((key==='ca'||key==='CA')&&Number.isFinite(value)&&value>=0&&value<=1)g[key==='ca'?'fillAlpha':'strokeAlpha']=value;
          else if(key==='BM'&&typeof value==='string')g.blend=value!=='source-over';
          else if(!((key==='SMask'||key==='TR')&&!value))return null;
        }
        break;
      }
      case OPS.clip:
      case OPS.eoClip:
        if(pendingClip)return null;
        pendingClip=true;
        break;
      case OPS.setFont: g.font=args[0]; break;
      case OPS.setTextRenderingMode: if(args[0]!==0)return null; break;
      case OPS.setHScale: g.textScale=args[0]!==100; break;
      case OPS.setCharSpacing: g.charSpacing=args[0]!==0; break;
      case OPS.setWordSpacing: g.wordSpacing=args[0]!==0; break;
      case OPS.setTextRise: g.textRise=args[0]!==0; break;
      case OPS.showText: {
        if(!g.font||!g.fill)return null;
        const chars=Array.from(args[0].map(glyph=>typeof glyph==='number'?'':glyph.unicode||'').join('').replace(/\s/gu,''));
        if(chars.length)runs.push({chars,color:g.fill,font:g.font,index,clip:g.clip,
          appearanceOnly:g.fillAlpha!==1||g.blend||g.textScale||g.charSpacing||g.wordSpacing||g.textRise});
        break;
      }
      case OPS.constructPath: {
        const path=decodeDrawPath(args[1]?.[0],g.matrix);
        if(!path&&args[0]===OPS.endPath&&!pendingClip)break;
        if(!path)return null;
        const isRect=rectangle(path);
        const clip=g.clip;
        if(pendingClip) {
          if(!isRect)return null;
          // PDF applies W/W* after painting the current path, if it paints.
          g.clip=intersect(clip,path.box);pendingClip=false;
        }
        const fill=fillOps.has(args[0])?g.fill:null,stroke=strokeOps.has(args[0])?g.stroke:null;
        if(!fill&&!stroke)break;
        if((args[0]===OPS.eoFill||args[0]===OPS.eoFillStroke||args[0]===OPS.closeEOFillStroke)&&
          path.commands.filter(([type])=>type==='M').length>1)return null;
        const scale=lineScale(g.matrix);
        if(stroke&&(!scale||!Number.isFinite(g.strokeWidth)||!g.strokeCap||!g.strokeJoin))return null;
        const sw=stroke?Math.max(.6,g.strokeWidth*scale):0;
        let box=path.box;
        let commands=isRect&&(!stroke||path.commands.at(-1)[0]==='Z')?undefined:path.commands;
        const miterLimit=g.strokeJoin==='miter'?g.miterLimit:0;
        const requiresRaster=g.blend||Boolean(fill&&g.fillAlpha!==1||
          stroke&&(g.dashed||g.strokeAlpha!==1||miterLimit&&miterLimit!==10));
        if(requiresRaster) {
          // PDF stroke joins can extend past the path bounds by the miter
          // limit. Use the observed stroke width and a conservative margin.
          raster.push(intersect(clip,padded(box,sw*Math.max(1,miterLimit/2))));
          break;
        }
        if(isRect&&fill&&!stroke&&!runs.length&&!objects.length&&!raster.length&&inside(box,bounds,1.1)&&inside(clip,bounds,1.1)) {
          backgroundColor=fill;
          break;
        }
        const ink={x:box.x-sw/2,y:box.y-sw/2,w:box.w+sw,h:box.h+sw};
        if(!inside(clip,ink,.001)) {
          if(stroke)return null;
          if(!hit(clip,box))break;
          if(isRect)box=intersect(clip,box);
          else {
            const points=clipConvexPath(path,clip);
            if(!points)return null;
            if(points.length<3)break;
            box=bound(points);
            if(!box.w||!box.h)break;
            commands=[...points.map((point,i)=>[i?'L':'M',...point]),['Z']];
          }
        }
        objects.push({...box,w:Math.max(box.w,.1),h:Math.max(box.h,.1),kind:'shape',type:'rect',
          name:'PDF '+(isRect?'rectangle':'vector path'),fill,stroke,strokeWidth:sw,
          strokeCap:g.strokeCap,strokeJoin:g.strokeJoin,miterLimit,commands,index});
        break;
      }
      case OPS.paintImageXObject:
      case OPS.paintInlineImageXObject: {
        if(!images||pendingClip)return null;
        const [a,b,c,d,e,f]=g.matrix;
        if(!affine(g.matrix)||!Number.isFinite(a*d-b*c)||close(a*d-b*c,0))return null;
        const box=bound([map(g.matrix,0,0),map(g.matrix,1,0),map(g.matrix,0,1),map(g.matrix,1,1)]);
        const cropped=intersect(box,g.clip);
        if(!cropped.w||!cropped.h)break;
        if(g.fillAlpha!==1||g.blend) {raster.push(cropped);break;}
        // The pixel rows run from top to bottom, opposite the PDF image's y axis.
        const pixelMatrix=[a,b,-c,-d,e+c,f+d];
        const layer=images(op===OPS.paintImageXObject?args[0]:null,args[0],pixelMatrix,cropped);
        if(!layer)return null;
        objects.push({...cropped,layer,kind:'picture',name:'PDF picture',index});
        break;
      }
      case OPS.beginMarkedContent:
      case OPS.endMarkedContent:
        break;
      default:return null;
    }
    if(objects.length>240||stack.length>48||raster.length>48)return null;
  }
  if(stack.length||formDepths.length||pendingClip)return null;
  const matched=runs.length&&text?matchText(text.items,text.styles,runs,viewport,commonObjs,includeText):runs.length?null:{texts:[],regions:[]};
  if(!matched)return null;
  const {texts,regions}=matched;
  // A scanned page may be one full-slide bitmap inside the PDF. Sending it
  // through as a native picture would bypass the existing image reconstruction.
  if(!texts.length&&!objects.some(object=>object.kind==='shape'))return null;
  // The exporter paints editable text above graphics. Skip pages with visual
  // occlusion where that ordering could expose a previously covered glyph.
  if(texts.some(item=>objects.some(object=>object.index>item.index&&hit(item,object))))return null;
  for(const annotation of annotations) {
    if(!annotation.hasAppearance&&annotation.subtype==='Link')continue;
    const r=annotation.rect;
    if(!r||r.length!==4||!r.every(Number.isFinite))return null;
    regions.push(bound([map(viewport.transform,r[0],r[1]),map(viewport.transform,r[2],r[3])]));
  }
  if(raster.length+regions.length>48)return null;
  const native=raster.length||regions.length?separateRasterRegions(bounds,objects,texts,[...raster,...regions]):
    {objects,texts,rasterRegions:[]};
  if(!native||!native.texts.length&&!native.objects.some(object=>object.kind==='shape'))return null;
  return {...native,backgroundColor,native:true};
}

function pdfBitmap(img,matrix,crop) {
  if(!img?.width||!img.height||img.width*img.height>24000000)return null;
  const src=document.createElement('canvas');
  src.width=img.width;src.height=img.height;
  const ctx=src.getContext('2d');
  if(img.bitmap)ctx.drawImage(img.bitmap,0,0);
  else if(img.data&&(img.kind===2||img.kind===3)) {
    const p=ctx.createImageData(src.width,src.height);
    if(img.kind===3)p.data.set(img.data);
    else for(let i=0;i<src.width*src.height;i++){
      p.data[i*4]=img.data[i*3];p.data[i*4+1]=img.data[i*3+1];p.data[i*4+2]=img.data[i*3+2];p.data[i*4+3]=255;
    }
    ctx.putImageData(p,0,0);
  } else return null;
  const layer=document.createElement('canvas');
  layer.width=Math.ceil(crop.w);layer.height=Math.ceil(crop.h);
  const sx=layer.width/crop.w,sy=layer.height/crop.h;
  const [a,b,c,d,e,f]=matrix;
  const drawing=layer.getContext('2d');
  // At high magnification PDF.js uses nearest-neighbor for images without
  // /Interpolate. Apply the same cutoff before baking the affine placement.
  const xx=(a*a+b*b)/img.width**2, yy=(c*c+d*d)/img.height**2;
  const xy=(a*c+b*d)/(img.width*img.height);
  const maxStretch=Math.sqrt((xx+yy+Math.hypot(xx-yy,2*xy))/2);
  drawing.imageSmoothingEnabled=Boolean(img.interpolate)||maxStretch<=96/72;
  drawing.setTransform(a*sx,b*sy,c*sx,d*sy,(e-crop.x)*sx,(f-crop.y)*sy);
  drawing.drawImage(src,0,0,1,1);
  return layer;
}

export async function recoverNativePdf(page,viewport,canvas,includeText,OPS,annotationMode) {
  try {
    const [opList,annotations]=await Promise.all([page.getOperatorList({annotationMode}),page.getAnnotations({intent:'display'})]);
    const hasText=opList.fnArray.includes(OPS.showText);
    const text=hasText?await page.getTextContent({disableNormalization:true}):null;
    let imagePixels=0;
    const result=extractPdfObjects({opList,OPS,viewport,canvas,includeText,text,commonObjs:page.commonObjs,annotations,
      images:(id,value,matrix,crop)=>{
        imagePixels+=Math.ceil(crop.w)*Math.ceil(crop.h);
        if(imagePixels>16000000)return null;
        const img=id?(id.startsWith('g_')?page.commonObjs:page.objs).get(id):value;
        return pdfBitmap(img,matrix,crop);
      }});
    if(!result)return null;
    const background=document.createElement('canvas');
    background.width=canvas.width;background.height=canvas.height;
    const ctx=background.getContext('2d');
    ctx.fillStyle='#'+result.backgroundColor;ctx.fillRect(0,0,canvas.width,canvas.height);
    const regionalLayers=result.rasterRegions.map(box=>{
      const x=Math.floor(box.x),y=Math.floor(box.y),w=Math.ceil(box.x+box.w)-x,h=Math.ceil(box.y+box.h)-y;
      const layer=document.createElement('canvas');
      layer.width=w;layer.height=h;
      layer.getContext('2d').drawImage(canvas,x,y,w,h,0,0,w,h);
      return {x,y,w,h,layer,kind:'picture',name:'Preserved PDF region'};
    });
    const reconstruction={...result,objects:[...result.objects,...regionalLayers],background};
    if(regionalLayers.length) {
      const score=compareToSource(canvas)(reconstruction);
      if(score.error>4||score.strong>.02||score.local>48) {
        for(const surface of [background,...reconstruction.objects.map(object=>object.layer)]) {
          if(surface)surface.width=surface.height=0;
        }
        return null;
      }
    }
    return reconstruction;
  } catch { return null; }
}
