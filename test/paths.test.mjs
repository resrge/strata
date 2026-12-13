// Path geometry and path-based selection / fill.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Engine } from '../renderer/engine.js';
import { rectPath, ellipsePath, roundRectPath, polygonPath, linePath, flatten, pathBounds, insertAnchor, hitPoint, hitSegment, translatePath, pathFromOutline } from '../renderer/paths.js';

const bytes = readFileSync(new URL('../renderer/strata.wasm', import.meta.url));

test('shape geometry', () => {
  const e = ellipsePath(50, 40, 30, 20);
  const b = pathBounds(e);
  assert.ok(Math.abs(b.x - 20) < 0.1 && Math.abs(b.w - 60) < 0.1 && Math.abs(b.h - 40) < 0.1);
  // a flattened circle stays within 0.1% of the true radius
  for (const { pts } of flatten(ellipsePath(0, 0, 100, 100), 0.1))
    for (let i = 0; i < pts.length; i += 2) assert.ok(Math.abs(Math.hypot(pts[i], pts[i + 1]) - 100) < 0.1);
  const rr = pathBounds(roundRectPath(10, 10, 80, 40, 12));
  assert.deepEqual([rr.x, rr.y, rr.w, rr.h].map(Math.round), [10, 10, 80, 40]);
  assert.equal(polygonPath(0, 0, 10, 6).subpaths[0].pts.length, 6);
  assert.equal(polygonPath(0, 0, 10, 5, 50).subpaths[0].pts.length, 10);
  const l = pathBounds(linePath(0, 0, 100, 0, 6));
  assert.ok(Math.abs(l.h - 6) < 1e-6);
});

test('inserting an anchor keeps the curve the same', () => {
  const e = ellipsePath(0, 0, 50, 50);
  const split = insertAnchor(e, 0, 1, 0.3);
  assert.equal(split.subpaths[0].pts.length, 5);
  const a = flatten(e, 0.05)[0].pts, b = flatten(split, 0.05)[0].pts;
  for (let i = 0; i < b.length; i += 2) assert.ok(Math.abs(Math.hypot(b[i], b[i + 1]) - 50) < 0.1);
  assert.ok(a.length > 0);
});

test('hit testing', () => {
  const r = rectPath(10, 10, 100, 50);
  assert.deepEqual(hitPoint(r, 111, 9, 4), { si: 0, ai: 1, part: 'anchor' });
  const s = hitSegment(r, 60, 12, 4);
  assert.equal(s.seg, 0);
  assert.equal(hitSegment(r, 60, 35, 4), null);
  assert.equal(pathBounds(translatePath(r, 5, -5)).x, 15);
});

test('path selection, fill, and selection -> path', async () => {
  const e = await Engine.load(bytes);
  e.newDocument(200, 120);
  const id = e.createLayer();
  e.setOrder([id]);
  // a ring: two subpaths, even-odd leaves the hole unselected
  const ring = { subpaths: [...ellipsePath(100, 60, 50, 50).subpaths, ...ellipsePath(100, 60, 20, 20).subpaths] };
  e.selectPaths(flatten(ring));
  assert.equal(e.x.sel_at(100, 60), 0);
  assert.equal(e.x.sel_at(100, 25), 255);
  assert.equal(e.x.sel_at(10, 10), 0);
  // the selection traced back into a path, then re-selected, covers the same pixels
  const traced = pathFromOutline(e.selectionOutline(), 0.8);
  assert.equal(traced.subpaths.length, 2);
  e.deselect();
  e.fillPaths(id, flatten(rectPath(20, 20, 40, 30)), [255, 0, 0]);
  e.compositeAll();
  const px = (x, y) => Array.from(e.outputPixels().slice((y * 200 + x) * 4, (y * 200 + x) * 4 + 4));
  assert.deepEqual(px(30, 30), [255, 0, 0, 255]);
  assert.deepEqual(px(70, 30), [0, 0, 0, 0]);
  e.selectPaths(flatten(traced));
  assert.ok(e.x.sel_at(100, 25) > 200 && e.x.sel_at(100, 60) < 50);
});
