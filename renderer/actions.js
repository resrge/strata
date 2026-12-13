// Actions: recorded sequences of steps that can be played back on any document.
//
// A step is plain data, so actions can be saved, loaded and shared:
//   { cmd }                     a command with no settings (Rotate 90°, Flatten Image, …)
//   { cmd, values }             a command whose dialog was answered with `values`
//   { adjust: kind, values }    an adjustment or filter dialog (Levels, Gaussian Blur, …)
//   { fill: [r, g, b] }         fill with a color
//   { layer: 'opacity' | 'blend', value }
//   { newAdj: type, values }    a new adjustment layer
// Each step also has `on` (false = skipped when playing).

const KEY = 'strata.actions.v1';

export const DEFAULT_ACTIONS = [
  {
    name: 'Soft Glow',
    steps: [
      { cmd: 'layer-dup' },
      { adjust: 'blur', values: { radius: 12 } },
      { layer: 'blend', value: 2 },
      { layer: 'opacity', value: 0.45 },
      { cmd: 'merge-down' },
    ],
  },
  {
    name: 'Black & White, Punchy',
    steps: [
      { cmd: 'adj-desaturate' },
      { adjust: 'brightness', values: { brightness: 0, contrast: 35 } },
      { adjust: 'unsharp', values: { amount: 60, radius: 1.5, threshold: 2 } },
    ],
  },
  {
    name: 'Resize to 1600 px Wide',
    steps: [{ cmd: 'image-size', values: { w: 1600, h: 0, keep: true } }],
  },
];

let nextId = 1;
const withIds = (list) => list.map((a) => ({ id: nextId++, name: String(a.name ?? 'Action'), steps: (a.steps ?? []).map((s) => ({ on: true, ...s })) }));

export function loadActions() {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return withIds(JSON.parse(raw));
  } catch { /* storage unavailable or damaged: start from the defaults */ }
  return withIds(structuredClone(DEFAULT_ACTIONS));
}

export function storeActions(actions) {
  try {
    localStorage.setItem(KEY, JSON.stringify(actions.map(({ name, steps }) => ({ name, steps }))));
  } catch { /* not fatal: they just won't survive a restart */ }
}

export function exportActions(actions) {
  return new TextEncoder().encode(JSON.stringify({ app: 'Strata', type: 'actions', version: 1, actions: actions.map(({ name, steps }) => ({ name, steps })) }, null, 2));
}

export function importActions(bytes) {
  const data = JSON.parse(new TextDecoder().decode(bytes));
  const list = Array.isArray(data) ? data : data?.actions;
  if (!Array.isArray(list)) throw new Error('This is not a Strata actions file');
  return withIds(list.filter((a) => Array.isArray(a?.steps)));
}

export const newAction = (name) => ({ id: nextId++, name, steps: [] });

const COMMAND_NAMES = {
  'rotate-cw': 'Rotate 90° Clockwise', 'rotate-ccw': 'Rotate 90° Counter Clockwise', 'rotate-180': 'Rotate 180°',
  'flip-h': 'Flip Canvas Horizontal', 'flip-v': 'Flip Canvas Vertical', 'crop-selection': 'Crop to Selection',
  'merge-down': 'Merge Down', 'merge-visible': 'Merge Visible', flatten: 'Flatten Image',
  'layer-new': 'New Layer', 'layer-dup': 'Duplicate Layer', 'layer-del': 'Delete Layer', 'layer-up': 'Move Layer Up', 'layer-down': 'Move Layer Down',
  'layer-group': 'Group Layers', 'layer-ungroup': 'Ungroup Layers', 'new-group': 'New Group', 'layer-via-copy': 'Layer via Copy', 'layer-via-cut': 'Layer via Cut',
  'select-all': 'Select All', deselect: 'Deselect', 'select-inverse': 'Select Inverse', 'select-subject': 'Select Subject', 'remove-bg': 'Remove Background',
  'adj-invert': 'Invert', 'adj-desaturate': 'Desaturate', clear: 'Clear', 'clear-style': 'Clear Layer Style', 'rasterize-type': 'Rasterize',
  'matte-black': 'Remove Black Matte', 'matte-white': 'Remove White Matte',
  'mask-add': 'Add Layer Mask', 'mask-reveal-all': 'Layer Mask: Reveal All', 'mask-hide-all': 'Layer Mask: Hide All',
  'mask-reveal-sel': 'Layer Mask: Reveal Selection', 'mask-hide-sel': 'Layer Mask: Hide Selection', 'mask-apply': 'Apply Layer Mask', 'mask-delete': 'Delete Layer Mask',
  'auto-tone': 'Auto Tone', 'auto-contrast': 'Auto Contrast', 'auto-color': 'Auto Color',
  'quick-enhance': 'Auto Enhance', 'quick-remove-bg': 'Remove Background', 'quick-blur-bg': 'Blur Background', 'quick-splash': 'Color Splash',
  'quick-brighten': 'Brighten Shadows', 'quick-vignette': 'Add Vignette', 'quick-square': 'Make Square',
  'tf-rot180': 'Rotate Layer 180°', 'tf-rot-cw': 'Rotate Layer 90° Clockwise', 'tf-rot-ccw': 'Rotate Layer 90° Counter Clockwise',
  'tf-flip-h': 'Flip Layer Horizontal', 'tf-flip-v': 'Flip Layer Vertical',
  'reveal-all': 'Reveal All', 'trim-content': 'Trim to Content', 'fill-dialog': 'Fill', 'stroke-dialog': 'Stroke',
  'image-size': 'Image Size', 'canvas-size': 'Canvas Size', feather: 'Feather', expand: 'Expand Selection', contract: 'Contract Selection', defringe: 'Defringe',
};

