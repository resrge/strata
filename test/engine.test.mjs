// Headless tests for the WebAssembly engine: node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Engine, BLEND_MODES } from '../renderer/engine.js';

const bytes = readFileSync(new URL('../renderer/strata.wasm', import.meta.url));
const load = async (w = 64, h = 64) => { const e = await Engine.load(bytes); e.newDocument(w, h); return e; };
const px = (e, x, y) => Array.from(e.outputPixels().slice((y * e.width + x) * 4, (y * e.width + x) * 4 + 4));
const near = (a, b, tol = 1, msg = '') => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) <= tol, `${msg} got ${a} want ${b}`));

// Independent reference of the W3C formulas, written separately from the C code.
function refBlend(mode, cb, cs) {
  const sep = (f) => cb.map((b, i) => f(b, cs[i]));
  const screen = (b, s) => b + s - b * s;
  const hard = (b, s) => (s <= 0.5 ? b * 2 * s : screen(b, 2 * s - 1));
  const lum = (c) => 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2];
  const clip = (c) => { const l = lum(c), n = Math.min(...c), x = Math.max(...c);
    if (n < 0) c = c.map((v) => l + ((v - l) * l) / (l - n));
    if (x > 1) c = c.map((v) => l + ((v - l) * (1 - l)) / (x - l)); return c; };
  const setLum = (c, l) => clip(c.map((v) => v + (l - lum(c))));
  const sat = (c) => Math.max(...c) - Math.min(...c);
  const setSat = (c, s) => { const n = Math.min(...c), x = Math.max(...c); return c.map((v) => (x > n ? ((v - n) * s) / (x - n) : 0)); };
  switch (mode) {
    case 'normal': return cs;
    case 'multiply': return sep((b, s) => b * s);
    case 'screen': return sep(screen);
    case 'overlay': return sep((b, s) => hard(s, b));
    case 'darken': return sep(Math.min);
    case 'lighten': return sep(Math.max);
    case 'color-dodge': return sep((b, s) => (b === 0 ? 0 : s === 1 ? 1 : Math.min(1, b / (1 - s))));
    case 'color-burn': return sep((b, s) => (b === 1 ? 1 : s === 0 ? 0 : 1 - Math.min(1, (1 - b) / s)));
    case 'hard-light': return sep(hard);
    case 'soft-light': return sep((b, s) => { if (s <= 0.5) return b - (1 - 2 * s) * b * (1 - b);
      const d = b <= 0.25 ? ((16 * b - 12) * b + 4) * b : Math.sqrt(b); return b + (2 * s - 1) * (d - b); });
    case 'difference': return sep((b, s) => Math.abs(b - s));
    case 'exclusion': return sep((b, s) => b + s - 2 * b * s);
    case 'linear-dodge': return sep((b, s) => Math.min(1, b + s));
    case 'subtract': return sep((b, s) => Math.max(0, b - s));
    case 'hue': return setLum(setSat(cs, sat(cb)), lum(cb));
    case 'saturation': return setLum(setSat(cb, sat(cs)), lum(cb));
    case 'color': return setLum(cs, lum(cb));
    case 'luminosity': return setLum(cb, lum(cs));
  }
}
function refComposite(mode, bot, top, opacity) {
  const cb = bot.slice(0, 3).map((v) => v / 255), ab = bot[3] / 255;
  const cs = top.slice(0, 3).map((v) => v / 255), as = (top[3] / 255) * opacity;
  const B = refBlend(mode, cb, cs);
  const ao = as + ab * (1 - as);
  const co = cs.map((s, i) => as * ((1 - ab) * s + ab * B[i]) + (1 - as) * ab * cb[i]);
  return [...co.map((c) => Math.round((ao ? c / ao : 0) * 255)), Math.round(ao * 255)];
}

function twoLayer(e, bot, top, modeIndex, opacity) {
  const a = e.createLayer(), b = e.createLayer();
  e.fill(a, bot.slice(0, 3), bot[3]);
  e.fill(b, top.slice(0, 3), top[3]);
  e.setBlend(b, modeIndex); e.setOpacity(b, opacity);
  e.setOrder([a, b]);
  e.compositeAll();
  return px(e, 3, 3);
}

test('all 18 blend modes match the W3C reference', async () => {
  let rnd = 12345; const r = () => ((rnd = (rnd * 1103515245 + 12345) & 0x7fffffff) % 256);
  for (const [i, [mode]] of BLEND_MODES.slice(0, 18).entries()) { // pass-through is for groups only
    for (let k = 0; k < 40; k++) {
      const e = await load(8, 8);
      const bot = [r(), r(), r(), k % 4 === 0 ? 255 : r()];
      const top = [r(), r(), r(), k % 3 === 0 ? 255 : r()];
      const op = (k % 5) / 4 || 1;
      if (bot[3] === 0 || top[3] === 0) continue;
      near(twoLayer(e, bot, top, i, op), refComposite(mode, bot, top, op), 2, `${mode} bot=${bot} top=${top} op=${op}`);
    }
  }
});

test('opaque brush dab paints the exact color, soft edges fade', async () => {
  const e = await load();
  const l = e.createLayer(); e.setOrder([l]);
  e.dab(l, 32, 32, 10, 1, [255, 0, 0], 1);
  e.compositeAll();
  assert.deepEqual(px(e, 32, 32), [255, 0, 0, 255]);
  assert.deepEqual(px(e, 32, 50), [0, 0, 0, 0]);
  e.dab(l, 10, 10, 8, 0, [0, 0, 255], 1);
  e.compositeAll();
  assert.ok(px(e, 10, 10)[3] > 240 && px(e, 15, 10)[3] < px(e, 12, 10)[3], 'soft brush falls off');
});

