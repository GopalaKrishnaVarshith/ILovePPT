const distance = (a, b) => Math.max(Math.abs((a >> 16) - (b >> 16)),
  Math.abs(((a >> 8) & 255) - ((b >> 8) & 255)), Math.abs((a & 255) - (b & 255)));
const channels = color => [color >> 16, (color >> 8) & 255, color & 255];
const hex = color => color.toString(16).padStart(6, '0');
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const area = box => box.w * box.h;

function overlap(a, b) {
  return Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) *
    Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
}

function equivalent(a, b, ratio = .8) {
  const common = overlap(a, b);
  return common / (area(a) + area(b) - common) >= ratio;
}

function raster({ data, width, height }) {
  const colors = new Uint32Array(width * height);
  for (let i = 0, j = 0; i < colors.length; i++, j += 4) {
    colors[i] = (data[j] << 16) | (data[j + 1] << 8) | data[j + 2];
  }
  return { colors, width, height };
}

const at = (image, x, y) => image.colors[y * image.width + x];

function percentile(samples, p) {
  const ordered = [...samples].sort((a, b) => a - b);
  return ordered[Math.floor((ordered.length - 1) * p)];
}

function packed(ch) {
  const [r, g, b] = ch.map(v => clamp(Math.round(v), 0, 255));
  return (r << 16) | (g << 8) | b;
}

function medianColor(samples) {
  const values = samples.map(channels);
  return packed([0, 1, 2].map(c => percentile(values.map(value => value[c]), .5)));
}

function edgePoints(box, side, offset, count = 13) {
  return Array.from({ length: count }, (_, i) => {
    const t = .2 + .6 * i / (count - 1);
    const x = box.x + Math.round((box.w - 1) * t);
    const y = box.y + Math.round((box.h - 1) * t);
    if (side === 0) return [box.x + offset, y];
    if (side === 1) return [box.x + box.w - 1 - offset, y];
    if (side === 2) return [x, box.y + offset];
    return [x, box.y + box.h - 1 - offset];
  });
}

function refineEdges(image, box) {
  const insets = [];
  for (let side = 0; side < 4; side++) {
    let best = 0, strength = 0;
    for (let inset = -3; inset <= 4; inset++) {
      const edge = edgePoints(box, side, inset), outside = edgePoints(box, side, inset - 2);
      if ([...edge, ...outside].some(([x, y]) => x < 0 || y < 0 || x >= image.width || y >= image.height)) continue;
      const differences = edge.map(([x, y], i) => distance(at(image, x, y), at(image, ...outside[i])));
      const score = percentile(differences, .35) - Math.abs(inset) * .01;
      if (score > strength) { best = inset; strength = score; }
    }
    insets.push(best);
  }
  const [left, right, top, bottom] = insets;
  return { x: box.x + left, y: box.y + top, w: box.w - left - right, h: box.h - top - bottom };
}

function grid(box, n, trim, halfOffset = false) {
  return Array.from({ length: n }, (_, i) => {
    const t = trim + (1 - 2 * trim) * (i + (halfOffset ? .5 : 0)) / (halfOffset ? n : n - 1);
    return [box.x + Math.round((box.w - 1) * t), box.y + Math.round((box.h - 1) * t)];
  });
}

function ramp(samples, box, horizontal) {
  const u = ([x, y]) => horizontal ? (x - box.x) / (box.w - 1) : (y - box.y) / (box.h - 1);
  const points = samples.map((slice, i) => [u([slice[i].x, slice[i].y]), channels(medianColor(slice.map(p => p.color)))]);
  // Median slope is insensitive to stripes, labels, and children crossing a subset of the slices.
  const initial = [], slopes = [];
  for (let c = 0; c < 3; c++) {
    const trials = [];
    for (let i = 0; i < points.length - 1; i++) for (let j = i + 2; j < points.length; j++) {
      trials.push((points[j][1][c] - points[i][1][c]) / (points[j][0] - points[i][0]));
    }
    const slope = percentile(trials, .5);
    slopes.push(slope);
    initial.push(percentile(points.map(([t, values]) => values[c] - t * slope), .5));
  }
  const color = (x, y) => packed(initial.map((value, c) => value + slopes[c] * u([x, y])));
  return { color, start: packed(initial), end: packed(initial.map((value, c) => value + slopes[c])),
    gradientAngle: horizontal ? 0 : 90 };
}

