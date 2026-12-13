// Tests for 0.3: copy/cut, transforms, magic eraser, matting.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Engine } from '../renderer/engine.js';

const bytes = readFileSync(new URL('../renderer/strata.wasm', import.meta.url));
const load = async (w = 100, h = 100) => { const e = await Engine.load(bytes); e.newDocument(w, h); return e; };
const px = (e, x, y) => Array.from(e.outputPixels().slice((y * e.width + x) * 4, (y * e.width + x) * 4 + 4));
const near = (a, b, tol, msg = '') => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) <= tol, `${msg} got ${a} want ${b}`));

// Same matrix math the UI uses.
function matrix({ bx, by, bw, bh, cx, cy, sx, sy, angle }) {
  const bcx = bx + bw / 2, bcy = by + bh / 2, c = Math.cos(angle), s = Math.sin(angle);
  const a = c * sx, b = s * sx, cc = -s * sy, d = c * sy;
  const e = cx - (a * bcx + cc * bcy), f = cy - (b * bcx + d * bcy);
  const det = a * d - b * cc;
  const ia = d / det, ib = -b / det, ic = -cc / det, id = a / det;
  return [ia, ic, -(ia * e + ic * f), ib, id, -(ib * e + id * f)];
}

test('bounds of layer content and of the selection', async () => {
  const e = await load(600, 400);
  const l = e.createLayer();
  assert.equal(e.layerBounds(l), null);
  e.selectRect(250, 100, 300, 50);
  assert.deepEqual(e.selectionBounds(), { x: 250, y: 100, w: 300, h: 50 });
  e.fill(l, [1, 2, 3]);
  assert.deepEqual(e.layerBounds(l), { x: 250, y: 100, w: 300, h: 50 });
});

test('readRect masked and layer via copy / cut', async () => {
  const e = await load();
  const l = e.createLayer(); e.setOrder([l]); e.fill(l, [200, 10, 10]);
  e.selectEllipse(20, 20, 40, 40);
  const d = e.readRect(l, 20, 20, 40, 40, true);
  assert.equal(d[3], 0, 'corner outside the ellipse is transparent');
  assert.equal(d[(20 * 40 + 20) * 4 + 3], 255, 'center is opaque');
  const k = e.createLayer();
  e.beginEdit(); e.extractSelection(l, k, true); const p = e.endEdit();
  e.setOrder([k]); e.compositeAll();
  assert.equal(px(e, 40, 40)[3], 255, 'copied into new layer');
  e.setOrder([l]); e.compositeAll();
  assert.equal(px(e, 40, 40)[3], 0, 'cut from the source');
  e.applyPatch(p); e.compositeAll();
  assert.equal(px(e, 40, 40)[3], 255, 'undo restores the source');
});

test('transform: translate, scale 2x and 90° rotation land where expected', async () => {
  const e = await load(200, 200);
  const l = e.createLayer(); e.setOrder([l]);
  e.selectRect(10, 10, 20, 10); e.fill(l, [255, 0, 0]); e.deselect(); // 20x10 red bar at (10,10)
  const box = { bx: 10, by: 10, bw: 20, bh: 10 };
  const run = (opts) => {
    const t = e.createLayer();
    e.transformLayer(l, t, matrix({ ...box, ...opts }), { x: 10, y: 10, w: 20, h: 10 }, { x0: 0, y0: 0, x1: 200, y1: 200 });
    const b = e.layerBounds(t);
    e.destroyLayer(t);
    return b;
  };
  assert.deepEqual(run({ cx: 120, cy: 115, sx: 1, sy: 1, angle: 0 }), { x: 110, y: 110, w: 20, h: 10 });
  assert.deepEqual(run({ cx: 100, cy: 100, sx: 2, sy: 2, angle: 0 }), { x: 80, y: 90, w: 40, h: 20 });
  assert.deepEqual(run({ cx: 100, cy: 100, sx: 1, sy: 1, angle: Math.PI / 2 }), { x: 95, y: 90, w: 10, h: 20 });
});

