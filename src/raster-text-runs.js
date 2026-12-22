const hex = rgb => rgb.map(value => value.toString(16).padStart(2, '0')).join('').toUpperCase();
const distance = (a, b) => Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));
const median = values => values.sort((a, b) => a - b)[values.length >> 1];
const rgbMedian = samples => [0, 1, 2].map(channel => median(samples.map(sample => sample[channel])));
const length = value => Array.from(value).length;

function pixel({width, data}, x, y) {
  const offset = (y * width + x) * 4;
  return [data[offset], data[offset + 1], data[offset + 2]];
}

function findWords(line, pixels) {
  const {text, inkBoxes, x, y, w, h} = line;
  const tokens = text.match(/\s*\S+\s*/gu) || [];
  if (tokens.join('') !== text || tokens.length < 2 || tokens.length > 15) return null;
  if (!inkBoxes?.length || length(text.replace(/\s/gu, '')) !== inkBoxes.length) return null;
  if (inkBoxes.some(box => ![box.x, box.y, box.w, box.h].every(Number.isInteger) || box.w <= 0 || box.h <= 0)) return null;
  let next = 0;
  return tokens.map(value => {
    const word = value.trim();
    const boxes = inkBoxes.slice(next, next += length(word));
    const left = Math.min(...boxes.map(box => box.x));
    const right = Math.max(...boxes.map(box => box.x + box.w));
    const top = Math.min(...boxes.map(box => box.y));
    const bottom = Math.max(...boxes.map(box => box.y + box.h));
    if (left < 1 || right >= pixels.width || top < y || bottom > y + h || left < x || right > x + w) return null;
    return {text: value, word, boxes, left, right, top, bottom};
  });
}

function observeWord(line, word, pixels) {
  const backgrounds = [];
  for (let x = word.left; x < word.right; x += Math.max(1, Math.floor((word.right - word.left) / 20))) {
    backgrounds.push(pixel(pixels, x, line.y - 2), pixel(pixels, x, line.y + line.h + 1));
  }
  const background = rgbMedian(backgrounds);
  if (backgrounds.filter(c => distance(c, background) <= 16).length < backgrounds.length * .86) return null;
  const glyphs = [];
  for (const box of word.boxes) {
    const candidates = [];
    for (let y = box.y; y < box.y + box.h; y++) for (let x = box.x; x < box.x + box.w; x++) {
      const rgb = pixel(pixels, x, y);
      if (distance(rgb, background) >= 29) candidates.push(rgb);
    }
    if (candidates.length < 5) continue;
    candidates.sort((a, b) => distance(b, background) - distance(a, background));
    const core = candidates.slice(0, Math.max(3, Math.ceil(candidates.length * .36)));
    glyphs.push(rgbMedian(core));
  }
  if (glyphs.length < Math.ceil(word.boxes.length * .68)) return null;
  const foreground = rgbMedian(glyphs);
  if (distance(foreground, background) < (glyphs.length === 1 ? 70 : 45) ||
      glyphs.filter(c => distance(c, foreground) <= 19).length < glyphs.length * .77) return null;
  return {...word, background, foreground};
}

function setFont(ctx, style) {
  ctx.font = (style.italic ? 'italic ' : '') + (style.bold ? 'bold ' : '') + style.fontPx + 'px "' + style.font + '"';
  if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';
}

function scoreStyles(ctx, word, styled, pixels) {
  const w = word.right - word.left + 4, h = word.bottom - word.top + 4, left = word.left - 2, top = word.top - 2;
  const dx = word.foreground.map((value, c) => value - word.background[c]);
  const energy = dx.reduce((sum, v) => sum + v * v, 0);
  const alpha = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const c = pixel(pixels, left + x, top + y);
    const dot = dx.reduce((sum, v, i) => sum + v * (c[i] - word.background[i]), 0);
    alpha[y * w + x] = Math.round(255 * Math.max(0, Math.min(1, dot / energy)));
  }
  const results = [];
  for (const bold of [false, true]) for (const italic of [false, true]) {
    ctx.canvas.width = w;
    ctx.canvas.height = h;
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'left';
    setFont(ctx, {...styled, bold, italic});
    const metrics = ctx.measureText(word.word), n = length(word.word);
    const spacing = (word.right - word.left - metrics.actualBoundingBoxLeft - metrics.actualBoundingBoxRight) / (n - 1);
    if (!Number.isFinite(spacing) || Math.abs(spacing) > styled.fontPx * .18) continue;
    if ('letterSpacing' in ctx) ctx.letterSpacing = spacing + 'px';
    ctx.fillStyle = 'black';
    let best = 1;
    for (const shift of [-1, 0, 1]) {
      ctx.clearRect(0, 0, w, h);
      ctx.fillText(word.word, 2 + metrics.actualBoundingBoxLeft, styled.baselinePx - top + shift);
      const rendered = ctx.getImageData(0, 0, w, h).data;
      let mismatch = 0, union = 0;
      for (let i = 0; i < alpha.length; i++) {
        const value = rendered[4 * i + 3];
        mismatch += Math.abs(alpha[i] - value);
        union += Math.max(alpha[i], value);
      }
      best = Math.min(best, mismatch / Math.max(1, union));
    }
    results.push({bold, italic, error: best});
  }
  return results.sort((a, b) => a.error - b.error);
}