test('layer opacity 50% red over white gives pink', async () => {
  const e = await load();
  near(twoLayer(e, [255, 255, 255, 255], [255, 0, 0, 255], 0, 0.5), [255, 128, 128, 255], 1);
});

test('undo and redo restore pixels exactly', async () => {
  const e = await load(600, 600);
  const l = e.createLayer(); e.setOrder([l]);
  e.fill(l, [20, 40, 60]);
  e.compositeAll();
  const before = e.outputPixels().slice();
  e.beginEdit();
  for (let x = 0; x < 600; x += 3) e.dab(l, x, 300 + Math.sin(x / 30) * 200, 12, 0.5, [250, 200, 10], 0.6);
  const patch = e.endEdit();
  assert.ok(patch !== 0);
  e.compositeDirty();
  const after = e.outputPixels().slice();
  assert.notDeepEqual(before, after);
  e.applyPatch(patch); e.compositeDirty();
  assert.deepEqual(e.outputPixels().slice(), before, 'undo');
  e.applyPatch(patch); e.compositeDirty();
  assert.deepEqual(e.outputPixels().slice(), after, 'redo');
  e.freePatch(patch);
});

test('undo of painting into empty tiles leaves them empty again', async () => {
  const e = await load(1024, 1024);
  const l = e.createLayer(); e.setOrder([l]);
  e.beginEdit(); e.dab(l, 100, 100, 5, 1, [0, 0, 0], 1);
  const p = e.endEdit();
  assert.equal(e.stats().tiles, 1, 'only one tile allocated for a small dab');
  e.applyPatch(p); e.compositeDirty();
  assert.deepEqual(px(e, 100, 100), [0, 0, 0, 0]);
  e.freePatch(p);
  assert.equal(e.stats().tiles, 0, 'freeing the patch releases the painted tile');
});

test('eraser removes alpha', async () => {
  const e = await load();
  const l = e.createLayer(); e.setOrder([l]);
  e.fill(l, [255, 255, 255]);
  e.dab(l, 32, 32, 6, 1, [0, 0, 0], 1, true);
  e.compositeAll();
  assert.equal(px(e, 32, 32)[3], 0);
  assert.equal(px(e, 5, 5)[3], 255);
});

test('layer order, visibility and duplicate', async () => {
  const e = await load();
  const a = e.createLayer(), b = e.createLayer();
  e.fill(a, [255, 0, 0]); e.fill(b, [0, 255, 0]);
  e.setOrder([a, b]); e.compositeAll();
  assert.deepEqual(px(e, 1, 1), [0, 255, 0, 255]);
  e.setOrder([b, a]); e.compositeAll();
  assert.deepEqual(px(e, 1, 1), [255, 0, 0, 255]);
  e.setVisible(a, false); e.compositeDirty();
  assert.deepEqual(px(e, 1, 1), [0, 255, 0, 255]);
  const c = e.duplicateLayer(b); e.fill(b, [0, 0, 255]);
  e.setOrder([c]); e.compositeAll();
  assert.deepEqual(px(e, 1, 1), [0, 255, 0, 255], 'duplicate is an independent copy');
});

test('writePixels skips transparent areas; edges of odd-sized docs work', async () => {
  const e = await load(300, 300);
  const l = e.createLayer(); e.setOrder([l]);
  const img = new Uint8ClampedArray(300 * 300 * 4);
  for (let y = 280; y < 300; y++) for (let x = 280; x < 300; x++) img.set([9, 8, 7, 255], (y * 300 + x) * 4);
  e.writePixels(l, 0, 0, 300, 300, img);
  assert.equal(e.stats().tiles, 1);
  e.compositeAll();
  assert.deepEqual(px(e, 299, 299), [9, 8, 7, 255]);
  assert.deepEqual(px(e, 0, 0), [0, 0, 0, 0]);
});

test('a new document reuses memory instead of growing', async () => {
  const e = await load(2000, 2000);
  const l = e.createLayer(); e.fill(l, [1, 2, 3]);
  const mem = e.stats().memoryBytes;
  for (let i = 0; i < 5; i++) { e.newDocument(2000, 2000); const k = e.createLayer(); e.fill(k, [1, 2, 3]); }
  assert.equal(e.stats().memoryBytes, mem);
});

test('performance: 4000×3000, 5 full layers', async () => {
  const e = await load(4000, 3000);
  const ids = [];
  for (let i = 0; i < 5; i++) { const l = e.createLayer(); e.fill(l, [i * 40, 100, 200], 200); e.setBlend(l, i * 3); ids.push(l); }
  e.setOrder(ids);
  let t = performance.now(); e.compositeAll(); const full = performance.now() - t;
  t = performance.now();
  e.beginEdit();
  for (let i = 0; i < 200; i++) e.dab(ids[4], 500 + i * 5, 800, 40, 0.3, [255, 255, 255], 0.3);
  e.freePatch(e.endEdit());
  const paint = performance.now() - t;
  t = performance.now(); const r = e.compositeDirty(); const partial = performance.now() - t;
  console.log(`  full composite ${full.toFixed(0)} ms | 200 dabs ${paint.toFixed(1)} ms | dirty recomposite of ${r.tiles} tiles ${partial.toFixed(1)} ms | memory ${(e.stats().memoryBytes / 1e6).toFixed(0)} MB`);
});
