import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accelFromEvent, normalizeAccel, accelLabel, shortcutOwner, validAccel, cleanWorkspace, WORKSPACES, TOUR, TIPS, buildReport, issueUrl, redact } from '../renderer/learn.js';

const ev = (key, code, mods = {}) => ({ key, code, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...mods });

test('key presses become Electron accelerators', () => {
  assert.equal(accelFromEvent(ev('k', 'KeyK', { ctrlKey: true, shiftKey: true })), 'CmdOrCtrl+Shift+K');
  assert.equal(accelFromEvent(ev('5', 'Digit5', { ctrlKey: true })), 'CmdOrCtrl+5');
  assert.equal(accelFromEvent(ev('F7', 'F7')), 'F7');
  assert.equal(accelFromEvent(ev('ArrowUp', 'ArrowUp', { altKey: true })), 'Alt+Up');
  assert.equal(accelFromEvent(ev('Shift', 'ShiftLeft', { shiftKey: true })), null);
  assert.equal(accelFromEvent(ev(',', 'Comma', { ctrlKey: true })), 'CmdOrCtrl+,');
});

test('accelerators compare regardless of how they are written', () => {
  assert.equal(normalizeAccel('Shift+CmdOrCtrl+alt+k'), 'CmdOrCtrl+Alt+Shift+K');
  assert.equal(normalizeAccel('Ctrl+L'), 'CmdOrCtrl+L');
  assert.equal(accelLabel('CmdOrCtrl+Shift+Z'), 'Ctrl+Shift+Z');
  const cmds = [{ id: 'a', accel: 'CmdOrCtrl+Shift+K' }, { id: 'b', accel: 'F7' }];
  assert.equal(shortcutOwner(cmds, 'Shift+CmdOrCtrl+K', 'x').id, 'a');
  assert.equal(shortcutOwner(cmds, 'CmdOrCtrl+Shift+K', 'a'), null);
  assert.ok(validAccel('CmdOrCtrl+Alt+Y') && validAccel('F12') && validAccel('CmdOrCtrl+,'));
  assert.ok(!validAccel('CmdOrCtrl+') && !validAccel('Hyper+K'));
});

test('workspaces are cleaned and the built-ins are complete', () => {
  const w = cleanWorkspace({ id: 'x', name: 'Mine', panel: 9999, split: -1, dockTab: 'nope', rulers: 1 });
  assert.equal(w.panel, 520); assert.equal(w.split, 0.25); assert.equal(w.dockTab, 'history'); assert.equal(w.rulers, true);
  for (const b of WORKSPACES) assert.deepEqual(cleanWorkspace(b).panel, b.panel);
  assert.equal(TOUR.length, 5);
  assert.ok(Object.values(TIPS).every(([t, x]) => t && x.length > 20));
});

test('problem reports leave out personal details', () => {
  const r = buildReport({ what: 'Crashed opening C:\\Users\\Jeremy\\Pictures\\cat.png', info: { OS: 'win32' }, docs: ['800×600'], log: ['warn /home/jeremy/x failed', 'mail me@site.com'] });
  assert.ok(!r.includes('Jeremy') && !r.includes('jeremy') && !r.includes('me@site.com'));
  assert.match(r, /## System[\s\S]*OS: win32/);
  const url = issueUrl('resrge', 'strata', 'Bug', 'x'.repeat(9000));
  assert.ok(url.startsWith('https://github.com/resrge/strata/issues/new?title=Bug&body='));
  assert.ok(url.length < 16000);
  assert.equal(redact('/Users/sam/a.png'), '/Users/…/a.png');
});
