// Tests for the Blur brush tool.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Engine } from '../renderer/engine.js';

const bytes = readFileSync(new URL('../renderer/strata.wasm', import.meta.url));
const px = (e, x, y) => Array.from(e.outputPixels().slice((y * e.width + x) * 4, (y * e.width + x) * 4 + 4));
async function edgeDoc() {
  const e = await Engine.load(bytes); e.newDocument(100, 100);
  const l = e.createLayer(); e.setOrder([l]);
  e.fill(l, [255, 255, 255]);
  e.selectRect(50, 0, 50, 100); e.fill(l, [0, 0, 0]); e.deselect();
  return [e, l];
}

test('blur dabs soften a hard edge and leave flat areas alone', async () => {
  const [e, l] = await edgeDoc();
  for (let i = 0; i < 6; i++) e.blurDab(l, 50, 50, 10, 0.5, 1);
  e.compositeAll();
  const left = px(e, 49, 50)[0], right = px(e, 50, 50)[0];
  assert.ok(left < 255 && left > 128, `left of edge greyed (${left})`);
  assert.ok(right > 0 && right < 128, `right of edge greyed (${right})`);
  assert.deepEqual(px(e, 20, 50), [255, 255, 255, 255], 'outside the brush untouched');
  assert.deepEqual(px(e, 50, 10), [0, 0, 0, 255], 'above the brush untouched');
});

test('blurring a cut-out edge softens alpha without darkening the color', async () => {
  const e = await Engine.load(bytes); e.newDocument(100, 100);
  const l = e.createLayer(); e.setOrder([l]);
  e.selectRect(0, 0, 50, 100); e.fill(l, [255, 200, 0]); e.deselect(); // yellow, right half transparent
  for (let i = 0; i < 6; i++) e.blurDab(l, 50, 50, 10, 0.5, 1);
  e.compositeAll();
  const out = px(e, 50, 50), inn = px(e, 49, 50);
  assert.ok(out[3] > 0 && out[3] < 128, `alpha spreads outward (${out[3]})`);
  assert.ok(inn[3] > 128 && inn[3] < 255, `alpha softens inward (${inn[3]})`);
  assert.ok(Math.abs(out[0] - 255) <= 2 && Math.abs(out[1] - 200) <= 2, `color stays yellow (${out})`);
});

test('blur tool respects the selection and undoes', async () => {
  const [e, l] = await edgeDoc();
  e.compositeAll();
  const before = e.outputPixels().slice();
  e.selectRect(0, 0, 100, 50); // top half only
  e.beginEdit();
  for (let i = 0; i < 6; i++) e.blurDab(l, 50, 50, 20, 0.5, 1);
  const p = e.endEdit();
  e.compositeAll();
  assert.notEqual(px(e, 49, 40)[0], 255, 'top half blurred');
  assert.deepEqual(px(e, 49, 60), [255, 255, 255, 255], 'bottom half protected');
  e.applyPatch(p); e.compositeAll();
  assert.deepEqual(e.outputPixels().slice(), before);
  e.freePatch(p);
});

test('blur dab speed', async () => {
  const [e, l] = await edgeDoc();
  const big = await Engine.load(bytes); big.newDocument(2000, 2000);
  const k = big.createLayer(); big.fill(k, [120, 60, 30]);
  const t = performance.now();
  for (let i = 0; i < 100; i++) big.blurDab(k, 500 + i * 10, 1000, 50, 0.5, 0.5);
  console.log(`  100 blur dabs at 100px: ${(performance.now() - t).toFixed(0)} ms`);
});
