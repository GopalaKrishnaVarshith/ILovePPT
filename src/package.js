import { strFromU8, strToU8, unzipSync } from 'fflate';
import PptxGenJS from 'pptxgenjs';
import { storedArchive } from './batch-assets.js';
import { detectBarChart } from './chart-recovery.js';

const P = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG = 'http://schemas.openxmlformats.org/package/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const CHART = 'http://schemas.openxmlformats.org/drawingml/2006/chart';
const children = (node, ns, name) => [...node.getElementsByTagNameNS(ns, name)];
const first = (node, ns, name) => children(node, ns, name)[0];
const serialize = doc => strToU8(new XMLSerializer().serializeToString(doc));
const mime = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg' };

function parse(bytes) {
  if (!bytes) throw Error('The PowerPoint package is missing a required part.');
  const text = strFromU8(bytes);
  if (/<!DOCTYPE/i.test(text)) throw Error('Unsupported XML declaration in the PowerPoint file.');
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.querySelector('parsererror')) throw Error('The PowerPoint contains invalid XML.');
  return doc;
}

function targetPath(owner, rel) {
  if (!rel || rel.getAttribute('TargetMode') === 'External') return null;
  const target = rel.getAttribute('Target');
  if (!target || target.includes('\\') || /[?#%]/.test(target)) return null;
  const parts = (target.startsWith('/') ? target.slice(1) : owner.slice(0, owner.lastIndexOf('/') + 1) + target).split('/');
  const clean = [];
  for (const part of parts) {
    if (part === '..') {
      if (!clean.length) return null;
      clean.pop();
    } else if (part && part !== '.') clean.push(part);
  }
  return clean.join('/');
}

const relPath = part => part.replace(/([^/]+)$/, '_rels/$1.rels');
const findRel = (doc, id) => children(doc, PKG, 'Relationship').find(node => node.getAttribute('Id') === id);

function eligiblePicture(tree, width, height) {
  // shortcut: limit automatic recovery to one untransformed, slide-sized picture.
  const drawn = [...tree.children].filter(el => !['nvGrpSpPr', 'grpSpPr', 'extLst'].includes(el.localName));
  if (drawn.length !== 1 || drawn[0].localName !== 'pic') return null;
  const pic = drawn[0];
  const fill = first(pic, P, 'blipFill');
  const props = first(pic, P, 'spPr');
  const geom = props && first(props, A, 'prstGeom');
  const xfrm = props && first(props, A, 'xfrm');
  const off = xfrm && first(xfrm, A, 'off');
  const ext = xfrm && first(xfrm, A, 'ext');
  const crop = fill && first(fill, A, 'srcRect');
  const blip = fill && first(fill, A, 'blip');
  if (!off || !ext || !blip || !geom || geom.getAttribute('prst') !== 'rect' ||
      !first(fill, A, 'stretch') || (crop && [...crop.attributes].some(attr => Number(attr.value))) ||
      blip.children.length || Number(xfrm.getAttribute('rot')) ||
      ['flipH','flipV'].some(key => ['1','true'].includes(xfrm.getAttribute(key)))) return null;
  const x = Number(off.getAttribute('x')), y = Number(off.getAttribute('y'));
  const w = Number(ext.getAttribute('cx')), h = Number(ext.getAttribute('cy'));
  if (Math.abs(x) > width * .005 || Math.abs(y) > height * .005 ||
      Math.abs(w - width) > width * .01 || Math.abs(h - height) > height * .01) return null;
  return { blip, placement: { x, y, w, h } };
}

export async function readPresentation(file,{signal}={}) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  signal?.throwIfAborted();
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) throw Error('Choose a valid, unencrypted PowerPoint (.pptx) file.');
  let total = 0;
  const paths = new Set();
  const entries = unzipSync(bytes, {
    filter({ name, originalSize }) {
      total += originalSize;
      if (paths.size >= 5000 || total > 180 * 1024 * 1024) throw Error('This deck expands beyond the browser safety limit.');
      if (/^[/\\]|[\\:]|(^|\/)\.\.($|\/)/.test(name) || Object.hasOwn(Object.prototype, name) || paths.has(name)) throw Error('The deck has invalid or duplicate part names.');
      paths.add(name);
      return true;
    }
  });
  const presentation = parse(entries['ppt/presentation.xml']);
  const rels = parse(entries['ppt/_rels/presentation.xml.rels']);
  const size = first(presentation, P, 'sldSz');
  const width = Number(size?.getAttribute('cx')), height = Number(size?.getAttribute('cy'));
  if (!width || !height || width < 0 || height < 0) throw Error('The deck has an invalid slide size.');
  const list = first(presentation, P, 'sldIdLst');
  const order = list && children(list, P, 'sldId');
  if (!order?.length || order.length > 60) throw Error('Choose a deck with 1 to 60 slides.');
  const slides = order.map((item, i) => {
    const page = i + 1;
    const path = targetPath('ppt/presentation.xml', findRel(rels, item.getAttributeNS(R, 'id')));
    if (!path || !entries[path]) throw Error('A slide is missing from the deck.');
    const xml = parse(entries[path]);
    const tree = first(xml, P, 'spTree');
    if (!tree) throw Error('A slide is missing its object tree.');
    const picture = eligiblePicture(tree, width, height);
    if (!picture) return { page };
    const relationshipPath = relPath(path);
    const slideRels = parse(entries[relationshipPath]);
    const media = targetPath(path, findRel(slideRels, picture.blip.getAttributeNS(R, 'embed')));
    const type = mime[media?.split('.').at(-1)?.toLowerCase()];
    if (!type || !entries[media]) return { page };
    return { page, path, xml, tree, picture, slideRels, relationshipPath, input: new Blob([entries[media]], {type}) };
  });
  return { file, entries, width, height, slides };
}

