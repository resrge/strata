// Image > Adjustments and Filter dialogs, with live preview.
import { FILTER } from './engine.js';
import {
  makeCube, lookCube, LOOKS, vibrance, exposure, colorBalance, blackWhite, photoFilter, PHOTO_FILTERS, gradientMap, threshold,
  cubeFromBase64,
} from './colorcube.js';
//
// Preview works by applying the effect inside an engine edit, which yields a
// tile patch. Changing a slider reverts that patch and applies again; OK keeps
// the latest patch as the history step, Cancel reverts it.

const $ = (s) => document.querySelector(s);

const clamp255 = (v) => Math.max(0, Math.min(255, Math.round(v)));

function lutFrom(fn) {
  const lut = new Uint8Array(768);
  for (let i = 0; i < 256; i++) lut[i] = lut[256 + i] = lut[512 + i] = clamp255(fn(i));
  return lut;
}

export function brightnessContrastLut(brightness, contrast) {
  const c = contrast >= 0 ? 1 + contrast / 50 : 1 + contrast / 100; // 100 → 3×, -50 → 0.5×
  return lutFrom((v) => (v - 127.5) * c + 127.5 + brightness);
}

export function levelsLut({ inBlack, inWhite, gamma, outBlack, outWhite }) {
  const span = Math.max(1, inWhite - inBlack);
  return lutFrom((v) => {
    const t = Math.min(1, Math.max(0, (v - inBlack) / span));
    return outBlack + Math.pow(t, 1 / gamma) * (outWhite - outBlack);
  });
}

export const invertLut = () => lutFrom((v) => 255 - v);

