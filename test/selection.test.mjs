// Tests for selections, moving, fills, adjustments and filters.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Engine } from '../renderer/engine.js';

const bytes = readFileSync(new URL('../renderer/strata.wasm', import.meta.url));
const load = async (w = 64, h = 64) => { const e = await Engine.load(bytes); e.newDocument(w, h); return e; };
const px = (e, x, y) => Array.from(e.outputPixels().slice((y * e.width + x) * 4, (y * e.width + x) * 4 + 4));
const one = async (w, h, color = [255, 255, 255]) => {
  const e = await load(w, h); const l = e.createLayer(); e.setOrder([l]); if (color) e.fill(l, color); e.compositeAll(); return [e, l];
};
const segLen = (s) => { let t = 0; for (let i = 0; i < s.length; i += 4) t += Math.abs(s[i + 2] - s[i]) + Math.abs(s[i + 3] - s[i + 1]); return t; };

test('rect selection limits painting and fill', async () => {
  const [e, l] = await one(100, 100);
  e.selectRect(10, 10, 20, 20);
  assert.ok(e.hasSelection);
  e.dab(l, 20, 20, 40, 1, [255, 0, 0], 1); // big dab, bigger than the selection
  e.compositeAll();
  assert.deepEqual(px(e, 15, 15), [255, 0, 0, 255]);
  assert.deepEqual(px(e, 50, 50), [255, 255, 255, 255], 'outside the selection untouched');
  e.fill(l, [0, 0, 255]);
  e.compositeAll();
  assert.deepEqual(px(e, 29, 29), [0, 0, 255, 255]);
  assert.deepEqual(px(e, 30, 30), [255, 255, 255, 255]);
});

test('outline of a rect selection is its perimeter', async () => {
  const [e] = await one(300, 300);
  e.selectRect(10, 20, 260, 250); // crosses tile boundaries
  const s = e.selectionOutline();
  assert.equal(segLen(s), 2 * (260 + 250));
  assert.equal(s.length / 4, 4, 'merged into 4 segments');
});

test('add, subtract, intersect and invert', async () => {
  const [e] = await one(100, 100);
  e.selectRect(0, 0, 50, 100);
  e.selectRect(50, 0, 50, 100, 1); // add -> everything
  assert.equal(segLen(e.selectionOutline()), 400);
  e.selectRect(25, 25, 50, 50, 2); // subtract a hole
  assert.equal(segLen(e.selectionOutline()), 400 + 200);
  e.selectRect(0, 0, 50, 50, 3); // intersect -> L-shape inside 50x50 minus 25x25
  assert.equal(segLen(e.selectionOutline()), 200);
  e.deselect();
  assert.ok(!e.hasSelection);
  e.selectRect(0, 0, 100, 50);
  e.invertSelection();
  const [l] = [e.createLayer()]; e.setOrder([l]);
  e.fill(l, [9, 9, 9]); e.compositeAll();
  assert.equal(px(e, 10, 10)[3], 0);
  assert.equal(px(e, 10, 70)[3], 255);
});

test('ellipse selection is anti-aliased and roughly the right area', async () => {
  const e = await load(200, 200);
  const l = e.createLayer(); e.setOrder([l]);
  e.selectEllipse(0, 0, 200, 200);
  e.fill(l, [0, 0, 0]);
  e.compositeAll();
  const out = e.outputPixels();
  let sum = 0, partial = 0;
  for (let i = 3; i < out.length; i += 4) { sum += out[i] / 255; if (out[i] > 0 && out[i] < 255) partial++; }
  const ideal = Math.PI * 100 * 100;
  assert.ok(Math.abs(sum - ideal) / ideal < 0.005, `area ${sum} vs ${ideal}`);
  assert.ok(partial > 200, 'has soft edge pixels');
});

test('selection changes undo and redo', async () => {
  const [e] = await one(300, 300);
  e.selectRect(0, 0, 100, 100);
  e.beginEdit(); e.selectRect(50, 50, 200, 200, 1); const p = e.endEdit();
  const big = segLen(e.selectionOutline());
  e.applyPatch(p);
  assert.equal(segLen(e.selectionOutline()), 400);
  e.applyPatch(p);
  assert.equal(segLen(e.selectionOutline()), big);
  e.beginEdit(); e.deselect(); const q = e.endEdit();
  assert.ok(!e.hasSelection);
  e.applyPatch(q);
  assert.ok(e.hasSelection);
  e.freePatch(p); e.freePatch(q);
});