export async function fromImages(slides,{signal}={}) {
  const pptx = new PptxGenJS();
  const ratio = slides[0].canvas.width / slides[0].canvas.height;
  const width = Math.min(13.333, 13.333 * ratio);
  const height = width / ratio;
  pptx.defineLayout({ name: 'Source', width, height });
  pptx.layout = 'Source';
  const placeholder = document.createElement('canvas');
  placeholder.width = placeholder.height = 1;
  const empty = placeholder.toDataURL('image/png');
  for (const { canvas } of slides) {
    const s = pptx.addSlide();
    const scale = Math.min(width / canvas.width, height / canvas.height);
    const w = canvas.width * scale, h = canvas.height * scale;
    s.addImage({ data:empty, x: (width - w) / 2, y: (height - h) / 2, w, h });
  }
  signal?.throwIfAborted();
  const deck = await readPresentation(await pptx.write({outputType: 'blob'}),{signal});
  // The placement already accounts for differently sized input images.
  const manifest = parse(deck.entries['ppt/presentation.xml']);
  const rels = parse(deck.entries['ppt/_rels/presentation.xml.rels']);
  for (const [i, id] of children(first(manifest, P, 'sldIdLst'), P, 'sldId').entries()) {
    const existing=deck.slides[i];
    if (!existing.picture) {
      const path = targetPath('ppt/presentation.xml', findRel(rels, id.getAttributeNS(R, 'id')));
      const xml = parse(deck.entries[path]);
      const tree = first(xml, P, 'spTree');
      const pic = first(tree, P, 'pic');
      const xfrm = first(pic, A, 'xfrm'), off = first(xfrm, A, 'off'), ext = first(xfrm, A, 'ext');
      const placement = { x: +off.getAttribute('x'), y: +off.getAttribute('y'), w: +ext.getAttribute('cx'), h: +ext.getAttribute('cy') };
      const relationshipPath = relPath(path);
      deck.slides[i] = {page: i+1, xml, tree, path, relationshipPath, slideRels: parse(deck.entries[relationshipPath]), picture: {placement, blip: first(pic, A, 'blip')}};
    }
    const png=slides[i].sourcePng;
    if(png) {
      const {path,slideRels,picture}=deck.slides[i];
      const rel=findRel(slideRels,picture.blip.getAttributeNS(R,'embed'));
      deck.entries[targetPath(path,rel)]=png;
    }
  }
  return {...deck,generated:true};
}

