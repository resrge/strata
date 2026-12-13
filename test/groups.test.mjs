// Tests for layer groups and adjustment layers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Engine, KIND, groupBegin, groupEnd, PASS_THROUGH } from '../renderer/engine.js';

const bytes = readFileSync(new URL('../renderer/strata.wasm', import.meta.url));
const px = (e, x, y) => Array.from(e.outputPixels().slice((y * e.width + x) * 4, (y * e.width + x) * 4 + 4));
const near = (a, b, tol, msg = '') => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) <= tol, `${msg} got ${a} want ${b}`));

// white bg; group G containing red (left half) and blue (right half) layers
async function setup() {
  const e = await Engine.load(bytes); e.newDocument(300, 100);
  const bg = e.createLayer(), r = e.createLayer(), b = e.createLayer(), g = e.createLayer();
  e.fill(bg, [255, 255, 255]);
  e.selectRect(0, 0, 150, 100); e.fill(r, [255, 0, 0]); e.deselect();
  e.selectRect(100, 0, 200, 100); e.fill(b, [0, 0, 255]); e.deselect(); // overlaps red at x 100..149
  e.setKind(g, KIND.group);
  e.setOrder([bg, groupBegin(g), r, b, groupEnd(g)]);
  e.compositeAll();
  return { e, bg, r, b, g };
}

test('a group with default settings looks the same as its layers', async () => {
  const { e } = await setup();
  assert.deepEqual(px(e, 50, 50), [255, 0, 0, 255]);
  assert.deepEqual(px(e, 120, 50), [0, 0, 255, 255]);
  assert.deepEqual(px(e, 200, 50), [0, 0, 255, 255]);
});

test('isolated group opacity fades the group as one image (no see-through overlap)', async () => {
  const { e, g } = await setup();
  e.setOpacity(g, 0.5); e.compositeAll();
  near(px(e, 120, 50), [128, 128, 255, 255], 1, 'overlap shows only the top layer, faded');
  near(px(e, 50, 50), [255, 128, 128, 255], 1);
});

test('pass-through group multiplies opacity into each layer instead', async () => {
  const { e, g } = await setup();
  e.setBlend(g, PASS_THROUGH); e.setOpacity(g, 0.5); e.compositeAll();
  // red at 50% over white, then blue at 50% over that
  near(px(e, 120, 50), [128, 64, 191, 255], 2, 'layers fade individually');
});

test('hidden group hides everything inside; group mask applies to the whole group', async () => {
  const { e, g } = await setup();
  e.setVisible(g, false); e.compositeAll();
  assert.deepEqual(px(e, 50, 50), [255, 255, 255, 255]);
  e.setVisible(g, true);
  e.setMaskState(g, { has: true, on: true, fill: 255 });
  e.selectRect(0, 0, 300, 50); e.maskFill(g, 0); e.deselect();
  e.compositeAll();
  assert.deepEqual(px(e, 50, 25), [255, 255, 255, 255], 'masked top half');
  assert.deepEqual(px(e, 50, 75), [255, 0, 0, 255]);
});

test('group blend mode applies to the group result', async () => {
  const { e, g, bg } = await setup();
  e.fill(bg, [128, 128, 128]);
  e.setBlend(g, 1); // multiply
  e.compositeAll();
  near(px(e, 50, 50), [128, 0, 0, 255], 1);
});

test('nested groups', async () => {
  const { e, bg, r, b, g } = await setup();
  const inner = e.createLayer(); e.setKind(inner, KIND.group);
  e.setOrder([bg, groupBegin(g), r, groupBegin(inner), b, groupEnd(inner), groupEnd(g)]);
  e.setOpacity(inner, 0.5); e.compositeAll();
  near(px(e, 200, 50), [128, 128, 255, 255], 1, 'inner group opacity');
  near(px(e, 120, 50), [128, 0, 128, 255], 1, 'half blue over red inside the outer group');
});

test('adjustment layers change everything below, respect opacity and mask', async () => {
  const { e, bg, r, b, g } = await setup();
  const adj = e.createLayer(); e.setKind(adj, KIND.adjust);
  const inv = new Uint8Array(768); for (let i = 0; i < 256; i++) inv[i] = inv[256 + i] = inv[512 + i] = 255 - i;
  e.setAdjustLut(adj, inv);
  e.setOrder([bg, groupBegin(g), r, b, groupEnd(g), adj]);
  e.compositeAll();
  assert.deepEqual(px(e, 50, 50), [0, 255, 255, 255], 'red inverted to cyan');
  e.setOpacity(adj, 0.5); e.compositeAll();
  near(px(e, 50, 50), [128, 128, 128, 255], 1, 'half-strength invert');
  e.setOpacity(adj, 1);
  e.setMaskState(adj, { has: true, on: true, fill: 0 });
  e.selectRect(0, 0, 100, 100); e.maskFill(adj, 255); e.deselect();
  e.compositeAll();
  assert.deepEqual(px(e, 50, 50), [0, 255, 255, 255], 'inside the mask');
  assert.deepEqual(px(e, 200, 50), [0, 0, 255, 255], 'outside the mask untouched');
  e.setAdjustHueSat(adj, 0, -100, 0); e.compositeAll();
  const p = px(e, 50, 50);
  assert.ok(p[0] === p[1] && p[1] === p[2], 'hue/sat desaturates');
});

test('an adjustment inside an isolated group only affects the group', async () => {
  const { e, bg, r, b, g } = await setup();
  e.fill(bg, [0, 255, 0]);
  e.selectRect(250, 0, 50, 100); e.clear(b); e.deselect(); // let the bg show at x >= 250
  const adj = e.createLayer(); e.setKind(adj, KIND.adjust);
  const inv = new Uint8Array(768); for (let i = 0; i < 256; i++) inv[i] = inv[256 + i] = inv[512 + i] = 255 - i;
  e.setAdjustLut(adj, inv);
  e.setOrder([bg, groupBegin(g), r, b, adj, groupEnd(g)]);
  e.compositeAll();
  assert.deepEqual(px(e, 50, 50), [0, 255, 255, 255], 'group content inverted');
  assert.deepEqual(px(e, 280, 50), [0, 255, 0, 255], 'background outside the group untouched');
  e.setBlend(g, PASS_THROUGH); e.compositeAll();
  assert.deepEqual(px(e, 280, 50), [255, 0, 255, 255], 'pass-through: the adjustment reaches below');
});

test('adjustment and group kinds survive duplicate and document resize', async () => {
  const { e, bg, r, b, g } = await setup();
  const adj = e.createLayer(); e.setKind(adj, KIND.adjust); e.setAdjustHueSat(adj, 0, -100, 0);
  const d = e.duplicateLayer(adj);
  e.setOrder([bg, groupBegin(g), r, b, groupEnd(g), d]);
  e.compositeAll();
  let p = px(e, 50, 50); assert.ok(p[0] === p[1], 'duplicated adjustment works');
  e.deriveDocument(150, 50, [2, 0, 0, 0, 2, 0], { resample: 2 });
  e.setOrder([bg, groupBegin(g), r, b, groupEnd(g), d]);
  e.compositeAll();
  p = px(e, 25, 25); assert.ok(p[0] === p[1] && p[0] > 0, `still desaturated after resize (${p})`);
});
