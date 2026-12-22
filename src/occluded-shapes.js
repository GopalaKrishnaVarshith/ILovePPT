const channels = color => [color >> 16, (color >> 8) & 255, color & 255];
const rgb = (r, g, b) => (r << 16) | (g << 8) | b;
const at = (data, i) => rgb(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]);
const distance = (a, b) => Math.max(Math.abs((a >> 16) - (b >> 16)),
  Math.abs(((a >> 8) & 255) - ((b >> 8) & 255)), Math.abs((a & 255) - (b & 255)));
const hex = color => color.toString(16).padStart(6, '0');
const area = box => box.w * box.h;
const insideBox = (box, x, y) => x >= box.x && y >= box.y && x < box.x + box.w && y < box.y + box.h;
const intersect = (a, b) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) *
  Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
const iou = (a, b) => intersect(a, b) / (area(a) + area(b) - intersect(a, b));
const pathArea = points => points.reduce((sum, [x, y], i) => {
  const [a, b] = points[(i + 1) % points.length];
  return sum + x * b - a * y;
}, 0) / 2;

// Estimate an unobstructed horizontal or vertical ramp even when some samples
// on the page edges are covered by decorative artwork.
export function estimateOcclusionBackdrop({ width, height, data }) {
  if (Math.min(width, height) < 240) return null;
  const coord = (k, n, size) => Math.round(k * (size - 1) / (n - 1));
  let best = null;
  for (const horizontal of [true, false]) {
    const size = horizontal ? width : height;
    const across = horizontal ? height : width;
    const sample = (u, v) => at(data, horizontal ? v * width + u : u * width + v);
    const start = [], end = [], grid = [];
    for (let j = 0; j < 21; j++) {
      const v = coord(j, 21, across);
      start.push(sample(0, v));
      end.push(sample(size - 1, v));
      for (let i = 0; i < 25; i++) grid.push([i / 24, sample(coord(i, 25, size), v)]);
    }
    const starts = [...new Set(start)], ends = [...new Set(end)];
    for (const a of starts) for (const b of ends) {
      const contrast = distance(a, b);
      if (contrast < 9 || contrast > 72) continue;
      if (start.filter(c => distance(c, a) <= 4).length < 6 ||
          end.filter(c => distance(c, b) <= 4).length < 6) continue;
      const [r, g, blue] = channels(a), [R, G, B] = channels(b);
      const fit = t => rgb(Math.round(r + (R - r) * t), Math.round(g + (G - g) * t), Math.round(blue + (B - blue) * t));
      let hits = 0, error = 0;
      const stations = new Uint8Array(5);
      for (const [position, source] of grid) {
        const d = distance(source, fit(position));
        if (d > 5) continue;
        stations[Math.min(4, Math.floor(position * 5))]++;
        hits++;
        error += d;
      }
      if (hits < grid.length * .49 || stations.some(count => count < 20)) continue;
      const score = hits - error * .15;
      if (!best || score > best.score) best = { score, fit, horizontal, size };
    }
  }
  return best ? (x, y) => best.fit(Math.max(0, Math.min(1, (best.horizontal ? x : y) / (best.size - 1)))) : null;
}

function polygon(cv, contour, epsilon) {
  const result = new cv.Mat();
  try {
    cv.approxPolyDP(contour, result, epsilon, true);
    const values = result.data32S, points = [];
    for (let i = 0; i < values.length; i += 2) points.push([values[i], values[i + 1]]);
    return points;
  } finally { result.delete(); }
}

function shrinkToEdge(polygon, test) {
  const result = [];
  for (const [i, end] of polygon.entries()) {
    const start = polygon.at(i - 1), a = test(start), b = test(end);
    if ((a < 0) !== (b < 0)) {
      const t = a / (a - b);
      result.push([start[0] + (end[0] - start[0]) * t, start[1] + (end[1] - start[1]) * t]);
    }
    if (b >= 0) result.push(end);
  }
  return result;
}