function addGraphic(slide,graphic,id,canvas,appearanceId,group) {
  const {x,y,w,h}=slide.picture.placement;
  const sx=w/canvas.width,sy=h/canvas.height;
  const [left,top,width,height]=[x+graphic.x*sx,y+graphic.y*sy,graphic.w*sx,graphic.h*sy].map(Math.round);
  let adjustment='';
  if(graphic.type.endsWith('Arrow')) adjustment='<a:gd name="adj1" fmla="val 50000"/><a:gd name="adj2" fmla="val '+Math.round(width/Math.min(width,height)*50000)+'"/>';
  if(graphic.type==='roundRect'&&graphic.radius) adjustment='<a:gd name="adj" fmla="val '+Math.min(50000,Math.round(graphic.radius*sx/Math.min(width,height)*100000))+'"/>';
  let fill='<a:noFill/>';
  if(appearanceId) fill='<a:blipFill><a:blip r:embed="'+appearanceId+'"/><a:stretch><a:fillRect/></a:stretch></a:blipFill>';
  else if(graphic.gradient) {
    const stops=graphic.gradient.map((color,index)=>'<a:gs pos="'+Math.round(index*100000/(graphic.gradient.length-1))+'"><a:srgbClr val="'+color+'"/></a:gs>');
    const angle=((graphic.gradientAngle??90)%360+360)%360;
    fill='<a:gradFill rotWithShape="1"><a:gsLst>'+stops.join('')+'</a:gsLst><a:lin ang="'+Math.round(angle*60000)+'" scaled="0"/></a:gradFill>';
  } else if(graphic.fill) fill='<a:solidFill><a:srgbClr val="'+graphic.fill+'"/></a:solidFill>';
  const dash=graphic.dash?'<a:prstDash val="'+graphic.dash+'"/>':'';
  const cap=['flat','rnd','sq'].includes(graphic.strokeCap)?' cap="'+graphic.strokeCap+'"':'';
  const join=['miter','round','bevel'].includes(graphic.strokeJoin)?'<a:'+graphic.strokeJoin+'/>':'';
  const outline=graphic.stroke?'<a:ln w="'+Math.round(graphic.strokeWidth*sx)+'"'+cap+'><a:solidFill><a:srgbClr val="'+graphic.stroke+'"/></a:solidFill>'+dash+join+'</a:ln>':'<a:ln><a:noFill/></a:ln>';
  const shadow=graphic.shadow?'<a:effectLst><a:outerShdw blurRad="'+Math.round(5*graphic.shadow*sx)+'" dist="'+Math.round(2*graphic.shadow*sx)+'" dir="5400000" rotWithShape="0"><a:srgbClr val="284569"><a:alpha val="17000"/></a:srgbClr></a:outerShdw></a:effectLst>':'';
  const points=graphic.points;
  const flip=points&&!graphic.curve ? ' flipH="'+Number(points.x2<points.x1)+'" flipV="'+Number(points.y2<points.y1)+'"' : '';
  const point=([px,py])=>'<a:pt x="'+Math.round((px-graphic.x)*21600/graphic.w)+'" y="'+Math.round((py-graphic.y)*21600/graphic.h)+'"/>';
  const mid=(a,b)=>[(a[0]+b[0])/2,(a[1]+b[1])/2];
  const commandTags={M:'moveTo',L:'lnTo',C:'cubicBezTo',Q:'quadBezTo'};
  const commandPath=commands=>commands.map(([type,...values])=>{
    if(type==='Z')return '<a:close/>';
    const tag=commandTags[type];
    if(!tag)throw Error('Unsupported drawing command.');
    let rendered='';
    for(let index=0;index<values.length;index+=2)rendered+=point(values.slice(index,index+2));
    return '<a:'+tag+'>'+rendered+'</a:'+tag+'>';
  }).join('');
  const customPath=graphic.commands?commandPath(graphic.commands)
    :graphic.paths
    ?graphic.paths.map(path=>'<a:moveTo>'+point(path[0])+'</a:moveTo>'+
      path.slice(1).map(v=>'<a:lnTo>'+point(v)+'</a:lnTo>').join('')).join('')
    :graphic.curve
    ? '<a:moveTo>'+point([points.x1,points.y1])+'</a:moveTo><a:cubicBezTo>'+
      [...graphic.curve,[points.x2,points.y2]].map(point).join('')+'</a:cubicBezTo>'
    : graphic.smooth&&graphic.vertices
    ? '<a:moveTo>'+point(mid(graphic.vertices.at(-1),graphic.vertices[0]))+'</a:moveTo>'+
      graphic.vertices.map((v,i)=>'<a:quadBezTo>'+point(v)+point(mid(v,graphic.vertices[(i+1)%graphic.vertices.length]))+'</a:quadBezTo>').join('')+'<a:close/>'
    : graphic.vertices&&'<a:moveTo>'+point(graphic.vertices[0])+'</a:moveTo>'+
      graphic.vertices.slice(1).map(v=>'<a:lnTo>'+point(v)+'</a:lnTo>').join('')+'<a:close/>';
  const geometry=customPath
    ? '<a:custGeom><a:avLst/><a:gdLst/><a:ahLst/><a:cxnLst/><a:rect l="l" t="t" r="r" b="b"/><a:pathLst><a:path w="21600" h="21600"'+(!graphic.fill&&!graphic.gradient&&!appearanceId?' fill="none"':'')+'>'+customPath+'</a:path></a:pathLst></a:custGeom>'
    : '<a:prstGeom prst="'+graphic.type+'"><a:avLst>'+adjustment+'</a:avLst></a:prstGeom>';
  const fragment=new DOMParser().parseFromString(
    '<p:sp xmlns:p="'+P+'" xmlns:a="'+A+'" xmlns:r="'+R+'"><p:nvSpPr><p:cNvPr id="'+id+'" name="Graphic"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>'+
    '<p:spPr><a:xfrm'+flip+'><a:off x="'+left+'" y="'+top+'"/><a:ext cx="'+width+'" cy="'+height+'"/></a:xfrm>'+
    geometry+fill+outline+shadow+'</p:spPr></p:sp>','application/xml');
  first(fragment,P,'cNvPr').setAttribute('name',graphic.name||'Recovered '+graphic.type+' '+id);
  const shape=slide.xml.importNode(fragment.documentElement,true);
  if(group) group.append(shape);
  else slide.tree.insertBefore(shape,[...slide.tree.children].find(el=>el.localName==='extLst')||null);
}

