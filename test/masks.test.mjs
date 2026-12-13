// Tests for layer masks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Engine } from '../renderer/engine.js';

const bytes = readFileSync(new URL('../renderer/strata.wasm', import.meta.url));
const px = (e, x, y) => Array.from(e.outputPixels().slice((y * e.width + x) * 4, (y * e.width + x) * 4 + 4));
const near = (a, b, tol, msg = '') => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) <= tol, `${msg} got ${a} want ${b}`));

// White background + red top layer, 300x300 (crosses tiles).
async function setup() {
  const e = await Engine.load(bytes); e.newDocument(300, 300);
  const bg = e.createLayer(), top = e.createLayer();
  e.fill(bg, [255, 255, 255]); e.fill(top, [255, 0, 0]);
  e.setOrder([bg, top]); e.compositeAll();
  return [e, bg, top];
}
const M = (fill = 255, on = true) => ({ has: true, on, fill });

test('reveal-all mask changes nothing; hide-all hides the layer', async () => {
  const [e, , top] = await setup();
  e.setMaskState(top, M(255)); e.compositeAll();
  assert.deepEqual(px(e, 10, 10), [255, 0, 0, 255]);
  e.setMaskState(top, M(0)); e.compositeAll();
  assert.deepEqual(px(e, 10, 10), [255, 255, 255, 255]);
  e.setMaskState(top, M(0, false)); e.compositeAll();
  assert.deepEqual(px(e, 10, 10), [255, 0, 0, 255], 'disabled mask has no effect');
});

test('hide selection hides only that area, undo restores, pixels untouched', async () => {
  const [e, , top] = await setup();
  e.selectRect(250, 250, 50, 50);
  e.beginEdit();
  e.setMaskState(top, M(255));
  e.maskFromSelection(top, true);
  const p = e.endEdit();
  e.compositeAll();
  assert.deepEqual(px(e, 270, 270), [255, 255, 255, 255], 'hidden area shows the background');
  assert.deepEqual(px(e, 100, 100), [255, 0, 0, 255]);
  assert.equal(e.readTile(top, 3)[((270 - 256) * 256 + (270 - 256)) * 4 + 3], 255, 'layer pixels still there (non-destructive)');
  e.applyPatch(p); e.compositeAll();
  assert.deepEqual(px(e, 270, 270), [255, 0, 0, 255], 'undo');
  e.freePatch(p);
});

test('reveal selection with feathered edge gives a soft blend', async () => {
  const [e, , top] = await setup();
  e.selectRect(100, 100, 100, 100, 0, 5);
  e.setMaskState(top, M(0)); e.maskFromSelection(top, false); e.compositeAll();
  assert.deepEqual(px(e, 150, 150), [255, 0, 0, 255]);
  assert.deepEqual(px(e, 20, 20), [255, 255, 255, 255]);
  const edge = px(e, 100, 150)[1];
  assert.ok(edge > 60 && edge < 200, `soft edge (${edge})`);
});

test('painting on the mask hides and reveals; blur dab softens; fill and invert respect selection', async () => {
  const [e, , top] = await setup();
  e.setMaskState(top, M(255));
  e.maskDab(top, 50, 50, 10, 1, 0, 1); e.compositeAll();
  assert.deepEqual(px(e, 50, 50), [255, 255, 255, 255], 'black hides');
  e.maskDab(top, 50, 50, 4, 1, 255, 1); e.compositeAll();
  assert.deepEqual(px(e, 50, 50), [255, 0, 0, 255], 'white reveals');
  for (let i = 0; i < 5; i++) e.maskBlurDab(top, 60, 50, 8, 0.5, 1);
  e.compositeAll();
  const g = px(e, 59, 50)[1];
  assert.ok(g > 0 && g < 255, `blurred mask edge (${g})`);
  e.selectRect(200, 0, 100, 100);
  e.maskFill(top, 0); e.compositeAll();
  assert.deepEqual(px(e, 250, 50), [255, 255, 255, 255], 'fill inside selection');
  assert.deepEqual(px(e, 150, 250), [255, 0, 0, 255], 'outside selection untouched');
  e.maskInvert(top); e.compositeAll();
  assert.deepEqual(px(e, 250, 50), [255, 0, 0, 255], 'invert inside selection');
  assert.deepEqual(px(e, 150, 250), [255, 0, 0, 255]);
});

