// Tests for whole-document changes and retouching tools.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Engine } from '../renderer/engine.js';

const bytes = readFileSync(new URL('../renderer/strata.wasm', import.meta.url));
const px = (e, x, y) => Array.from(e.outputPixels().slice((y * e.width + x) * 4, (y * e.width + x) * 4 + 4));

// 300x200: white bg, red 20x10 rect at (10, 20) on a top layer
async function setup() {
  const e = await Engine.load(bytes); e.newDocument(300, 200);
  const bg = e.createLayer(), top = e.createLayer();
  e.fill(bg, [255, 255, 255]);
  e.selectRect(10, 20, 20, 10); e.fill(top, [255, 0, 0]); e.deselect();
  e.setOrder([bg, top]); e.compositeAll();
  return [e, bg, top];
}

test('crop moves content and changes size; swap undoes and redoes; older patches still work', async () => {
  const [e, bg, top] = await setup();
  e.beginEdit(); e.dab(top, 200, 150, 5, 1, [0, 0, 255], 1); const p = e.endEdit(); // blue dot (an earlier undo step)
  const h = e.deriveDocument(100, 50, [1, 0, 5, 0, 1, 15]); // crop at (5,15)
  assert.ok(h);
  assert.equal(e.width, 100); assert.equal(e.height, 50);
  e.setOrder([bg, top]); e.compositeAll();
  assert.deepEqual(px(e, 5, 5), [255, 0, 0, 255], 'red moved by the crop offset');
  assert.deepEqual(px(e, 0, 0), [255, 255, 255, 255]);
  e.swapDocument(h); // undo the crop
  assert.equal(e.width, 300);
  e.compositeAll();
  assert.deepEqual(px(e, 200, 150), [0, 0, 255, 255]);
  e.applyPatch(p); e.compositeAll(); // undo the earlier dot on the original document
  assert.deepEqual(px(e, 200, 150), [255, 255, 255, 255]);
  e.applyPatch(p);
  e.swapDocument(h); // redo the crop
  assert.equal(e.width, 100);
  e.compositeAll();
  assert.deepEqual(px(e, 5, 5), [255, 0, 0, 255]);
  e.freeDocument(h); // the inactive (original) document is released
  e.freePatch(p);
});

test('canvas size with extension color on the background, rotate 90° and flip', async () => {
  const [e, bg, top] = await setup();
  e.deriveDocument(320, 220, [1, 0, -10, 0, 1, -10], { extLayer: bg, extColor: [0, 0, 0, 255] });
  e.compositeAll();
  assert.deepEqual(px(e, 2, 2), [0, 0, 0, 255], 'new area filled on the background layer');
  assert.deepEqual(px(e, 25, 35), [255, 0, 0, 255], 'content shifted by the anchor offset');
  const W = e.width, H = e.height;
  // rotate 90° clockwise: new (x,y) <- old (y, W - x)... new size H x W
  e.deriveDocument(H, W, [0, 1, 0, -1, 0, H]);
  e.compositeAll();
  assert.equal(e.width, 220); assert.equal(e.height, 320);
  // old red pixel (25,35) -> new (H_old-1-35, 25) = (184, 25)
  assert.deepEqual(px(e, 184, 25), [255, 0, 0, 255]);
  e.deriveDocument(e.width, e.height, [-1, 0, e.width, 0, 1, 0]); // flip horizontal
  e.compositeAll();
  assert.deepEqual(px(e, 220 - 1 - 184, 25), [255, 0, 0, 255]);
});

test('image size resamples smoothly; masks and selection follow', async () => {
  const [e, bg, top] = await setup();
  e.setMaskState(top, { has: true, on: true, fill: 255 });
  e.selectRect(10, 20, 10, 10); e.maskFill(top, 0); // hide left half of the red rect
  e.selectRect(100, 100, 40, 40);
  e.deriveDocument(150, 100, [2, 0, 0, 0, 2, 0], { resample: 2 }); // half size
  e.setMaskState(top, { has: true, on: true, fill: 255 });
  e.compositeAll();
  assert.equal(e.width, 150);
  assert.deepEqual(px(e, 12, 12), [255, 0, 0, 255], 'visible half scaled');
  assert.deepEqual(px(e, 7, 12), [255, 255, 255, 255], 'masked half still hidden');
  assert.deepEqual(e.selectionBounds(), { x: 50, y: 50, w: 20, h: 20 }, 'selection scaled');
});

test('sharpen increases local contrast; dodge lightens and burn darkens midtones', async () => {
  const e = await Engine.load(bytes); e.newDocument(100, 100);
  const l = e.createLayer(); e.setOrder([l]);
  e.fill(l, [100, 100, 100]);
  e.selectRect(50, 0, 50, 100); e.fill(l, [150, 150, 150]); e.deselect();
  for (let i = 0; i < 4; i++) e.sharpenDab(l, 50, 50, 10, 1, 1);
  e.compositeAll();
  assert.ok(px(e, 49, 50)[0] < 100 && px(e, 50, 50)[0] > 150, `edge contrast up (${px(e, 49, 50)[0]}, ${px(e, 50, 50)[0]})`);
  e.fill(l, [128, 128, 128]);
  e.toneDab(l, 25, 50, 10, 1, false, 1, 1);
  e.toneDab(l, 75, 50, 10, 1, true, 1, 1);
  e.compositeAll();
  assert.ok(px(e, 25, 50)[0] > 150, 'dodge');
  assert.ok(px(e, 75, 50)[0] < 100, 'burn');
  e.fill(l, [250, 250, 250]);
  e.toneDab(l, 25, 50, 10, 1, false, 0, 1); // dodge shadows on a highlight: little effect
  e.compositeAll();
  assert.ok(px(e, 25, 50)[0] <= 252);
});

test('smudge drags color along the stroke', async () => {
  const e = await Engine.load(bytes); e.newDocument(100, 60);
  const l = e.createLayer(); e.setOrder([l]);
  e.fill(l, [255, 255, 255]);
  e.selectRect(0, 0, 30, 60); e.fill(l, [255, 0, 0]); e.deselect();
  e.smudgeBegin(l, 20, 30, 8);
  for (let x = 22; x <= 60; x += 2) e.smudgeDab(l, x, 30, 8, 0.5, 0.8);
  e.smudgeEnd();
  e.compositeAll();
  const p = px(e, 40, 30);
  assert.ok(p[1] < 200, `red dragged into the white (${p})`);
  assert.deepEqual(px(e, 40, 5), [255, 255, 255, 255], 'outside the stroke untouched');
});