function addEnamelGroup(slide,primary,id,canvas) {
  const {x,y,w,h}=slide.picture.placement;
  const sx=w/canvas.width,sy=h/canvas.height;
  const [left,top,width,height]=[x+primary.x*sx,y+primary.y*sy,primary.w*sx,primary.h*sy].map(Math.round);
  const off=' x="'+left+'" y="'+top+'"',ext=' cx="'+width+'" cy="'+height+'"';
  const fragment=new DOMParser().parseFromString(
    '<p:grpSp xmlns:p="'+P+'" xmlns:a="'+A+'"><p:nvGrpSpPr><p:cNvPr id="'+id+'" name="Recovered clipped emblem"/>'+
    '<p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off'+off+'/><a:ext'+ext+'/>'+
    '<a:chOff'+off+'/><a:chExt'+ext+'/></a:xfrm></p:grpSpPr></p:grpSp>','application/xml');
  const group=slide.xml.importNode(fragment.documentElement,true);
  slide.tree.insertBefore(group,[...slide.tree.children].find(el=>el.localName==='extLst')||null);
  return group;
}

function addText(slide,item,id,canvas) {
  const {x,y,w,h}=slide.picture.placement;
  const sx=w/canvas.width,sy=h/canvas.height;
  const left=Math.round(x+(item.powerPointLeft??(item.x-(item.pdfNative?0:2)))*sx);
  const top=Math.round(y+(item.powerPointTop??(item.y+(item.pdfNative?item.nativeTopAdjust||0:-item.fontPx*.13)))*sy);
  const width=Math.round(item.w*sx),height=Math.round(item.h*sy);
  const size=Math.max(100,Math.round(item.fontPx*sy*100/12700));
  const align=item.align==='center'?'ctr':'l';
  const font=['Arial Narrow','Times New Roman','Courier New','Calibri','Aptos'].includes(item.font)?item.font:'Arial';
  const runs=item.runs?.length&&item.runs.map(run=>run.text).join('')===item.text?item.runs:[item];
  const drawingRuns=runs.map(run=>{
    const bold=run.bold?' b="1"':'';
    const italic=run.italic?' i="1"':'';
    const kerning=Number.isFinite(run.characterSpacingPx)?
      ' spc="'+Math.max(-4000,Math.min(4000,Math.round(run.characterSpacingPx*sx*100/12700)))+'"':'';
    const color=/^[A-F\d]{6}$/i.test(run.color)?run.color:'191621';
    return '<a:r><a:rPr lang="en-US" sz="'+size+'"'+bold+italic+kerning+'><a:solidFill><a:srgbClr val="'+color+
      '"/></a:solidFill><a:latin typeface="'+font+'"/></a:rPr><a:t xml:space="preserve"/></a:r>';
  }).join('');
  const fragment=new DOMParser().parseFromString(
    '<p:sp xmlns:p="'+P+'" xmlns:a="'+A+'"><p:nvSpPr><p:cNvPr id="'+id+'" name="Recovered text"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>'+
    '<p:spPr><a:xfrm><a:off x="'+left+'" y="'+top+'"/><a:ext cx="'+width+'" cy="'+height+'"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/><a:ln><a:noFill/></a:ln></p:spPr>'+
    '<p:txBody><a:bodyPr wrap="none" lIns="0" rIns="0" tIns="0" bIns="0"><a:noAutofit/></a:bodyPr><a:lstStyle/>'+
    '<a:p><a:pPr algn="'+align+'"/>'+drawingRuns+'</a:p></p:txBody></p:sp>',
    'application/xml');
  first(fragment,P,'cNvPr').setAttribute('name','Text · '+item.text.slice(0,45));
  children(fragment,A,'t').forEach((node,i)=>{node.textContent=runs[i].text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g,'');});
  slide.tree.insertBefore(slide.xml.importNode(fragment.documentElement,true),[...slide.tree.children].find(el=>el.localName==='extLst')||null);
}

