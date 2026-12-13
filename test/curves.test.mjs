// Tests for the Curves math.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { curveTable, curvesLut } from '../renderer/adjustments.js';

const I = () => [[0, 0], [255, 255]];

test('identity curve is the identity', () => {
  const t = curveTable(I());
  for (let i = 0; i < 256; i++) assert.ok(Math.abs(t[i] - i) < 1e-9);
});

test('curve passes through its points and stays monotone and in range', () => {
  const pts = [[0, 0], [64, 30], [192, 230], [255, 255]];
  const t = curveTable(pts);
  for (const [x, y] of pts) assert.ok(Math.abs(t[x] - y) < 1e-9);
  for (let i = 1; i < 256; i++) assert.ok(t[i] >= t[i - 1] - 1e-9, `monotone at ${i}`);
  for (let i = 0; i < 256; i++) assert.ok(t[i] >= 0 && t[i] <= 255);
});

test('flat outside the end points; channel curve then master', () => {
  const t = curveTable([[50, 20], [200, 240]]);
  assert.equal(t[0], 20);
  assert.equal(t[255], 240);
  const lut = curvesLut({ rgb: [[0, 255], [255, 0]], r: [[0, 0], [255, 128]], g: I(), b: I() }); // invert master, halve red first
  assert.equal(lut[255], 127);       // red 255 -> 128 -> inverted 127
  assert.equal(lut[256 + 255], 0);   // green 255 -> inverted 0
  assert.equal(lut[512 + 0], 255);
});
