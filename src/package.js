import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import PptxGenJS from 'pptxgenjs';
import { toPng } from './layers.js';

const P = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG = 'http://schemas.openxmlformats.org/package/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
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

export async function readPresentation(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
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

export async function fromImages(slides) {
  const pptx = new PptxGenJS();
  const ratio = slides[0].canvas.width / slides[0].canvas.height;
  const width = Math.min(13.333, 13.333 * ratio);
  const height = width / ratio;
  pptx.defineLayout({ name: 'Source', width, height });
  pptx.layout = 'Source';
  for (const { canvas } of slides) {
    const s = pptx.addSlide();
    const data = canvas.toDataURL('image/png');
    const scale = Math.min(width / canvas.width, height / canvas.height);
    const w = canvas.width * scale, h = canvas.height * scale;
    s.addImage({ data, x: (width - w) / 2, y: (height - h) / 2, w, h });
  }
  const deck = await readPresentation(await pptx.write({outputType: 'blob'}));
  // The placement already accounts for differently sized input images.
  const manifest = parse(deck.entries['ppt/presentation.xml']);
  const rels = parse(deck.entries['ppt/_rels/presentation.xml.rels']);
  for (const [i, id] of children(first(manifest, P, 'sldIdLst'), P, 'sldId').entries()) {
    if (deck.slides[i].picture) continue;
    const path = targetPath('ppt/presentation.xml', findRel(rels, id.getAttributeNS(R, 'id')));
    const xml = parse(deck.entries[path]);
    const tree = first(xml, P, 'spTree');
    const pic = first(tree, P, 'pic');
    const xfrm = first(pic, A, 'xfrm'), off = first(xfrm, A, 'off'), ext = first(xfrm, A, 'ext');
    const placement = { x: +off.getAttribute('x'), y: +off.getAttribute('y'), w: +ext.getAttribute('cx'), h: +ext.getAttribute('cy') };
    const relationshipPath = relPath(path);
    deck.slides[i] = {page: i+1, xml, tree, path, relationshipPath, slideRels: parse(deck.entries[relationshipPath]), picture: {placement, blip: first(pic, A, 'blip')}};
  }
  return {...deck,generated:true};
}

function addGraphic(slide,graphic,id,canvas,appearanceId) {
  const {x,y,w,h}=slide.picture.placement;
  const sx=w/canvas.width,sy=h/canvas.height;
  const [left,top,width,height]=[x+graphic.x*sx,y+graphic.y*sy,graphic.w*sx,graphic.h*sy].map(Math.round);
  let adjustment='';
  if(graphic.type.endsWith('Arrow')) adjustment='<a:gd name="adj1" fmla="val 50000"/><a:gd name="adj2" fmla="val '+Math.round(width/Math.min(width,height)*50000)+'"/>';
  if(graphic.type==='roundRect'&&graphic.radius) adjustment='<a:gd name="adj" fmla="val '+Math.min(50000,Math.round(graphic.radius*sx/Math.min(width,height)*100000))+'"/>';
  let fill='<a:noFill/>';
  if(appearanceId) fill='<a:blipFill><a:blip r:embed="'+appearanceId+'"/><a:stretch><a:fillRect/></a:stretch></a:blipFill>';
  else if(graphic.gradient) {
    const stops=graphic.gradient.map((color,index)=>'<a:gs pos="'+index*100000+'"><a:srgbClr val="'+color+'"/></a:gs>');
    fill='<a:gradFill rotWithShape="1"><a:gsLst>'+stops.join('')+'</a:gsLst><a:lin ang="5400000" scaled="0"/></a:gradFill>';
  } else if(graphic.fill) fill='<a:solidFill><a:srgbClr val="'+graphic.fill+'"/></a:solidFill>';
  const dash=graphic.dash?'<a:prstDash val="'+graphic.dash+'"/>':'';
  const outline=graphic.stroke?'<a:ln w="'+Math.round(graphic.strokeWidth*sx)+'"><a:solidFill><a:srgbClr val="'+graphic.stroke+'"/></a:solidFill>'+dash+'</a:ln>':'<a:ln><a:noFill/></a:ln>';
  const shadow=graphic.shadow?'<a:effectLst><a:outerShdw blurRad="'+Math.round(5*graphic.shadow*sx)+'" dist="'+Math.round(2*graphic.shadow*sx)+'" dir="5400000" rotWithShape="0"><a:srgbClr val="284569"><a:alpha val="17000"/></a:srgbClr></a:outerShdw></a:effectLst>':'';
  const points=graphic.points;
  const flip=points&&!graphic.curve ? ' flipH="'+Number(points.x2<points.x1)+'" flipV="'+Number(points.y2<points.y1)+'"' : '';
  const point=([px,py])=>'<a:pt x="'+Math.round((px-graphic.x)*21600/graphic.w)+'" y="'+Math.round((py-graphic.y)*21600/graphic.h)+'"/>';
  const customPath=graphic.curve
    ? '<a:moveTo>'+point([points.x1,points.y1])+'</a:moveTo><a:cubicBezTo>'+
      [...graphic.curve,[points.x2,points.y2]].map(point).join('')+'</a:cubicBezTo>'
    : graphic.vertices&&'<a:moveTo>'+point(graphic.vertices[0])+'</a:moveTo>'+
      graphic.vertices.slice(1).map(v=>'<a:lnTo>'+point(v)+'</a:lnTo>').join('')+'<a:close/>';
  const geometry=customPath
    ? '<a:custGeom><a:avLst/><a:gdLst/><a:ahLst/><a:cxnLst/><a:rect l="l" t="t" r="r" b="b"/><a:pathLst><a:path w="21600" h="21600">'+customPath+'</a:path></a:pathLst></a:custGeom>'
    : '<a:prstGeom prst="'+graphic.type+'"><a:avLst>'+adjustment+'</a:avLst></a:prstGeom>';
  const fragment=new DOMParser().parseFromString(
    '<p:sp xmlns:p="'+P+'" xmlns:a="'+A+'" xmlns:r="'+R+'"><p:nvSpPr><p:cNvPr id="'+id+'" name="Graphic"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>'+
    '<p:spPr><a:xfrm'+flip+'><a:off x="'+left+'" y="'+top+'"/><a:ext cx="'+width+'" cy="'+height+'"/></a:xfrm>'+
    geometry+fill+outline+shadow+'</p:spPr></p:sp>','application/xml');
  first(fragment,P,'cNvPr').setAttribute('name',graphic.name||'Recovered '+graphic.type+' '+id);
  slide.tree.insertBefore(slide.xml.importNode(fragment.documentElement,true),[...slide.tree.children].find(el=>el.localName==='extLst')||null);
}

function addText(slide,item,id,canvas) {
  const {x,y,w,h}=slide.picture.placement;
  const sx=w/canvas.width,sy=h/canvas.height;
  const left=Math.round(x+(item.x-2)*sx),top=Math.round(y+(item.y-item.fontPx*.13)*sy);
  const width=Math.round(item.w*sx),height=Math.round(item.h*sy);
  const size=Math.max(100,Math.round(item.fontPx*sy*100/12700));
  const bold=item.bold?' b="1"':'';
  const align=item.align==='center'?'ctr':'l';
  const color=/^[A-F\d]{6}$/i.test(item.color)?item.color:'191621';
  const font=item.font==='Arial Narrow'?'Arial Narrow':'Arial';
  const fragment=new DOMParser().parseFromString(
    '<p:sp xmlns:p="'+P+'" xmlns:a="'+A+'"><p:nvSpPr><p:cNvPr id="'+id+'" name="Recovered text"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>'+
    '<p:spPr><a:xfrm><a:off x="'+left+'" y="'+top+'"/><a:ext cx="'+width+'" cy="'+height+'"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/><a:ln><a:noFill/></a:ln></p:spPr>'+
    '<p:txBody><a:bodyPr wrap="none" lIns="0" rIns="0" tIns="0" bIns="0"><a:noAutofit/></a:bodyPr><a:lstStyle/>'+
    '<a:p><a:pPr algn="'+align+'"/><a:r><a:rPr lang="en-US" sz="'+size+'"'+bold+'><a:solidFill><a:srgbClr val="'+color+'"/></a:solidFill><a:latin typeface="'+font+'"/></a:rPr><a:t xml:space="preserve"/></a:r></a:p></p:txBody></p:sp>',
    'application/xml');
  first(fragment,P,'cNvPr').setAttribute('name','Text · '+item.text.slice(0,45));
  first(fragment,A,'t').textContent=item.text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g,'');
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

function setSlideBackground(xml,rid,placement,deck) {
  const cSld=first(xml,P,'cSld');
  const fragment=new DOMParser().parseFromString(
    '<p:bg xmlns:p="'+P+'" xmlns:a="'+A+'" xmlns:r="'+R+'"><p:bgPr><a:blipFill>'+
    '<a:blip r:embed="'+rid+'"/><a:stretch><a:fillRect/></a:stretch>'+
    '</a:blipFill><a:effectLst/></p:bgPr></p:bg>','application/xml');
  const fill=first(fragment,A,'fillRect');
  const {x,y,w,h}=placement;
  for(const [side,margin] of [['l',x/deck.width],['t',y/deck.height],['r',1-(x+w)/deck.width],['b',1-(y+h)/deck.height]]) {
    if(Math.abs(margin)>.00001) fill.setAttribute(side,Math.round(margin*100000));
  }
  const old=[...cSld.children].find(node=>node.localName==='bg');
  const background=xml.importNode(fragment.documentElement,true);
  if(old) old.replaceWith(background);
  else cSld.prepend(background);
}

async function addPng(entries,relationships,blob) {
  const key=crypto.randomUUID();
  const media='ppt/media/recovered-'+key+'.png', rid='rIdRecovery'+key.replaceAll('-','');
  entries[media]=new Uint8Array(await blob.arrayBuffer());
  const rel=relationships.createElementNS(PKG,'Relationship');
  rel.setAttribute('Id',rid);
  rel.setAttribute('Type',R+'/image');
  rel.setAttribute('Target','/'+media);
  relationships.documentElement.append(rel);
  return rid;
}

export async function exportPresentation(deck,pages) {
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
    const page=pages.find(item=>item.page===original.page);
    if(!page || !page.objects.length&&!page.texts?.length) continue;
    const xml=parse(entries[original.path]),tree=first(xml,P,'spTree');
    const slideRels=parse(entries[original.relationshipPath]);
    const sourcePicture=first(tree,P,'pic');
    const picture={...original.picture,blip:first(sourcePicture,A,'blip')};
    const slide={xml,tree,picture};
    const [base,...assets]=await Promise.all([toPng(page.background),...page.objects.map(object=>
      object.png||(object.layer ? toPng(object.layer) : null))]);
    let id=Math.max(0,...children(tree,P,'cNvPr').map(el=>+el.getAttribute('id')))+1;
    const rid=await addPng(entries,slideRels,base);
    setSlideBackground(xml,rid,picture.placement,deck);
    sourcePicture.remove();
    if(deck.generated) {
      const sourceRel=findRel(slideRels,picture.blip.getAttributeNS(R,'embed'));
      replacedMedia.push(targetPath(original.path,sourceRel));
      sourceRel?.remove();
    }
    for(const [i,object] of page.objects.entries()) {
      const imageId=assets[i]&&await addPng(entries,slideRels,assets[i]);
      if(object.kind==='shape') addGraphic(slide,object,id++,page.canvas,imageId);
      else placePicture(slide,sourcePicture,object,page.canvas,id++,imageId);
    }
    for(const item of page.texts||[]) if(item.text.trim()) addText(slide,item,id++,page.canvas);
    entries[original.path]=serialize(xml);
    entries[original.relationshipPath]=serialize(slideRels);
  }
  if(replacedMedia.length) {
    const retained=new Set(deck.slides.flatMap(({path,relationshipPath})=>children(parse(entries[relationshipPath]),PKG,'Relationship')
      .map(rel=>targetPath(path,rel))));
    for(const path of replacedMedia) if(path&&!retained.has(path)) delete entries[path];
  }
  entries['[Content_Types].xml']=serialize(types);
  return new Blob([zipSync(entries,{level:0})],{type:'application/vnd.openxmlformats-officedocument.presentationml.presentation'});
}