function placePicture(slide,source,box,canvas,id,rid) {
  const pic=source.cloneNode(true);
  const {x,y,w,h}=slide.picture.placement;
  const sx=w/canvas.width,sy=h/canvas.height;
  const props=first(pic,P,'cNvPr'), frame=first(first(pic,P,'spPr'),A,'xfrm');
  props.setAttribute('id',id);
  props.setAttribute('name',box.name||'Isolated graphic '+id);
  props.removeAttribute('descr');
  props.replaceChildren();
  const off=first(frame,A,'off'),ext=first(frame,A,'ext');
  off.setAttribute('x',Math.round(x+box.x*sx));
  off.setAttribute('y',Math.round(y+box.y*sy));
  ext.setAttribute('cx',Math.round(box.w*sx));
  ext.setAttribute('cy',Math.round(box.h*sy));
  const fill=first(pic,P,'blipFill');
  first(fill,A,'srcRect')?.remove();
  first(fill,A,'blip').setAttributeNS(R,'r:embed',rid);
  slide.tree.insertBefore(pic,[...slide.tree.children].find(el=>el.localName==='extLst')||null);
}

function addTable(slide,table,id,canvas,detailImages) {
  const {x,y,w,h}=slide.picture.placement,sx=w/canvas.width,sy=h/canvas.height;
  const transform='<p:xfrm><a:off x="'+Math.round(x+table.x*sx)+'" y="'+Math.round(y+table.y*sy)+'"/>'+
    '<a:ext cx="'+Math.round(table.w*sx)+'" cy="'+Math.round(table.h*sy)+'"/></p:xfrm>';
  const grid=table.cols.map(w=>'<a:gridCol w="'+Math.round(w*sx)+'"/>').join('');
  const solid=c=>'<a:solidFill><a:srgbClr val="'+(/^[0-9a-f]{6}$/i.test(c||'')?c:'24242a')+'"/></a:solidFill>';
  const edge=key=>'<a:ln'+key+' w="'+Math.round(sx)+'">'+solid('ffffff')+'<a:prstDash val="solid"/></a:ln'+key+'>';
  const strings=[];
  const rows=table.cells.map((cells,i)=>'<a:tr h="'+Math.round(table.rows[i]*sy)+'">'+cells.map((cell,j)=>{
    const paragraphs=cell.lines.map(line=>{
      const size=Math.max(100,Math.round((line.fontPx||line.h)*sy*100/12700));
      const alignment=['l','ctr','r'].includes(cell.align)?cell.align:'l';
      const indent=Number.isFinite(line.indentPx)?Math.round(Math.max(0,line.indentPx)*sx):0;
      const lineHeight=line.lineHeightPx??cell.lineHeightPx;
      const spacing=Number.isFinite(lineHeight)?'<a:lnSpc><a:spcPts val="'+Math.max(100,Math.round(lineHeight*sy*100/12700))+'"/></a:lnSpc>':'';
      const before=Number.isFinite(line.spaceBeforePx)?Math.round(Math.max(0,line.spaceBeforePx)*sy*100/12700):0;
      strings.push(line.text);
      return '<a:p><a:pPr algn="'+alignment+'" marL="'+(alignment==='l'?indent:0)+'" marR="'+(alignment==='r'?indent:0)+'">'+
        spacing+'<a:spcBef><a:spcPts val="'+before+'"/></a:spcBef><a:spcAft><a:spcPts val="0"/></a:spcAft></a:pPr>'+
        '<a:r><a:rPr lang="en-US" sz="'+size+'"'+(line.bold?' b="1"':'')+'>'+solid(line.color)+
        '<a:latin typeface="Arial"/></a:rPr><a:t xml:space="preserve"/></a:r></a:p>';
    }).join('')||'<a:p/>';
    const merge=(cell.merged?' hMerge="1"':cell.span>1?' gridSpan="'+cell.span+'"':'')+
      (cell.vertMerged?' vMerge="1"':cell.rowSpan>1?' rowSpan="'+cell.rowSpan+'"':'');
    const margin=(value,fallback,scale)=>Math.round(Math.max(0,Number.isFinite(value)?value:fallback)*scale);
    const imageId=detailImages?.get(i+':'+j);
    const fill=imageId?'<a:blipFill><a:blip r:embed="'+imageId+'"/><a:stretch><a:fillRect/></a:stretch></a:blipFill>':solid(cell.fill);
    return '<a:tc'+merge+'><a:txBody><a:bodyPr wrap="none"><a:noAutofit/></a:bodyPr><a:lstStyle/>'+paragraphs+'</a:txBody><a:tcPr marL="'+margin(cell.marginLeftPx,4,sx)+
      '" marR="'+margin(cell.marginRightPx,4,sx)+'" marT="'+margin(cell.marginTopPx,3,sy)+'" marB="0" anchor="t">'+['L','R','T','B'].map(edge).join('')+
      fill+'</a:tcPr></a:tc>';
  }).join('')+'</a:tr>').join('');
  const fragment=new DOMParser().parseFromString(
    '<p:graphicFrame xmlns:p="'+P+'" xmlns:a="'+A+'" xmlns:r="'+R+'"><p:nvGraphicFramePr><p:cNvPr id="'+id+'" name="Recovered table"/>'+
    '<p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>'+transform+
    '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl>'+
    '<a:tblPr/><a:tblGrid>'+grid+'</a:tblGrid>'+rows+'</a:tbl></a:graphicData></a:graphic></p:graphicFrame>','application/xml');
  children(fragment,A,'t').forEach((item,i)=>{item.textContent=strings[i].replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g,'');});
  slide.tree.insertBefore(slide.xml.importNode(fragment.documentElement,true),[...slide.tree.children].find(el=>el.localName==='extLst')||null);
}

