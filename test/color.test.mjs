import { test } from 'node:test';
import assert from 'node:assert/strict';
import { colorRange, proofPixels, channelView, channelMask, cmykPercent, rgbToLab } from '../renderer/color.js';

const px = (...cols) => Uint8ClampedArray.from(cols.flatMap((c) => [...c, 255]));

test('channel view and channel mask', () => {
  const d = px([10, 200, 30]);
  channelView(d, 1);
  assert.deepEqual([...d], [200, 200, 200, 255]);
  assert.deepEqual([...channelMask(px([10, 200, 30]), 2)], [30]);
});

test('Color Range: sampled colors and fuzziness', () => {
  const img = px([250, 20, 20], [240, 30, 25], [20, 20, 250], [128, 128, 128]);
  const m = colorRange(img, { mode: 'sampled', samples: [[250, 20, 20]], fuzziness: 40 });
  assert.equal(m[0], 255); assert.ok(m[1] > 200); assert.equal(m[2], 0); assert.equal(m[3], 0);
  const inv = colorRange(img, { mode: 'sampled', samples: [[250, 20, 20]], fuzziness: 40, invert: true });
  assert.equal(inv[0], 0); assert.equal(inv[2], 255);
  assert.ok(colorRange(img, { mode: 'sampled', samples: [[250, 20, 20]], fuzziness: 200 })[3] > 0); // wider takes in more
});

test('Color Range: presets', () => {
  const img = px([230, 30, 30], [30, 200, 40], [30, 60, 220], [245, 245, 245], [10, 10, 10], [224, 172, 140]);
  const pick = (mode) => [...colorRange(img, { mode })];
  assert.ok(pick('reds')[0] > 200 && pick('reds')[1] === 0);
  assert.ok(pick('greens')[1] > 200 && pick('greens')[2] === 0);
  assert.ok(pick('blues')[2] > 200 && pick('blues')[0] === 0);
  assert.ok(pick('highlights')[3] > 200 && pick('highlights')[4] === 0);
  assert.ok(pick('shadows')[4] > 200 && pick('shadows')[3] === 0);
  assert.ok(pick('skin')[5] > 150 && pick('skin')[2] === 0);
});

test('CMYK proof: greys stay grey, saturated RGB dulls and is flagged', () => {
  const d = px([128, 128, 128], [0, 0, 255], [0, 255, 0], [255, 255, 255]);
  const before = [...d];
  proofPixels(d, false);
  const [r, g, b] = d.slice(0, 3);
  assert.ok(Math.max(r, g, b) - Math.min(r, g, b) <= 3 && Math.abs(r - 128) <= 3, 'grey stays grey');
  const lab = (i) => rgbToLab(...(i ? d : before).slice(4, 7));
  const chroma = (l) => Math.hypot(l[1], l[2]);
  assert.ok(chroma(lab(1)) < chroma(lab(0)), 'blue loses chroma');
  assert.ok(d.slice(12, 15).every((v) => v >= 250), 'paper white');
  const w = px([128, 128, 128], [0, 0, 255], [0, 255, 0]);
  proofPixels(w, true, false);
  assert.deepEqual([...w.slice(4, 7)], [128, 128, 128]);
  assert.deepEqual([...w.slice(8, 11)], [128, 128, 128]);
  assert.notDeepEqual([...w.slice(0, 3)], [255, 255, 255]);
});

test('CMYK readout', () => {
  assert.deepEqual(cmykPercent(255, 255, 255), [0, 0, 0, 0]);
  const k = cmykPercent(0, 0, 0);
  assert.ok(k[3] > 60 && k.reduce((a, b) => a + b) <= 300);
});