// Monotone cubic interpolation (Fritsch–Carlson) through sorted [x, y] points -> 256-entry table.
export function curveTable(points) {
  const pts = [...points].sort((a, b) => a[0] - b[0]);
  const out = new Float64Array(256);
  const n = pts.length;
  if (n === 1) return out.fill(pts[0][1]);
  const dx = [], m = [], t = new Array(n);
  for (let i = 0; i < n - 1; i++) {
    dx.push(pts[i + 1][0] - pts[i][0] || 1e-6);
    m.push((pts[i + 1][1] - pts[i][1]) / dx[i]);
  }
  t[0] = m[0];
  t[n - 1] = m[n - 2];
  for (let i = 1; i < n - 1; i++) t[i] = m[i - 1] * m[i] <= 0 ? 0 : (m[i - 1] + m[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (m[i] === 0) { t[i] = t[i + 1] = 0; continue; }
    const a = t[i] / m[i], b = t[i + 1] / m[i], h = a * a + b * b;
    if (h > 9) { const k = 3 / Math.sqrt(h); t[i] = k * a * m[i]; t[i + 1] = k * b * m[i]; }
  }
  for (let x = 0; x < 256; x++) {
    if (x <= pts[0][0]) { out[x] = pts[0][1]; continue; }
    if (x >= pts[n - 1][0]) { out[x] = pts[n - 1][1]; continue; }
    let i = 0;
    while (x > pts[i + 1][0]) i++;
    const h = dx[i], s = (x - pts[i][0]) / h, s2 = s * s, s3 = s2 * s;
    out[x] = (2 * s3 - 3 * s2 + 1) * pts[i][1] + (s3 - 2 * s2 + s) * h * t[i] + (-2 * s3 + 3 * s2) * pts[i + 1][1] + (s3 - s2) * h * t[i + 1];
  }
  return out;
}

// Per-channel curve first, then the master RGB curve.
export function curvesLut(pts) {
  const master = curveTable(pts.rgb);
  const lut = new Uint8Array(768);
  ['r', 'g', 'b'].forEach((c, k) => {
    const ch = curveTable(pts[c]);
    for (let i = 0; i < 256; i++) lut[k * 256 + i] = clamp255(master[clamp255(ch[i])]);
  });
  return lut;
}

const IDENTITY = () => [[0, 0], [255, 255]];
const CURVE_COLORS = { rgb: '#e2e2e6', r: '#ff5c5c', g: '#4cd964', b: '#4a8dff' };

// The Curves editor: drag points, click to add, drag a point off the graph to remove it.
function buildCurves(box, values, onChange, { engine, layerId, histogramId }) {
  const hist = engine.histogram(histogramId ?? layerId);
  box.innerHTML = `<div class="curves">
      <div class="row">Channel
        <select><option value="rgb">RGB</option><option value="r">Red</option><option value="g">Green</option><option value="b">Blue</option></select>
        <span class="spacer"></span><button type="button">Reset</button></div>
      <canvas width="512" height="512"></canvas>
      <div class="row readout">Input: <b data-in>–</b> Output: <b data-out>–</b></div>
    </div>`;
  const sel = box.querySelector('select'), canvas = box.querySelector('canvas'), ctx = canvas.getContext('2d');
  const inEl = box.querySelector('[data-in]'), outEl = box.querySelector('[data-out]');
  sel.value = values.channel;
  let dragIdx = -1;

  const toCanvas = (x, y) => [(x / 255) * 512, 512 - (y / 255) * 512];
  const fromEvent = (e) => {
    const r = canvas.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * 255, (1 - (e.clientY - r.top) / r.height) * 255];
  };
  const pts = () => values.pts[values.channel];

  const draw = () => {
    ctx.clearRect(0, 0, 512, 512);
    const h = hist[values.channel === 'rgb' ? 'l' : values.channel];
    let max = 1;
    for (let i = 0; i < 256; i++) max = Math.max(max, h[i]);
    ctx.fillStyle = 'rgba(160,160,170,0.35)';
    for (let i = 0; i < 256; i++) {
      const bh = Math.sqrt(h[i] / max) * 512;
      ctx.fillRect(i * 2, 512 - bh, 2, bh);
    }
    ctx.strokeStyle = 'rgba(255,255,255,0.12)';
    ctx.lineWidth = 1;
    for (let i = 1; i < 4; i++) {
      ctx.beginPath(); ctx.moveTo(i * 128 + 0.5, 0); ctx.lineTo(i * 128 + 0.5, 512); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, i * 128 + 0.5); ctx.lineTo(512, i * 128 + 0.5); ctx.stroke();
    }
    ctx.beginPath(); ctx.moveTo(0, 512); ctx.lineTo(512, 0); ctx.stroke();
    const tab = curveTable(pts());
    ctx.beginPath();
    for (let x = 0; x < 256; x++) {
      const [cx, cy] = toCanvas(x, Math.min(255, Math.max(0, tab[x])));
      if (x) ctx.lineTo(cx, cy); else ctx.moveTo(cx, cy);
    }
    ctx.strokeStyle = CURVE_COLORS[values.channel];
    ctx.lineWidth = 3;
    ctx.stroke();
    pts().forEach(([x, y], i) => {
      const [cx, cy] = toCanvas(x, y);
      ctx.fillStyle = i === dragIdx ? CURVE_COLORS[values.channel] : '#1b1b1d';
      ctx.strokeStyle = CURVE_COLORS[values.channel];
      ctx.lineWidth = 2;
      ctx.fillRect(cx - 6, cy - 6, 12, 12);
      ctx.strokeRect(cx - 6, cy - 6, 12, 12);
    });
  };

  canvas.addEventListener('pointerdown', (e) => {
    const [x, y] = fromEvent(e);
    const p = pts();
    dragIdx = p.findIndex(([px, py]) => Math.abs(px - x) < 8 && Math.abs(py - y) < 8);
    if (dragIdx < 0) {
      p.push([Math.round(x), Math.round(Math.min(255, Math.max(0, y)))]);
      p.sort((a, b) => a[0] - b[0]);
      dragIdx = p.findIndex(([px]) => px === Math.round(x));
      onChange();
    }
    canvas.setPointerCapture(e.pointerId);
    draw();
  });
  canvas.addEventListener('pointermove', (e) => {
    const [x, y] = fromEvent(e);
    const tab = curveTable(pts());
    const xi = Math.min(255, Math.max(0, Math.round(x)));
    inEl.textContent = xi;
    outEl.textContent = Math.round(Math.min(255, Math.max(0, tab[xi])));
    if (dragIdx < 0) return;
    const p = pts();
    const removable = p.length > 2 && dragIdx > 0 && dragIdx < p.length - 1;
    if (removable && (y < -30 || y > 285)) { // dragged off the graph: remove
      p.splice(dragIdx, 1);
      dragIdx = -1;
      onChange();
      return draw();
    }
    const lo = dragIdx > 0 ? p[dragIdx - 1][0] + 1 : 0;
    const hi = dragIdx < p.length - 1 ? p[dragIdx + 1][0] - 1 : 255;
    p[dragIdx] = [Math.min(hi, Math.max(lo, Math.round(x))), Math.round(Math.min(255, Math.max(0, y)))];
    onChange();
    draw();
  });
  const end = () => { dragIdx = -1; draw(); };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
  sel.addEventListener('change', () => { values.channel = sel.value; dragIdx = -1; draw(); });
  box.querySelector('button').addEventListener('click', () => {
    values.pts = { rgb: IDENTITY(), r: IDENTITY(), g: IDENTITY(), b: IDENTITY() };
    onChange();
    draw();
  });
  draw();
}

