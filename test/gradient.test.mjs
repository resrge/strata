// Tests for gradients and clear-all.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Engine } from '../renderer/engine.js';

const bytes = readFileSync(new URL('../renderer/strata.wasm', import.meta.url));
const px = (e, x, y) => Array.from(e.outputPixels().slice((y * e.width + x) * 4, (y * e.width + x) * 4 + 4));
async function doc() { const e = await Engine.load(bytes); e.newDocument(300, 100); const l = e.createLayer(); e.setOrder([l]); return [e, l]; }

test('linear black-to-white ramps across the drag and clamps outside it', async () => {
  const [e, l] = await doc();
  e.gradient(l, { x0: 50, y0: 50, x1: 250, y1: 50, c0: [0, 0, 0, 255], c1: [255, 255, 255, 255], dither: false });
  e.compositeAll();
  assert.deepEqual(px(e, 10, 50), [0, 0, 0, 255]);
  assert.deepEqual(px(e, 290, 50), [255, 255, 255, 255]);
  const mid = px(e, 150, 50)[0];
  assert.ok(Math.abs(mid - 128) <= 2, `middle gray (${mid})`);
  assert.ok(px(e, 100, 50)[0] < px(e, 200, 50)[0], 'increasing');
});

test('radial, angle, reflected and diamond have the expected shape', async () => {
  const [e, l] = await doc();
  const g = (type) => { e.clearAll(l); e.gradient(l, { x0: 150, y0: 50, x1: 200, y1: 50, type, c0: [0, 0, 0, 255], c1: [255, 255, 255, 255], dither: false }); e.compositeAll(); };
  g(1); assert.ok(px(e, 150, 50)[0] < 10 && px(e, 150, 0)[0] > 240 && px(e, 10, 50)[0] === 255, 'radial');
  g(3); assert.ok(px(e, 150, 50)[0] < 10 && Math.abs(px(e, 124, 50)[0] - px(e, 175, 50)[0]) <= 1, 'reflected is symmetric');
  g(4); assert.ok(Math.abs(px(e, 175, 50)[0] - px(e, 150, 75)[0]) <= 3, 'diamond equal along both axes');
  g(2); assert.ok(px(e, 199, 51)[0] < 30 && px(e, 199, 49)[0] > 200, 'angle wraps around at the drag direction');
});

test('fade to transparent keeps the color (no dark fringe) and composites over content', async () => {
  const [e, l] = await doc();
  e.fill(l, [0, 0, 255]);
  e.gradient(l, { x0: 0, y0: 50, x1: 300, y1: 50, c0: [255, 0, 0, 255], c1: [255, 0, 0, 0], dither: false });
  e.compositeAll();
  px(e, 1, 50).forEach((v, i) => assert.ok(Math.abs(v - [255, 0, 0, 255][i]) <= 2, `start is solid red (${px(e, 1, 50)})`));
  const m = px(e, 150, 50);
  assert.ok(Math.abs(m[0] - 128) <= 3 && Math.abs(m[2] - 127) <= 3 && m[1] === 0, `red over blue blend (${m})`);
});

test('gradient respects the selection, opacity and works on masks', async () => {
  const [e, l] = await doc();
  e.fill(l, [255, 255, 255]);
  e.selectRect(0, 0, 150, 100);
  e.gradient(l, { x0: 0, y0: 0, x1: 300, y1: 0, c0: [0, 0, 0, 255], c1: [0, 0, 0, 255], opacity: 0.5, dither: false });
  e.deselect(); e.compositeAll();
  assert.deepEqual(px(e, 50, 50), [128, 128, 128, 255]);
  assert.deepEqual(px(e, 250, 50), [255, 255, 255, 255]);
  e.setMaskState(l, { has: true, on: true, fill: 255 });
  e.beginEdit();
  e.gradient(l, { x0: 0, y0: 0, x1: 300, y1: 0, c0: [255, 255, 255, 255], c1: [0, 0, 0, 255], mask: true, dither: false });
  const p = e.endEdit();
  e.compositeAll();
  assert.equal(px(e, 299, 50)[3], 0, 'mask fades the layer out on the right');
  assert.equal(px(e, 0, 50)[3], 255);
  e.applyPatch(p); e.compositeAll();
  assert.equal(px(e, 299, 50)[3], 255, 'undo');
  e.freePatch(p);
});

test('dither breaks up banding but stays close to the ideal value', async () => {
  const [e, l] = await doc();
  e.gradient(l, { x0: 0, y0: 0, x1: 300, y1: 0, c0: [100, 100, 100, 255], c1: [110, 110, 110, 255], dither: true });
  e.compositeAll();
  // at x=164 the ideal value is ~105.5, where dithering must mix 105 and 106
  const col = []; for (let y = 0; y < 100; y++) col.push(px(e, 164, y)[0]);
  assert.ok(new Set(col).size > 1, 'neighbouring pixels differ');
  assert.ok(col.every((v) => v === 105 || v === 106), `within one level (${[...new Set(col)]})`);
});

test('clearAll ignores the selection and is undoable', async () => {
  const [e, l] = await doc();
  e.fill(l, [9, 9, 9]);
  e.selectRect(0, 0, 10, 10);
  e.beginEdit(); e.clearAll(l); const p = e.endEdit();
  e.compositeAll();
  assert.equal(px(e, 200, 50)[3], 0);
  e.applyPatch(p); e.compositeAll();
  assert.equal(px(e, 200, 50)[3], 255);
});