function setSlideBackground(xml,rid,placement,deck,color) {
  const cSld=first(xml,P,'cSld');
  const fragment=new DOMParser().parseFromString(
    '<p:bg xmlns:p="'+P+'" xmlns:a="'+A+'" xmlns:r="'+R+'"><p:bgPr>'+
    (color?'<a:solidFill><a:srgbClr val="'+color+'"/></a:solidFill>':'<a:blipFill>'+
    '<a:blip r:embed="'+rid+'"/><a:stretch><a:fillRect/></a:stretch>'+
    '</a:blipFill>')+'<a:effectLst/></p:bgPr></p:bg>','application/xml');
  const fill=first(fragment,A,'fillRect');
  const {x,y,w,h}=placement;
  for(const [side,margin] of [['l',x/deck.width],['t',y/deck.height],['r',1-(x+w)/deck.width],['b',1-(y+h)/deck.height]]) {
    if(fill&&Math.abs(margin)>.00001) fill.setAttribute(side,Math.round(margin*100000));
  }
  const old=[...cSld.children].find(node=>node.localName==='bg');
  const background=xml.importNode(fragment.documentElement,true);
  if(old) old.replaceWith(background);
  else cSld.prepend(background);
}

function addPng(entries,relationships,blob) {
  const key=crypto.randomUUID();
  const media='ppt/media/recovered-'+key+'.png', rid='rIdRecovery'+key.replaceAll('-','');
  entries[media]=blob;
  const rel=relationships.createElementNS(PKG,'Relationship');
  rel.setAttribute('Id',rid);
  rel.setAttribute('Type',R+'/image');
  rel.setAttribute('Target','/'+media);
  relationships.documentElement.append(rel);
  return rid;
}

