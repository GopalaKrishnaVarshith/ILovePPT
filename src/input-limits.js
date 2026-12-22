export const MAX_INPUT_MB = 50;
export const MAX_INPUT_BYTES = MAX_INPUT_MB * 1_000_000;
export const MAX_IMAGES = 30;
export const inputKind = file => /\.pptx$/i.test(file.name) ? 'pptx' : /\.pdf$/i.test(file.name) ? 'pdf' : 'image';

export function validateFiles(files) {
  if (files.some(file => !/\.(pptx|pdf|png|jpe?g|webp)$/i.test(file.name)) ||
      files.length > 1 && files.some(file => inputKind(file) !== 'image')) {
    return {
      title:'Choose one PDF, one PPTX, or a batch of images',
      description:'Use PNG, JPG or WebP for image batches. Select PDFs and flattened PowerPoint files one at a time.'
    };
  }
  if (files.length > MAX_IMAGES || files.reduce((sum,file) => sum + file.size,0) > MAX_INPUT_BYTES) {
    return {
      title:'This selection is too large',
      description:'Choose up to '+MAX_IMAGES+' images, one PDF, or one flattened PPTX, with a total size of '+MAX_INPUT_MB+' MB or less.'
    };
  }
  return '';
}

export const MAX_DECODE_PIXELS = 40_000_000;
const MAX_DECODE_EDGE = 16_384;
const HEADER_WINDOW = 4096;
const MAX_JPEG_MARKERS = 16_384;
const PNG_SIGNATURE = [0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a];
const invalidImage = () => Error('Could not read the image dimensions.');

export async function readImageSize(blob,{signal}={}) {
  signal?.throwIfAborted();
  // Metadata before the frame can be arbitrarily large in a JPEG. Move a small
  // read window to each segment header rather than materializing the input.
  let start=0;
  let bytes=new DataView(await blob.slice(0,HEADER_WINDOW).arrayBuffer());
  signal?.throwIfAborted();
  async function seek(offset,length) {
    if(offset<start||offset+length>start+bytes.byteLength) {
      bytes=new DataView(await blob.slice(offset,offset+HEADER_WINDOW).arrayBuffer());
      start=offset;
      signal?.throwIfAborted();
    }
    if(offset+length>start+bytes.byteLength)throw invalidImage();
    return offset-start;
  }
  if(bytes.byteLength>=24&&PNG_SIGNATURE.every((value,i)=>bytes.getUint8(i)===value)&&
    bytes.getUint32(8)===13&&bytes.getUint32(12)===0x49484452) {
    return {width:bytes.getUint32(16),height:bytes.getUint32(20)};
  }
  if(bytes.byteLength>=20&&bytes.getUint32(0)===0x52494646&&bytes.getUint32(8)===0x57454250) {
    const length=bytes.getUint32(16,true);
    const type=bytes.getUint32(12);
    const word24=offset=>bytes.getUint8(offset)+(bytes.getUint16(offset+1,true)<<8);
    if(type===0x56503858&&length>=10&&bytes.byteLength>=30) { // VP8X
      return {width:word24(24)+1,height:word24(27)+1};
    }
    if(type===0x5650384c&&length>=5&&bytes.byteLength>=25&&bytes.getUint8(20)===0x2f) { // VP8L
      const dims=bytes.getUint32(21,true);
      return {width:(dims&0x3fff)+1,height:((dims>>>14)&0x3fff)+1};
    }
    if(type===0x56503820&&length>=10&&bytes.byteLength>=30&&bytes.getUint8(23)===0x9d&&
      bytes.getUint16(24)===0x012a) { // VP8
      return {width:bytes.getUint16(26,true)&0x3fff,height:bytes.getUint16(28,true)&0x3fff};
    }
  }
  if(bytes.byteLength>=2&&bytes.getUint16(0)===0xffd8) {
    let offset=2;
    for(let markerIndex=0;markerIndex<MAX_JPEG_MARKERS&&offset+3<blob.size;markerIndex++) {
      let at=await seek(offset,2);
      if(bytes.getUint8(at)!==0xff)break;
      const marker=bytes.getUint8(at+1);
      if(marker===0xff) {offset++;continue;}
      if(marker===0x01) {offset+=2;continue;}
      if(marker===0xd9||marker===0xda||marker===0)break;
      at=await seek(offset,4);
      const length=bytes.getUint16(at+2);
      if(length<2||offset+length+2>blob.size)break;
      if(marker>=0xc0&&marker<=0xcf&&![0xc4,0xc8,0xcc].includes(marker)) {
        if(length<8)break;
        at=await seek(offset,9);
        return {width:bytes.getUint16(at+7),height:bytes.getUint16(at+5)};
      }
      offset+=2+length;
    }
  }
  throw invalidImage();
}

export async function assertDecodableImage(blob,options) {
  const size=await readImageSize(blob,options);
  const {width,height}=size;
  if(!width||!height)throw invalidImage();
  if(Math.max(width,height)>MAX_DECODE_EDGE||width*height>MAX_DECODE_PIXELS) {
    throw Object.assign(Error('Resize it to 40 megapixels or less and a maximum side of 16,384 pixels, then try again.'),{
      title:'This image has too many pixels'
    });
  }
  return size;
}