// Each adjustment: title, history label, fields (or a custom editor), and run(engine, layerId, values).
export const ADJUSTMENTS = {
  curves: {
    title: 'Curves',
    custom: buildCurves,
    init: () => ({ channel: 'rgb', pts: { rgb: IDENTITY(), r: IDENTITY(), g: IDENTITY(), b: IDENTITY() } }),
    run: (e, id, v) => e.applyLut(id, curvesLut(v.pts)),
  },
  brightness: {
    title: 'Brightness/Contrast',
    fields: [
      { key: 'brightness', label: 'Brightness', min: -150, max: 150, value: 0 },
      { key: 'contrast', label: 'Contrast', min: -50, max: 100, value: 0 },
    ],
    run: (e, id, v) => e.applyLut(id, brightnessContrastLut(v.brightness, v.contrast)),
  },
  levels: {
    title: 'Levels',
    histogram: true,
    fields: [
      { key: 'inBlack', label: 'Input black', min: 0, max: 253, value: 0 },
      { key: 'gamma', label: 'Midtones (gamma)', min: 0.1, max: 9.99, step: 0.01, value: 1 },
      { key: 'inWhite', label: 'Input white', min: 2, max: 255, value: 255 },
      { key: 'outBlack', label: 'Output black', min: 0, max: 255, value: 0 },
      { key: 'outWhite', label: 'Output white', min: 0, max: 255, value: 255 },
    ],
    run: (e, id, v) => e.applyLut(id, levelsLut(v)),
  },
  huesat: {
    title: 'Hue/Saturation',
    fields: [
      { key: 'hue', label: 'Hue', min: -180, max: 180, value: 0, unit: '°' },
      { key: 'sat', label: 'Saturation', min: -100, max: 100, value: 0 },
      { key: 'light', label: 'Lightness', min: -100, max: 100, value: 0 },
    ],
    run: (e, id, v) => e.hueSaturation(id, v.hue, v.sat, v.light),
  },
  blur: {
    title: 'Gaussian Blur',
    heavy: true,
    fields: [{ key: 'radius', label: 'Radius', min: 0.1, max: 250, step: 0.1, value: 4, unit: 'px' }],
    run: (e, id, v) => e.blurAsync(id, v.radius), // uses every core when threads are available
    maskRun: (e, id, v) => e.maskGaussian(id, v.radius),
  },
  unsharp: {
    title: 'Unsharp Mask',
    heavy: true,
    fields: [
      { key: 'amount', label: 'Amount', min: 1, max: 500, value: 100, unit: '%' },
      { key: 'radius', label: 'Radius', min: 0.1, max: 100, step: 0.1, value: 1.5, unit: 'px' },
      { key: 'threshold', label: 'Threshold', min: 0, max: 255, value: 0, unit: 'levels' },
    ],
    run: (e, id, v) => e.blurAsync(id, v.radius, v.amount / 100, v.threshold),
  },
  ...FILTERS(),
  ...CUBE_ADJUSTMENTS(),
  refine: {
    title: 'Refine Edge',
    heavy: true,
    fields: [
      { key: 'radius', label: 'Radius (how far to look for the real edge)', min: 1, max: 64, value: 8, unit: 'px' },
      { key: 'contrast', label: 'Contrast', min: 0, max: 100, value: 40, unit: '%' },
      { key: 'shift', label: 'Shift Edge', min: -100, max: 100, value: 0, unit: '%' },
    ],
    run: (e, id, v) => e.refineEdge(id, v.radius, v.contrast, v.shift),
  },
};

