// 0.18: Home screen templates are well-formed and build valid shapes, text and styles.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TEMPLATES, TEMPLATE_GROUPS, QUICK_SIZES, geoPath, textProps, fxFrom, rgb } from '../renderer/templates.js';
import { pathBounds } from '../renderer/paths.js';
import { TARGETS } from '../renderer/emotes.js';

const DEFAULT_FX = () => ({
  shadow: { on: false, color: [0, 0, 0], opacity: 75, angle: 120, distance: 8, spread: 0, size: 10 },
  glow: { on: false, color: [255, 238, 170], opacity: 75, spread: 0, size: 18 },
  stroke: { on: false, color: [0, 0, 0], opacity: 100, size: 3, position: 'outside' },
  overlay: { on: false, color: [255, 0, 0], opacity: 100 },
});
const hex = /^#[0-9a-f]{6}$/i;

test('every template is well-formed', () => {
  const ids = new Set();
  const groups = new Set(TEMPLATE_GROUPS.map(([id]) => id));
  for (const t of TEMPLATES) {
    assert.ok(!ids.has(t.id), `duplicate ${t.id}`);
    ids.add(t.id);
    assert.ok(groups.has(t.group), `${t.id}: group`);
    assert.ok(t.w >= 16 && t.h >= 16 && t.w <= 8000 && t.h <= 8000, `${t.id}: size`);
    if (t.target) assert.ok(TARGETS[t.target], `${t.id}: target ${t.target}`);
    assert.ok(t.layers.length >= 1);
    for (const L of t.layers) {
      assert.ok(['grad', 'fill', 'shape', 'text', 'empty'].includes(L.k), `${t.id}: kind ${L.k}`);
      if (L.opacity !== undefined) assert.ok(L.opacity > 0 && L.opacity <= 1);
      if (L.k === 'grad') { assert.match(L.c0, hex); assert.match(L.c1, hex); }
      if (L.k === 'shape') {
        const b = pathBounds(geoPath(L.geo));
        assert.ok(b && b.w > 0 && b.h > 0, `${t.id}/${L.name}: empty shape`);
        assert.ok(b.x < t.w && b.y < t.h && b.x + b.w > 0 && b.y + b.h > 0, `${t.id}/${L.name}: off the canvas`);
        if (L.fill) assert.match(L.fill, hex);
        if (L.stroke) { assert.match(L.stroke.color, hex); assert.ok(L.stroke.width > 0); }
      }
      if (L.k === 'text') {
        const p = textProps(L);
        assert.ok(p.content.trim() && p.size > 0);
        assert.ok(p.x >= 0 && p.x <= t.w && p.y > 0 && p.y <= t.h, `${t.id}: text anchor inside`);
        assert.equal(p.color.length, 3);
      }
      if (L.fx) {
        const fx = fxFrom(L.fx, DEFAULT_FX);
        for (const [k, v] of Object.entries(L.fx)) {
          assert.ok(fx[k], `${t.id}: unknown effect ${k}`);
          assert.equal(fx[k].on, true);
          if (v.color) assert.deepEqual(fx[k].color, rgb(v.color));
        }
      }
    }
  }
  for (const [label, w, h] of QUICK_SIZES) assert.ok(label && w > 0 && h > 0);
});

test('a webcam frame is a ring (outer and inner outline)', () => {
  const p = geoPath(['frame', 0, 0, 100, 60, 10, 12]);
  assert.equal(p.subpaths.length, 2);
  const b = pathBounds({ subpaths: [p.subpaths[1]] });
  assert.ok(Math.abs(b.x - 10) < 0.01 && Math.abs(b.w - 80) < 0.01);
});
