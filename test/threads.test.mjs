// The threaded engine (shared memory + worker threads) must give exactly the same
// pixels as the single-threaded one. Also covers merging.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Engine, KIND, PASS_THROUGH, groupBegin, groupEnd } from '../renderer/engine.js';

const ST = readFileSync(new URL('../renderer/strata.wasm', import.meta.url));
const MT = readFileSync(new URL('../renderer/strata-mt.wasm', import.meta.url));
const threaded = await Engine.loadThreaded(MT, { threads: 3 });
after(() => threaded.pool.terminate());

const same = (a, b) => Buffer.compare(Buffer.from(a.outputPixels()), Buffer.from(b.outputPixels())) === 0;
const px = (e, x, y) => Array.from(e.outputPixels().slice((y * e.width + x) * 4, (y * e.width + x) * 4 + 4));

function noise(w, h, seed) {
  const p = new Uint8Array(w * h * 4);
  let s = seed;
  for (let i = 0; i < p.length; i++) { s = (s * 1103515245 + 12345) >>> 0; p[i] = s >>> 24; }
  return p;
}

// A document with groups (isolated + pass-through), masks, an adjustment layer, effects and an offset.
function build(e, W = 900, H = 700) {
  e.newDocument(W, H);
  const bg = e.createLayer(); e.fill(bg, [240, 230, 220]);
  const a = e.createLayer(); e.writePixels(a, 0, 0, W, H, noise(W, H, 1)); e.setBlend(a, 2);
  const g = e.createLayer(); e.setKind(g, KIND.group); e.setBlend(g, 1); e.setOpacity(g, 0.8);
  const b = e.createLayer(); e.selectEllipse(100, 80, 500, 400); e.fill(b, [30, 120, 220]); e.deselect();
  e.renderFx(b, { shadow: { on: true, color: [0, 0, 0], opacity: 70, angle: 120, distance: 12, size: 10, spread: 0 } });
  const p = e.createLayer(); e.setKind(p, KIND.group); e.setBlend(p, PASS_THROUGH); e.setOpacity(p, 0.6);
  const c = e.createLayer(); e.writePixels(c, 0, 0, W, H, noise(W, H, 7)); e.setBlend(c, 9);
  e.setMaskState(c, { has: true, on: true, fill: 255 });
  e.selectRect(0, 0, 400, 300); e.maskFill(c, 0); e.deselect();
  const adj = e.createLayer(); e.setKind(adj, KIND.adjust); e.setAdjustHueSat(adj, 40, -30, 10);
  const d = e.createLayer(); e.selectRect(500, 300, 300, 300); e.fill(d, [250, 40, 40]); e.deselect();
  e.setOffset(d, -37, 21);
  e.setOrder([bg, a, groupBegin(g), b, groupBegin(p), c, groupEnd(p), groupEnd(g), adj, d]);
  return { bg, a, g, b, p, c, adj, d };
}

test('threaded compositing is bit-identical to single-threaded', async () => {
  const s = await Engine.load(ST);
  build(s); build(threaded);
  s.compositeAll();
  const r = await threaded.compositeAllAsync();
  assert.equal(r.w, 900);
  assert.ok(same(s, threaded), 'full composite differs');
  // a partial (dirty) update after an edit
  for (const e of [s, threaded]) { e.selectRect(250, 250, 300, 50); e.fill(3, [0, 255, 0]); e.deselect(); }
  s.compositeDirty();
  const d = await threaded.compositeDirtyAsync();
  assert.ok(d.tiles >= 2);
  assert.ok(same(s, threaded), 'dirty composite differs');
});

test('threaded blur and unsharp mask are bit-identical, inside a selection too', async () => {
  const s = await Engine.load(ST);
  const ls = build(s), lt = build(threaded);
  for (const [e, l] of [[s, ls], [threaded, lt]]) {
    e.selectEllipse(50, 50, 700, 500);
    e.featherSelection(8);
  }
  s.gaussianBlur(ls.a, 9.5);
  await threaded.blurAsync(lt.a, 9.5);
  s.unsharpMask(ls.c, 1.5, 3, 4);
  await threaded.blurAsync(lt.c, 3, 1.5, 4);
  s.deselect(); threaded.deselect();
  s.gaussianBlur(ls.b, 30); // big radius, transparent surroundings
  await threaded.blurAsync(lt.b, 30);
  s.compositeAll();
  await threaded.compositeAllAsync();
  assert.ok(same(s, threaded));
});