// Filter menu dialogs. Each runs on every engine thread (see Engine.filterAsync).
function FILTERS() {
  const seed = () => ({ seed: Math.floor(Math.random() * 1e6) });
  const angle = (value = 0) => ({ key: 'angle', label: 'Angle', min: -180, max: 180, value, unit: '°' });
  const radius = (value, max = 100, min = 1, step = 1) => ({ key: 'radius', label: 'Radius', min, max, step, value, unit: 'px' });
  const f = (title, fields, run, extra = {}) => ({ title, heavy: true, filter: true, fields, run, ...extra });
  return {
    boxblur: f('Box Blur', [radius(10, 500)], (e, id, v) => e.blurAsync(id, v.radius, 0, 0, { box: true })),
    motionblur: f('Motion Blur', [angle(0), { key: 'distance', label: 'Distance', min: 1, max: 999, value: 20, unit: 'px' }],
      (e, id, v) => e.filterAsync(id, FILTER.motion, [v.angle, v.distance])),
    radialblur: f('Radial Blur', [
      { key: 'amount', label: 'Amount', min: 1, max: 100, value: 10 },
      { key: 'method', label: 'Blur method', options: [[0, 'Spin'], [1, 'Zoom']], value: 0 },
      { key: 'cx', label: 'Center X', min: 0, max: 100, value: 50, unit: '%' },
      { key: 'cy', label: 'Center Y', min: 0, max: 100, value: 50, unit: '%' },
    ], (e, id, v) => e.filterAsync(id, FILTER.radial, [v.amount, v.method, v.cx / 100, v.cy / 100])),
    surfaceblur: f('Surface Blur', [radius(5, 30), { key: 'threshold', label: 'Threshold', min: 2, max: 255, value: 15, unit: 'levels' }],
      (e, id, v) => e.filterAsync(id, FILTER.surface, [v.radius, v.threshold])),
    addnoise: f('Add Noise', [
      { key: 'amount', label: 'Amount', min: 0.1, max: 400, step: 0.1, value: 12.5, unit: '%' },
      { key: 'gaussian', label: 'Distribution', options: [[0, 'Uniform'], [1, 'Gaussian']], value: 1 },
      { key: 'mono', label: 'Monochromatic', check: true, value: 0 },
    ], (e, id, v) => e.filterAsync(id, FILTER.noise, [v.amount, v.gaussian, v.mono, v.seed]), { fresh: seed }),
    median: f('Median', [radius(2)], (e, id, v) => e.filterAsync(id, FILTER.median, [v.radius])),
    dust: f('Dust & Scratches', [radius(2), { key: 'threshold', label: 'Threshold', min: 0, max: 255, value: 10, unit: 'levels' }],
      (e, id, v) => e.filterAsync(id, FILTER.dust, [v.radius, v.threshold])),
    maximum: f('Maximum', [radius(2)], (e, id, v) => e.filterAsync(id, FILTER.maximum, [v.radius])),
    minimum: f('Minimum', [radius(2)], (e, id, v) => e.filterAsync(id, FILTER.minimum, [v.radius])),
    highpass: f('High Pass', [radius(10, 250, 0.1, 0.1)], (e, id, v) => e.blurAsync(id, v.radius, 0, 0, { highPass: true })),
    emboss: f('Emboss', [angle(135), { key: 'height', label: 'Height', min: 1, max: 10, value: 3, unit: 'px' },
      { key: 'amount', label: 'Amount', min: 1, max: 500, value: 100, unit: '%' }],
    (e, id, v) => e.filterAsync(id, FILTER.emboss, [v.angle, v.height, v.amount])),
    mosaic: f('Mosaic', [{ key: 'cell', label: 'Cell size', min: 2, max: 200, value: 10, unit: 'px' }],
      (e, id, v) => e.filterAsync(id, FILTER.mosaic, [v.cell])),
    crystallize: f('Crystallize', [{ key: 'cell', label: 'Cell size', min: 3, max: 300, value: 10, unit: 'px' }],
      (e, id, v) => e.filterAsync(id, FILTER.crystal, [v.cell, v.seed]), { fresh: seed }),
    halftone: f('Color Halftone', [
      { key: 'radius', label: 'Max. radius', min: 4, max: 127, value: 8, unit: 'px' },
      { key: 'a1', label: 'Screen angle, red', min: -360, max: 360, value: 108, unit: '°' },
      { key: 'a2', label: 'Screen angle, green', min: -360, max: 360, value: 162, unit: '°' },
      { key: 'a3', label: 'Screen angle, blue', min: -360, max: 360, value: 90, unit: '°' },
    ], (e, id, v) => e.filterAsync(id, FILTER.halftone, [v.radius, v.a1, v.a2, v.a3])),
    twirl: f('Twirl', [{ key: 'angle', label: 'Angle', min: -999, max: 999, value: 50, unit: '°' }],
      (e, id, v) => e.filterAsync(id, FILTER.twirl, [v.angle])),
    pinch: f('Pinch', [{ key: 'amount', label: 'Amount', min: -100, max: 100, value: 50, unit: '%' }],
      (e, id, v) => e.filterAsync(id, FILTER.pinch, [v.amount])),
    spherize: f('Spherize', [{ key: 'amount', label: 'Amount', min: -100, max: 100, value: 100, unit: '%' },
      { key: 'mode', label: 'Mode', options: [[0, 'Normal'], [1, 'Horizontal only'], [2, 'Vertical only']], value: 0 }],
    (e, id, v) => e.filterAsync(id, FILTER.spherize, [v.amount, v.mode])),
    wave: f('Wave', [{ key: 'amplitude', label: 'Amplitude', min: 1, max: 200, value: 10, unit: 'px' },
      { key: 'wavelength', label: 'Wavelength', min: 2, max: 999, value: 80, unit: 'px' }],
    (e, id, v) => e.filterAsync(id, FILTER.wave, [v.amplitude, v.wavelength])),
    ripple: f('Ripple', [{ key: 'amount', label: 'Amount', min: -999, max: 999, value: 100, unit: '%' },
      { key: 'size', label: 'Size', options: [[10, 'Small'], [24, 'Medium'], [48, 'Large']], value: 24 }],
    (e, id, v) => e.filterAsync(id, FILTER.wave, [(v.amount / 100) * v.size * 0.18, v.size])),
    polar: f('Polar Coordinates', [{ key: 'mode', label: '', options: [[0, 'Rectangular to Polar'], [1, 'Polar to Rectangular']], value: 0 }],
      (e, id, v) => e.filterAsync(id, FILTER.polar, [v.mode])),
    offset: f('Offset', [
      { key: 'dx', label: 'Horizontal', min: -4000, max: 4000, value: 100, unit: 'px right' },
      { key: 'dy', label: 'Vertical', min: -4000, max: 4000, value: 100, unit: 'px down' },
      { key: 'mode', label: 'Undefined areas', options: [[0, 'Set to Transparent'], [1, 'Repeat Edge Pixels'], [2, 'Wrap Around']], value: 2 },
    ], (e, id, v) => e.filterAsync(id, FILTER.offset, [v.dx, v.dy, v.mode])),
  };
}