test('apply mask bakes it into alpha and clears the mask', async () => {
  const [e, , top] = await setup();
  e.setMaskState(top, M(255));
  e.selectRect(0, 0, 150, 300); e.maskFill(top, 0); e.deselect();
  e.beginEdit(); e.maskApply(top); const p = e.endEdit();
  e.setMaskState(top, null); e.compositeAll();
  assert.deepEqual(px(e, 50, 50), [255, 255, 255, 255], 'left half now transparent on the layer');
  assert.deepEqual(px(e, 250, 50), [255, 0, 0, 255]);
  assert.equal(e.readMaskTile(top, 0), null, 'mask cleared');
  e.applyPatch(p); e.setMaskState(top, M(255)); e.compositeAll();
  assert.deepEqual(px(e, 50, 50), [255, 255, 255, 255], 'undo: hidden by the mask again');
  e.setMaskState(top, M(255, false)); e.compositeAll();
  assert.deepEqual(px(e, 50, 50), [255, 0, 0, 255], 'and the pixels are back');
  e.freePatch(p);
});

test('selection from mask, mask thumbnail, view mask', async () => {
  const [e, , top] = await setup();
  e.setMaskState(top, M(0));
  e.selectRect(10, 20, 30, 40); e.maskFromSelection(top, false); e.deselect();
  e.selectionFromMask(top);
  assert.deepEqual(e.selectionBounds(), { x: 10, y: 20, w: 30, h: 40 });
  const th = e.maskThumbnail(top, 30, 30);
  assert.equal(th[0], 0);
  e.viewMask(top); e.compositeAll();
  assert.deepEqual(px(e, 20, 30), [255, 255, 255, 255]);
  assert.deepEqual(px(e, 200, 200), [0, 0, 0, 255]);
  e.viewMask(-1); e.compositeAll();
  assert.deepEqual(px(e, 20, 30), [255, 0, 0, 255]);
});

test('moving a layer moves its mask (preview and commit)', async () => {
  const [e, , top] = await setup();
  e.setMaskState(top, M(255));
  e.selectRect(0, 0, 20, 20); e.maskFill(top, 0); e.deselect(); // hole at top-left
  e.setOffset(top, 100, 100); e.compositeDirty();
  assert.deepEqual(px(e, 110, 110), [255, 255, 255, 255], 'preview: hole moved');
  e.beginEdit(); e.commitOffset(top); const p = e.endEdit(); e.compositeDirty();
  assert.deepEqual(px(e, 110, 110), [255, 255, 255, 255], 'committed');
  assert.deepEqual(px(e, 150, 150), [255, 0, 0, 255]);
  e.applyPatch(p); e.compositeAll();
  assert.deepEqual(px(e, 10, 10), [255, 255, 255, 255], 'undo puts the hole back');
  assert.deepEqual(px(e, 110, 110), [255, 0, 0, 255]);
  e.freePatch(p);
});

test('mask transform follows the same matrix as pixels', async () => {
  const [e, , top] = await setup();
  e.setMaskState(top, M(255));
  e.selectRect(0, 0, 20, 20); e.maskFill(top, 0); e.deselect();
  // translate by +50,+50: inverse maps doc -> source by -50
  e.transformMask(top, [1, 0, -50, 0, 1, -50]); e.compositeAll();
  assert.deepEqual(px(e, 60, 60), [255, 255, 255, 255]);
  assert.deepEqual(px(e, 10, 10), [255, 0, 0, 255], 'uncovered area takes the fill (reveal)');
});

test('duplicate copies the mask; mask tiles round-trip', async () => {
  const [e, , top] = await setup();
  e.setMaskState(top, M(255));
  e.selectRect(0, 0, 20, 20); e.maskFill(top, 0); e.deselect();
  const d = e.duplicateLayer(top);
  const t0 = e.readMaskTile(d, 0);
  assert.ok(t0 && t0[0] === 0 && t0[30 * 256 + 30] === 255);
  const k = e.createLayer();
  e.writeMaskTile(k, 0, t0);
  assert.deepEqual(Array.from(e.readMaskTile(k, 0).slice(0, 5)), [0, 0, 0, 0, 0]);
});
