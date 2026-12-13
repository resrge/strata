import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectSky, skyBottom, coverRect } from '../renderer/sky.js';

function scene(w, h, horizon, withCloud) {
  const px = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    if (y < horizon) { px[i] = 90 + y; px[i + 1] = 150 + y / 2; px[i + 2] = 230; }
    else { const n = ((x * 37 + y * 91) % 29) * 3; px[i] = 40 + n; px[i + 1] = 110 + n; px[i + 2] = 50; }
    if (withCloud && y > 10 && y < 18 && x > 20 && x < 40) { px[i] = px[i + 1] = px[i + 2] = 250; }
    px[i + 3] = 255;
  }
  return px;
}

test('finds a blue sky above a textured horizon, clouds included', () => {
  const w = 80, h = 60, m = detectSky(scene(w, h, 30, true), w, h);
  assert.equal(m[5 * w + 5], 255);
  assert.equal(m[14 * w + 30], 255); // the cloud
  assert.equal(m[45 * w + 40], 0);
  assert.ok(Math.abs(skyBottom(m, w, h) - 29) <= 1);
});

test('no sky when the top of the picture is busy', () => {
  const w = 60, h = 40, px = new Uint8ClampedArray(w * h * 4);
  let s = 3;
  const r = () => (((s = (s * 1103515245 + 12345) >>> 0) >>> 16) & 255);
  for (let i = 0; i < w * h; i++) { const n = r() / 2; px[i * 4] = 40 + n; px[i * 4 + 1] = 110 + n / 2; px[i * 4 + 2] = 50; px[i * 4 + 3] = 255; } // foliage
  assert.equal(skyBottom(detectSky(px, w, h), w, h), -1);
});

test('cover fit anchors at the bottom', () => {
  const r = coverRect(100, 50, 200, 200);
  assert.equal(r.h, 200); assert.equal(r.w, 400); assert.equal(r.y, 0); assert.equal(r.x, -100);
});