// Adjustments built on color cubes: they work as dialogs on pixels and as adjustment layers.
// `cube(values)` returns { lut3: { lut, n } } (or { lut } for per-channel tables).
function CUBE_ADJUSTMENTS() {
  const cubeOf = (fn, n) => ({ lut3: makeCube(fn, n) });
  const def = (title, fields, cube) => ({
    title, fields, cube,
    run: (e, id, v) => { const p = cube(v); if (p.lut) e.applyLut(id, p.lut); else e.applyLut3(id, p.lut3.lut, p.lut3.n); },
  });
  const sl = (key, label, min, max, value, unit = '', step = 1) => ({ key, label, min, max, value, unit, step });
  const cb = (tone) => [sl(`${tone}CR`, `${tone[0].toUpperCase() + tone.slice(1)}: Cyan ↔ Red`, -100, 100, 0),
    sl(`${tone}MG`, 'Magenta ↔ Green', -100, 100, 0), sl(`${tone}YB`, 'Yellow ↔ Blue', -100, 100, 0)];
  return {
    vibrance: def('Vibrance', [sl('vibrance', 'Vibrance', -100, 100, 30), sl('saturation', 'Saturation', -100, 100, 0)], (v) => cubeOf(vibrance(v))),
    exposure: def('Exposure', [sl('exposure', 'Exposure', -5, 5, 0, 'EV', 0.05), sl('offset', 'Offset', -50, 50, 0), sl('gamma', 'Gamma', 0.1, 4, 1, '', 0.01)],
      (v) => cubeOf(exposure(v))),
    colorbalance: def('Color Balance', [...cb('shadows'), ...cb('midtones'), ...cb('highlights'), { key: 'preserve', label: 'Preserve Luminosity', check: true, value: 1 }],
      (v) => cubeOf(colorBalance(v))),
    blackwhite: def('Black & White', [sl('reds', 'Reds', -200, 300, 40, '%'), sl('yellows', 'Yellows', -200, 300, 60, '%'), sl('greens', 'Greens', -200, 300, 40, '%'),
      sl('cyans', 'Cyans', -200, 300, 60, '%'), sl('blues', 'Blues', -200, 300, 20, '%'), sl('magentas', 'Magentas', -200, 300, 80, '%'),
      { key: 'tint', label: 'Tint', check: true, value: 0 }, { key: 'tintColor', label: 'Tint color', color: true, value: '#c0a080' }, sl('tintStrength', 'Tint strength', 0, 100, 60, '%')],
    (v) => cubeOf(blackWhite(v))),
    photofilter: def('Photo Filter', [{ key: 'color', label: 'Filter', text: true, options: PHOTO_FILTERS, value: '#ec8a00' },
      sl('density', 'Density', 1, 100, 25, '%'), { key: 'preserve', label: 'Preserve Luminosity', check: true, value: 1 }], (v) => cubeOf(photoFilter(v))),
    gradientmap: def('Gradient Map', [{ key: 'from', label: 'Shadows', color: true, value: '#1b1446' }, { key: 'useMid', label: 'Use a midtone color', check: true, value: 0 },
      { key: 'mid', label: 'Midtones', color: true, value: '#c04a6a' }, { key: 'to', label: 'Highlights', color: true, value: '#ffd27a' },
      { key: 'reverse', label: 'Reverse', check: true, value: 0 }], (v) => cubeOf(gradientMap(v))),
    threshold: def('Threshold', [sl('level', 'Threshold level', 1, 255, 128)], (v) => cubeOf(threshold(v), 65)),
    posterize: def('Posterize', [sl('levels', 'Levels', 2, 255, 6)], (v) => {
      const lut = new Uint8Array(768), n = Math.max(2, v.levels);
      for (let c = 0; c < 3; c++) for (let i = 0; i < 256; i++) lut[c * 256 + i] = Math.round(Math.round((i / 255) * (n - 1)) / (n - 1) * 255);
      return { lut };
    }),
    look: def('Look', [{ key: 'look', label: 'Look', text: true, options: LOOKS.map((l) => [l.id, l.name]), value: 'vivid' }, sl('amount', 'Intensity', 0, 100, 100, '%')],
      (v) => ({ lut3: lookCube(v.look, v.amount) })),
    cube: def('Color Lookup', [sl('amount', 'Intensity', 0, 100, 100, '%')], (v) => {
      const lut = cubeFromBase64(v.data), n = v.n;
      if (v.amount >= 100) return { lut3: { lut, n } };
      const k = v.amount / 100, out = new Uint8Array(lut.length);
      let i = 0;
      for (let b = 0; b < n; b++) for (let g = 0; g < n; g++) for (let r = 0; r < n; r++) {
        const id = [r, g, b].map((x) => (x / (n - 1)) * 255);
        for (let c = 0; c < 3; c++, i++) out[i] = Math.round(id[c] + (lut[i] - id[c]) * k);
      }
      return { lut3: { lut: out, n } };
    }),
  };
}