async function chartParts(chart,scale,signal) {
  const generator=new PptxGenJS();
  const fontSize=item=>Math.round((item.fontPx||item.h)*scale/12700);
  generator.addSlide().addChart(generator.ChartType.bar,[{name:'Value',labels:chart.labels,values:chart.values}],{
    barDir:'bar',barGrouping:'clustered',barGapWidthPct:chart.gapPercent,
    chartColors:[chart.barColor],layout:chart.layout,
    catAxisOrientation:'maxMin',catAxisLabelPos:'nextTo',catAxisLineShow:false,catAxisMajorTickMark:'none',
    catAxisLabelColor:chart.labelColor,catAxisLabelFontFace:chart.labelStyle.font||'Arial',
    catAxisLabelFontSize:fontSize(chart.labelStyle),catAxisLabelFontBold:chart.labelStyle.bold,
    catAxisLabelFontItalic:chart.labelStyle.italic,catGridLine:{style:'none'},
    valAxisHidden:true,valAxisMinVal:0,valAxisMaxVal:chart.maxValue,valGridLine:{style:'none'},
    showValue:true,dataLabelPosition:'outEnd',dataLabelFormatCode:chart.numberFormat,
    dataLabelColor:chart.valueColor,dataLabelFontFace:chart.valueStyle.font||'Arial',
    dataLabelFontSize:fontSize(chart.valueStyle),dataLabelFontBold:chart.valueStyle.bold,
    dataLabelFontItalic:chart.valueStyle.italic
  });
  signal?.throwIfAborted();
  const generated=unzipSync(new Uint8Array(await generator.write({outputType:'arraybuffer'})));
  signal?.throwIfAborted();
  const chartPath=Object.keys(generated).find(path=>/^ppt\/charts\/chart\d+\.xml$/.test(path));
  if(!chartPath)throw Error('The chart package is missing its drawing.');
  const chartXml=generated[chartPath];
  const chartRels=parse(generated[relPath(chartPath)]);
  const workbookPart=targetPath(chartPath,findRel(chartRels,'rId1'));
  if(!generated[workbookPart])throw Error('The chart package is missing its data.');
  return {chartXml,chartRels,workbook:generated[workbookPart]};
}