function containsPoint(shape, x, y) {
  if (!insideBox(shape, x, y)) return false;
  if (shape.mask) return shape.mask[(y - shape.y) * shape.w + x - shape.x] >= 190;
  if (shape.vertices) {
    let inside = false;
    for (let i = 0; i < shape.vertices.length; i++) {
      const [a, b] = shape.vertices[i], [c, d] = shape.vertices.at(i - 1);
      if ((b > y) !== (d > y) && x < (c - a) * (y - b) / (d - b) + a) inside = !inside;
    }
    return inside;
  }
  if (shape.type === 'ellipse') {
    return ((x - shape.x) * 2 / shape.w - 1) ** 2 + ((y - shape.y) * 2 / shape.h - 1) ** 2 <= 1;
  }
  const r = shape.radius || 0;
  const dx = Math.max(shape.x + r - x, x - (shape.x + shape.w - r), 0);
  const dy = Math.max(shape.y + r - y, y - (shape.y + shape.h - r), 0);
  return dx * dx + dy * dy <= r * r;
}

function boxOf(points, width, height) {
  const x = Math.max(0, Math.floor(Math.min(...points.map(([x]) => x))));
  const y = Math.max(0, Math.floor(Math.min(...points.map(([, y]) => y))));
  const w = Math.min(width, Math.ceil(Math.max(...points.map(([x]) => x))) + 1) - x;
  const h = Math.min(height, Math.ceil(Math.max(...points.map(([, y]) => y))) + 1) - y;
  return { x, y, w, h };
}

function straightEdges(component, pixels, gallery, backdrop) {
  const { vertices, color } = component;
  const sign = Math.sign(pathArea(vertices)), edges = [];
  const thresholds = Math.max(17, Math.min(component.w, component.h) * .066);
  for (const [i, [x, y]] of vertices.entries()) {
    const [x2, y2] = vertices[(i + 1) % vertices.length];
    const len = Math.hypot(x2 - x, y2 - y);
    if (len < thresholds) continue;
    const nx = (y - y2) * sign / len, ny = (x2 - x) * sign / len;
    const test = ([u, v]) => (u - x) * nx + (v - y) * ny;
    if (vertices.some(point => test(point) < -3)) continue;
    let evidence = 0, obstruction = 0;
    for (let j = 1; j < 12; j++) {
      const u = x + (x2 - x) * j / 12, v = y + (y2 - y) * j / 12;
      const xIn = Math.round(u + nx * 4), yIn = Math.round(v + ny * 4);
      const xOut = Math.round(u - nx * 4), yOut = Math.round(v - ny * 4);
      const { width, height, data } = pixels;
      if (xOut < 0 || xOut >= width || yOut < 0 || yOut >= height) { evidence++; continue; }
      if (xIn < 0 || xIn >= width || yIn < 0 || yIn >= height) continue;
      const inner = at(data, yIn * width + xIn), outer = at(data, yOut * width + xOut);
      if (distance(color, inner) > 14 || distance(color, outer) < 9) continue;
      if (gallery.some(item => distance(item.color, outer) <= 12 && containsPoint(item, xOut, yOut)) &&
          distance(outer, backdrop(xOut, yOut)) > 13) obstruction++;
      else evidence++;
    }
    if (evidence < 6 || obstruction > 3) continue;
    edges.push({ nx, ny, test, len });
  }
  return edges;
}

function inferRectangle(component, { width, height, data }) {
  const { x, y, w, h, vertices } = component;
  // A lower card can touch an unrelated foreground color along a genuine
  // observed edge. Check all four sides before inferring a rectangular finish.
  for (const [horizontal, edge, inward] of [
    [true, y, 1], [true, y + h - 1, -1], [false, x, 1], [false, x + w - 1, -1]
  ]) {
    let hits = 0;
    for (let i = 0; i < 30; i++) {
      const t = .12 + .76 * (i + .5) / 30;
      const along = horizontal ? Math.round(x + w * t) : Math.round(y + h * t);
      const inside = edge + 4 * inward, outside = edge - 4 * inward;
      if (outside < 0 || outside >= (horizontal ? height : width)) { hits++; continue; }
      const inner = at(data, horizontal ? inside * width + along : along * width + inside);
      const outer = at(data, horizontal ? outside * width + along : along * width + outside);
      if (distance(inner, component.color) <= 12 && distance(outer, component.color) >= 9) hits++;
    }
    if (hits < (horizontal ? 9 : 5)) return null;
  }
  const offsets = [[x, y], [x + w - 1, y], [x + w - 1, y + h - 1], [x, y + h - 1]]
    .map(([x, y]) => Math.min(...vertices.map(([u, v]) => Math.hypot(u - x, v - y)))).sort((a, b) => a - b);
  const radius = Math.min(w, h) * .30;
  if (offsets[2] - offsets[0] > Math.max(3, offsets[1] * .28) || offsets[1] / (Math.SQRT2 - 1) > radius) return null;
  return { x, y, w, h, type: offsets[1] < 1.5 ? 'rect' : 'roundRect',
    radius: offsets[1] / (Math.SQRT2 - 1) };
}

