// 0.16: pixels outside the canvas, and ruler / snapping helpers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { trimOff, clipToCanvas, mergeImages, shiftImage } from '../renderer/offcanvas.js';
import { Snapper, boxLines, niceStep, toUnit, fromUnit } from '../renderer/guides.js';

const solid = (x, y, w, h, v = 255) => ({ x, y, w, h, data: new Uint8ClampedArray(w * h * 4).fill(v) });

test('trimOff keeps only what is outside the canvas, trimmed', () => {
  const off = trimOff(solid(-10, 5, 30, 10), 100, 100); // straddles the left edge
  assert.deepEqual([off.x, off.y, off.w, off.h], [-10, 5, 10, 10]);
  assert.equal(trimOff(solid(10, 10, 20, 20), 100, 100), null); // fully inside: nothing hidden
  const ring = trimOff(solid(-5, -5, 110, 110), 100, 100); // bigger than the canvas on all sides
  assert.deepEqual([ring.x, ring.y, ring.w, ring.h], [-5, -5, 110, 110]);
  const mid = ((5 + 50) * 110 + 5 + 50) * 4 + 3; // a pixel inside the canvas is cleared
  assert.equal(ring.data[mid], 0);
  assert.equal(ring.data[3], 255);
});

test('clipToCanvas and mergeImages', () => {
  const s = shiftImage(trimOff(solid(-10, 5, 30, 10), 100, 100), 20, 0); // the hidden strip moved back in
  const inside = clipToCanvas(s, 100, 100);
  assert.deepEqual([inside.x, inside.y, inside.w, inside.h], [10, 5, 10, 10]);
  assert.equal(trimOff(s, 100, 100), null);
  const m = mergeImages(solid(-20, 0, 5, 5), solid(120, 0, 5, 5));
  assert.deepEqual([m.x, m.w, m.h], [-20, 145, 5]);
  assert.equal(m.data[(2 * 145 + 70) * 4 + 3], 0); // the gap between them is empty
});

test('snapping picks the nearest edge or center within tolerance', () => {
  const s = new Snapper();
  s.setTargets([{ o: 'v', p: 600, kind: 'guide' }, ...boxLines({ x: 0, y: 0, w: 1200, h: 800 }, 'doc')]);
  const r = s.snapMove({ x: 497, y: 100, w: 100, h: 50 }, 7); // right edge at 597 -> 600
  assert.equal(r.dx, 3);
  assert.equal(r.dy, 0);
  const c = s.snapMove({ x: 548, y: 373, w: 100, h: 50 }, 7); // centers 598 / 398 -> 600 / 400
  assert.deepEqual([c.dx, c.dy], [2, 2]);
  const p = s.snapPoint({ x: 1195, y: 3 }, 7);
  assert.deepEqual([p.x, p.y], [1200, 0]);
  s.setTargets([], { spacing: 100, subdivisions: 4 });
  assert.deepEqual(s.snapPoint({ x: 123, y: 52 }, 4), { x: 125, y: 50, lines: s.snapPoint({ x: 123, y: 52 }, 4).lines });
});

test('ruler units and steps', () => {
  assert.equal(toUnit(144, 'in', 72, 0), 2);
  assert.ok(Math.abs(fromUnit(2.54, 'cm', 300, 0) - 300) < 1e-9);
  assert.equal(toUnit(600, 'pct', 72, 1200), 50);
  assert.equal(niceStep(1, 60), 100);
  assert.equal(niceStep(0.03, 60), 2);
});
