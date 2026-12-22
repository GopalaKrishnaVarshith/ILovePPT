import assert from 'node:assert/strict';
import test from 'node:test';
import cvModule from '@techstark/opencv-js';
import { detectStructuralLayouts } from '../src/structural-layout.js';

const { cv } = await new Promise((resolve, reject) => cvModule.then(cv => resolve({ cv }), reject));

function slide(width = 392, height = 276, fill = [252, 253, 255]) {
  const data = new Uint8ClampedArray(width * height * 4);
  const result = { width, height, data };
  paint(result, { x: 0, y: 0, w: width, h: height }, () => fill);
  return result;
}

function paint(pixels, box, color, radius = 0) {
  const { x, y, w, h } = box;
  for (let py = 0; py < h; py++) for (let px = 0; px < w; px++) {
    const cornerX = Math.max(radius - px - .5, px + .5 - (w - radius), 0);
    const cornerY = Math.max(radius - py - .5, py + .5 - (h - radius), 0);
    if (Math.hypot(cornerX, cornerY) > radius) continue;
    const i = ((y + py) * pixels.width + x + px) * 4;
    pixels.data.set([...color(px, py), 255], i);
  }
}

function gradient(start, end, span) {
  return t => start.map((channel, i) => channel + ((end[i] - channel) * t / (span - 1)));
}

function closeBox(actual, expected) {
  for (const key of ['x', 'y', 'w', 'h']) {
    assert.ok(Math.abs(actual[key] - expected[key]) <= 2, `${key}: ${actual[key]} versus ${expected[key]}`);
  }
}

test('a subdued horizontal gradient behind foreground children remains one rounded native shape', () => {
  const pixels = slide();
  const panel = { x: 49, y: 32, w: 298, h: 206 };
  paint(pixels, panel, gradient([231, 241, 253], [203, 229, 249], panel.w), 17);
  paint(pixels, { x: 104, y: 90, w: 81, h: 37 }, () => [40, 72, 124], 7);
  paint(pixels, { x: 198, y: 143, w: 52, h: 29 }, () => [246, 195, 156]);
  const items = detectStructuralLayouts(cv, pixels);
  const recovered = items.filter(item => item.gradient);
  assert.equal(recovered.length, 1);
  const [object] = recovered;
  assert.equal(object.kind, 'shape');
  assert.equal(object.type, 'roundRect');
  assert.equal(object.gradientAngle, 0);
  assert.equal(object.bg, 'fcfdff');
  assert.equal(object.mask[0], 0);
  assert.equal(object.mask[Math.floor(object.h / 2) * object.w + Math.floor(object.w / 2)], 255);
  assert.ok(Math.abs(object.radius - 17) <= 3);
  closeBox(object, panel);
  assert.deepEqual(object.gradient, ['e7f1fd', 'cbe5f9']);
});

test('extracts a vertical dark-display gradient and movable thin dividers in both directions', () => {
  const pixels = slide(466, 326, [27, 37, 56]);
  const panel = { x: 69, y: 47, w: 251, h: 167 };
  const colors = gradient([42, 55, 72], [67, 77, 111], panel.h);
  paint(pixels, panel, (_, y) => colors(y));
  const horizontal = { x: 75, y: 251, w: 261, h: 2 };
  const vertical = { x: 381, y: 47, w: 3, h: 221 };
  paint(pixels, horizontal, () => [39, 50, 65]);
  paint(pixels, vertical, () => [83, 107, 125]);

  const items = detectStructuralLayouts(cv, pixels, [{ ...panel, kind: 'shape', fill: '394253' }]);
  const object = items.find(item => item.gradient);
  assert.ok(object, 'a validated gradient supersedes the geometrically equivalent flat-color guess');
  assert.equal(object.gradientAngle, 90);
  assert.equal(object.type, 'rect');
  closeBox(object, panel);
  assert.equal(object.bg, '1b2538');
  const dividers = items.filter(item => /divider/i.test(item.name));
  assert.equal(dividers.length, 2);
  assert.deepEqual(dividers.map(({ x, y, w, h }) => ({ x, y, w, h })), [vertical, horizontal]);
  assert.equal(dividers[1].fill, '273241');
  assert.equal(dividers[1].bg, '1b2538');
  assert.equal(detectStructuralLayouts(cv, pixels, [vertical]).filter(item => /divider/i.test(item.name)).length, 1);
});

