import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseAbr, dabParams, smoothStep, smoothingRadius, shrinkTip, tipToB64, tipFromB64, DYNAMICS, BUILTIN_PRESETS } from '../renderer/brushes.js';

// tiny big-endian writer
function W() {
  const a = [];
  const w = {
    u8: (v) => (a.push(v & 255), w), u16: (v) => (a.push((v >> 8) & 255, v & 255), w),
    u32: (v) => (a.push((v >>> 24) & 255, (v >> 16) & 255, (v >> 8) & 255, v & 255), w), i32: (v) => w.u32(v >>> 0),
    str: (s) => { for (const c of s) a.push(c.charCodeAt(0)); return w; }, bytes: (b) => (a.push(...b), w), zeros: (n) => { for (let i = 0; i < n; i++) a.push(0); return w; },
    get length() { return a.length; }, done: () => Uint8Array.from(a),
  };
  return w;
}
const packRow = (row) => { const o = []; for (let i = 0; i < row.length; i += 128) { const c = row.slice(i, i + 128); o.push(c.length - 1, ...c); } return o; };

function sampledV1(w, h, pixels, compressed) {
  const body = W().zeros(4).u16(25).u8(1).zeros(8).i32(0).i32(0).i32(h).i32(w).u16(8).u8(compressed ? 1 : 0);
  if (compressed) {
    const rows = []; for (let y = 0; y < h; y++) rows.push(packRow(pixels.slice(y * w, y * w + w)));
    for (const r of rows) body.u16(r.length);
    for (const r of rows) body.bytes(r);
  } else body.bytes(pixels);
  return body.done();
}

test('reads version 1 .abr sampled brushes (raw and PackBits)', () => {
  const px = Array.from({ length: 6 * 4 }, (_, i) => (i * 10) & 255);
  const a = sampledV1(6, 4, px, false), b = sampledV1(6, 4, px, true);
  const f = W().u16(1).u16(3)
    .u16(1).u32(14).zeros(14) // computed brush: skipped
    .u16(2).u32(a.length).bytes(a)
    .u16(2).u32(b.length).bytes(b).done();
  const tips = parseAbr(f, 'Test');
  assert.equal(tips.length, 2);
  for (const t of tips) { assert.equal(t.w, 6); assert.equal(t.h, 4); assert.deepEqual([...t.data], px); }
  assert.equal(tips[1].name, 'Test 2');
});

test('reads version 6 .abr (8BIM samp section)', () => {
  const w = 5, h = 3, px = Array.from({ length: w * h }, (_, i) => 255 - i * 9);
  const brush = W().zeros(301).i32(0).i32(0).i32(h).i32(w).u16(8).u8(0).bytes(px);
  const padded = W().bytes([...brush.done()]); while (padded.length % 4) padded.u8(0);
  const samp = W().u32(brush.length).bytes([...padded.done()]).done();
  const f = W().u16(6).u16(2).str('8BIM').str('desc').u32(4).zeros(4).str('8BIM').str('samp').u32(samp.length).bytes([...samp]).done();
  const tips = parseAbr(f, 'Six');
  assert.equal(tips.length, 1);
  assert.equal(tips[0].w, w);
  assert.deepEqual([...tips[0].data], px);
});

test('rejects files it cannot read with a plain message', () => {
  assert.throws(() => parseAbr(Uint8Array.from([0, 9, 0, 0])), /version 9/);
  assert.throws(() => parseAbr(W().u16(6).u16(2).str('8BIM').str('samp').u32(0).done()), /No sampled brushes/);
});

test('dab dynamics: pressure, jitter and stroke direction', () => {
  const b = { ...DYNAMICS, size: 40, flow: 80 };
  assert.equal(dabParams(b, 0, 0, 0.5, () => 0).size, 20); // pen size on by default
  assert.equal(dabParams({ ...b, pressureSize: false }, 0, 0, 0.5, () => 0).size, 40);
  assert.equal(dabParams({ ...b, pressureOpacity: true }, 0, 0, 0.5, () => 0).alpha, 0.4);
  const turned = dabParams({ ...b, followStroke: true, angle: 0 }, 0, 0, 1, () => 0, Math.PI / 2);
  assert.ok(Math.abs(turned.angle - Math.PI / 2) < 1e-9);
  const sc = dabParams({ ...b, scatter: 1 }, 10, 10, 1, () => 0.5);
  assert.ok(Math.hypot(sc.x - 10, sc.y - 10) > 0);
  assert.equal(dabParams({ ...b, roundness: 50 }, 0, 0, 1, () => 0).roundness, 0.5);
});

test('smoothing trails the pointer on a string', () => {
  assert.equal(smoothStep({ x: 0, y: 0 }, { x: 5, y: 0 }, 10), null);
  assert.deepEqual(smoothStep({ x: 0, y: 0 }, { x: 30, y: 0 }, 10), { x: 20, y: 0 });
  assert.equal(smoothingRadius(100, 1), 40);
  assert.equal(smoothingRadius(50, 2), 10);
});

test('tips shrink and round-trip through JSON', () => {
  const t = { w: 512, h: 256, data: new Uint8Array(512 * 256).fill(200) };
  const s = shrinkTip(t, 256);
  assert.equal(s.w, 256); assert.equal(s.h, 128); assert.equal(s.data[1000], 200);
  const back = tipFromB64(JSON.parse(JSON.stringify(tipToB64(s))));
  assert.deepEqual([...back.data.subarray(0, 50)], [...s.data.subarray(0, 50)]);
});

test('built-in presets have unique ids and sane values', () => {
  const ids = new Set(BUILTIN_PRESETS.map((p) => p.id));
  assert.equal(ids.size, BUILTIN_PRESETS.length);
  for (const p of BUILTIN_PRESETS) { assert.ok(p.size > 0 && p.flow > 0 && p.flow <= 100); assert.ok(p.name); }
});
