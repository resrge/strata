// 0.19: Layer › Animate motion math.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PRESETS, motionFrames, affineFor, compose, invert, apply, mappedBox, fitInside, planMotion, pivotOf } from '../renderer/animate.js';

const box = { x: 40, y: 40, w: 100, h: 120 };
const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} vs ${b}`);

test('affine maps turn and scale around the pivot, and invert exactly', () => {
  const pivot = [90, 160];
  const m = affineFor({ dx: 5, dy: -10, sx: 1.5, sy: 0.5, rot: 30, op: 1 }, pivot);
  const [px, py] = apply(m, ...pivot);
  close(px, 95); close(py, 150); // the pivot only moves by (dx, dy)
  const inv = invert(m);
  for (const [x, y] of [[0, 0], [40, 40], [140, 160], [77, 3]]) {
    const [u, v] = apply(inv, ...apply(m, x, y));
    close(u, x, 1e-4); close(v, y, 1e-4);
  }
  const id = compose(m, inv);
  [1, 0, 0, 0, 1, 0].forEach((v, i) => close(id[i], v, 1e-9));
});

test('every preset loops cleanly and stays sane', () => {
  for (const [id, p] of Object.entries(PRESETS)) {
    const f = motionFrames(id, {}, box);
    assert.equal(f.length, p.frames, id);
    for (const fr of f) {
      assert.ok(fr.sx > 0 && fr.sy > 0 && fr.op >= 0 && fr.op <= 1, id);
      assert.ok(fr.delay >= 10, id);
    }
    if (p.loop) {
      // the frame after the last is the first; t = 0 is the rest pose (bounce: landed and squashed; spin: any angle)
      const first = f[0];
      if (id === 'bounce') { close(first.dy, 0); assert.ok(first.sx > 1 && first.sy < 1, 'bounce starts squashed on the floor'); }
      else if (id !== 'spin') { close(first.dx, 0); close(first.dy, 0); close(first.sx, 1); close(first.sy, 1); }
    }
  }
  const pop = motionFrames('pop', {}, box);
  assert.equal(pop.at(-1).delay, PRESETS.pop.hold);
  close(pop.at(-1).sx, 1, 1e-6);
  assert.ok(Math.max(...pop.map((f) => f.sx)) > 1.05, 'pop overshoots');
  const bounce = motionFrames('bounce', { strength: 2 }, box);
  assert.ok(Math.min(...bounce.map((f) => f.dy)) < -0.4 * box.h, 'strength makes it jump higher');
  assert.deepEqual(pivotOf('bounce', box), [90, 160]);
});

test('custom motion goes from start to end, eased, with ping-pong', () => {
  const f = motionFrames('custom', { frames: 5, delay: 80, custom: { from: { dx: 0, scale: 100, op: 0 }, to: { dx: 100, scale: 200, op: 100 }, easing: 'linear', pingpong: 1 } }, box);
  assert.equal(f.length, 8); // 5 forward + 3 back
  close(f[0].dx, 0); close(f[4].dx, 100); close(f[2].dx, 50); close(f[4].sx, 2); close(f[0].op, 0); close(f[4].op, 1);
  close(f[5].dx, f[3].dx);
  assert.ok(f.every((x) => x.delay === 80));
});

test('keep inside the canvas shrinks and moves the motion when it would leave', () => {
  const W = 200, H = 200;
  const plan = planMotion('spin', { keepInside: true }, { x: 0, y: 0, w: 200, h: 200 }, W, H);
  for (const f of plan) {
    const r = mappedBox(f.map, { x: 0, y: 0, w: 200, h: 200 });
    assert.ok(r.x0 >= -0.01 && r.y0 >= -0.01 && r.x1 <= W + 0.01 && r.y1 <= H + 0.01, JSON.stringify(r));
    assert.ok(f.inverse && f.box.x1 > f.box.x0);
  }
  const g = fitInside([[1, 0, 0, 0, 1, 0]], box, 400, 400);
  assert.deepEqual(g, [1, 0, 0, 0, 1, 0]); // already inside: untouched
  const free = planMotion('spin', { keepInside: false }, { x: 0, y: 0, w: 200, h: 200 }, W, H);
  assert.ok(free.some((f) => { const r = mappedBox(f.map, { x: 0, y: 0, w: 200, h: 200 }); return r.x0 < -1; }));
});
