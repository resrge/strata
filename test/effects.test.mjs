// Tests for layer effects.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Engine } from '../renderer/engine.js';

const bytes = readFileSync(new URL('../renderer/strata.wasm', import.meta.url));
const px = (e, x, y) => Array.from(e.outputPixels().slice((y * e.width + x) * 4, (y * e.width + x) * 4 + 4));

// White background, red 100x100 square at (100,100) on its own layer. 400x400 crosses tiles.
async function setup() {
  const e = await Engine.load(bytes); e.newDocument(400, 400);
  const bg = e.createLayer(), sq = e.createLayer();
  e.fill(bg, [255, 255, 255]);
  e.selectRect(100, 100, 100, 100); e.fill(sq, [255, 0, 0]); e.deselect();
  e.setOrder([bg, sq]); e.compositeAll();
  return [e, sq];
}
const off = { on: false };

test('drop shadow is offset by angle/distance, soft, and sits under the layer', async () => {
  const [e, sq] = await setup();
  e.renderFx(sq, { shadow: { on: true, color: [0, 0, 0], opacity: 100, angle: 90, distance: 20, size: 0, spread: 0 } });
  e.compositeAll();
  assert.deepEqual(px(e, 150, 210), [0, 0, 0, 255], 'hard shadow below (angle 90 = light from above)');
  assert.deepEqual(px(e, 150, 150), [255, 0, 0, 255], 'layer stays on top');
  assert.deepEqual(px(e, 150, 225), [255, 255, 255, 255], 'shadow ends at the distance');
  e.renderFx(sq, { shadow: { on: true, color: [0, 0, 0], opacity: 100, angle: 90, distance: 20, size: 20, spread: 0 } });
  e.compositeAll();
  const g = px(e, 150, 222)[0];
  assert.ok(g > 30 && g < 230, `soft edge (${g})`);
});

test('outside, inside and center strokes have the right width', async () => {
  const [e, sq] = await setup();
  const stroke = (position) => {
    e.renderFx(sq, { stroke: { on: true, color: [0, 0, 255], opacity: 100, size: 6, position } });
    e.compositeAll();
  };
  stroke('outside');
  assert.deepEqual(px(e, 97, 150), [0, 0, 255, 255], 'outside the square');
  assert.deepEqual(px(e, 92, 150), [255, 255, 255, 255], 'not wider than 6');
  assert.deepEqual(px(e, 103, 150), [255, 0, 0, 255], 'fill untouched');
  stroke('inside');
  assert.deepEqual(px(e, 97, 150), [255, 255, 255, 255]);
  assert.deepEqual(px(e, 103, 150), [0, 0, 255, 255], 'inside the square');
  assert.deepEqual(px(e, 110, 150), [255, 0, 0, 255]);
  stroke('center');
  assert.deepEqual(px(e, 98, 150), [0, 0, 255, 255]);
  assert.deepEqual(px(e, 101, 150), [0, 0, 255, 255]);
  assert.deepEqual(px(e, 105, 150), [255, 0, 0, 255]);
  // corners of an outside stroke are rounded
  stroke('outside');
  assert.deepEqual(px(e, 95, 95), [255, 255, 255, 255], 'rounded corner');
});

test('outer glow surrounds the shape; color overlay recolors it', async () => {
  const [e, sq] = await setup();
  e.renderFx(sq, { glow: { on: true, color: [255, 255, 0], opacity: 100, size: 20, spread: 0 }, overlay: { on: true, color: [0, 128, 0], opacity: 100 } });
  e.compositeAll();
  const g = px(e, 92, 150);
  assert.ok(g[2] < 200 && g[0] > 250 && g[1] > 250, `yellow halo (${g})`);
  assert.deepEqual(px(e, 150, 150), [0, 128, 0, 255], 'overlay');
  assert.deepEqual(px(e, 20, 20), [255, 255, 255, 255]);
});

test('effects follow the layer mask and opacity; clear removes them', async () => {
  const [e, sq] = await setup();
  e.setMaskState(sq, { has: true, on: true, fill: 255 });
  e.selectRect(150, 0, 250, 400); e.maskFill(sq, 0); e.deselect(); // hide the right half
  e.renderFx(sq, { stroke: { on: true, color: [0, 0, 255], opacity: 100, size: 4, position: 'outside' } });
  e.compositeAll();
  assert.deepEqual(px(e, 152, 150), [0, 0, 255, 255], 'stroke along the masked edge');
  assert.deepEqual(px(e, 202, 150), [255, 255, 255, 255], 'no stroke around the hidden part');
  e.setOpacity(sq, 0.5); e.compositeAll();
  assert.ok(px(e, 152, 150)[0] > 100, 'layer opacity fades effects too');
  e.clearFx(sq); e.compositeAll();
  assert.deepEqual(px(e, 152, 150), [255, 255, 255, 255]);
});

test('effects move with the layer during a move preview', async () => {
  const [e, sq] = await setup();
  e.renderFx(sq, { shadow: { on: true, color: [0, 0, 0], opacity: 100, angle: 90, distance: 20, size: 0, spread: 0 } });
  e.setOffset(sq, 50, 0); e.compositeDirty();
  assert.deepEqual(px(e, 240, 210), [0, 0, 0, 255]);
  assert.deepEqual(px(e, 120, 210), [255, 255, 255, 255]);
});

test('layer version changes on edits, undo and mask changes', async () => {
  const [e, sq] = await setup();
  const v0 = e.layerVersion(sq);
  e.dab(sq, 10, 10, 3, 1, [0, 0, 0], 1);
  const v1 = e.layerVersion(sq); assert.ok(v1 !== v0);
  e.beginEdit(); e.dab(sq, 20, 20, 3, 1, [0, 0, 0], 1); const p = e.endEdit();
  const v2 = e.layerVersion(sq);
  e.applyPatch(p); assert.ok(e.layerVersion(sq) !== v2, 'undo bumps');
  const v3 = e.layerVersion(sq);
  e.setMaskState(sq, { has: true, on: true, fill: 0 }); assert.ok(e.layerVersion(sq) !== v3, 'mask state bumps');
  e.freePatch(p);
});

test('effects render speed on a large layer', async () => {
  const e = await Engine.load(bytes); e.newDocument(3000, 2000);
  const l = e.createLayer(); e.setOrder([l]);
  e.selectEllipse(500, 400, 2000, 1200); e.fill(l, [200, 100, 50]); e.deselect();
  const t = performance.now();
  e.renderFx(l, { shadow: { on: true, color: [0, 0, 0], opacity: 75, angle: 120, distance: 15, size: 20, spread: 0 }, stroke: { on: true, color: [255, 255, 255], opacity: 100, size: 8, position: 'outside' } });
  console.log(`  shadow + stroke on a 2000x1200 shape: ${(performance.now() - t).toFixed(0)} ms`);
});