function roundedRadius(image, box, bg, color) {
  const { x, y, w, h } = box;
  const limit = Math.floor(Math.min(w, h) / 2);
  const corners = [[x, y, 1, 1], [x + w - 1, y, -1, 1], [x, y + h - 1, 1, -1], [x + w - 1, y + h - 1, -1, -1]];
  const reliable = [];
  for (const [cx, cy, dx, dy] of corners) {
    if (distance(color(cx, cy), bg) < 6) continue;
    const measurements = [];
    for (const t of [0, 1, 2, 3, 4]) {
      for (let inset = 0; inset <= limit; inset++) {
        const px = cx + dx * inset, py = cy + dy * t;
        const value = at(image, px, py);
        const panel = color(px, py);
        if (distance(value, panel) >= distance(value, bg)) continue;
        const yCenter = t + .5;
        measurements.push(inset < 2 ? 0 : inset + yCenter + Math.sqrt(2 * inset * yCenter));
        break;
      }
    }
    if (measurements.length < 3) continue;
    const typical = percentile(measurements, .5);
    if (percentile(measurements.map(r => Math.abs(r - typical)), .75) <= 4) reliable.push(typical);
  }
  // A callout accent or a foreground object may mask either end. Require
  // agreement from two visible corners and reject a confident square corner.
  if (reliable.length < 2 || reliable.some(r => r < 2)) return 0;
  const radius = Math.round(percentile(reliable, .5));
  if (radius < 4 || radius > limit || reliable.filter(r => Math.abs(r - radius) <= 4).length < 2) return 0;
  return radius;
}

// A closed border can be darker than both the exterior and interior. Track its
// center separately from the interior fill edge so it stays with the shape.
function planarEdges(image, box) {
  const offsets = Array.from({ length: 24 }, (_, i) => i - 14);
  const profiles = [0, 1, 2, 3].map(side => offsets.map(offset =>
    medianColor(edgePoints(box, side, offset, 21).map(([x, y]) => at(image, x, y)))));
  const base = medianColor(profiles.flatMap(profile => profile.slice(0, 3)));
  const fill = medianColor(profiles.flatMap(profile => profile.slice(-4)));
  const fillValues = channels(fill), baseValues = channels(base);
  const nearFill = color => distance(color, fill) <= 7 && distance(color, fill) <= distance(color, base) * .70;
  const changes = profiles.map(profile => {
    // A nearby second callout can be present at the far end of this profile.
    if (!profile.slice(0, 13).some((color,i) => i<11 && distance(color, base) <= 4 &&
      distance(profile[i+1], base)<=4 && distance(profile[i+2], base)<=4)) return null;
    const inside = profile.findIndex((color, i) => i >= 5 && i <= 19 && nearFill(color) &&
      profile.slice(i + 1, i + 4).every(nearFill));
    if (inside < 0) return null;
    const accent = profile.slice(Math.max(3, inside - 7), inside).filter(color =>
      distance(color, fill) >= 9 && distance(color, base) >= 9 && channels(color).some((value, c) =>
        value < Math.min(fillValues[c], baseValues[c]) - 7 || value > Math.max(fillValues[c], baseValues[c]) + 7));
    if (accent.length) {
      const centerColor = medianColor(accent);
      const color = accent.reduce((a, b) => distance(a, centerColor) <= distance(b, centerColor) ? a : b);
      const votes = profile.slice(0, inside).flatMap((other, i) => distance(other, color) <= 7 ? [i] : []);
      const center = (votes[0] + votes.at(-1) + 1) * .5;
      return { inset: offsets[0] + Math.round(center), stroke: color, width: votes.length };
    }
    if (distance(base, fill) < 5) return null;
    const surface = profile.findIndex((color, i) => i >= Math.max(3, inside - 5) && i <= inside &&
      distance(color, fill) < distance(color, base));
    return surface < 0 ? null : { inset: offsets[surface] };
  });
  if (changes.some(change => !change)) return null;
  const strokes = changes.filter(change => change.stroke !== undefined);
  const color = strokes.length ? medianColor(strokes.map(edge => edge.stroke)) : undefined;
  const hasStroke = strokes.length >= 3 && strokes.every(change => distance(change.stroke, color) <= 15 && change.width <= 4);
  return { changes, base, fill, ...(hasStroke ? { stroke: color, strokeWidth: Math.round(percentile(strokes.map(edge => edge.width), .5)) } : {}) };
}

