// 0.17: GIF encoder and Twitch emote helpers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeGif, encodeGifToFit } from '../renderer/gif.js';
import { resizeImage, padSquare, reduceFrames, flashesPerSecond, checkExport, isFormat, fileNameFor, TARGETS, KB } from '../renderer/emotes.js';

// A small GIF decoder for checking the encoder: returns composited RGBA frames and delays.
function decodeGif(b) {
  let p = 6;
  const word = () => { const v = b[p] | (b[p + 1] << 8); p += 2; return v; };
  const W = word(), H = word(), flags = b[p++];
  p += 2;
  let gct = null;
  if (flags & 0x80) { const n = 2 << (flags & 7); gct = b.subarray(p, p + n * 3); p += n * 3; }
  const canvas = new Uint8ClampedArray(W * H * 4), frames = [];
  let gce = { disposal: 0, delay: 0, t: -1 }, loop = null;
  while (p < b.length) {
    const intro = b[p++];
    if (intro === 0x3b) break;
    if (intro === 0x21) {
      const label = b[p++];
      if (label === 0xf9) { p++; const f = b[p++]; gce = { disposal: (f >> 2) & 7, delay: 0, t: f & 1 ? -2 : -1 }; gce.delay = word() * 10; const ti = b[p++]; if (gce.t === -2) gce.t = ti; p++; continue; }
      if (label === 0xff) { const len = b[p++]; const id = String.fromCharCode(...b.subarray(p, p + len)); p += len; if (id === 'NETSCAPE2.0') { p++; p++; loop = word(); p++; } else { while (b[p]) p += b[p] + 1; p++; } continue; }
      while (b[p]) p += b[p] + 1; p++; continue;
    }
    // image
    const x = word(), y = word(), w = word(), h = word(); const f2 = b[p++];
    let ct = gct; if (f2 & 0x80) { const n = 2 << (f2 & 7); ct = b.subarray(p, p + n * 3); p += n * 3; }
    const minCode = b[p++]; const data = [];
    while (b[p]) { const n = b[p++]; for (let i = 0; i < n; i++) data.push(b[p + i]); p += n; } p++;
    // LZW decode
    const clear = 1 << minCode, eoi = clear + 1; let size = minCode + 1, dict = [], prev = null, bit = 0;
    const reset = () => { dict = []; for (let i = 0; i < clear; i++) dict[i] = [i]; dict[clear] = []; dict[eoi] = null; size = minCode + 1; prev = null; };
    reset(); const out = [];
    while (true) {
      let code = 0; for (let i = 0; i < size; i++) { code |= ((data[(bit >> 3)] >> (bit & 7)) & 1) << i; bit++; }
      if (code === clear) { reset(); continue; } if (code === eoi) break;
      let entry; if (code < dict.length && dict[code]) entry = dict[code]; else entry = [...prev, prev[0]];
      out.push(...entry);
      if (prev) { dict.push([...prev, entry[0]]); if (dict.length === (1 << size) && size < 12) size++; }
      prev = entry;
    }
    const before = canvas.slice();
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      const ix = out[j * w + i]; if (ix === gce.t) continue;
      const o = ((y + j) * W + x + i) * 4; canvas[o] = ct[ix * 3]; canvas[o + 1] = ct[ix * 3 + 1]; canvas[o + 2] = ct[ix * 3 + 2]; canvas[o + 3] = 255;
    }
    frames.push({ data: canvas.slice(), delay: gce.delay });
    if (gce.disposal === 2) for (let j = 0; j < h; j++) canvas.fill(0, ((y + j) * W + x) * 4, ((y + j) * W + x + w) * 4);
    if (gce.disposal === 3) canvas.set(before);
  }
  return { W, H, frames, loop };
}

const frame = (w, h, fn, delay = 100) => {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data.set(fn(x, y), (y * w + x) * 4);
  return { data, delay };
};

test('GIF round trip: frames, timing, transparency and loop', () => {
  const W = 40, H = 30;
  const frames = [
    frame(W, H, (x, y) => (x < 20 ? [255, 0, 0, 255] : [0, 0, 0, 0]), 100),
    frame(W, H, (x, y) => (x < 20 ? [255, 0, 0, 255] : [0, 0, 255, 255]), 50), // adds blue: diff frame
    frame(W, H, (x, y) => (x >= 20 ? [0, 200, 0, 255] : [0, 0, 0, 0]), 70),    // red goes transparent: needs a clear
  ];
  const g = encodeGif(frames, W, H);
  assert.ok(isFormat(g, 'gif'));
  const d = decodeGif(g);
  assert.equal(d.W, W); assert.equal(d.H, H); assert.equal(d.loop, 0);
  assert.deepEqual(d.frames.map((f) => f.delay), [100, 50, 70]);
  const px = (f, x, y) => Array.from(d.frames[f].data.subarray((y * W + x) * 4, (y * W + x) * 4 + 4));
  assert.deepEqual(px(0, 5, 5), [255, 0, 0, 255]);
  assert.equal(px(0, 30, 5)[3], 0);
  assert.deepEqual(px(1, 30, 5), [0, 0, 255, 255]);
  assert.equal(px(2, 5, 5)[3], 0, 'cleared where it became transparent');
  assert.deepEqual(px(2, 30, 5), [0, 200, 0, 255]);
});

