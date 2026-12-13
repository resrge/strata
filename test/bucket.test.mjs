// Paint Bucket inside a soft (anti-aliased) brush outline must not leave a light seam.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Engine } from '../renderer/engine.js';

const bytes = readFileSync(new URL('../renderer/strata.wasm', import.meta.url));
const W = 200, H = 200, CX = 100, CY = 100, R = 60;

async function drawRing({ background }) {
  const e = await Engine.load(bytes);
  e.newDocument(W, H);
  const id = e.createLayer();
  e.setOrder([id]);
  if (background) e.fill(id, [255, 255, 255]);
  for (let a = 0; a < 720; a++) { // a soft round brush around a circle, like drawing with the mouse
    const t = (a / 720) * Math.PI * 2;
    e.dab(id, CX + Math.cos(t) * R, CY + Math.sin(t) * R, 6, 0.8, [0, 0, 0], 1);
  }
  return { e, id };
}
const px = (e, x, y) => Array.from(e.outputPixels().slice((y * W + x) * 4, (y * W + x) * 4 + 4));

// The brightest pixel between the fill and the middle of the line (the seam would be there).
function seam(e, fillWhite = false) {
  e.compositeAll();
  let worst = 0;
  for (let k = 0; k < 360; k += 2) {
    const t = (k / 360) * Math.PI * 2;
    for (let r = R - 10; r <= R; r += 0.5) {
      const x = Math.round(CX + Math.cos(t) * r), y = Math.round(CY + Math.sin(t) * r);
      const p = px(e, x, y);
      const light = fillWhite ? 0 : Math.min(p[0], p[1], p[2]) * (p[3] / 255) + 255 * (1 - p[3] / 255);
      worst = Math.max(worst, light);
    }
  }
  return worst;
}

test('black fill in a black soft outline on white leaves no seam', async () => {
  const off = await drawRing({ background: true });
  off.e.bucket(off.id, CX, CY, [0, 0, 0], { antiAlias: false });
  const before = seam(off.e);
  const on = await drawRing({ background: true });
  on.e.bucket(on.id, CX, CY, [0, 0, 0]);
  const after = seam(on.e);
  console.log(`  brightest seam pixel: ${before.toFixed(0)} without anti-alias, ${after.toFixed(0)} with`);
  assert.ok(before > 120, 'the test should see the old seam');
  assert.ok(after < 12, `seam still visible: ${after}`);
  assert.deepEqual(px(on.e, CX + R + 20, CY), [255, 255, 255, 255]); // outside untouched
});

test('a colored fill meets the line as a clean red-to-black blend', async () => {
  const { e, id } = await drawRing({ background: true });
  e.bucket(id, CX, CY, [220, 30, 30]);
  e.compositeAll();
  for (let r = R - 10; r <= R; r += 0.5) {
    const p = px(e, Math.round(CX + r), CY);
    // red/black mixes have green and blue well below red; white would push them up
    assert.ok(p[1] <= 40 && p[2] <= 40, `whitish pixel ${p} at r=${r}`);
  }
  assert.deepEqual(px(e, CX, CY), [220, 30, 30, 255]);
});

test('also on a transparent layer, and undo restores it', async () => {
  const { e, id } = await drawRing({ background: false });
  e.compositeAll();
  const orig = Buffer.from(e.outputPixels());
  e.beginEdit();
  e.bucket(id, CX, CY, [0, 0, 0]);
  const patch = e.endEdit();
  assert.ok(seam(e) < 12, `seam ${seam(e)}`);
  for (let r = R - 10; r <= R; r += 0.5) assert.equal(px(e, Math.round(CX + r), CY)[3], 255); // solid up to the line
  e.applyPatch(patch);
  e.compositeAll();
  assert.ok(Buffer.from(e.outputPixels()).equals(orig));
});
