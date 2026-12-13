// Filters and retouching: behavior checks, plus threaded == single-threaded for every filter.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Engine, FILTER } from '../renderer/engine.js';

const ST = readFileSync(new URL('../renderer/strata.wasm', import.meta.url));
const MT = readFileSync(new URL('../renderer/strata-mt.wasm', import.meta.url));
const threaded = await Engine.loadThreaded(MT, { threads: 3 });
after(() => threaded.pool.terminate());

const W = 300, H = 220;
function photo(seed = 1) { // smooth gradients + a few shapes + mild noise, partly transparent at the bottom right
  const p = new Uint8Array(W * H * 4);
  let s = seed;
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      s = (s * 1103515245 + 12345) >>> 0;
      const n = (s >>> 27) - 16, i = (y * W + x) * 4;
      const inCircle = (x - 120) ** 2 + (y - 100) ** 2 < 50 ** 2;
      p[i] = Math.min(255, Math.max(0, (inCircle ? 220 : x * 0.8) + n));
      p[i + 1] = Math.min(255, Math.max(0, (inCircle ? 60 : y) + n));
      p[i + 2] = Math.min(255, Math.max(0, 255 - x * 0.5 + n));
      p[i + 3] = x > 250 && y > 180 ? 0 : 255;
    }
  return p;
}
async function setup(e, px = photo()) {
  e.newDocument(W, H);
  const id = e.createLayer();
  e.writePixels(id, 0, 0, W, H, px);
  e.setOrder([id]);
  return id;
}
const out = (e) => { e.compositeAll(); return Buffer.from(e.outputPixels()); };
const at = (buf, x, y) => Array.from(buf.subarray((y * W + x) * 4, (y * W + x) * 4 + 4));

const CASES = {
  motion: [30, 25], radial: [20, 0, 0.5, 0.5], radialZoom: [40, 1, 0.4, 0.6], surface: [5, 20],
  noise: [25, 1, 0, 7], median: [4], dust: [2, 30], maximum: [6], minimum: [6], sharpen: [0.3],
  emboss: [135, 3, 150], edges: [], mosaic: [17], crystal: [12, 3], halftone: [6, 108, 162, 90],
  twirl: [120], pinch: [60], spherize: [-70, 0], wave: [6, 40], polar: [0], offset: [37, -20, 2],
  clouds: [5, 0, 255, 0, 0, 0, 0, 255],
};

test('every filter gives identical pixels on 1 and 4 threads, with and without a selection', async () => {
  const single = await Engine.load(ST);
  for (const [name, params] of Object.entries(CASES)) {
    const type = FILTER[name.replace(/Zoom$/, '')];
    for (const sel of [false, true]) {
      const a = await setup(single), b = await setup(threaded);
      if (sel) for (const e of [single, threaded]) { e.selectEllipse(40, 30, 200, 150); e.featherSelection(4); }
      await single.filterAsync(a, type, params);
      await threaded.filterAsync(b, type, params);
      const before = Buffer.from(photo());
      const ra = out(single), rb = out(threaded);
      assert.ok(ra.equals(rb), `${name}${sel ? ' (selection)' : ''} differs between thread counts`);
      if (name !== 'noise' || true) assert.ok(!ra.equals(before), `${name} changed nothing`);
    }
  }
});

test('filters behave', async () => {
  const e = await Engine.load(ST);
  let id = await setup(e);
  const orig = out(e);
  // Offset with wrap is an exact cyclic shift
  await e.filterAsync(id, FILTER.offset, [10, 5, 2]);
  let r = out(e);
  assert.deepEqual(at(r, 10, 5), at(orig, 0, 0));
  assert.deepEqual(at(r, 0, 0), at(orig, W - 10, H - 5));
  // Mosaic: every cell is one flat color
  id = await setup(e);
  await e.filterAsync(id, FILTER.mosaic, [20]);
  r = out(e);
  assert.deepEqual(at(r, 20, 40), at(r, 39, 59));
  // Twirl by 0° and Wave of amplitude 0 change nothing
  for (const [t, p] of [[FILTER.twirl, [0]], [FILTER.wave, [0, 30]]]) {
    id = await setup(e);
    await e.filterAsync(id, t, p);
    assert.ok(out(e).equals(orig));
  }
  // Polar there and back lands close to the original near the middle
  id = await setup(e);
  await e.filterAsync(id, FILTER.polar, [0]);
  await e.filterAsync(id, FILTER.polar, [1]);
  r = out(e);
  const d = at(r, 150, 150).map((v, i) => Math.abs(v - at(orig, 150, 150)[i]));
  assert.ok(Math.max(...d) < 40, `polar round trip off by ${d}`);
  // Median removes an isolated speck; Maximum grows a white dot
  const px = new Uint8Array(W * H * 4).fill(255);
  for (let i = 3; i < px.length; i += 4) px[i] = 255;
  const speck = (W * 100 + 100) * 4;
  px[speck] = px[speck + 1] = px[speck + 2] = 0;
  id = await setup(e, px);
  await e.filterAsync(id, FILTER.median, [1]);
  assert.deepEqual(at(out(e), 100, 100), [255, 255, 255, 255]);
  id = await setup(e, px);
  await e.filterAsync(id, FILTER.minimum, [3]);
  r = out(e);
  assert.deepEqual(at(r, 103, 97), [0, 0, 0, 255]);
  assert.deepEqual(at(r, 104, 100), [255, 255, 255, 255]);
  // Clouds fill everything opaque with colors between fg and bg
  id = await setup(e);
  await e.filterAsync(id, FILTER.clouds, [3, 0, 255, 0, 0, 0, 0, 255]);
  r = out(e);
  for (let i = 0; i < r.length; i += 4) { assert.equal(r[i + 3], 255); assert.equal(r[i + 1], 0); }
  // High Pass on a flat area is mid gray; Box Blur keeps a flat area flat
  const flat = new Uint8Array(W * H * 4);
  for (let i = 0; i < flat.length; i += 4) flat.set([90, 140, 200, 255], i);
  id = await setup(e, flat);
  await e.blurAsync(id, 5, 0, 0, { highPass: true });
  assert.deepEqual(at(out(e), 50, 50), [128, 128, 128, 255]);
  id = await setup(e, flat);
  await e.blurAsync(id, 9, 0, 0, { box: true });
  assert.deepEqual(at(out(e), 50, 50), [90, 140, 200, 255]);
  // Filters are undoable
  id = await setup(e);
  e.beginEdit();
  await e.filterAsync(id, FILTER.crystal, [10, 1]);
  const patch = e.endEdit();
  e.applyPatch(patch);
  assert.ok(out(e).equals(orig));
});

