import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextArtboardSpot, canvasFor, fitArtboard, applyAffine, exportNames, buildPdf, formatBytes, ARTBOARD_PRESETS } from '../renderer/artboards.js';

test('artboards line up to the right with a gap', () => {
  assert.deepEqual(nextArtboardSpot([]), { x: 0, y: 0 });
  const boards = [{ x: 0, y: 0, w: 1280, h: 720 }];
  const s = nextArtboardSpot(boards);
  assert.equal(s.x, 1400); assert.equal(s.y, 0);
  assert.deepEqual(canvasFor([...boards, { ...s, w: 1080, h: 1920 }]), { w: 2480, h: 1920 });
  assert.ok(ARTBOARD_PRESETS.every(([id, n, w, h]) => id && n && w > 0 && h > 0));
});

test('fitting a 16:9 design onto 9:16 and back', () => {
  const a = { x: 0, y: 0, w: 1280, h: 720 }, b = { x: 1400, y: 0, w: 1080, h: 1920 };
  const fit = fitArtboard(a, b, 'fit');
  assert.ok(Math.abs(fit[0] - 1080 / 1280) < 1e-9);
  const [cx, cy] = applyAffine(fit, 640, 360);
  assert.ok(Math.abs(cx - 1940) < 1e-9 && Math.abs(cy - 960) < 1e-9); // centres meet
  const fill = fitArtboard(a, b, 'fill');
  assert.ok(Math.abs(fill[0] - 1920 / 720) < 1e-9);
  assert.equal(fitArtboard(a, b, 'keep')[0], 1);
});

test('export file names are safe and unique', () => {
  assert.deepEqual(exportNames([{ name: 'Thumb: v2' }, { name: 'Thumb: v2' }, { name: '' }, { name: 'a/b' }], 'png'), ['Thumb- v2.png', 'Thumb- v2 2.png', 'Artboard.png', 'a-b.png']);
  assert.equal(formatBytes(1536), '1.5 KB');
  assert.equal(formatBytes(3 * 1048576), '3.0 MB');
});

test('PDF has one page per image and a valid cross-reference table', () => {
  const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]);
  const pdf = buildPdf([{ jpeg, w: 10, h: 20, ptW: 72, ptH: 144 }, { jpeg, w: 5, h: 5, ptW: 36, ptH: 36 }], { title: 'T (1)' });
  const text = new TextDecoder('latin1').decode(pdf);
  assert.ok(text.startsWith('%PDF-1.4'));
  assert.match(text, /\/Count 2/);
  assert.match(text, /\/MediaBox \[0 0 72 144\]/);
  assert.match(text, /\/Title \(T \\\(1\\\)\)/);
  const xref = Number(/startxref\n(\d+)/.exec(text)[1]);
  assert.ok(text.slice(xref).startsWith('xref'));
  // every object offset points at "n 0 obj"
  const offs = [...text.slice(xref).matchAll(/(\d{10}) 00000 n/g)].map((m) => Number(m[1]));
  offs.forEach((o, i) => assert.ok(text.slice(o).startsWith(`${i + 1} 0 obj`), `object ${i + 1}`));
});