function sideAccent(image, panel, profile) {
  if (!profile || profile.stroke || panel.gradient || panel.w < panel.h * 1.5 || distance(profile.fill,profile.base)>29) return null;
  const accented = profile.changes.filter(edge => edge.stroke !== undefined);
  if (accented.length !== 1) return null;
  const [accent] = accented;
  const side = profile.changes.indexOf(accent);
  if (side > 1 || accent.width > 9 || distance(accent.stroke, profile.fill) < 32) return null;
  const center = side ? panel.x + panel.w - 1 : panel.x;
  const spread = Math.min(14,Math.max(7,accent.width*2));
  // Follow only the longest continuous narrow colored band, including its
  // curved tips. This skips nearby typography or an unrelated vertical rule.
  const pieces = [];
  let run = [];
  for (let y = Math.max(0, panel.y-4); y < Math.min(image.height,panel.y+panel.h+4); y++) {
    let first=Infinity,last=-1;
    for (let x=Math.max(0,center-spread); x<Math.min(image.width,center+spread+1); x++) {
      if (distance(at(image,x,y),accent.stroke)>24) continue;
      first=Math.min(first,x);last=x;
    }
    if (last>=first && last-first<=spread) run.push({ y, first, last });
    else if (run.length) { pieces.push(run);run=[]; }
  }
  if (run.length) pieces.push(run);
  const longest = pieces.sort((a,b)=>b.length-a.length)[0];
  if (!longest || longest.length < panel.h*.68) return null;
  const x=Math.min(...longest.map(row=>row.first)),right=Math.max(...longest.map(row=>row.last))+1;
  const y=longest[0].y,bottom=longest.at(-1).y+1;
  const outline=longest.filter((row,i)=>i===0 || i===longest.length-1 || i%3===0);
  return {kind:'shape',type:'rect',name:'Recovered callout accent',fill:hex(accent.stroke),bg:panel.bg,
    x,y,w:right-x,h:bottom-y,vertices:[...outline.map(row=>[row.first,row.y]),[outline.at(-1).first,bottom],
      [outline.at(-1).last+1,bottom],...outline.reverse().map(row=>[row.last+1,row.y])]};
}

function makeMask(w, h, radius = 0) {
  const mask = new Uint8Array(w * h).fill(255);
  if (!radius) return mask;
  const corner = Math.ceil(radius);
  for (let y = 0; y < corner; y++) for (let x = 0; x < corner; x++) {
    const d = Math.hypot(radius - x - .5, radius - y - .5);
    const alpha = Math.round(255 * clamp(radius + .5 - d, 0, 1));
    mask[y * w + x] = mask[y * w + w - x - 1] = mask[(h - y - 1) * w + x] = mask[(h - y - 1) * w + w - x - 1] = alpha;
  }
  return mask;
}