function addChart(slide,chart,parts,id,canvas,entries,types,relationships) {
  const key=crypto.randomUUID();
  const chartPath='ppt/charts/recovered-'+key+'.xml';
  const workbookPath='ppt/embeddings/recovered-'+key+'.xlsx';
  const rid='rIdRecovery'+key.replaceAll('-','');
  entries[chartPath]=parts.chartXml;
  const workbookLink=findRel(parts.chartRels,'rId1');
  workbookLink.setAttribute('Target','/'+workbookPath);
  entries[relPath(chartPath)]=serialize(parts.chartRels);
  entries[workbookPath]=parts.workbook;
  const chartType=types.createElementNS(CT,'Override');
  chartType.setAttribute('PartName','/'+chartPath);
  chartType.setAttribute('ContentType','application/vnd.openxmlformats-officedocument.drawingml.chart+xml');
  types.documentElement.append(chartType);
  if(!children(types,CT,'Default').some(el=>el.getAttribute('Extension')==='xlsx')) {
    const workbookType=types.createElementNS(CT,'Default');
    workbookType.setAttribute('Extension','xlsx');
    workbookType.setAttribute('ContentType','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    types.documentElement.prepend(workbookType);
  }
  const relationship=relationships.createElementNS(PKG,'Relationship');
  relationship.setAttribute('Id',rid);
  relationship.setAttribute('Type',R+'/chart');
  relationship.setAttribute('Target','/'+chartPath);
  relationships.documentElement.append(relationship);
  const {x,y,w,h}=slide.picture.placement,sx=w/canvas.width,sy=h/canvas.height;
  const transform='<p:xfrm><a:off x="'+Math.round(x+chart.x*sx)+'" y="'+Math.round(y+chart.y*sy)+'"/>'+
    '<a:ext cx="'+Math.round(chart.w*sx)+'" cy="'+Math.round(chart.h*sy)+'"/></p:xfrm>';
  const fragment=new DOMParser().parseFromString(
    '<p:graphicFrame xmlns:p="'+P+'" xmlns:a="'+A+'" xmlns:c="'+CHART+'" xmlns:r="'+R+'">'+
    '<p:nvGraphicFramePr><p:cNvPr id="'+id+'" name="Recovered data chart"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>'+
    transform+'<a:graphic><a:graphicData uri="'+CHART+'"><c:chart r:id="'+rid+'"/></a:graphicData></a:graphic></p:graphicFrame>',
    'application/xml');
  slide.tree.insertBefore(slide.xml.importNode(fragment.documentElement,true),[...slide.tree.children].find(el=>el.localName==='extLst')||null);
}

export async function exportPresentation(deck,pages,{signal,nativeCharts}={}) {
  const entries={...deck.entries};
  const replacedMedia=[];
  const types=parse(entries['[Content_Types].xml']);
  if(!children(types,CT,'Default').some(el=>el.getAttribute('Extension')==='png')) {
    const item=types.createElementNS(CT,'Default');
    item.setAttribute('Extension','png');
    item.setAttribute('ContentType','image/png');
    types.documentElement.prepend(item);
  }
  for(const original of deck.slides) {
    signal?.throwIfAborted();
    const page=pages.find(item=>item.page===original.page);
    if(!page || !page.objects.length&&!page.texts?.length) continue;
    const xml=parse(entries[original.path]),tree=first(xml,P,'spTree');
    const slideRels=parse(entries[original.relationshipPath]);
    const sourcePicture=first(tree,P,'pic');
    const picture={...original.picture,blip:first(sourcePicture,A,'blip')};
    const slide={xml,tree,picture};
    const {placement}=picture;
    const color=placement.x===0&&placement.y===0&&placement.w===deck.width&&placement.h===deck.height? page.backgroundColor:undefined;
    const solidBase=color||!page.backgroundPng&&page.backgroundColor;
    const base=solidBase?null:page.backgroundPng;
    let id=Math.max(0,...children(tree,P,'cNvPr').map(el=>+el.getAttribute('id')))+1;
    const rid=base?addPng(entries,slideRels,base):null;
    if(solidBase&&!color) {
      addGraphic(slide,{kind:'shape',type:'rect',name:'Page background',x:0,y:0,w:page.canvas.width,h:page.canvas.height,fill:solidBase},id++,page.canvas);
    } else setSlideBackground(xml,rid,picture.placement,deck,color);
    sourcePicture.remove();
    if(deck.generated) {
      const sourceRel=findRel(slideRels,picture.blip.getAttributeNS(R,'embed'));
      replacedMedia.push(targetPath(original.path,sourceRel));
      sourceRel?.remove();
    }
    const cellDetails=new Map();
    for(const detail of page.objects) {
      if(detail.kind!=='tableDetail'||!detail.png)continue;
      const key=detail.tableX+':'+detail.tableY;
      if(!cellDetails.has(key))cellDetails.set(key,new Map());
      cellDetails.get(key).set(detail.row+':'+detail.col,addPng(entries,slideRels,detail.png));
    }
    const enamelGroups=new Map();
    let chart=detectBarChart(page.objects,page.texts,page.canvas);
    let chartData;
    if(chart) {
      try { chartData=await chartParts(chart,placement.h/page.canvas.height,signal); }
      catch(error) {
        signal?.throwIfAborted();
        console.warn('Kept the chart as shapes:',error?.message||String(error));
        chart=null;
      }
    }
    const firstBar=chart&&Math.min(...chart.bars);
    for(const [index,object] of page.objects.entries()) {
      if(object.kind==='tableDetail')continue;
      if(chart?.bars.includes(index)) {
        if(index===firstBar) {
          addChart(slide,chart,chartData,id++,page.canvas,entries,types,slideRels);
          nativeCharts?.set(page.page,{shapes:chart.bars.length,texts:chart.texts.length});
        }
        continue;
      }
      const imageId=object.png&&addPng(entries,slideRels,object.png);
      if(object.kind==='shape') {
        if(object.enamelPrimary)enamelGroups.set(object.enamelGroup,addEnamelGroup(slide,object,id++,page.canvas));
        const group=enamelGroups.get(object.enamelGroup);
        addGraphic(slide,object.enamelPrimary?{...object,name:'Recovered enamel base'}:object,id++,page.canvas,imageId,group);
      }
      else if(object.kind==='table') addTable(slide,object,id++,page.canvas,cellDetails.get(object.x+':'+object.y));
      else placePicture(slide,sourcePicture,object,page.canvas,id++,imageId);
    }
    for(const [index,item] of (page.texts||[]).entries()) {
      if(item.text.trim()&&!chart?.texts.includes(index)) addText(slide,item,id++,page.canvas);
    }
    entries[original.path]=serialize(xml);
    entries[original.relationshipPath]=serialize(slideRels);
  }
  if(replacedMedia.length) {
    const retained=new Set(deck.slides.flatMap(({path,relationshipPath})=>children(parse(entries[relationshipPath]),PKG,'Relationship')
      .map(rel=>targetPath(path,rel))));
    for(const path of replacedMedia) if(path&&!retained.has(path)) delete entries[path];
  }
  entries['[Content_Types].xml']=serialize(types);
  return storedArchive(entries,signal);
}
