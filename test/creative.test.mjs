// Looks (color cubes), effects, and the auto fixes.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Engine, KIND } from '../renderer/engine.js';
import { EFFECTS, applyEffect } from '../renderer/creative.js';
import { makeCube, lookCube, LOOKS, parseCube, autoLevels, vibrance, blackWhite } from '../renderer/colorcube.js';

const ST = readFileSync(new URL('../renderer/strata.wasm', import.meta.url));
const MT = readFileSync(new URL('../renderer/strata-mt.wasm', import.meta.url));
const threaded = await Engine.loadThreaded(MT, { threads: 3 });
after(() => threaded.pool.terminate());

const W = 240, H = 180;
function photo() {
  const p = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4, inC = (x - 120) ** 2 + (y - 90) ** 2 < 55 ** 2;
      p.set(inC ? [210, 120 + (x % 9) * 3, 80, 255] : [40 + x * 0.6, 80 + y * 0.5, 160 - x * 0.2, 255], i);
    }
  return p;
}
async function setup(e) {
  e.newDocument(W, H);
  const id = e.createLayer();
  e.writePixels(id, 0, 0, W, H, photo());
  e.setOrder([id]);
  return id;
}
const out = (e) => { e.compositeAll(); return Buffer.from(e.outputPixels()); };

test('every effect works, is the same on 1 and 4 threads, and undoes cleanly', async () => {
  const single = await Engine.load(ST);
  for (const fx of EFFECTS) {
    const a = await setup(single), b = await setup(threaded);
    const before = out(single);
    single.beginEdit();
    await applyEffect(single, a, fx);
    const patch = single.endEdit();
    await applyEffect(threaded, b, fx);
    const ra = out(single);
    assert.ok(!ra.equals(before), `${fx.name} changed nothing`);
    assert.ok(ra.equals(out(threaded)), `${fx.name} differs between thread counts`);
    single.applyPatch(patch);
    assert.ok(out(single).equals(before), `${fx.name} didn't undo cleanly`);
  }
});

test('intensity blends between the original and the full effect', async () => {
  const e = await Engine.load(ST);
  const fx = EFFECTS.find((f) => f.id === 'sketch');
  let id = await setup(e);
  const orig = out(e);
  await applyEffect(e, id, fx, 0.0001);
  assert.ok(out(e).equals(orig));
  id = await setup(e);
  await applyEffect(e, id, fx, 100);
  const full = out(e);
  id = await setup(e);
  await applyEffect(e, id, fx, 50);
  const half = out(e);
  const i = (90 * W + 30) * 4;
  assert.ok(Math.abs(half[i] - (orig[i] + full[i]) / 2) <= 2, `${half[i]} vs ${orig[i]}..${full[i]}`);
});

test('color cubes: adjustment layers and direct application agree', async () => {
  const e = await Engine.load(ST);
  const id = await setup(e);
  const adj = e.createLayer();
  e.setKind(adj, KIND.adjust);
  const c = lookCube('teal', 100);
  e.setAdjustLut3(adj, c.lut, c.n);
  e.setOrder([id, adj]);
  const viaLayer = out(e);
  e.setOrder([id]);
  e.applyLut3(id, c.lut, c.n);
  const direct = out(e);
  let worst = 0;
  for (let i = 0; i < direct.length; i++) worst = Math.max(worst, Math.abs(direct[i] - viaLayer[i]));
  assert.ok(worst <= 1, `differ by ${worst}`);
  // identity cube changes nothing
  const id2 = await setup(e);
  const before = out(e);
  const ident = makeCube((r, g, b) => [r, g, b], 17);
  e.applyLut3(id2, ident.lut, ident.n);
  let d = 0;
  const after2 = out(e);
  for (let i = 0; i < before.length; i++) d = Math.max(d, Math.abs(before[i] - after2[i]));
  assert.ok(d <= 1);
  assert.equal(LOOKS.length >= 20, true);
});

test('.cube files, Black & White, Vibrance, auto levels', () => {
  const text = ['TITLE "Invert"', 'LUT_3D_SIZE 2', ...[[1, 1, 1], [0, 1, 1], [1, 0, 1], [0, 0, 1], [1, 1, 0], [0, 1, 0], [1, 0, 0], [0, 0, 0]].map((v) => v.join(' '))].join('\n');
  const c = parseCube(text);
  assert.equal(c.title, 'Invert');
  assert.deepEqual(Array.from(c.lut.slice(0, 3)), [255, 255, 255]);
  assert.throws(() => parseCube('hello'));
  const bw = blackWhite({ reds: 40, yellows: 60, greens: 40, cyans: 60, blues: 20, magentas: 80 });
  assert.deepEqual(bw(1, 1, 0).map((x) => Math.round(x * 100)), [60, 60, 60]);
  const v = vibrance({ vibrance: 50, saturation: 0 });
  const dull = v(0.5, 0.45, 0.4), vivid = v(1, 0, 0);
  assert.ok(dull[0] - dull[2] > 0.1 && Math.abs(vivid[0] - 1) < 1e-6); // muted colors gain more
  const h = { l: new Uint32Array(256), r: new Uint32Array(256), g: new Uint32Array(256), b: new Uint32Array(256) };
  for (let i = 60; i <= 180; i++) h.l[i] = h.r[i] = h.g[i] = h.b[i] = 10;
  const lut = autoLevels(h);
  assert.equal(lut[60], 0);
  assert.equal(lut[180], 255);
});
