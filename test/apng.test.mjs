// 0.17.1: APNG encoder, Discord targets, fps limiting, Trim to Content's rectangle.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { encodeApng, encodeApngToFit, isApng } from '../renderer/apng.js';
import { checkExport, limitFps, minDelay, trimRect, fileNameFor, targetsFor, validEmojiName, TARGETS, KB } from '../renderer/emotes.js';

const CRC = (() => { const t = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t.push(c >>> 0); } return t; })();
const crc = (b) => { let c = 0xffffffff; for (const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const u32 = (b, o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
const u16 = (b, o) => (b[o] << 8) | b[o + 1];

function unfilter(raw, w, h, bpp) {
  const stride = w * bpp, out = new Uint8Array(w * h * bpp);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    for (let i = 0; i < stride; i++) {
      const x = raw[y * (stride + 1) + 1 + i];
      const a = i >= bpp ? out[y * stride + i - bpp] : 0, b = y ? out[(y - 1) * stride + i] : 0, c = i >= bpp && y ? out[(y - 1) * stride + i - bpp] : 0;
      let p = 0;
      if (f === 1) p = a; else if (f === 2) p = b; else if (f === 3) p = (a + b) >> 1;
      else if (f === 4) { const q = a + b - c, pa = Math.abs(q - a), pb = Math.abs(q - b), pc = Math.abs(q - c); p = pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      out[y * stride + i] = (x + p) & 255;
    }
  }
  return out;
}

// A minimal APNG decoder (blend source, dispose none — what the encoder writes).
function decodeApng(b) {
  assert.deepEqual([...b.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  let o = 8, W, H, type, plte, trns, seqs = [], frames = [], cur = null, idat = [], loop = null, numFrames = 0;
  const canvas = () => new Uint8ClampedArray(W * H * 4);
  let screen;
  const flush = () => {
    if (!cur) return;
    const bpp = type === 3 ? 1 : 4;
    const px = unfilter(zlib.inflateSync(Buffer.concat(cur.data)), cur.w, cur.h, bpp);
    for (let y = 0; y < cur.h; y++) for (let x = 0; x < cur.w; x++) {
      const d = ((cur.y + y) * W + cur.x + x) * 4;
      if (type === 3) { const i = px[y * cur.w + x]; screen[d] = plte[i * 3]; screen[d + 1] = plte[i * 3 + 1]; screen[d + 2] = plte[i * 3 + 2]; screen[d + 3] = trns && i < trns.length ? trns[i] : 255; }
      else for (let c = 0; c < 4; c++) screen[d + c] = px[(y * cur.w + x) * 4 + c];
    }
    frames.push({ data: screen.slice(), delay: cur.delay, rect: { x: cur.x, y: cur.y, w: cur.w, h: cur.h } });
    cur = null;
  };
  while (o < b.length) {
    const len = u32(b, o), t = String.fromCharCode(...b.subarray(o + 4, o + 8)), data = b.subarray(o + 8, o + 8 + len);
    assert.equal(u32(b, o + 8 + len), crc(b.subarray(o + 4, o + 8 + len)), `CRC of ${t}`);
    if (t === 'IHDR') { W = u32(data, 0); H = u32(data, 4); type = data[9]; screen = canvas(); }
    else if (t === 'PLTE') plte = data;
    else if (t === 'tRNS') trns = data;
    else if (t === 'acTL') { numFrames = u32(data, 0); loop = u32(data, 4); }
    else if (t === 'fcTL') { flush(); seqs.push(u32(data, 0)); cur = { w: u32(data, 4), h: u32(data, 8), x: u32(data, 12), y: u32(data, 16), delay: (u16(data, 20) / (u16(data, 22) || 100)) * 1000, data: [] }; assert.equal(data[24], 0); assert.equal(data[25], 0); }
    else if (t === 'IDAT') { if (cur) cur.data.push(Buffer.from(data)); else idat.push(Buffer.from(data)); }
    else if (t === 'fdAT') { seqs.push(u32(data, 0)); cur.data.push(Buffer.from(data.subarray(4))); }
    else if (t === 'IEND') { flush(); if (!numFrames && idat.length) { cur = { x: 0, y: 0, w: W, h: H, delay: 0, data: idat }; flush(); } }
    o += 12 + len;
  }
  seqs.forEach((s, i) => assert.equal(s, i, 'sequence numbers'));
  return { W, H, type, frames, loop, numFrames };
}

function scene(w, h, n) { // a soft-edged dot moving over transparency
  return Array.from({ length: n }, (_, k) => {
    const data = new Uint8ClampedArray(w * h * 4), cx = 6 + k * 3, cy = h / 2;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const d = Math.hypot(x - cx, y - cy), a = Math.max(0, Math.min(1, 5 - d));
      const i = (y * w + x) * 4;
      if (a > 0) { data[i] = 240; data[i + 1] = 180 - k * 10; data[i + 2] = 40; data[i + 3] = Math.round(a * 255); }
    }
    return { data, delay: 40 + k };
  });
}

test('APNG round trip: full color, soft alpha, exact timing, changed-area frames', async () => {
  const w = 40, h = 20, frames = scene(w, h, 6);
  const bytes = await encodeApng(frames, w, h, { loop: 0 });
  assert.ok(isApng(bytes));
  const d = decodeApng(bytes);
  assert.equal(d.type, 6);
  assert.equal(d.numFrames, 6);
  assert.equal(d.loop, 0);
  assert.equal(d.frames.length, 6);
  d.frames.forEach((f, k) => {
    assert.equal(Math.round(f.delay), 40 + k);
    for (let i = 0; i < w * h * 4; i += 4) {
      if (frames[k].data[i + 3] === 0) assert.equal(f.data[i + 3], 0);
      else assert.deepEqual([...f.data.subarray(i, i + 4)], [...frames[k].data.subarray(i, i + 4)]);
    }
  });
  // later frames store only the area that changed
  assert.deepEqual(d.frames[0].rect, { x: 0, y: 0, w, h });
  for (const f of d.frames.slice(1)) assert.ok(f.rect.w < 20 && f.rect.h <= 11, JSON.stringify(f.rect));
  const still = await encodeApng([frames[0]], w, h);
  assert.equal(isApng(still), false);
  assert.equal(decodeApng(still).frames.length, 1);
});

test('APNG palette mode and fitting', async () => {
  const w = 64, h = 32, frames = scene(w, h, 8);
  const pal = await encodeApng(frames, w, h, { colors: 32 });
  const d = decodeApng(pal);
  assert.equal(d.type, 3);
  assert.equal(d.frames.length, 8);
  for (let i = 0; i < w * h * 4; i += 4) assert.ok(d.frames[0].data[i + 3] === 0 || d.frames[0].data[i + 3] === 255);
  const fit = await encodeApngToFit(frames, w, h, 100000);
  assert.equal(fit.fits, true);
  assert.equal(fit.colors, 0); // full color fits easily
  const tight = await encodeApngToFit(frames, w, h, pal.length + 50);
  assert.ok(tight.colors > 0 && tight.bytes.length <= pal.length + 50);
});

test('fps limits merge quick frames and keep the loop length', () => {
  const frames = Array.from({ length: 10 }, () => ({ delay: 10 })); // 100 fps
  const out = limitFps(frames, 17);
  assert.ok(out.every((f) => f.delay >= 17));
  assert.equal(out.reduce((s, f) => s + f.delay, 0), 100);
  assert.equal(minDelay(TARGETS.dStickerAnim), 17);
  assert.equal(minDelay(TARGETS.animated), 20);
  assert.equal(minDelay(TARGETS.dSticker), 0);
  assert.deepEqual(limitFps([{ delay: 50 }, { delay: 50 }], 17), [{ delay: 50 }, { delay: 50 }]);
});

test('Discord checks: sticker size, fps, emoji names and limits', async () => {
  assert.deepEqual(targetsFor('discord'), ['dEmoji', 'dEmojiAnim', 'dSticker', 'dStickerAnim']);
  const bytes = await encodeApng(scene(32, 32, 3), 32, 32);
  const sticker = { name: 'cat.png', size: 320, w: 320, h: 320, bytes };
  let c = checkExport('dStickerAnim', 'manual', [sticker], { frames: [{ delay: 10 }, { delay: 40 }, { delay: 40 }] });
  assert.ok(c.some((x) => x.level === 'fail' && /60 fps/.test(x.text)), JSON.stringify(c));
  c = checkExport('dStickerAnim', 'manual', [sticker], { frames: [{ delay: 20 }, { delay: 40 }, { delay: 40 }] });
  assert.equal(c.filter((x) => x.level === 'fail').length, 0, JSON.stringify(c));
  assert.ok(!c.some((x) => /flash/i.test(x.text)));
  c = checkExport('dStickerAnim', 'manual', [{ ...sticker, w: 300, h: 300 }], { frames: [{ delay: 40 }, { delay: 40 }] });
  assert.ok(c.some((x) => x.level === 'fail' && /exactly 320/.test(x.text)));
  c = checkExport('dStickerAnim', 'manual', [{ ...sticker, bytes: new Uint8Array(600 * KB).fill(1) }], { frames: [] });
  assert.ok(c.some((x) => x.level === 'fail' && /Not saved as APNG/.test(x.text)));
  assert.ok(c.some((x) => x.level === 'fail' && /512/.test(x.text)));
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]);
  c = checkExport('dEmoji', 'manual', [{ name: 'a.png', size: 128, w: 128, h: 128, bytes: png }]);
  assert.ok(c.some((x) => x.level === 'warn' && /2–32/.test(x.text)));
  c = checkExport('dEmoji', 'manual', [{ name: 'catJam.png', size: 128, w: 128, h: 128, bytes: png }]);
  assert.ok(c.some((x) => x.level === 'ok' && x.text === 'Emoji name: :catJam:'));
  assert.equal(fileNameFor('cat-jam', 'dEmoji', 128, 'manual'), 'cat_jam.png');
  assert.equal(fileNameFor('cat-jam', 'dStickerAnim', 320, 'manual'), 'cat_jam.png');
  assert.equal(fileNameFor('cat-jam', 'animated', 112, 'manual'), 'cat-jam_112.gif');
  assert.ok(validEmojiName('ok_2') && !validEmojiName('x') && !validEmojiName('a-b'));
});

test('Trim to Content rectangle: square, tight, ratio, padding', () => {
  const b = { x: 250, y: 60, w: 140, h: 240 }; // a tall cat in a 640×360 canvas
  assert.deepEqual(trimRect(b, 'square', 0), { x: 200, y: 60, w: 240, h: 240 });
  assert.deepEqual(trimRect(b, 'square', 10), { x: 190, y: 50, w: 260, h: 260 });
  assert.deepEqual(trimRect(b, 'tight', 2), { x: 248, y: 58, w: 144, h: 244 });
  const r = trimRect(b, '16:9', 0);
  assert.equal(r.h, 240);
  assert.equal(r.w, Math.round(240 * 16 / 9));
});