test('clone stamp copies exactly from where the stroke started, even on the same layer', async () => {
  const e = await Engine.load(ST);
  const id = await setup(e);
  const orig = out(e);
  e.beginEdit();
  e.retouchBegin();
  // two overlapping hard dabs: the second must read the original, not the first dab's result
  e.cloneDab(id, 60, 60, 40, 0, 12, 1, 1);
  e.cloneDab(id, 70, 60, 40, 0, 12, 1, 1);
  e.retouchEnd();
  e.endEdit();
  const r = out(e);
  assert.deepEqual(at(r, 60, 60), at(orig, 100, 60));
  assert.deepEqual(at(r, 72, 60), at(orig, 112, 60));
  assert.deepEqual(at(r, 20, 20), at(orig, 20, 20));
});

test('healing keeps the destination color but takes the source texture', async () => {
  // destination: a smooth gradient with a dark blemish; source: same gradient shifted far, with texture
  const px = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4, v = 60 + x * 0.5 + ((x * 7 + y * 13) % 5); // gentle ramp + fine texture
      px.set([v, v * 0.8, v * 0.6, 255], i);
    }
  for (let y = 95; y < 105; y++) for (let x = 95; x < 105; x++) px.set([10, 10, 10, 255], (y * W + x) * 4);
  const e = await Engine.load(ST);
  const id = await setup(e, px);
  const orig = out(e);
  // Healing brush from 120 px to the right (brighter area): result must stay near the local brightness
  e.beginEdit();
  e.retouchBegin({ heal: true });
  for (let x = 92; x <= 108; x += 2) e.cloneDab(id, x, 100, 120, 0, 9, 0.8, 1);
  e.healEnd(id, 120, 0);
  e.endEdit();
  let r = out(e);
  const expect = 60 + 100 * 0.5;
  assert.ok(Math.abs(at(r, 100, 100)[0] - expect) < 8, `healed ${at(r, 100, 100)} vs ~${expect}`);
  assert.deepEqual(at(r, 20, 20), at(orig, 20, 20));
  // Spot healing finds a source by itself
  const id2 = await setup(e, px);
  e.beginEdit();
  e.retouchBegin({ heal: true });
  for (let x = 93; x <= 107; x += 2) e.cloneDab(id2, x, 100, 0, 0, 8, 0.8, 1);
  const off = e.spotHealEnd(id2);
  e.endEdit();
  r = out(e);
  assert.ok(off && (off.dx || off.dy));
  assert.ok(Math.abs(at(r, 100, 100)[0] - expect) < 8, `spot healed ${at(r, 100, 100)} (offset ${JSON.stringify(off)})`);
  // Patch: select the blemish, patch from below
  const id3 = await setup(e, px);
  e.selectRect(90, 90, 20, 20);
  e.beginEdit();
  e.patch(id3, 0, 50);
  e.endEdit();
  e.deselect();
  r = out(e);
  assert.ok(Math.abs(at(r, 100, 100)[0] - expect) < 8, `patched ${at(r, 100, 100)}`);
});

test('red eye removes red only', async () => {
  const e = await Engine.load(ST);
  const px = new Uint8Array(W * H * 4);
  for (let i = 0; i < px.length; i += 4) px.set([200, 170, 150, 255], i); // skin
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if ((x - 100) ** 2 + (y - 100) ** 2 < 64) px.set([210, 30, 40, 255], (y * W + x) * 4);
  const id = await setup(e, px);
  e.redEye(id, 100, 100, 14, 0.5);
  const r = out(e);
  const p = at(r, 100, 100);
  assert.ok(p[0] < 60, `pupil still red: ${p}`);
  assert.deepEqual(at(r, 100, 90), [200, 170, 150, 255]); // skin untouched
});
