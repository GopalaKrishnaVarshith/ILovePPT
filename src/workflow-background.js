export function backgroundPixels(pixels, box, x, y, scale) {
  const {width,data}=pixels;
  const geometry=[
    box.x, box.y, box.w, box.h, y(458), y(540), y(758), y(771),
    x(531), x(544), x(1010), x(1022), y(198), y(765), y(904), y(883), x(122), y(829)
  ];
  return paintBackground(data.slice(),width,geometry,scale);
}

function paintBackground(data,width,geometry,scale) {
  const [left,top,w,h,transitionTop,transitionBottom,panelBottom,ribbonTop,
    gutter1Left,gutter1Right,gutter2Left,gutter2Right,upper,middle,lower,ribbonBottom,cx,cy]=geometry;
  const rowStride=width*4;
  const upperOffset=upper*rowStride,middleOffset=middle*rowStride;
  for(let y=top;y<top+h;y++) {
    const row=y*rowStride;
    if(y<panelBottom) {
      const t=(y-upper)/(middle-upper);
      const keepGutters=y<transitionTop||y>=transitionBottom;
      for(let x=left;x<left+w;x++) {
        if(keepGutters&&((x>=gutter1Left&&x<gutter1Right)||(x>=gutter2Left&&x<gutter2Right))) continue;
        const i=x*4;
        for(let c=0;c<3;c++) {
          const upperColor=data[upperOffset+i+c],middleColor=data[middleOffset+i+c];
          data[row+i+c]=upperColor+(middleColor-upperColor)*t;
        }
      }
    } else if(y>=ribbonTop) {
      const dy=(y-cy)/scale;
      const leftEdge=122-Math.sqrt(Math.max(0,53**2-dy**2));
      const fade=Math.max(0,Math.min(1,(lower-y)/(lower-ribbonBottom)));
      const vertical=(y-middle)/(lower-middle);
      const waveDepth=(y-middle)/scale;
      const waveEdge=35+1.05*waveDepth+.002*waveDepth**2;
      const neutral=[245,250,254], wave=[228,243,253];
      for(let x=left;x<left+w;x++) {
        const strength=fade*Math.max(0,Math.min(1,((x-cx)/scale+122-leftEdge+10)/10));
        if(strength===0) continue;
        const i=x*4;
        for(let c=0;c<3;c++) {
          const mid=data[middleOffset+i+c],from=data[row+i+c];
          const to=x/scale<waveEdge?wave[c]:mid+(neutral[c]-mid)*vertical;
          data[row+i+c]=from+strength*(to-from);
        }
      }
    }
  }
  return data;
}
