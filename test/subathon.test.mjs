import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseGoals, progress, subathonTemplate, SUB_LAYOUTS, SUB_THEMES } from '../renderer/subathon.js';

test('goal lines are read in the ways people type them', () => {
  const g = parseGoals('50 Face reveal\n100 - Spicy noodles\n1,000: 24h stream\n2k | Tattoo\n$500 Charity\nJust a note');
  assert.deepEqual(g.map((x) => x.at), [50, 100, 1000, 2000, 500, null]);
  assert.equal(g[1].text, 'Spicy noodles');
  assert.equal(g[5].text, 'Just a note');
});

test('progress toward the next goal', () => {
  const g = parseGoals('25 A\n50 B\n100 C');
  const p = progress(g, 37);
  assert.equal(p.done.length, 1); assert.equal(p.next.text, 'B'); assert.ok(Math.abs(p.frac - 12 / 25) < 1e-9);
  assert.equal(progress(g, 150).next, null);
  assert.equal(progress(g, 0).frac, 0);
});

test('every layout and style builds editable layers that fit the canvas', () => {
  for (const [layout] of SUB_LAYOUTS) for (const theme of Object.keys(SUB_THEMES)) {
    const t = subathonTemplate({ layout, theme, current: 60 });
    assert.ok(t.w > 0 && t.h > 0 && t.layers.length > 3, layout);
    for (const L of t.layers) {
      if (L.k === 'shape' && (L.geo[0] === 'round')) {
        const [, x, y, w, h] = L.geo;
        assert.ok(x >= 0 && y >= 0 && x + w <= t.w + 0.5 && y + h <= t.h + 0.5, `${layout} ${L.name} inside`);
      }
      if (L.k === 'text') assert.ok(L.size >= 14 && L.content.length, `${layout} ${L.name}`);
    }
  }
});

test('reached goals are ticked and the bar fill follows the count', () => {
  const list = subathonTemplate({ layout: 'list', goals: '10 A\n20 B', current: 15 });
  assert.equal(list.layers.find((l) => l.name === 'Goal 1 count').content, '✓');
  assert.equal(list.layers.find((l) => l.name === 'Goal 2 count').content, '20');
  const half = subathonTemplate({ layout: 'bar', goals: '100 A', current: 50 }).layers.find((l) => l.name === 'Bar fill');
  const track = subathonTemplate({ layout: 'bar', goals: '100 A', current: 50 }).layers.find((l) => l.name === 'Bar track');
  assert.ok(Math.abs(half.geo[3] - track.geo[3] / 2) <= 1);
  assert.equal(subathonTemplate({ layout: 'bar', goals: '100 A', current: 0 }).layers.find((l) => l.name === 'Bar fill'), undefined);
  assert.equal(subathonTemplate({ layout: 'list', accent: '#123456' }).layers[1].fill, '#123456');
});
