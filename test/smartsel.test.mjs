// Quick Selection, Select Subject and Refine Edge.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Engine } from '../renderer/engine.js';

const bytes = readFileSync(new URL('../renderer/strata.wasm', import.meta.url));
const W = 400, H = 300;

// A textured blob-shaped "subject" on a busy gradient background.
function scene() {
  const p = new Uint8Array(W * H * 4);
  let s = 9;
  const rnd = () => ((s = (s * 1103515245 + 12345) >>> 0) >>> 24) / 255;
  const inside = (x, y) => ((x - 200) / 90) ** 2 + ((y - 160) / 110) ** 2 < 1 || ((x - 200) / 40) ** 2 + ((y - 60) / 40) ** 2 < 1;
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4, n = (rnd() - 0.5) * 30;
      if (inside(x, y)) p.set([200 + n, 120 + n * 0.5 + ((x + y) % 7), 70 + n * 0.3, 255], i); // warm, textured
      else p.set([40 + x * 0.15 + n, 90 + y * 0.2 + n, 150 + n, 255], i); // cool, noisy gradient
    }
  return { p, inside };
}
async function setup() {
  const e = await Engine.load(bytes);
  e.newDocument(W, H);
  const id = e.createLayer();
  const { p, inside } = scene();
  e.writePixels(id, 0, 0, W, H, p);
  e.setOrder([id]);
  e.compositeAll();
  return { e, id, inside };
}
const selPlane = (e) => { const out = new Uint8Array(W * H); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) out[y * W + x] = e.x.sel_at(x, y); return out; };
function score(e, inside) { // intersection over union with the true shape
  const m = selPlane(e);
  let inter = 0, uni = 0;
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const a = m[y * W + x] > 127, b = inside(x, y);
      inter += a && b; uni += a || b;
    }
  return inter / uni;
}

test('Select Subject finds the subject', async () => {
  const { e, inside } = await setup();
  e.beginEdit();
  const t = performance.now();
  assert.ok(e.selectSubject(-1));
  const ms = performance.now() - t;
  const patch = e.endEdit();
  const iou = score(e, inside);
  assert.ok(iou > 0.93, `IoU ${iou.toFixed(3)}`);
  console.log(`  select subject IoU ${iou.toFixed(3)} in ${ms.toFixed(0)} ms`);
  e.applyPatch(patch); // undoable
  assert.equal(e.hasSelection, false);
});

test('Quick Selection grows to edges without leaking', async () => {
  const { e, id, inside } = await setup();
  e.beginEdit();
  for (let y = 100; y <= 220; y += 12) e.quickSelect(id, 200, y, 14);
  e.quickSelect(id, 200, 60, 14);
  e.endEdit();
  const m = selPlane(e);
  let leak = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (m[y * W + x] > 127 && !inside(x, y)) leak++;
  const iou = score(e, inside);
  assert.ok(leak < 400, `leaked ${leak} px`);
  assert.ok(iou > 0.75, `IoU ${iou.toFixed(3)}`);
  console.log(`  quick selection IoU ${iou.toFixed(3)}, leak ${leak} px`);
  // subtracting with a dab outside removes nothing inside... and inside removes
  e.quickSelect(id, 200, 160, 10, true);
  assert.ok(e.x.sel_at(200, 160) < 128);
});

test('Refine Edge pulls a rough selection onto the real edge', async () => {
  const { e, id, inside } = await setup();
  e.selectEllipse(110 - 12, 50 + 8, 180 + 24, 220 - 16); // rough ellipse, off by ~10 px
  const before = score(e, inside);
  e.refineEdge(-1, 14, 20, 0);
  const after = score(e, inside);
  assert.ok(after > before, `${before} -> ${after}`);
  console.log(`  refine edge IoU ${before.toFixed(3)} -> ${after.toFixed(3)}`);
});
