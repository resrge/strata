// 0.15: perspective / warp transforms, Fill with blending, Content-Aware Fill, Select Pixels.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Engine } from '../renderer/engine.js';
import { squareToQuad, inv3, evalPatch, isConvex } from '../renderer/transform.js';

const bytes = readFileSync(new URL('../renderer/strata.wasm', import.meta.url));
const px = (e, id, x, y) => Array.from(e.readRect(id, x, y, 1, 1));

async function doc(w, h) {
  const e = await Engine.load(bytes);
  e.newDocument(w, h);
  const id = e.createLayer();
  e.setOrder([id]);
  return { e, id };
}

test('squareToQuad maps the unit square corners onto the quad', () => {
  const q = [{ x: 10, y: 20 }, { x: 110, y: 5 }, { x: 130, y: 90 }, { x: 0, y: 100 }];
  const M = squareToQuad(q);
  const at = (u, v) => { const w = M[6] * u + M[7] * v + M[8]; return [(M[0] * u + M[1] * v + M[2]) / w, (M[3] * u + M[4] * v + M[5]) / w]; };
  [[0, 0], [1, 0], [1, 1], [0, 1]].forEach(([u, v], i) => {
    const [x, y] = at(u, v);
    assert.ok(Math.abs(x - q[i].x) < 1e-6 && Math.abs(y - q[i].y) < 1e-6);
  });
  const I = inv3(M), r = [I[0] * 130 + I[1] * 90 + I[2], I[3] * 130 + I[4] * 90 + I[5], I[6] * 130 + I[7] * 90 + I[8]];
  assert.ok(Math.abs(r[0] / r[2] - 1) < 1e-6 && Math.abs(r[1] / r[2] - 1) < 1e-6);
  assert.ok(isConvex(q));
  assert.ok(!isConvex([q[0], q[2], q[1], q[3]])); // bow-tie
});

test('an identity warp patch reproduces the box', () => {
  const pts = [];
  for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) pts.push({ x: 10 + (90 * i) / 3, y: 20 + (60 * j) / 3 });
  const p = evalPatch(pts, 0.25, 0.7);
  assert.ok(Math.abs(p.x - (10 + 90 * 0.25)) < 1e-9 && Math.abs(p.y - (20 + 60 * 0.7)) < 1e-9);
});

test('projective transform: a square mapped onto a trapezoid lands on its corners', async () => {
  const { e, id } = await doc(200, 200);
  e.fill(id, [255, 0, 0]);
  const tmp = e.createLayer();
  const q = [{ x: 60, y: 20 }, { x: 140, y: 20 }, { x: 190, y: 180 }, { x: 10, y: 180 }];
  const M = squareToQuad(q);
  // forward source(200x200 box) -> document, then invert
  const F = [M[0] / 200, M[1] / 200, M[2], M[3] / 200, M[4] / 200, M[5], M[6] / 200, M[7] / 200, M[8]];
  e.transformLayer(id, tmp, inv3(F), { x: 0, y: 0, w: 200, h: 200 }, { x0: 0, y0: 0, x1: 200, y1: 200 }, { supersample: 2 });
  assert.equal(px(e, tmp, 100, 100)[3], 255);         // inside
  assert.equal(px(e, tmp, 15, 30)[3], 0);              // outside, top-left
  assert.equal(px(e, tmp, 100, 25)[3], 255);           // just inside the top edge
  assert.ok(px(e, tmp, 12, 176)[3] > 0);               // bottom-left corner area
});

test('mesh warp: an identity mesh copies, a shifted mesh moves', async () => {
  const { e, id } = await doc(120, 120);
  e.fill(id, [0, 0, 255]);
  const n = 8, box = { x: 20, y: 20, w: 80, h: 80 };
  const mk = (dx) => {
    const mesh = new Float32Array((n + 1) * (n + 1) * 2);
    for (let j = 0, k = 0; j <= n; j++) for (let i = 0; i <= n; i++, k += 2) { mesh[k] = box.x + (box.w * i) / n + dx; mesh[k + 1] = box.y + (box.h * j) / n; }
    return { mesh, n, box };
  };
  const a = e.createLayer();
  e.transformLayer(id, a, mk(0), box, { x0: 0, y0: 0, x1: 120, y1: 120 });
  assert.equal(px(e, a, 21, 21)[3], 255);
  assert.equal(px(e, a, 19, 50)[3], 0);
  assert.equal(px(e, a, 99, 99)[3], 255);
  const b = e.createLayer();
  e.transformLayer(id, b, mk(15), box, { x0: 0, y0: 0, x1: 120, y1: 120 });
  assert.equal(px(e, b, 25, 50)[3], 0);
  assert.equal(px(e, b, 110, 50)[3], 255);
});

test('Select Pixels loads a layer\'s transparency as the selection', async () => {
  const { e, id } = await doc(100, 100);
  e.selectRect(10, 10, 30, 30);
  e.fill(id, [0, 255, 0]);
  e.deselect();
  e.selectionFromAlpha(id, 0);
  assert.ok(e.hasSelection);
  assert.deepEqual(e.selectionBounds(), { x: 10, y: 10, w: 30, h: 30 });
});

test('Fill with a blend mode and Preserve Transparency', async () => {
  const { e, id } = await doc(60, 60);
  e.selectRect(0, 0, 30, 60);
  e.fill(id, [200, 100, 50]); // left half only
  e.deselect();
  const src = e.createLayer();
  e.fill(src, [0, 0, 255]);
  e.paintFrom(id, src, 0.5, 0, true);
  assert.deepEqual(px(e, id, 10, 10), [100, 50, 153, 255]);
  assert.equal(px(e, id, 45, 10)[3], 0); // transparent part stays transparent
  e.paintFrom(id, src, 1, 1, false); // multiply, everywhere
  assert.equal(px(e, id, 45, 10)[3], 255);
});

test('Content-Aware Fill removes a blob from a striped background', async () => {
  const W = 160, H = 120;
  const { e, id } = await doc(W, H);
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4, s = Math.floor(x / 8) % 2 ? 220 : 40;
    data.set([s, s, s, 255], i);
    if ((x - 80) ** 2 + (y - 60) ** 2 < 15 ** 2) data.set([255, 0, 0, 255], i);
  }
  e.writePixels(id, 0, 0, W, H, data);
  e.selectEllipse ? e.selectEllipse(62, 42, 36, 36) : e.selectRect(62, 42, 36, 36);
  const t = performance.now();
  assert.ok(e.contentAwareFill(id));
  const ms = performance.now() - t;
  let red = 0, wrong = 0;
  const out = e.readRect(id, 62, 42, 36, 36);
  for (let k = 0; k < out.length; k += 4) {
    if (out[k] > 200 && out[k + 1] < 80) red++;
    const x = 62 + ((k / 4) % 36), expect = Math.floor(x / 8) % 2 ? 220 : 40;
    if (Math.abs(out[k + 1] - expect) > 90) wrong++;
  }
  assert.equal(red, 0, 'no red left');
  assert.ok(wrong < 36 * 36 * 0.15, `stripes continue (${wrong} off)`);
  assert.ok(ms < 5000, `took ${ms} ms`);
});
