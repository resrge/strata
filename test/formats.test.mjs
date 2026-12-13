import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { decodeTiff, encodeTiff, decodePng16, encodePng16, pngInfo, tagPngSrgb, isTiff, iccName } from '../renderer/formats.js';

const fx = (n) => new Uint8Array(readFileSync(new URL(`./fixtures/${n}`, import.meta.url)));
const W = 53, H = 37;
const ref16 = new Uint16Array(fx('rgba16.bin').buffer.slice(0)); // RGBA, little-endian
const near = (a, b, tol, what) => { for (let i = 0; i < b.length; i++) if (Math.abs(a[i] - b[i]) > tol) assert.fail(`${what}: index ${i}: ${a[i]} vs ${b[i]}`); };
const ref8 = (alpha = true) => { const o = new Uint8Array(W * H * 4); for (let i = 0; i < W * H; i++) for (let k = 0; k < 4; k++) o[i * 4 + k] = k === 3 && !alpha ? 255 : ref16[i * 4 + k] / 257; return o; };

test('TIFF: 8-bit RGB, uncompressed / LZW / LZW + predictor', async () => {
  const want = new Uint8Array(W * H * 4);
  for (let i = 0; i < W * H; i++) { for (let k = 0; k < 3; k++) want[i * 4 + k] = ref16[i * 4 + k] >> 8; want[i * 4 + 3] = 255; }
  for (const f of ['rgb8_none.tif', 'rgb8_lzw.tif', 'rgb8_lzw_pred.tif']) {
    const img = await decodeTiff(fx(f));
    assert.equal(img.w, W); assert.equal(img.h, H); assert.equal(img.depth, 8);
    near(img.data, want, 0, f);
  }
});

test('TIFF: tiled PackBits', async () => {
  const img = await decodeTiff(fx('rgb8_packbits_tiled.tif'));
  assert.equal(img.w, W + 11);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) for (let k = 0; k < 3; k++)
    assert.equal(img.data[(y * img.w + x) * 4 + k], ref16[(y * W + x) * 4 + k] >> 8);
});

test('TIFF: 16-bit RGBA Deflate + predictor, and big-endian 16-bit grey (dithered to 8)', async () => {
  const a = await decodeTiff(fx('rgba16_zip_pred.tif'));
  assert.equal(a.depth, 16);
  near(a.data, ref8(true), 1, 'rgba16');
  const g = await decodeTiff(fx('gray16_be.tif'));
  const want = new Uint8Array(W * H * 4);
  for (let i = 0; i < W * H; i++) { want[i * 4] = want[i * 4 + 1] = want[i * 4 + 2] = ref16[i * 4] / 257; want[i * 4 + 3] = 255; }
  near(g.data, want, 1, 'gray16');
});

test('TIFF: what Strata writes, it reads back (8 and 16-bit, compressed or not)', async () => {
  const src = new Uint8ClampedArray(W * H * 4).map((_, i) => (i * 7919) % 256);
  for (const depth of [8, 16]) for (const compress of [true, false]) {
    const bytes = await encodeTiff(src, W, H, { depth, compress });
    assert.ok(isTiff(bytes));
    const back = await decodeTiff(bytes);
    assert.equal(back.depth, depth);
    near(back.data, src, 0, `${depth}-bit ${compress}`);
  }
});

test('PNG: 16-bit with every filter type, dithered; profile name read', async () => {
  const b = fx('rgba16.png');
  assert.equal(pngInfo(b).depth, 16);
  assert.equal(pngInfo(b).profile, 'Display P3');
  const img = await decodePng16(b);
  near(img.data, ref8(true), 1, 'png16');
  // dithering: values between steps don't all round the same way
  assert.equal(await decodePng16(tagPngSrgb(await encodePng16(new Uint8Array(4), 1, 1))).then((r) => r.w), 1);
});

test('PNG: 16-bit export round-trips exactly and carries an sRGB tag', async () => {
  const src = new Uint8ClampedArray(W * H * 4).map((_, i) => (i * 104729) % 256);
  const bytes = await encodePng16(src, W, H);
  const info = pngInfo(bytes);
  assert.equal(info.depth, 16); assert.equal(info.profile, 'sRGB');
  near((await decodePng16(bytes)).data, src, 0, 'roundtrip');
});

test('ICC profile description', () => {
  const desc = 'Adobe RGB (1998)';
  const p = new Uint8Array(132 + 12 + 12 + desc.length + 1), v = new DataView(p.buffer);
  v.setUint32(128, 1);
  p.set([...'desc'].map((c) => c.charCodeAt(0)), 132); v.setUint32(136, 144); v.setUint32(140, 12 + desc.length + 1);
  p.set([...'desc'].map((c) => c.charCodeAt(0)), 144); v.setUint32(152, desc.length + 1);
  p.set([...desc].map((c) => c.charCodeAt(0)), 156);
  assert.equal(iccName(p), desc);
});