// Filters with no dialog (run straight from the menu). ctx = { fg, bg } colors.
export const QUICK_FILTERS = {
  blurlite: { title: 'Blur', run: (e, id) => e.blurAsync(id, 0.8) },
  blurmore: { title: 'Blur More', run: (e, id) => e.blurAsync(id, 1.8) },
  sharpenlite: { title: 'Sharpen', run: (e, id) => e.filterAsync(id, FILTER.sharpen, [0.12]) },
  sharpenmore: { title: 'Sharpen More', run: (e, id) => e.filterAsync(id, FILTER.sharpen, [0.3]) },
  despeckle: { title: 'Despeckle', run: (e, id) => e.filterAsync(id, FILTER.surface, [2, 14]) },
  findedges: { title: 'Find Edges', run: (e, id) => e.filterAsync(id, FILTER.edges, []) },
  solarize: { title: 'Solarize', run: (e, id) => e.applyLut(id, solarizeLut()) },
  clouds: { title: 'Clouds', run: (e, id, ctx) => e.filterAsync(id, FILTER.clouds, [Math.random() * 1e6, 0, ...ctx.fg, ...ctx.bg]) },
  diffclouds: { title: 'Difference Clouds', run: (e, id, ctx) => e.filterAsync(id, FILTER.clouds, [Math.random() * 1e6, 1, ...ctx.fg, ...ctx.bg]) },
};

function solarizeLut() {
  const lut = new Uint8Array(768);
  for (let c = 0; c < 3; c++) for (let i = 0; i < 256; i++) lut[c * 256 + i] = i > 127 ? 255 - i : i;
  return lut;
}

// Ctrl+F: run a dialog filter again with the values it was last applied with.
export function lastFilterValues(kind) {
  const def = ADJUSTMENTS[kind];
  return lastValues[kind] ? structuredClone(lastValues[kind]) : Object.fromEntries(def.fields.map((f) => [f.key, f.value]));
}