function fitPanelSurface(image, box, profile) {
  if (box.x < 3 || box.y < 3 || box.w < 34 || box.h < 15 ||
    box.x + box.w + 3 > image.width || box.y + box.h + 3 > image.height) return null;

  const sides = [0, 1, 2, 3];
  const outside = sides.flatMap(side => edgePoints(box, side, -3).map(point => at(image, ...point)));
  const bg = profile ? profile.base : medianColor(outside);
  if (!profile && percentile(outside.map(value => distance(value, bg)), .80) > 7) return null;

  const samples = grid(box, 11, .1);
  const vertical = samples.map(([, y]) => samples.map(([x]) => ({ x, y, color: at(image, x, y) })));
  const horizontal = samples.map(([x]) => samples.map(([, y]) => ({ x, y, color: at(image, x, y) })));
  const verification = grid(box, 19, .055, true);
  const test = verification.flatMap(([, y]) => verification.map(([x]) => ({ x, y, color: at(image, x, y) })));
  const rim = sides.flatMap(side => edgePoints(box, side, 5).map(point => at(image, ...point)));
  const solid = profile ? profile.fill : medianColor(rim);
  const error = model => percentile(test.map(({ x, y, color }) => distance(color, model(x, y))), .80);
  const solidError = error(() => solid);
  const [best] = [ramp(horizontal, box, true), ramp(vertical, box, false)].map(model => ({
    ...model, error: error(model.color)
  })).sort((a, b) => a.error - b.error);
  const isGradient = distance(best.start, best.end) >= 12 && best.error <= 5 && solidError >= best.error + 4;
  // A large enclosed card can cover the center of its parent. Trust a uniform
  // painted band only when all sides independently verify the parent's edge.
  const uniformRim = percentile(rim.map(value => distance(value, solid)), .75) <= 5;
  if (!isGradient && (solidError > 6 && !uniformRim || distance(solid, bg) < 5 && !profile?.stroke)) return null;
  const color = isGradient ? best.color : () => solid;

  // All four independently observed sides must support a bounded panel. A subdued
  // gradient can meet the backdrop at one end, but two adjacent sides cannot vanish.
  const supported = sides.map(side => {
    const inner = edgePoints(box, side, isGradient ? 2 : 5);
    return inner.filter(([x, y]) => distance(at(image, x, y), color(x, y)) <= 6 &&
      (distance(color(x, y), bg) >= 5 || profile?.stroke)).length >= inner.length * .68;
  });
  if (supported.filter(Boolean).length < 3) return null;
  const radius = roundedRadius(image, box, bg, color);
  const rims = sides.flatMap(side => edgePoints(box, side, 0).map(([x, y]) => ({ x, y, color: at(image, x, y) })));
  const stroke = medianColor(rims.map(p => p.color));
  const hasStroke = percentile(rims.map(p => distance(p.color, stroke)), .8) <= 5 &&
    rims.filter(p => distance(stroke, color(p.x, p.y)) >= 11).length >= rims.length * .72 && distance(stroke, bg) >= 10;

  return { ...box, kind: 'shape', type: radius ? 'roundRect' : 'rect', ...(radius ? { radius } : {}),
    fill: hex(solid), bg: hex(bg),
    ...(isGradient ? { gradient: [hex(best.start), hex(best.end)], gradientAngle: best.gradientAngle } : {}),
    ...(hasStroke ? { stroke: hex(stroke), strokeWidth: 1 } : {}),
    mask: makeMask(box.w, box.h, radius), name: isGradient ? 'Recovered gradient panel' : 'Recovered panel' };
}

function findPanelBounds(cv, image, threshold = 8) {
  const { width, height, colors } = image;
  const edge = new cv.Mat(height, width, cv.CV_8UC1);
  const sealed = new cv.Mat(), contours = new cv.MatVector(), hierarchy = new cv.Mat();
  const kernel = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(5, 5));
  try {
    const mask = edge.data;
    mask.fill(0);
    for (let y = 1; y < height - 1; y++) for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      if (distance(colors[i - 1], colors[i + 1]) >= threshold || distance(colors[i - width], colors[i + width]) >= threshold) mask[i] = 255;
    }
    cv.morphologyEx(edge, sealed, cv.MORPH_CLOSE, kernel);
    cv.findContours(sealed, contours, hierarchy, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);
    const boxes = [];
    for (let i = 0; i < contours.size(); i++) {
      const contour = contours.get(i);
      try {
        const { x, y, width: w, height: h } = cv.boundingRect(contour);
        if (x < 2 || y < 2 || w < 34 || h < 15 || w * h < Math.max(350, width * height * .0007) ||
          w * h > width * height * .87 || Math.abs(cv.contourArea(contour)) < w * h * .64) continue;
        const box = { x, y, w, h };
        if (!boxes.some(other => equivalent(other, box, .85))) boxes.push(box);
      } finally { contour.delete(); }
    }
    return boxes.sort((a, b) => area(b) - area(a)).slice(0, 50);
  } finally { for (const mat of [edge, sealed, contours, hierarchy, kernel]) mat.delete(); }
}