test('magic wand selects a contiguous color region', async () => {
  const [e, l] = await one(100, 100);
  e.selectRect(0, 0, 40, 100); e.fill(l, [200, 0, 0]); e.deselect(); // red left strip
  e.selectRect(70, 0, 30, 100); e.fill(l, [200, 0, 0]); e.deselect(); // red right strip
  e.selectWand(5, 5, { layer: l, tolerance: 10, contiguous: true });
  assert.equal(segLen(e.selectionOutline()), 2 * (40 + 100));
  e.selectWand(5, 5, { layer: l, tolerance: 10, contiguous: false });
  assert.equal(segLen(e.selectionOutline()), 2 * (40 + 100) + 2 * (30 + 100));
  e.compositeAll();
  e.selectWand(50, 50, { allLayers: true, tolerance: 0 });
  assert.equal(segLen(e.selectionOutline()), 2 * (30 + 100));
});

test('paint bucket fills only the matching region', async () => {
  const [e, l] = await one(100, 100);
  e.selectRect(0, 49, 100, 2); e.fill(l, [0, 0, 0]); e.deselect(); // black line splits the canvas
  e.bucket(l, 10, 10, [0, 200, 0]);
  e.compositeAll();
  assert.deepEqual(px(e, 90, 20), [0, 200, 0, 255]);
  assert.deepEqual(px(e, 90, 80), [255, 255, 255, 255]);
  assert.deepEqual(px(e, 50, 50), [0, 0, 0, 255]);
});

test('move a whole layer, preview then commit, with undo', async () => {
  const e = await load(600, 600);
  const l = e.createLayer(); e.setOrder([l]);
  e.selectRect(0, 0, 10, 10); e.fill(l, [255, 0, 0]); e.deselect();
  e.setOffset(l, 300, 290);
  e.compositeDirty();
  assert.deepEqual(px(e, 305, 295), [255, 0, 0, 255], 'preview shows moved pixels');
  assert.equal(px(e, 5, 5)[3], 0);
  e.beginEdit(); e.commitOffset(l); const p = e.endEdit();
  e.compositeDirty();
  assert.deepEqual(px(e, 305, 295), [255, 0, 0, 255]);
  assert.equal(px(e, 5, 5)[3], 0);
  e.applyPatch(p); e.compositeDirty();
  assert.deepEqual(px(e, 5, 5), [255, 0, 0, 255], 'undo puts it back');
  assert.equal(px(e, 305, 295)[3], 0);
  e.freePatch(p);
});

test('moving selected pixels cuts, drops and moves the selection', async () => {
  const [e, bg] = await one(400, 400, [255, 255, 255]);
  e.selectRect(10, 10, 20, 20); e.fill(bg, [0, 0, 255]);
  e.beginEdit();
  const f = e.createLayer();
  e.floatCut(bg, f);
  e.setOrder([bg, f]);
  e.setOffset(f, 280, 0);
  e.floatDrop(f, bg);
  e.destroyLayer(f);
  e.setOrder([bg]);
  e.offsetSelection(280, 0);
  const p = e.endEdit();
  e.compositeAll();
  assert.deepEqual(px(e, 295, 15), [0, 0, 255, 255], 'pixels moved');
  assert.equal(px(e, 15, 15)[3], 0, 'hole left behind on the layer');
  assert.equal(segLen(e.selectionOutline()), 80);
  e.applyPatch(p); e.compositeAll();
  assert.deepEqual(px(e, 15, 15), [0, 0, 255, 255], 'undo restores');
  assert.deepEqual(px(e, 295, 15), [255, 255, 255, 255]);
  e.freePatch(p);
});

test('lut, hue/saturation and selection-limited adjustment', async () => {
  const [e, l] = await one(64, 64, [100, 150, 200]);
  const inv = new Uint8Array(768); for (let i = 0; i < 256; i++) inv[i] = inv[256 + i] = inv[512 + i] = 255 - i;
  e.applyLut(l, inv); e.compositeAll();
  assert.deepEqual(px(e, 3, 3), [155, 105, 55, 255]);
  e.hueSaturation(l, 0, -100, 0); e.compositeAll();
  const [r, g, b] = px(e, 3, 3);
  assert.ok(r === g && g === b, 'fully desaturated is gray');
  e.selectRect(0, 0, 32, 64);
  e.applyLut(l, inv); e.compositeAll();
  assert.notDeepEqual(px(e, 10, 10), px(e, 50, 10));
});