// Remember the last values per dialog during the session, like Photoshop does.
const lastValues = {};

function buildFields(fields, values, onChange) {
  const box = $('#adj-fields');
  box.innerHTML = '';
  for (const f of fields) {
    if (f.options || f.check || f.color) { // a dropdown, a checkbox or a color
      const row = document.createElement('label');
      row.className = 'field choice';
      if (f.color) {
        row.innerHTML = `<span class="lbl">${f.label}</span><input type="color">`;
        const ci = row.querySelector('input');
        ci.value = values[f.key];
        ci.addEventListener('input', () => { values[f.key] = ci.value; onChange(); });
      } else if (f.check) {
        row.innerHTML = `<input type="checkbox"> <span>${f.label}</span>`;
        const cb = row.querySelector('input');
        cb.checked = !!values[f.key];
        cb.addEventListener('change', () => { values[f.key] = cb.checked ? 1 : 0; onChange(); });
      } else {
        row.innerHTML = `<span class="lbl">${f.label}</span><select>${f.options.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select>`;
        const sel = row.querySelector('select');
        sel.value = String(values[f.key]);
        sel.addEventListener('change', () => { values[f.key] = f.text ? sel.value : Number(sel.value); onChange(); });
      }
      box.append(row);
      continue;
    }
    const step = f.step ?? 1;
    const row = document.createElement('div');
    row.className = 'field';
    row.innerHTML = `<span class="lbl">${f.label}${f.unit ? ` (${f.unit})` : ''}</span>
      <input type="range" min="${f.min}" max="${f.max}" step="${step}">
      <input type="number" min="${f.min}" max="${f.max}" step="${step}">`;
    const [range, num] = row.querySelectorAll('input');
    range.value = num.value = values[f.key];
    const set = (raw, src) => {
      let v = Number(raw);
      if (Number.isNaN(v)) return;
      v = Math.min(f.max, Math.max(f.min, v));
      values[f.key] = v;
      if (src !== range) range.value = v;
      if (src !== num) num.value = v;
      onChange();
    };
    range.addEventListener('input', () => set(range.value, range));
    num.addEventListener('input', () => set(num.value, num));
    box.append(row);
  }
  box.querySelector('input[type="range"]')?.focus();
}

function drawHistogram(hist) {
  const c = $('#adj-histogram');
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, c.width, c.height);
  const h = hist.l;
  let max = 1;
  for (let i = 0; i < 256; i++) max = Math.max(max, h[i]);
  // soften the scale so one dominant value doesn't flatten everything else
  const scale = (v) => Math.sqrt(v / max);
  ctx.fillStyle = '#cfcfd6';
  const bw = c.width / 256;
  for (let i = 0; i < 256; i++) {
    const bh = scale(h[i]) * (c.height - 4);
    ctx.fillRect(i * bw, c.height - bh, Math.ceil(bw), bh);
  }
}

/**
 * Open an adjustment/filter dialog.
 * ctx = { engine, layerId, onCommit(label, patch), onError(msg) }
 */
export const defaultValues = (kind) => {
  const def = ADJUSTMENTS[kind];
  return def.custom ? def.init() : Object.fromEntries(def.fields.map((f) => [f.key, f.value]));
};

// What an adjustment layer of this type/values asks the engine to do.
export function adjustmentParams(type, values) {
  const cube = ADJUSTMENTS[type]?.cube;
  if (cube) return cube(values);
  switch (type) {
    case 'brightness': return { lut: brightnessContrastLut(values.brightness, values.contrast) };
    case 'levels': return { lut: levelsLut(values) };
    case 'curves': return { lut: curvesLut(values.pts) };
    case 'huesat': return { huesat: [values.hue, values.sat, values.light] };
    case 'invert': return { lut: invertLut() };
    default: return null;
  }
}

/**
 * ctx: { engine, layerId, mask?, onCommit(label, patch), onError }
 * or, for an adjustment layer: { engine, layerId, values, live(values|null), onDone(values), onCancel(), histogramId }
 */