test('GIF palette keeps many colors close, and dithering still decodes', () => {
  const W = 64, H = 64;
  const grad = frame(W, H, (x, y) => [x * 4, y * 4, 128, 255]);
  for (const dither of [false, true]) {
    const d = decodeGif(encodeGif([grad], W, H, { dither }));
    let err = 0;
    for (let i = 0; i < W * H * 4; i += 4) err += Math.abs(d.frames[0].data[i] - grad.data[i]) + Math.abs(d.frames[0].data[i + 1] - grad.data[i + 1]);
    assert.ok(err / (W * H * 2) < 8, `average error ${err / (W * H * 2)}`);
  }
});

test('encodeGifToFit shrinks the palette until it fits', () => {
  const W = 96, H = 96, frames = [];
  for (let k = 0; k < 12; k++) frames.push(frame(W, H, (x, y) => [(x * 7 + k * 31) & 255, (y * 5 + k * 17) & 255, (x * y + k) & 255, 255], 60));
  const big = encodeGif(frames, W, H).length;
  const fit = encodeGifToFit(frames, W, H, Math.floor(big * 0.7));
  assert.ok(fit.fits && fit.bytes.length <= big * 0.7 && fit.colors < 256);
});

test('resize: exact 4x reduction, premultiplied edges, padding', () => {
  const img = frame(8, 8, (x, y) => (x < 4 ? [255, 0, 0, 255] : [0, 0, 255, 0]));
  const r = resizeImage({ w: 8, h: 8, data: img.data }, 2, 2);
  assert.deepEqual(Array.from(r.data.subarray(0, 4)), [255, 0, 0, 255]);
  assert.equal(r.data[7], 0); // transparent stays transparent, no blue fringe
  const half = resizeImage({ w: 8, h: 8, data: img.data }, 1, 1);
  assert.deepEqual(Array.from(half.data.subarray(0, 3)), [255, 0, 0]); // color not darkened by the transparent half
  const sq = padSquare({ w: 4, h: 2, data: new Uint8ClampedArray(32).fill(255) });
  assert.equal(sq.w, 4); assert.equal(sq.data[3], 0); assert.equal(sq.data[(1 * 4) * 4 + 3], 255);
});

test('reduceFrames keeps the total time', () => {
  const frames = Array.from({ length: 90 }, (_, i) => ({ i, delay: 30 }));
  const r = reduceFrames(frames, 60);
  assert.equal(r.length, 60);
  assert.equal(r.reduce((s, f) => s + f.delay, 0), 2700);
});

test('flash detection', () => {
  const W = 20, H = 20, white = frame(W, H, () => [255, 255, 255, 255], 100), black = frame(W, H, () => [0, 0, 0, 255], 100);
  const strobe = [white, black, white, black, white, black, white, black, white, black];
  assert.ok(flashesPerSecond(strobe, W, H) >= 4);
  const slow = [white, black].map((f) => ({ ...f, delay: 600 }));
  assert.ok(flashesPerSecond([...slow, ...slow], W, H) <= 3);
  const still = [white, white, white];
  assert.equal(flashesPerSecond(still, W, H), 0);
});

test('export checks', () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
  const ok = checkExport('badge', 'manual', [72, 36, 18].map((s) => ({ size: s, w: s, h: s, bytes: png })));
  assert.ok(ok.every((c) => c.level !== 'fail'));
  const tooBig = checkExport('badge', 'manual', [{ size: 72, w: 72, h: 72, bytes: new Uint8Array(30 * KB).fill(0x89) }]);
  assert.ok(tooBig.some((c) => c.level === 'fail' && /over the 25.0 KB/.test(c.text)));
  const gif = new Uint8Array([0x47, 0x49, 0x46, 0x38]);
  const anim = checkExport('animated', 'manual', [{ size: 112, w: 112, h: 112, bytes: gif }], { frames: Array.from({ length: 61 }, () => ({ delay: 10 })), flashes: 5 });
  assert.ok(anim.some((c) => /61 frames/.test(c.text)));
  assert.ok(anim.some((c) => /shorter than 0.02/.test(c.text)));
  assert.ok(anim.some((c) => /Flashes/.test(c.text)));
  assert.equal(fileNameFor('my hype!', 'emote', 56, 'manual'), 'my_hype_56.png');
  assert.equal(fileNameFor('LUL', 'animated', 112, 'auto'), 'LUL.gif');
  assert.equal(TARGETS.badge.sizes.join(), '72,36,18');
});