function inferPolygon(component, edges, width, height) {
  if (edges.length < 3) return null;
  // Intersect observed supporting edges. A finish that falls outside an observed
  // foreground object is rejected by the subsequent pixel check.
  let vertices = [[0, 0], [width - 1, 0], [width - 1, height - 1], [0, height - 1]];
  for (const edge of edges) vertices = shrinkToEdge(vertices, edge.test);
  if (vertices.length < 3 || vertices.length > 10) return null;
  const box = boxOf(vertices, width, height);
  if (area(box) > area(component) * 1.78 || Math.abs(pathArea(vertices)) > component.coverage * 1.82) return null;
  return { ...box, type: 'rect', vertices };
}

function pixelEvidence(shape, component, pixels, occluders, backdrop) {
  const skipped = new Map();
  const stride = Math.max(2, Math.floor(Math.sqrt(area(shape) / 2600)));
  const { width, data } = pixels;
  let clean = 0, unknown = 0, covered = 0;
  for (let y = shape.y + 2; y < shape.y + shape.h - 2; y += stride) {
    for (let x = shape.x + 2; x < shape.x + shape.w - 2; x += stride) {
      if (!containsPoint(shape, x, y)) continue;
      const color = at(data, y * width + x);
      if (distance(color, component.color) < 14) { clean++; continue; }
      const owner = occluders.find(o => distance(color, o.color) < 21 && containsPoint(o, x, y));
      if (owner) { skipped.set(owner, (skipped.get(owner) || 0) + 1); covered++; }
      else if (distance(color, backdrop(x, y)) > 18) unknown++;
      else unknown += 2;
    }
  }
  const supported = clean + covered;
  if (clean < 60 || covered < supported * .028 || unknown > supported * .085 || clean < supported * .40) return null;
  const candidates = [...skipped].filter(([, n]) => n >= 6 && n > supported * .009);
  return candidates.length ? candidates.map(([{ x, y, w, h, fill }]) => ({ x, y, w, h, fill })) : null;
}

function solidComponents(cv, pixels, palette) {
  const { width, height, data } = pixels, size = width * height;
  const mask = new cv.Mat(height, width, cv.CV_8UC1), sealed = new cv.Mat();
  const kernel = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(3, 3));
  const colors = new Uint32Array(size), found = [];
  for (let i = 0; i < size; i++) colors[i] = at(data, i);
  try {
    for (const color of palette) {
      const nearest = palette.reduce((nearest, other) => other === color ? nearest : Math.min(nearest, distance(color, other)), 18);
      const tolerance = Math.max(3, Math.min(7, Math.floor(nearest * .49)));
      const bytes = mask.data;
      for (let i = 0; i < size; i++) bytes[i] = distance(colors[i], color) <= tolerance ? 255 : 0;
      cv.morphologyEx(mask, sealed, cv.MORPH_CLOSE, kernel);
      const contours = new cv.MatVector(), hierarchy = new cv.Mat();
      try {
        cv.findContours(sealed, contours, hierarchy, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
        for (let i = 0; i < contours.size(); i++) {
          const contour = contours.get(i);
          try {
            const { x, y, width: w, height: h } = cv.boundingRect(contour);
            const coverage = Math.abs(cv.contourArea(contour));
            if (w < 36 || h < 32 || coverage < size * .005 || w * h > size * .48 || coverage < w * h * .30) continue;
            const vertices = polygon(cv, contour, Math.max(1.5, Math.min(w, h) * .008));
            if (vertices.length < 4 || vertices.length > 36) continue;
            let uniform = 0, inside = 0;
            const shape = { x, y, w, h, vertices };
            const stride = Math.max(3, Math.floor(Math.sqrt(w * h / 420)));
            for (let py = y + 2; py < y + h; py += stride) for (let px = x + 2; px < x + w; px += stride) {
              if (!containsPoint(shape, px, py)) continue;
              inside++;
              if (distance(colors[py * width + px], color) <= tolerance + 3) uniform++;
            }
            if (!inside || uniform / inside < .73) continue;
            const hull = new cv.Mat();
            try {
              cv.convexHull(contour, hull, false, true);
              const convexity = coverage / cv.contourArea(hull);
              found.push({ ...shape, color, fill: hex(color), coverage, convexity });
            } finally { hull.delete(); }
          } finally { contour.delete(); }
        }
      } finally { contours.delete(); hierarchy.delete(); }
    }
  } finally { mask.delete(); sealed.delete(); kernel.delete(); }
  return found.sort((a, b) => b.coverage - a.coverage).slice(0, 45);
}