function applyEmphasis(ctx, word, styled, pixels, hasColorChange) {
  if (word.word.replace(/[^\p{L}\p{N}]/gu, '').length < 3 ||
      word.right - word.left < styled.fontPx * .73 || word.bottom - word.top < 10) return {...word, bold: !!styled.bold, italic: !!styled.italic};
  const results = scoreStyles(ctx, word, styled, pixels);
  const [best, second] = results;
  const errorLimit = hasColorChange ? .61 : .43;
  const minimumLead = hasColorChange ? .07 : .10;
  if (!best || !second || best.error > errorLimit || second.error - best.error < minimumLead) {
    return {...word, bold: !!styled.bold, italic: !!styled.italic};
  }
  return {...word, bold: best.bold, italic: best.italic, emphasisCertain: true};
}

function groupWordRuns(words, baseColor) {
  const groups = [];
  for (const word of words) {
    const previous = groups.at(-1);
    const color = distance(word.foreground, baseColor) <= 26 ? baseColor : word.foreground;
    if (previous && previous.bold === word.bold && previous.italic === word.italic && distance(previous.color, color) <= 26) {
      previous.text += word.text;
    } else {
      groups.push({text: word.text, color, bold: word.bold, italic: word.italic, left: word.left, firstWord: word.word});
    }
  }
  return groups;
}

function layoutRuns(ctx, line, groups) {
  setFont(ctx, line);
  const origin = line.powerPointLeft;
  const end = origin + ctx.measureText(line.text).width + (line.characterSpacingPx || 0) * length(line.text);
  const measures = groups.map(group => {
    setFont(ctx, {...line, ...group});
    return {width: ctx.measureText(group.text).width, left: ctx.measureText(group.firstWord).actualBoundingBoxLeft};
  });
  const starts = groups.map((group, i) => i ? group.left + measures[i].left : origin);
  const results = groups.map((group, i) => {
    const spacing = ((starts[i + 1] ?? end) - starts[i] - measures[i].width) / length(group.text);
    return {text: group.text, color: hex(group.color), bold: group.bold, italic: group.italic, characterSpacingPx: spacing};
  });
  if (results.some(run => !Number.isFinite(run.characterSpacingPx) || Math.abs(run.characterSpacingPx) > line.fontPx * .16)) return null;
  return results;
}

export function getRasterTextRuns(line, styledLine, pixels, ctx) {
  const {x, y, w, h, confidence, color} = line;
  if (!ctx?.canvas || typeof ctx.getImageData !== 'function' || !('letterSpacing' in ctx) ||
      confidence < 76 || styledLine.text !== line.text || line.pdfNative || line.align ||
      !Number.isFinite(styledLine.baselinePx) || !Number.isFinite(styledLine.powerPointLeft) || h < 11 ||
      !/^[0-9a-fA-F]{6}$/.test(color || '') || x < 2 || y < 2 || x + w + 2 >= pixels.width || y + h + 2 >= pixels.height ||
      w * h > 42000 || styledLine.fontPx < 11) return null;
  const words = findWords(line, pixels);
  if (!words || words.some(word => !word)) return null;
  const observations = words.map(word => observeWord(line, word, pixels));
  if (observations.some(word => !word)) return null;
  const hasColorChange = observations.some((word, i) => i > 0 && distance(word.foreground, observations[i - 1].foreground) > 39);
  // Close visual fits are common with dense or very small text. Refit emphasis
  // only when the source pixels separate the styles by a substantial margin.
  if (!hasColorChange && words.length > 7) return null;
  const measured = observations.map(word => applyEmphasis(ctx, word, styledLine, pixels, hasColorChange));
  for (const [i, word] of measured.entries()) {
    if (word.emphasisCertain || length(word.word) > 2) continue;
    const peer = [measured[i - 1], measured[i + 1]].find(other => other?.emphasisCertain && distance(other.foreground, word.foreground) <= 19);
    if (peer) Object.assign(word, {bold: peer.bold, italic: peer.italic});
  }
  const emphasisChanges = measured.some((word, i) => i > 0 && word.emphasisCertain && measured[i - 1].emphasisCertain &&
    (word.bold !== measured[i - 1].bold || word.italic !== measured[i - 1].italic));
  if (!hasColorChange && !emphasisChanges) return null;
  const baseColor = [0, 2, 4].map(i => Number.parseInt(color.slice(i, i + 2), 16));
  const groups = groupWordRuns(measured, baseColor);
  if (groups.length < 2 || groups.length > 7) return null;
  return layoutRuns(ctx, styledLine, groups);
}