// Commands that can be recorded as they are (no settings).
export const RECORDABLE = new Set(Object.keys(COMMAND_NAMES).filter((c) => !['image-size', 'canvas-size', 'trim-content', 'feather', 'expand', 'contract', 'defringe', 'fill-dialog', 'stroke-dialog'].includes(c)));

const BLENDS = ['Normal', 'Multiply', 'Screen', 'Overlay', 'Darken', 'Lighten', 'Color Dodge', 'Color Burn', 'Hard Light', 'Soft Light',
  'Difference', 'Exclusion', 'Linear Dodge', 'Subtract', 'Hue', 'Saturation', 'Color', 'Luminosity', 'Pass Through'];

// One line describing a step, e.g. "Gaussian Blur: Radius 12".
export function describeStep(step, titles = {}) {
  const fmt = (v) => Object.entries(v ?? {}).filter(([k]) => k !== 'seed' && k !== 'pts' && k !== 'channel')
    .map(([k, x]) => `${k} ${typeof x === 'number' ? Math.round(x * 100) / 100 : x}`).join(', ');
  if (step.adjust) return `${titles[step.adjust] ?? step.adjust}${step.adjust === 'curves' ? '' : `: ${fmt(step.values)}`}`;
  if (step.newAdj === 'look') return `Look: ${titles[`look:${step.values?.look}`] ?? step.values?.look} (${step.values?.amount ?? 100}%)`;
  if (step.newAdj === 'cube') return `Color Lookup: ${step.values?.name ?? ''}`;
  if (step.newAdj) return `New ${titles[step.newAdj] ?? step.newAdj} Layer`;
  if (step.effect) return `Effect: ${titles[`fx:${step.effect}`] ?? step.effect} (${step.amount}%)`;
  if (step.fill) return `Fill: rgb(${step.fill.join(', ')})`;
  if (step.layer === 'opacity') return `Layer Opacity: ${Math.round(step.value * 100)}%`;
  if (step.layer === 'blend') return `Blend Mode: ${BLENDS[step.value] ?? step.value}`;
  if (step.cmd?.startsWith('filter-')) return titles[step.cmd.slice(7)] ?? step.cmd;
  const name = COMMAND_NAMES[step.cmd] ?? step.cmd;
  if (step.cmd === 'image-size') return `${name}: ${step.values.w} px wide${step.values.keep ? ', proportional' : ` × ${step.values.h}`}`;
  if (step.cmd === 'canvas-size') return `${name}: ${step.values.w} × ${step.values.h}`;
  if (step.cmd === 'fill-dialog') return `Fill: ${({ fg: 'Foreground', bg: 'Background', color: step.values.color, content: 'Content-Aware', gray: '50% Gray', black: 'Black', white: 'White' })[step.values.use] ?? ''}`;
  if (step.cmd === 'stroke-dialog') return `Stroke: ${step.values.width} px ${step.values.position}`;
  if (step.values && 'v' in step.values) return `${name}: ${step.values.v}`;
  return name;
}
