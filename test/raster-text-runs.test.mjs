import assert from 'node:assert/strict';
import { createCanvas } from '@napi-rs/canvas';
import { getRasterTextRuns } from '../src/raster-text-runs.js';

const fontPx = 38, baselinePx = 82, powerPointLeft = 21;
const canvas = createCanvas(500, 130), ctx = canvas.getContext('2d');
const measure = createCanvas(1, 1).getContext('2d');

function paintLine(parts) {
  const inkBoxes = [];
  let advance = powerPointLeft;
  ctx.fillStyle = '#FFFDF4';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  for (const part of parts) {
    ctx.font = (part.italic ? 'italic ' : '') + (part.bold ? 'bold ' : '') + fontPx + 'px Arial';
    ctx.fillStyle = '#' + part.color;
    ctx.fillText(part.text, advance, baselinePx);
    let prefix = '';
    for (const char of part.text) {
      const x = advance + ctx.measureText(prefix).width;
      prefix += char;
      if (/\s/u.test(char)) continue;
      const metrics = ctx.measureText(char);
      const left = Math.floor(x - metrics.actualBoundingBoxLeft);
      const right = Math.ceil(x + metrics.actualBoundingBoxRight);
      const top = Math.floor(baselinePx - metrics.actualBoundingBoxAscent);
      const bottom = Math.ceil(baselinePx + metrics.actualBoundingBoxDescent);
      inkBoxes.push({x: left, y: top, w: right - left, h: bottom - top});
    }
    advance += ctx.measureText(part.text).width;
  }
  const x = Math.min(...inkBoxes.map(b => b.x)), y = Math.min(...inkBoxes.map(b => b.y));
  const right = Math.max(...inkBoxes.map(b => b.x + b.w)), bottom = Math.max(...inkBoxes.map(b => b.y + b.h));
  const text = parts.map(part => part.text).join('');
  return {text, x, y, w: right - x, h: bottom - y, inkBoxes, confidence: 99, color: parts[0].color};
}

function fit(line, overrides = {}) {
  const base = {text: line.text, font: 'Arial', fontPx, powerPointLeft, baselinePx,
    characterSpacingPx: .36, italic: false, bold: false, ...overrides};
  return getRasterTextRuns(line, base, ctx.getImageData(0, 0, canvas.width, canvas.height), measure);
}

const colors = paintLine([
  {text: 'Supply ', color: '1C453A'},
  {text: 'Delta ± ', color: '974000', italic: true},
  {text: '3 µV', color: '67358C', bold: true}
]);
const styled = fit(colors);
assert.equal(styled.map(run => run.text).join(''), colors.text, 'one text line retains its words, spaces, and Unicode code points');
assert.equal(styled[0].text, 'Supply ');
assert.ok(styled.some(run => /^Delta/.test(run.text) && run.italic && run.color.startsWith('9')));
assert.ok(styled.some(run => /^3 µV$/.test(run.text) && run.color.startsWith('6')));
assert.ok(styled.every(run => Number.isFinite(run.characterSpacingPx) && Math.abs(run.characterSpacingPx) <= fontPx * .16));
assert.equal(fit({...colors, inkBoxes: colors.inkBoxes.slice(1)}), null, 'incomplete OCR boxes must leave original style unchanged');
assert.equal(fit({...colors, confidence: 50}), null, 'unreliable readings must leave original style unchanged');

const emphasis = paintLine([
  {text: 'Quiet ', color: '294548'},
  {text: 'Emphasis', color: '294548', italic: true, bold: true}
]);
const emphasisRuns = fit(emphasis);
assert.equal(emphasisRuns.map(run => run.text).join(''), emphasis.text);
assert.equal(emphasisRuns[0].color, emphasisRuns[1].color);
assert.ok(emphasisRuns[1].italic && emphasisRuns[1].bold);

const uniform = paintLine([{text: 'Normal sample', color: '294548'}]);
assert.equal(fit(uniform), null, 'uniform text retains original OOXML run and metrics');
console.log('Mixed raster text retains one editable line, original spacing, and evidenced foreground styles.');
