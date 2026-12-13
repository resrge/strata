// Learn & settings: first-use tips, the tour, workspaces, shortcut helpers and problem reports.
// Kept free of app state so it can be tested on its own.

/* ---------- first-use tips (shown once per tool) ---------- */

export const TIPS = {
  move: ['Move', 'Drag to move the layer. Turn on Auto-Select to pick up whatever you click. Hold Shift to keep it straight.'],
  marquee: ['Rectangular Marquee', 'Drag a box to select. Shift adds to the selection, Alt takes away. Ctrl+D deselects.'],
  lasso: ['Lasso', 'Draw around something to select it freehand. Let go to close the shape.'],
  quicksel: ['Quick Selection', 'Paint over the thing you want — the selection grows out to its edges. Alt-paint to take parts away.'],
  wand: ['Magic Wand', 'Click a color to select everything like it that touches it. Tolerance sets how alike.'],
  crop: ['Crop', 'Drag the handles, then press Enter. Hold Shift for a square. Pick a ratio in the bar above.'],
  brush: ['Brush', 'Pick a brush from the presets in the bar above — pencils, chalk, spatter and more. [ and ] change the size; Smoothing steadies your lines.'],
  mixer: ['Mixer Brush', 'Blends your color with what\u2019s on the canvas, like wet paint. Turn Load down to 0 to smudge with a dry brush.'],
  eraser: ['Eraser', 'Erases to transparency (or the background color on a locked background). Uses the same brush presets as the Brush.'],
  remove: ['Remove', 'Paint over anything you want gone — a person, a wire, a logo. When you let go, on-device AI fills it in.'],
  spotheal: ['Spot Healing Brush', 'Dab over small spots and specks. Make the brush a little bigger than the spot.'],
  clone: ['Clone Stamp', 'Alt-click where to copy from, then paint where you want it.'],
  text: ['Text', 'Click to type, or drag a box for a paragraph. Ctrl+Enter or clicking away finishes.'],
  pen: ['Pen', 'Click to add points, drag to make curves. Click the first point to close the shape.'],
  bucket: ['Paint Bucket', 'Fills the area you click with the foreground color.'],
  gradient: ['Gradient', 'Drag across the canvas. Pick colors and the style in the bar above.'],
  eyedropper: ['Eyedropper', 'Click to pick a color. Alt-click picks the background color.'],
};

/* ---------- the tour ---------- */

export const TOUR = [
  { target: '#toolbar', title: 'Your tools', text: 'Everything you draw, select and fix with lives here. Tools with a small triangle hide more under a long-press or right-click.' },
  { target: '#tool-options', title: 'Tool options', text: 'Settings for the tool you\u2019re using: brush presets and size, selection modes, crop ratios.' },
  { target: '#layers-panel', title: 'Layers', text: 'Stack images, text and adjustments. Drag to reorder, click the eye to hide, double-click a name to rename.' },
  { target: '#gallery-btn', title: 'Looks & Effects', text: 'One-click fixes and styles: remove a background, blur it, color looks, glows and more.' },
  { target: '#doc-tabs', title: 'Find anything', text: 'Press Ctrl+K to search every command by name, and Ctrl+/ for the shortcut list. Have fun!' },
];

/* ---------- workspaces ---------- */

// panel: right-hand panel width (px); split: share of the panel the Layers list gets (0..1)
export const WORKSPACES = [
  { id: 'essentials', name: 'Essentials', panel: 290, split: 0.58, dockTab: 'history', rulers: false, grid: false, timeline: false },
  { id: 'photo', name: 'Photography', panel: 310, split: 0.5, dockTab: 'channels', rulers: true, grid: false, timeline: false, tool: 'remove' },
  { id: 'painting', name: 'Painting', panel: 250, split: 0.7, dockTab: 'history', rulers: false, grid: false, timeline: false, tool: 'brush' },
  { id: 'streamer', name: 'Streamer', panel: 290, split: 0.55, dockTab: 'actions', rulers: false, grid: true, timeline: true, tool: 'move' },
];

export function cleanWorkspace(w) {
  const num = (v, lo, hi, d) => (Number.isFinite(+v) ? Math.min(hi, Math.max(lo, +v)) : d);
  return {
    id: String(w.id ?? '').slice(0, 60), name: String(w.name ?? 'Workspace').slice(0, 40),
    panel: num(w.panel, 220, 520, 290), split: num(w.split, 0.25, 0.85, 0.58),
    dockTab: ['history', 'channels', 'paths', 'actions'].includes(w.dockTab) ? w.dockTab : 'history',
    rulers: !!w.rulers, grid: !!w.grid, timeline: !!w.timeline, tool: typeof w.tool === 'string' ? w.tool : undefined,
  };
}