test('transform of a whole layer via takeTiles is undoable', async () => {
  const e = await load(300, 300);
  const l = e.createLayer(); e.setOrder([l]);
  e.selectRect(0, 0, 100, 100); e.fill(l, [0, 0, 255]); e.deselect();
  e.compositeAll(); const before = e.outputPixels().slice();
  e.beginEdit();
  const t = e.createLayer();
  e.transformLayer(l, t, matrix({ bx: 0, by: 0, bw: 100, bh: 100, cx: 150, cy: 150, sx: 0.5, sy: 0.5, angle: 0.3 }), { x: 0, y: 0, w: 100, h: 100 }, { x0: 0, y0: 0, x1: 300, y1: 300 }, { supersample: 2 });
  e.takeTiles(l, t); e.destroyLayer(t);
  const p = e.endEdit();
  e.compositeAll();
  assert.deepEqual(px(e, 150, 150), [0, 0, 255, 255]);
  assert.equal(px(e, 10, 10)[3], 0);
  e.applyPatch(p); e.compositeAll();
  assert.deepEqual(e.outputPixels().slice(), before);
  e.freePatch(p);
});

test('selection transforms with the pixels', async () => {
  const e = await load(200, 200);
  e.selectRect(10, 10, 20, 20);
  e.transformSelection(matrix({ bx: 10, by: 10, bw: 20, bh: 20, cx: 100, cy: 100, sx: 2, sy: 2, angle: 0 }), { x: 10, y: 10, w: 20, h: 20 });
  assert.deepEqual(e.selectionBounds(), { x: 80, y: 80, w: 40, h: 40 });
});

test('magic eraser removes a flat background, keeps the subject, anti-aliases', async () => {
  const e = await load(100, 100);
  const l = e.createLayer(); e.setOrder([l]);
  e.fill(l, [0, 0, 0]);
  e.selectEllipse(30, 30, 40, 40); e.fill(l, [230, 180, 150]); e.deselect();
  e.magicErase(l, 2, 2, { tolerance: 20 });
  e.compositeAll();
  assert.equal(px(e, 2, 2)[3], 0, 'background gone');
  assert.equal(px(e, 98, 98)[3], 0, 'all of it (contiguous around the subject)');
  assert.deepEqual(px(e, 50, 50), [230, 180, 150, 255], 'subject intact');
  let soft = 0; const o = e.outputPixels();
  for (let i = 3; i < o.length; i += 4) if (o[i] > 0 && o[i] < 255) soft++;
  assert.ok(soft > 50, 'edge is anti-aliased');
});

test('remove black matte restores edge colour; defringe replaces dark rims', async () => {
  const e = await load(60, 60);
  const l = e.createLayer(); e.setOrder([l]);
  // half-transparent orange that was premultiplied over black: (255,128,0) at 50% -> (128,64,0)
  const img = new Uint8ClampedArray(60 * 60 * 4);
  for (let i = 0; i < 60 * 60; i++) img.set([128, 64, 0, 128], i * 4);
  e.writePixels(l, 0, 0, 60, 60, img);
  e.removeBlackMatte(l); e.compositeAll();
  near(px(e, 5, 5), [255, 128, 0, 128], 2, 'black matte');

  const f = await load(60, 60);
  const k = f.createLayer(); f.setOrder([k]);
  f.selectRect(10, 10, 40, 40); f.fill(k, [20, 20, 20]); // dark rim
  f.selectRect(12, 12, 36, 36); f.fill(k, [240, 200, 160]); f.deselect(); // light subject
  f.defringe(k, 3); f.compositeAll();
  const rim = px(f, 10, 30);
  assert.ok(rim[0] > 200, `rim recoloured from the inside (${rim})`);
  assert.equal(rim[3], 255, 'alpha unchanged');
  assert.deepEqual(px(f, 30, 30), [240, 200, 160, 255], 'interior untouched');
});
