import { test } from 'node:test';
import assert from 'node:assert/strict';
import { xfCorners, xfThrough, forwardOf, identityXf, fitContents, resizeContents, freeMatrix, captureXf } from '../renderer/smart.js';

const box = { x: 100, y: 50, w: 200, h: 100 };
const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} vs ${b}`);
const nearPts = (A, B) => A.forEach((p, i) => { near(p.x, B[i].x, 1e-5); near(p.y, B[i].y, 1e-5); });
const mapF = (F, p) => ({ x: F[0] * p.x + F[2] * p.y + F[4], y: F[1] * p.x + F[3] * p.y + F[5] });

test('identity puts the contents where they were', () => {
  nearPts(xfCorners(identityXf(box), box), [{ x: 100, y: 50 }, { x: 300, y: 50 }, { x: 300, y: 150 }, { x: 100, y: 150 }]);
});

test('document changes move smart layers exactly (and stay a free transform when they can)', () => {
  const xf = { mode: 'free', sx: 1.5, sy: 0.8, angle: 0.4, cx: 220, cy: 130 };
  const W = 800, H = 600;
  const cases = {
    crop: [1, 0, 40, 0, 1, 30],                  // engine inverse maps (new -> old)
    imageSize: [0.5, 0, 0, 0, 0.5, 0],
    rotateCW: [0, 1, 0, -1, 0, H],
    rotateCCW: [0, -1, W, 1, 0, 0],
    flipH: [-1, 0, W, 0, 1, 0],
    flipV: [1, 0, 0, 0, -1, H],
    stretch: [0.5, 0, 0, 0, 0.25, 0],
  };
  for (const [name, inv] of Object.entries(cases)) {
    const F = forwardOf(inv);
    const out = xfThrough(xf, box, F);
    nearPts(xfCorners(out, box), xfCorners(xf, box).map((p) => mapF(F, p)));
    if (name !== 'stretch') assert.equal(out.mode, 'free', name);
  }
  const stretched = xfThrough(xf, box, forwardOf(cases.stretch));
  assert.equal(stretched.mode, 'quad'); // a turned box stretched unevenly is no longer a box
});

test('quad and warp points follow too', () => {
  const q = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 12, y: 9 }, { x: 0, y: 10 }];
  const out = xfThrough({ mode: 'quad', q }, box, [2, 0, 0, 2, 5, 5]);
  assert.deepEqual(out.q[2], { x: 29, y: 23 });
  const wp = Array.from({ length: 16 }, (_, i) => ({ x: i, y: i * 2 }));
  assert.deepEqual(xfThrough({ mode: 'warp', wp, base: q }, box, [1, 0, 0, 1, 3, 4]).wp[15], { x: 18, y: 34 });
});

test('Replace Contents fills or fits the old frame', () => {
  const xf = identityXf(box);
  const fill = fitContents(400, 400, box, xf, 'fill');
  const c = xfCorners(fill.xf, fill.box);
  near(Math.hypot(c[1].x - c[0].x, c[1].y - c[0].y), 200); // as wide as the frame
  near((c[0].x + c[2].x) / 2, 200); near((c[0].y + c[2].y) / 2, 100);
  const fit = fitContents(400, 400, box, xf, 'fit');
  const f = xfCorners(fit.xf, fit.box);
  near(Math.hypot(f[3].x - f[0].x, f[3].y - f[0].y), 100); // as tall as the frame
});

test('contents edited to a new size keep their place and scale', () => {
  const xf = { mode: 'free', sx: 2, sy: 2, angle: 0, cx: 200, cy: 100 };
  const r = resizeContents(box, xf, 300, 100);
  near(freeMatrix(r.xf, r.box)[0], 2);
  const cs = xfCorners(r.xf, r.box);
  near((cs[0].x + cs[2].x) / 2, 200);
  near(cs[1].x - cs[0].x, 600);
  assert.deepEqual(Object.keys(captureXf({ mode: 'free', sx: 1, junk: 5 })), ['mode', 'sx']);
});