test('threaded blur is undoable and survives new documents and size changes', async () => {
  const e = threaded;
  for (const [W, H] of [[300, 200], [1200, 1000]]) {
    e.newDocument(W, H);
    const id = e.createLayer();
    e.writePixels(id, 0, 0, W, H, noise(W, H, 3));
    e.setOrder([id]);
    await e.compositeAllAsync();
    const before = Buffer.from(e.outputPixels());
    e.beginEdit();
    await e.blurAsync(id, 6);
    const patch = e.endEdit();
    await e.compositeAllAsync();
    assert.notEqual(Buffer.compare(before, Buffer.from(e.outputPixels())), 0);
    e.applyPatch(patch);
    await e.compositeAllAsync();
    assert.equal(Buffer.compare(before, Buffer.from(e.outputPixels())), 0);
  }
  // a larger derived document needs a larger tile list
  const h = e.deriveDocument(2000, 1500, [1, 0, 0, 0, 1, 0]);
  assert.ok(h);
  e.x.mark_dirty_all();
  const r = await e.compositeDirtyAsync();
  assert.equal(r.w, 2000);
  assert.equal(r.h, 1500);
});

test('merge bakes blend modes, masks, adjustments and groups', async () => {
  const e = await Engine.load(ST);
  const l = build(e);
  e.compositeAll();
  const want = Buffer.from(e.outputPixels());
  // Merge visible: everything into the bottom layer, then that layer alone looks the same.
  const codes = [l.bg, l.a, groupBegin(l.g), l.b, groupBegin(l.p), l.c, groupEnd(l.p), groupEnd(l.g), l.adj, l.d];
  e.beginEdit();
  e.mergeInto(l.bg, codes);
  const patch = e.endEdit();
  e.setOrder([l.bg]);
  e.compositeAll();
  const got = Buffer.from(e.outputPixels());
  let worst = 0;
  for (let i = 0; i < got.length; i++) worst = Math.max(worst, Math.abs(got[i] - want[i]));
  assert.ok(worst <= 1, `merged differs by ${worst}`); // only 8-bit rounding of the merged layer
  // undo restores the bottom layer
  e.applyPatch(patch);
  e.setOrder([l.bg]);
  e.compositeAll();
  assert.deepEqual(px(e, 5, 5), [240, 230, 220, 255]);
});

test('merge down respects the lower layer and flatten adds a background', async () => {
  const e = await Engine.load(ST);
  e.newDocument(64, 64);
  const lo = e.createLayer(), hi = e.createLayer();
  e.selectRect(0, 0, 32, 64); e.fill(lo, [0, 0, 255]); e.deselect();
  e.fill(hi, [255, 0, 0], 128); e.setBlend(hi, 1); // multiply at half alpha
  e.setOpacity(lo, 0.5); // the lower layer's own opacity is kept as a layer property, not baked
  e.setOrder([lo, hi]);
  // Merge Down bakes `hi` onto `lo` at full opacity; the result keeps lo's opacity setting
  e.setOpacity(lo, 1);
  e.compositeAll();
  const want = [px(e, 10, 10), px(e, 50, 10)];
  e.mergeInto(lo, [lo, hi]);
  e.setOrder([lo]);
  e.compositeAll();
  assert.deepEqual(px(e, 10, 10), want[0]);
  assert.deepEqual(px(e, 50, 10), want[1]);
  // Flatten: transparent areas become the background color, fully opaque everywhere
  const t = e.createLayer();
  e.selectRect(0, 0, 10, 10); e.fill(t, [0, 255, 0]); e.deselect();
  e.mergeInto(t, [t], [255, 255, 255, 255]);
  e.setOrder([t]);
  e.compositeAll();
  assert.deepEqual(px(e, 5, 5), [0, 255, 0, 255]);
  assert.deepEqual(px(e, 40, 40), [255, 255, 255, 255]);
});
