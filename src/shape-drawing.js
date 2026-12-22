function trace(ctx, shape) {
  const {x,y,w,h,points,vertices,commands,paths}=shape;
  ctx.beginPath();
  if(commands) {
    for(const [type,...v] of commands) {
      if(type==='M')ctx.moveTo(...v);
      else if(type==='L')ctx.lineTo(...v);
      else if(type==='C')ctx.bezierCurveTo(...v);
      else if(type==='Q')ctx.quadraticCurveTo(...v);
      else if(type==='Z')ctx.closePath();
    }
  } else if(paths) {
    for(const path of paths) {
      ctx.moveTo(...path[0]);
      for(const v of path.slice(1))ctx.lineTo(...v);
    }
  } else if(points) {
    ctx.moveTo(points.x1,points.y1);
    if(shape.curve)ctx.bezierCurveTo(...shape.curve.flat(),points.x2,points.y2);
    else ctx.lineTo(points.x2,points.y2);
  } else if(vertices) {
    const midpoint=(a,b)=>[(a[0]+b[0])/2,(a[1]+b[1])/2];
    if(shape.smooth) {
      ctx.moveTo(...midpoint(vertices.at(-1),vertices[0]));
      vertices.forEach((v,i)=>ctx.quadraticCurveTo(...v,...midpoint(v,vertices[(i+1)%vertices.length])));
    } else {
      ctx.moveTo(...vertices[0]);
      for(const v of vertices.slice(1))ctx.lineTo(...v);
    }
    ctx.closePath();
  } else if(shape.type==='ellipse') ctx.ellipse(x+w/2,y+h/2,w/2,h/2,0,0,2*Math.PI);
  else if(shape.type==='roundRect')ctx.roundRect(x,y,w,h,Math.min(shape.radius??Math.min(w,h)/6,w/2,h/2));
  else if(['leftArrow','rightArrow'].includes(shape.type)) {
    const direction=shape.type==='leftArrow'?-1:1, start=direction===1?x:x+w;
    for(const [fx,fy] of [[0,.25],[.5,.25],[.5,0],[1,.5],[.5,1],[.5,.75],[0,.75]])
      ctx.lineTo(start+direction*fx*w,y+fy*h);
    ctx.closePath();
  } else ctx.rect(x,y,w,h);
}

export function paintShape(ctx,shape) {
  const {x,y,w,h,fill,gradient,layer,stroke,strokeWidth=1}=shape;
  ctx.save();
  trace(ctx,shape);
  if(layer) {
    ctx.save();
    ctx.clip();
    ctx.drawImage(layer,x,y,w,h);
    ctx.restore();
  } else if(fill||gradient) {
    if(gradient) {
      const angle=(shape.gradientAngle??90)*Math.PI/180;
      const dx=Math.cos(angle),dy=Math.sin(angle),span=(Math.abs(w*dx)+Math.abs(h*dy))/2;
      const cx=x+w/2,cy=y+h/2;
      const paint=ctx.createLinearGradient(cx-dx*span,cy-dy*span,cx+dx*span,cy+dy*span);
      gradient.forEach((color,i)=>paint.addColorStop(i/(gradient.length-1),'#'+color));
      ctx.fillStyle=paint;
    } else ctx.fillStyle='#'+fill;
    if(shape.shadow) {
      ctx.shadowColor='rgba(40,69,105,.17)';
      ctx.shadowBlur=5*shape.shadow*ctx.getTransform().a;
      ctx.shadowOffsetY=2*shape.shadow*ctx.getTransform().a;
    }
    ctx.fill();
    ctx.shadowColor='transparent';
  }
  if(stroke) {
    ctx.lineWidth=strokeWidth;
    ctx.lineCap=shape.strokeCap==='rnd'?'round':shape.strokeCap==='sq'?'square':'butt';
    ctx.lineJoin=shape.strokeJoin||'miter';
    ctx.strokeStyle='#'+stroke;
    const dash={dot:[1,2],sysDot:[1,1],dash:[4,3],lgDash:[8,3],sysDash:[3,1]}[shape.dash];
    if(dash)ctx.setLineDash(dash.map(value=>value*strokeWidth));
    ctx.stroke();
  }
  ctx.restore();
}