function findRules(image) {
  const { width, height, colors } = image;
  const rules = [];
  const maxThickness = clamp(Math.round(Math.min(width, height) * .007), 3, 10);
  for (const vertical of [false, true]) {
    const [inner, outer, step, stride] = vertical ? [height, width, width, 1] : [width, height, 1, width];
    const minLength = Math.max(44, Math.ceil(inner * .18));
    for (let v = 3; v < outer - 3; v++) for (let u = 3; u < inner - 3;) {
      const i = v * stride + u * step;
      const color = colors[i];
      if (distance(color, colors[i - stride]) < 8) { u++; continue; }
      const start = u++;
      while (u < inner - 2) {
        const index = v * stride + u * step;
        if (distance(color, colors[index]) > 5 || distance(colors[index], colors[index - stride]) < 8) break;
        u++;
      }
      const length = u - start;
      if (length < minLength || length > inner * .96) continue;
      const probes = Array.from({ length: 15 }, (_, k) => v * stride + (start + Math.round((length - 1) * (k + 1) / 16)) * step);
      let thickness = 1;
      while (thickness <= maxThickness && v + thickness < outer - 2 &&
        probes.filter(index => distance(colors[index + thickness * stride], color) <= 5).length >= 12) thickness++;
      if (thickness > maxThickness || v + thickness >= outer - 2) continue;
      const outside = probes.flatMap(index => [colors[index - 2 * stride], colors[index + (thickness + 1) * stride]]);
      const bg = medianColor(outside);
      if (distance(bg, color) < 8 || percentile(outside.map(value => distance(value, bg)), .85) > 6) continue;
      // Large or thick neighboring shapes can create a long single-color rim too.
      // Require equivalent surroundings immediately beyond both short ends.
      const before = v * stride + (start - 2) * step, after = v * stride + (u + 1) * step;
      if (distance(colors[before], bg) > 9 || distance(colors[after], bg) > 9) continue;
      const bounds = vertical ? { x: v, y: start, w: thickness, h: length } : { x: start, y: v, w: length, h: thickness };
      rules.push({ ...bounds, kind: 'shape', type: 'rect', fill: hex(color), bg: hex(bg),
        mask: makeMask(bounds.w, bounds.h), name: 'Recovered divider' });
    }
  }
  return rules.sort((a, b) => area(b) - area(a)).slice(0, 32);
}

export function detectStructuralLayouts(cv, pixels, existing = [], lines = []) {
  const image = raster(pixels);
  const panels = [];
  const candidates = findPanelBounds(cv, image);
  const insidePanel = candidate => candidate.w > candidate.h * 1.5 && [...panels, ...existing].some(parent =>
    parent.fill && area(parent) > area(candidate) * 2.5 && overlap(candidate, parent) >= area(candidate) * .98);
  function verify(candidate, requireProfile) {
    const profile = candidate.x >= 14 && candidate.y >= 14 && candidate.w >= 28 && candidate.h >= 21 &&
      candidate.x + candidate.w <= image.width - 14 && candidate.y + candidate.h <= image.height - 14 ? planarEdges(image, candidate) : null;
    if (!profile && requireProfile) return;
    const [left, right, top, bottom] = profile?.changes.map(change => change.inset) ?? [];
    const bounds = profile ? { x: candidate.x + left, y: candidate.y + top, w: candidate.w - left - right, h: candidate.h - top - bottom } : refineEdges(image, candidate);
    if (panels.some(panel => equivalent(panel, bounds))) return;
    const panel = fitPanelSurface(image, bounds, profile) || (profile?.stroke && fitPanelSurface(image, refineEdges(image, candidate)));
    if (!panel) return;
    if (profile?.stroke && !panel.gradient) {
      const { stroke, strokeWidth, base, fill } = profile;
      const strokeRadius = roundedRadius(image, bounds, base, () => stroke);
      const radius = strokeRadius ? Math.min(strokeRadius + strokeWidth, Math.min(bounds.w,bounds.h)/2) : panel.radius;
      Object.assign(panel, bounds, { ...(radius ? { type: 'roundRect', radius } : {}), fill: hex(fill), bg: hex(base),
        stroke: hex(stroke), strokeWidth, mask: makeMask(bounds.w, bounds.h, radius) });
    }
    const replaces = existing.find(shape => equivalent(shape, panel));
    const accent = sideAccent(image, panel, profile);
    if (!replaces || panel.gradient || panel.stroke || panel.radius && replaces.type !== 'roundRect')
      panels.push(replaces ? { ...panel, replaces } : panel);
    if (accent && ![...panels, ...existing].some(shape => equivalent(shape, accent, .62))) panels.push(accent);
  }
  for (const candidate of candidates) verify(candidate, false);
  if (panels.length || existing.length) {
    for (const candidate of findPanelBounds(cv, image, 5).filter(insidePanel)) verify(candidate, true);
  }
  const dividers = findRules(image).filter(rule => !existing.some(shape => equivalent(shape, rule, .6)) &&
    !lines.some(line => overlap(line, rule) >= area(rule) * .85));
  return [...panels, ...dividers];
}