test('does not fit a panel to a full-bleed gradient or illustrated texture', () => {
  const pixels = slide();
  const bounds = { x: 0, y: 0, w: pixels.width, h: pixels.height };
  paint(pixels, bounds, gradient([183, 198, 224], [232, 236, 252], bounds.w));
  assert.deepEqual(detectStructuralLayouts(cv, pixels), []);

  const other = slide();
  paint(other, { x: 34, y: 42, w: 288, h: 167 }, (x, y) => [
    38 + ((x * 31 + y * 9) % 181), 35 + ((x * 11 + y * 21) % 180), 53 + ((x * 17 + y * 27) % 174)
  ]);
  assert.deepEqual(detectStructuralLayouts(cv, other), []);
});

test('keeps a muted background panel under a child covering most of its fill', () => {
  const pixels=slide(450,390,[249,247,240]);
  const outer={x:35,y:31,w:382,h:323};
  paint(pixels,outer,()=>[231,231,219],23);
  paint(pixels,{x:56,y:51,w:340,h:283},()=>[255,255,255],16);
  const panel=detectStructuralLayouts(cv,pixels).find(shape=>shape.fill==='e7e7db');
  assert.ok(panel);
  closeBox(panel,outer);
});

test('refits a faint rounded card with a continuous two-pixel outline', () => {
  const pixels=slide(640,394,[245,245,240]);
  const outer={x:66,y:56,w:487,h:268};
  const interior={x:68,y:58,w:483,h:264};
  paint(pixels,outer,()=>[221,220,214],17);
  paint(pixels,interior,()=>[254,254,251],15);
  paint(pixels,{x:95,y:86,w:140,h:11},()=>[68,107,112],4);
  const old={...interior,kind:'shape',type:'rect',fill:'fefefb'};
  const [recovered]=detectStructuralLayouts(cv,pixels,[old]).filter(shape=>shape.replaces===old);
  assert.ok(recovered);
  closeBox(recovered,outer);
  assert.equal(recovered.type,'roundRect');
  assert.equal(recovered.fill,'fefefb');
  assert.equal(recovered.bg,'f5f5f0');
  assert.equal(recovered.stroke,'dddcd6');
  assert.equal(recovered.strokeWidth,2);
  assert.ok(Math.abs(recovered.radius-17)<=3);
});

test('recovers a subtle callout and a separate curved side accent inside a card', () => {
  const pixels=slide(632,410,[230,235,237]);
  const card={x:62,y:42,w:522,h:323};
  const callout={x:95,y:183,w:438,h:42};
  paint(pixels,card,()=>[254,254,252],14);
  paint(pixels,callout,()=>[249,249,246],11);
  for(let dy=0;dy<callout.h;dy++){
    const v=Math.max(11-dy-.5,dy+.5-(callout.h-11),0);
    const lx=Math.round(11-Math.sqrt(121-v*v));
    paint(pixels,{x:callout.x+lx,y:callout.y+dy,w:3,h:1},()=>[81,103,125]);
  }
  const shapes=detectStructuralLayouts(cv,pixels);
  const quiet=shapes.find(shape=>shape.fill==='f9f9f6');
  const accent=shapes.find(shape=>shape.name==='Recovered callout accent');
  assert.ok(quiet);
  assert.equal(quiet.bg,'fefefc');
  assert.ok(accent);
  assert.equal(accent.fill,'51677d');
  assert.equal(accent.bg,'fefefc');
  assert.ok(accent.w<=12&&accent.h>=callout.h-3&&accent.vertices.length>=6);
});