export function openAdjustment(kind, ctx) {
  const def = ADJUSTMENTS[kind];
  const { engine, layerId } = ctx;
  const dlg = $('#adj-dialog');
  const live = ctx.live;
  const values = ctx.values
    ? structuredClone(ctx.values)
    : def.custom
      ? structuredClone(lastValues[kind] ?? def.init())
      : { ...Object.fromEntries(def.fields.map((f) => [f.key, f.value])), ...lastValues[kind], ...def.fresh?.() };
  let patch = 0;
  let timer = null;
  let applied = null; // JSON of values the current patch was made with
  const previewBox = $('#adj-preview');

  const revert = () => {
    if (live) { live(null); applied = null; return; }
    if (patch) {
      engine.applyPatch(patch);
      engine.freePatch(patch);
      patch = 0;
    }
    applied = null;
  };
  const applyNow = async () => {
    if (live) { live(structuredClone(values)); applied = JSON.stringify(values); return; }
    revert();
    const snapshot = JSON.stringify(values);
    engine.beginEdit();
    try {
      await (ctx.mask ? def.maskRun : def.run)(engine, layerId, values);
    } catch (err) {
      ctx.onError?.(err.message);
    }
    patch = engine.endEdit();
    applied = snapshot;
  };
  // Filters may run on worker threads, so applies are queued: never two at once.
  let running = null, again = false;
  const apply = () => {
    if (running) { again = true; return running; }
    running = (async () => {
      document.body.classList.add('busy');
      try {
        do { again = false; await applyNow(); } while (again);
      } finally {
        running = null;
        document.body.classList.remove('busy');
      }
    })();
    return running;
  };
  const schedule = () => {
    clearTimeout(timer);
    if (!previewBox.checked) return;
    timer = setTimeout(apply, def.heavy ? 150 : 16);
  };

  $('#adj-title').textContent = def.title + (ctx.mask ? ' (Layer Mask)' : ctx.titleNote ?? (live ? ' (Adjustment Layer)' : ''));
  const histCanvas = $('#adj-histogram');
  histCanvas.hidden = !def.histogram;
  if (def.histogram) drawHistogram(engine.histogram(ctx.histogramId ?? layerId));
  if (def.custom) def.custom($('#adj-fields'), values, schedule, ctx);
  else buildFields(def.fields, values, schedule);

  previewBox.onchange = () => {
    if (previewBox.checked) apply();
    else revert();
  };

  dlg.returnValue = '';
  dlg.showModal();
  if (previewBox.checked) apply();

  dlg.addEventListener('close', async function onClose() {
    dlg.removeEventListener('close', onClose);
    clearTimeout(timer);
    await running;
    if (live) {
      if (dlg.returnValue === 'ok') ctx.onDone(structuredClone(values));
      else ctx.onCancel();
      return;
    }
    if (dlg.returnValue === 'ok') {
      if (applied !== JSON.stringify(values)) await apply();
      lastValues[kind] = structuredClone(values);
      if (patch) ctx.onCommit(def.title, patch, structuredClone(values));
    } else {
      revert();
    }
  });
}

/**
 * A modal with a custom form. build(box, values) fills #adj-fields and keeps `values` updated.
 * Resolves to the values on OK, or null on Cancel.
 */
export function askForm({ title, values, build, okLabel = null }) {
  return new Promise((resolve) => {
    const dlg = $('#adj-dialog');
    $('#adj-title').textContent = title;
    const okBtn = dlg.querySelector('button[value="ok"]'), okText = okBtn?.textContent;
    if (okBtn && okLabel) okBtn.textContent = okLabel;
    $('#adj-histogram').hidden = true;
    build($('#adj-fields'), values);
    const previewLabel = $('#adj-preview').parentElement;
    previewLabel.hidden = true;
    dlg.returnValue = '';
    dlg.showModal();
    $('#adj-fields').querySelector('input')?.focus();
    dlg.addEventListener('close', function onClose() {
      dlg.removeEventListener('close', onClose);
      previewLabel.hidden = false;
      if (okBtn && okLabel) okBtn.textContent = okText;
      resolve(dlg.returnValue === 'ok' ? values : null);
    });
  });
}

/** A small modal asking for one number. Resolves to the number, or null if cancelled. */
export function askNumber({ title, label, min, max, value, step = 1, unit = '' }) {
  return new Promise((resolve) => {
    const dlg = $('#adj-dialog');
    $('#adj-title').textContent = title;
    $('#adj-histogram').hidden = true;
    const values = { v: value };
    buildFields([{ key: 'v', label, min, max, value, step, unit }], values, () => {});
    const previewLabel = $('#adj-preview').parentElement;
    previewLabel.hidden = true;
    dlg.returnValue = '';
    dlg.showModal();
    dlg.addEventListener('close', function onClose() {
      dlg.removeEventListener('close', onClose);
      previewLabel.hidden = false;
      resolve(dlg.returnValue === 'ok' ? values.v : null);
    });
  });
}