/* ---------- keyboard shortcuts ---------- */

const KEY_NAMES = {
  ' ': 'Space', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', Escape: 'Esc', Enter: 'Enter',
  Backspace: 'Backspace', Delete: 'Delete', Tab: 'Tab', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown', Insert: 'Insert',
  '+': 'Plus', '=': '=', '-': '-', ',': ',', '.': '.', '/': '/', ';': ';', "'": "'", '[': '[', ']': ']', '\\': '\\', '`': '`',
};

// A keydown event as an Electron accelerator ("CmdOrCtrl+Shift+K"), or null for a lone modifier.
export function accelFromEvent(e) {
  if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return null;
  let key = e.code?.startsWith('Key') ? e.code.slice(3) : e.code?.startsWith('Digit') ? e.code.slice(5) : /^F\d{1,2}$/.test(e.key) ? e.key : KEY_NAMES[e.key] ?? (e.key?.length === 1 ? e.key.toUpperCase() : null);
  if (!key) return null;
  if (/^Numpad\d$/.test(e.code)) key = `num${e.code.slice(6)}`;
  const mods = [];
  if (e.ctrlKey || e.metaKey) mods.push('CmdOrCtrl');
  if (e.altKey) mods.push('Alt');
  if (e.shiftKey) mods.push('Shift');
  return [...mods, key].join('+');
}

// "CmdOrCtrl+Alt+Shift+K" and "CmdOrCtrl+Shift+Alt+K" are the same shortcut.
export function normalizeAccel(a) {
  if (!a) return '';
  const parts = a.split('+').filter(Boolean), key = parts.pop() ?? '';
  const order = ['CmdOrCtrl', 'Alt', 'Shift'];
  const mods = parts.map((m) => (/^(cmd|ctrl|control|command|cmdorctrl|commandorcontrol)$/i.test(m) ? 'CmdOrCtrl' : /^(alt|option)$/i.test(m) ? 'Alt' : /^shift$/i.test(m) ? 'Shift' : m));
  return [...new Set(mods)].sort((x, y) => order.indexOf(x) - order.indexOf(y)).concat(key.length === 1 ? key.toUpperCase() : key).join('+');
}

export const accelLabel = (a) => (a ? normalizeAccel(a).replace(/CmdOrCtrl/g, 'Ctrl') : '');

// Which command already uses this shortcut (other than `except`), or null.
export function shortcutOwner(commands, accel, except) {
  const n = normalizeAccel(accel);
  return commands.find((c) => c.id !== except && c.accel && normalizeAccel(c.accel) === n) ?? null;
}

// Keys reserved for the app itself (typing in text, closing dialogs).
export const RESERVED = new Set(['Esc', 'Enter', 'Tab', 'Space', 'Backspace', 'Delete']);
export const validAccel = (a) => /^((CmdOrCtrl|Alt|Shift)\+)*([A-Z0-9]|F\d{1,2}|Plus|Up|Down|Left|Right|Home|End|PageUp|PageDown|Insert|Delete|Backspace|Space|Enter|Esc|Tab|num\d|[=\-,./;'[\]\\`])$/.test(a ?? '');

/* ---------- problem reports ---------- */

// Takes user names out of paths before anything leaves the computer.
export function redact(text) {
  return String(text)
    .replace(/[A-Za-z]:\\Users\\[^\\\s"']+/g, 'C:\\Users\\…')
    .replace(/\/(Users|home)\/[^/\s"']+/g, '/$1/…')
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '…@…');
}

export function buildReport({ what = '', steps = '', info = {}, docs = [], log = [] }) {
  const lines = [
    '## What happened', what.trim() || '(not filled in)', '',
    '## Steps to make it happen', steps.trim() || '(not filled in)', '',
    '## System',
    ...Object.entries(info).map(([k, v]) => `- ${k}: ${v}`), '',
    '## Open documents',
    ...(docs.length ? docs.map((d) => `- ${d}`) : ['- none']), '',
    '## Recent log', '```', ...log.slice(-80), '```',
  ];
  return redact(lines.join('\n'));
}

// GitHub issue URL (body trimmed so the URL stays a sensible length).
export function issueUrl(owner, repo, title, body, max = 6000) {
  const b = body.length > max ? `${body.slice(0, max)}\n\n(trimmed — the full report was copied to the clipboard)` : body;
  return `https://github.com/${owner}/${repo}/issues/new?title=${encodeURIComponent(title)}&body=${encodeURIComponent(b)}&labels=bug`;
}