export function orderOccludedShapes(shapes) {
  const order = [...shapes].sort((a, b) => area(b) - area(a));
  // Changes are rare and local. A bounded pass also prevents a cyclic set of
  // ambiguous constraints from reordering more of the slide.
  for (const shape of order.filter(o => o.occludedBy?.length)) {
    const current = order.indexOf(shape);
    const earlier = order.findIndex((upper, index) => index < current && upper.fill &&
      shape.occludedBy.some(candidate => distance(parseInt(candidate.fill, 16), parseInt(upper.fill, 16)) <= 9 &&
        iou(candidate, upper) >= .67));
    if (earlier < 0) continue;
    order.splice(current, 1);
    order.splice(earlier, 0, shape);
  }
  return order;
}

export function recoverOccludedShapes(cv, pixels, shapes, { palette = [], gradient } = {}) {
  if (!palette.length || Math.min(pixels.width, pixels.height) < 160) return shapes;
  const { width, height } = pixels;
  const background = palette[0], backdrop = gradient || (() => background);
  const components = solidComponents(cv, pixels, palette.filter(color => distance(color, background) >= 12));
  const potential = shapes.filter(o => o.kind === 'shape' && o.fill && !o.gradient && !o.commands)
    .map(o => ({ ...o, color: parseInt(o.fill, 16) }));
  for (const object of components) {
    if (object.convexity < .90 ||
        potential.some(peer => distance(peer.color, object.color) < 11 && iou(peer, object) > .75)) continue;
    potential.push(object);
  }
  const recovered = [...shapes];
  const added = [];
  for (const component of [...components, ...components]) {
    if (added.length >= 12) break;
    if (added.some(shape => shape.fill === component.fill && iou(shape, component) > .62)) continue;
    const current = recovered.find(shape => shape.fill && !shape.gradient && !shape.occludedBy &&
      distance(parseInt(shape.fill, 16), component.color) <= 8 && iou(shape, component) >= .66);
    const occluders = potential.filter(o => distance(o.color, component.color) >= 18 &&
      intersect(component, o) >= Math.min(area(component), area(o)) * .035 &&
      intersect(component, o) < area(component) * .89 &&
      !(o.x <= component.x && o.y <= component.y && o.x + o.w >= component.x + component.w &&
        o.y + o.h >= component.y + component.h));
    if (!occluders.length) continue;
    const edges = straightEdges(component, pixels, occluders, backdrop);
    const candidate = inferRectangle(component, pixels) ||
      (component.convexity < .96 ? inferPolygon(component, edges, width, height) : null);
    if (!candidate) continue;
    const occludedBy = pixelEvidence(candidate, component, pixels, occluders, backdrop);
    if (!occludedBy) continue;
    const bg = hex(backdrop(Math.round(candidate.x + candidate.w / 2), Math.round(candidate.y + candidate.h / 2)));
    const object = { ...candidate, kind: 'shape', fill: component.fill, bg, name: 'Recovered overlapped shape', occludedBy };
    if (current) recovered.splice(recovered.indexOf(current), 1, object);
    else recovered.push(object);
    added.push(object);
    potential.unshift({ ...object, color: component.color });
  }
  // Preserve the actual occluding graphics for any recovered lower layer, even
  // when a partial overlap made the original independent color pass skip them.
  for (const upper of potential) {
    if (!upper.vertices || !added.some(lower => lower.occludedBy.some(box => iou(box, upper) > .88 && box.fill === upper.fill))) continue;
    if (recovered.some(o => o.fill && distance(parseInt(o.fill, 16), upper.color) < 10 && iou(o, upper) > .72)) continue;
    const { x, y, w, h, vertices, fill } = upper;
    recovered.push({ x, y, w, h, vertices, kind: 'shape', type: 'rect', fill,
      bg: hex(backdrop(Math.round(x + w / 2), Math.round(y + h / 2))), name: 'Recovered foreground shape' });
  }
  return recovered;
}