test('gaussian blur keeps flat areas, softens edges and keeps alpha sane', async () => {
  const [e, l] = await one(200, 200, [255, 255, 255]);
  e.selectRect(100, 0, 100, 200); e.fill(l, [0, 0, 0]); e.deselect();
  e.gaussianBlur(l, 4); e.compositeAll();
  assert.deepEqual(px(e, 20, 100), [255, 255, 255, 255]);
  assert.deepEqual(px(e, 180, 100), [0, 0, 0, 255]);
  const mid = px(e, 100, 100)[0];
  assert.ok(mid > 60 && mid < 200, `edge softened (${mid})`);
  assert.equal(px(e, 0, 0)[3], 255, 'image edges do not fade to transparent');
  // a lone dot on a transparent layer spreads out
  const t = e.createLayer(); e.setOrder([l, t]);
  e.dab(t, 50, 50, 2, 1, [255, 0, 0], 1);
  e.gaussianBlur(t, 5); e.compositeAll();
  const p = px(e, 56, 50);
  assert.ok(p[0] > p[1], 'reddish halo');
});

test('unsharp mask increases edge contrast', async () => {
  const [e, l] = await one(100, 100, [100, 100, 100]);
  e.selectRect(50, 0, 50, 100); e.fill(l, [160, 160, 160]); e.deselect();
  e.unsharpMask(l, 1.5, 3, 0); e.compositeAll();
  assert.ok(px(e, 48, 50)[0] < 100, 'dark side gets darker');
  assert.ok(px(e, 51, 50)[0] > 160, 'light side gets lighter');
  assert.deepEqual(px(e, 5, 50), [100, 100, 100, 255], 'flat area unchanged');
});

test('feather and grow/shrink', async () => {
  const e = await load(200, 200);
  const l = e.createLayer(); e.setOrder([l]);
  e.selectRect(50, 50, 100, 100);
  e.featherSelection(6);
  e.fill(l, [0, 0, 0]); e.compositeAll();
  const edge = px(e, 50, 100)[3];
  assert.ok(edge > 60 && edge < 200, `soft edge ${edge}`);
  e.selectRect(50, 50, 100, 100);
  e.modifySelection(10);
  const grown = segLen(e.selectionOutline());
  assert.ok(grown > 440 && grown < 500, `grown perimeter ${grown}`);
});

test('tiles round-trip for project files', async () => {
  const e = await load(300, 300);
  const l = e.createLayer(); e.setOrder([l]);
  e.dab(l, 280, 280, 10, 1, [1, 2, 3], 1);
  const saved = [];
  for (let t = 0; t < e.tileCount; t++) { const d = e.readTile(l, t); if (d) saved.push([t, d]); }
  e.compositeAll(); const before = e.outputPixels().slice();
  e.newDocument(300, 300);
  const k = e.createLayer(); e.setOrder([k]);
  for (const [t, d] of saved) e.writeTile(k, t, d);
  e.compositeAll();
  assert.deepEqual(e.outputPixels().slice(), before);
});

test('performance of the heavier operations on 4000×3000', async () => {
  const [e, l] = await one(4000, 3000, [120, 130, 140]);
  const time = (f) => { const t = performance.now(); f(); return (performance.now() - t).toFixed(0); };
  const lasso = []; for (let i = 0; i < 2000; i++) { const a = i / 2000 * Math.PI * 2; lasso.push(2000 + Math.cos(a) * (1200 + 200 * Math.sin(a * 9)), 1500 + Math.sin(a) * 1200); }
  const tl = time(() => e.selectPolygon(lasso));
  const to = time(() => e.selectionOutline());
  const tw = time(() => e.selectWand(10, 10, { layer: l }));
  const th = time(() => e.hueSaturation(l, 30, 20, 0));
  const tb = time(() => e.gaussianBlur(l, 8));
  e.selectRect(0, 0, 4000, 3000);
  const tf = time(() => e.featherSelection(10));
  console.log(`  lasso ${tl} ms | outline ${to} ms | wand ${tw} ms | hue/sat ${th} ms | blur r8 ${tb} ms | feather ${tf} ms | mem ${(e.stats().memoryBytes / 1e6).toFixed(0)} MB`);
});
