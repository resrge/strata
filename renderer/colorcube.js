// Color cubes (3D LUTs): any color transform, sampled on an n×n×n grid. The engine
// interpolates them per pixel, so one mechanism powers Looks, .cube files and the
// newer adjustments (Vibrance, Color Balance, Black & White, …), as adjustment
// layers or applied to pixels.

export const CUBE_N = 33;

// fn(r, g, b) -> [r, g, b], all 0..1. Returns { lut: Uint8Array(n³·3), n } (red fastest, like .cube files).
export function makeCube(fn, n = CUBE_N) {
  const lut = new Uint8Array(n * n * n * 3);
  let i = 0;
  for (let b = 0; b < n; b++)
    for (let g = 0; g < n; g++)
      for (let r = 0; r < n; r++) {
        const o = fn(r / (n - 1), g / (n - 1), b / (n - 1));
        lut[i++] = to8(o[0]); lut[i++] = to8(o[1]); lut[i++] = to8(o[2]);
      }
  return { lut, n };
}

const to8 = (v) => Math.round(Math.min(1, Math.max(0, v)) * 255);
export const clamp01 = (v) => Math.min(1, Math.max(0, v));
export const lum = (r, g, b) => 0.299 * r + 0.587 * g + 0.114 * b;
const mix = (a, b, t) => a + (b - a) * t;
const smooth = (x) => x * x * (3 - 2 * x);

// Blend fn with "no change" by amount (0..1).
export const withAmount = (fn, amount) => (r, g, b) => {
  if (amount >= 1) return fn(r, g, b);
  const o = fn(r, g, b);
  return [mix(r, o[0], amount), mix(g, o[1], amount), mix(b, o[2], amount)];
};
export const chain = (...fns) => (r, g, b) => fns.reduce((c, f) => f(c[0], c[1], c[2]), [r, g, b]);

/* ---- building blocks ---- */

export function hexRgb(hex) {
  const h = String(hex).replace('#', '');
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
}

function rgbToHsl(r, g, b) {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2;
  if (mx === mn) return [0, 0, l];
  const d = mx - mn, s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
  let h;
  if (mx === r) h = (g - b) / d + (g < b ? 6 : 0);
  else if (mx === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return [h / 6, s, l];
}
function hslToRgb(h, s, l) {
  if (!s) return [l, l, l];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
  const f = (t) => {
    t = ((t % 1) + 1) % 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  return [f(h + 1 / 3), f(h), f(h - 1 / 3)];
}

const saturate = (s) => (r, g, b) => { const l = lum(r, g, b); return [l + (r - l) * s, l + (g - l) * s, l + (b - l) * s]; };
// S-curve: a > 0 adds contrast, a < 0 flattens.
const sCurve = (a) => (r, g, b) => [r, g, b].map((x) => { x = clamp01(x); return a >= 0 ? mix(x, smooth(x), a) : mix(x, 0.5, -a * 0.5); });
const contrast = (k, pivot = 0.5) => (r, g, b) => [r, g, b].map((x) => pivot + (x - pivot) * k);
const lift = (black, white = 1) => (r, g, b) => [r, g, b].map((x) => black + clamp01(x) * (white - black));
const gammaAll = (gm) => (r, g, b) => [r, g, b].map((x) => Math.pow(clamp01(x), 1 / gm));
const temperature = (t) => (r, g, b) => [r * (1 + 0.12 * t), g * (1 + 0.02 * t), b * (1 - 0.14 * t)];
const tint = (t) => (r, g, b) => [r * (1 + 0.04 * t), g * (1 - 0.08 * t), b * (1 + 0.04 * t)];
const channelCurve = (fr, fg, fb) => (r, g, b) => [fr(clamp01(r)), fg(clamp01(g)), fb(clamp01(b))];
// Tint shadows and highlights toward two colors (hex), by amount.
const splitTone = (shadowHex, highHex, amount, balance = 0.5) => {
  const s = hexRgb(shadowHex), h = hexRgb(highHex);
  const sl = lum(...s), hl = lum(...h);
  return (r, g, b) => {
    const l = clamp01(lum(r, g, b));
    // shadows get the tint, but true black stays black
    const ws = Math.pow(1 - l, 1 + balance * 2) * amount * Math.min(1, l / 0.18), wh = Math.pow(l, 3 - balance * 2) * amount;
    return [r + (s[0] - sl) * ws + (h[0] - hl) * wh, g + (s[1] - sl) * ws + (h[1] - hl) * wh, b + (s[2] - sl) * ws + (h[2] - hl) * wh];
  };
};
const mono = (wr = 0.299, wg = 0.587, wb = 0.114) => (r, g, b) => { const l = r * wr + g * wg + b * wb; return [l, l, l]; };
const colorize = (hex, strength = 1) => { // tint a gray image: dark stays dark, light stays light
  const c = hexRgb(hex);
  return (r, g, b) => {
    const l = clamp01(lum(r, g, b));
    const t = l < 0.5 ? [c[0] * 2 * l, c[1] * 2 * l, c[2] * 2 * l] : [c[0] + (1 - c[0]) * (2 * l - 1), c[1] + (1 - c[1]) * (2 * l - 1), c[2] + (1 - c[2]) * (2 * l - 1)];
    return [mix(r, t[0], strength), mix(g, t[1], strength), mix(b, t[2], strength)];
  };
};
// Vibrance: saturates muted colors more than strong ones, and goes easy on skin tones.
const vibranceFn = (v) => (r, g, b) => {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), sat = mx - mn;
  const [h] = rgbToHsl(r, g, b);
  const skin = Math.max(0, 1 - Math.abs(h - 0.07) / 0.06) * 0.6; // orange-ish hues
  const k = 1 + v * (1 - sat) * (1 - skin) * (v > 0 ? 1.6 : 1);
  return saturate(Math.max(0, k))(r, g, b);
};

/* ---- adjustments (Image › Adjustments and adjustment layers) ---- */

export function vibrance(v) { return chain(vibranceFn(v.vibrance / 100), saturate(1 + v.saturation / 100)); }

export function exposure(v) {
  const k = Math.pow(2, v.exposure);
  return (r, g, b) => [r, g, b].map((x) => {
    const lin = Math.pow(clamp01(x), 2.2) * k; // work in (roughly) linear light
    return Math.pow(clamp01(Math.pow(Math.max(0, lin), 1 / 2.2) + v.offset / 100), 1 / v.gamma);
  });
}

export function colorBalance(v) {
  const ranges = ['shadows', 'midtones', 'highlights'];
  return (r, g, b) => {
    const l = clamp01(lum(r, g, b));
    const w = { shadows: clamp01(1 - l / 0.5) ** 1.2, midtones: 1 - Math.abs(l - 0.5) * 2, highlights: clamp01((l - 0.5) / 0.5) ** 1.2 };
    let o = [r, g, b];
    for (const t of ranges) {
      const k = w[t] * 0.35;
      o = [o[0] + (v[`${t}CR`] / 100) * k, o[1] + (v[`${t}MG`] / 100) * k, o[2] + (v[`${t}YB`] / 100) * k];
    }
    if (v.preserve) { // keep the original brightness
      const l2 = lum(...o);
      if (l2 > 1e-4) o = o.map((x) => x + (l - l2));
    }
    return o;
  };
}

// Photoshop-style Black & White: each pixel's gray depends on how much of each hue it has.
export function blackWhite(v) {
  const W = { r: v.reds / 100, y: v.yellows / 100, g: v.greens / 100, c: v.cyans / 100, b: v.blues / 100, m: v.magentas / 100 };
  const gray = (r, g, b) => {
    const ch = [['r', r], ['g', g], ['b', b]].sort((p, q) => q[1] - p[1]);
    const [mx, md, mn] = ch;
    const secondary = { rg: 'y', gr: 'y', gb: 'c', bg: 'c', rb: 'm', br: 'm' }[mx[0] + md[0]];
    return mn[1] + (mx[1] - md[1]) * W[mx[0]] + (md[1] - mn[1]) * W[secondary];
  };
  return (r, g, b) => {
    const l = gray(r, g, b);
    let o = [l, l, l];
    if (v.tint) o = colorize(v.tintColor, v.tintStrength / 100)(l, l, l);
    return o;
  };
}

export const PHOTO_FILTERS = [
  ['#ec8a00', 'Warming Filter (85)'], ['#fa9600', 'Warming Filter (LBA)'], ['#eba614', 'Warming Filter (81)'],
  ['#006dff', 'Cooling Filter (80)'], ['#005dff', 'Cooling Filter (LBB)'], ['#00b5ff', 'Cooling Filter (82)'],
  ['#ea1a1a', 'Red'], ['#f38417', 'Orange'], ['#f9e31c', 'Yellow'], ['#19c919', 'Green'], ['#1dcbea', 'Cyan'],
  ['#1d35ea', 'Blue'], ['#9b1dea', 'Violet'], ['#e318e3', 'Magenta'], ['#ac7a33', 'Sepia'], ['#00c1b1', 'Underwater'],
];
export function photoFilter(v) {
  const c = hexRgb(v.color), d = v.density / 100;
  return (r, g, b) => {
    const l = lum(r, g, b);
    let o = [mix(r, r * (0.5 + c[0]), d), mix(g, g * (0.5 + c[1]), d), mix(b, b * (0.5 + c[2]), d)];
    if (v.preserve) { const l2 = lum(...o); if (l2 > 1e-4) o = o.map((x) => x * (l / l2)); }
    return o;
  };
}

export function gradientMap(v) {
  const a = hexRgb(v.from), m = v.useMid ? hexRgb(v.mid) : null, z = hexRgb(v.to);
  return (r, g, b) => {
    let l = clamp01(lum(r, g, b));
    if (v.reverse) l = 1 - l;
    if (!m) return [mix(a[0], z[0], l), mix(a[1], z[1], l), mix(a[2], z[2], l)];
    return l < 0.5 ? a.map((x, i) => mix(x, m[i], l * 2)) : m.map((x, i) => mix(x, z[i], (l - 0.5) * 2));
  };
}

// Posterize brightness only, keeping each color's hue (for cartoon looks).
export function posterizeLuma(levels) {
  return (r, g, b) => {
    const l = lum(r, g, b);
    if (l < 1e-4) return [0, 0, 0];
    const band = Math.min(1, (Math.round(l * (levels - 1) + 0.15) / (levels - 1)));
    const k = Math.max(band, 0.04) / l;
    return [r * k, g * k, b * k];
  };
}

export function threshold(v) {
  const t = v.level / 255;
  return (r, g, b) => { const x = lum(r, g, b) >= t ? 1 : 0; return [x, x, x]; };
}

/* ---- Looks: one-click color grades ---- */

export const LOOKS = [
  { id: 'vivid', name: 'Vivid', fn: chain(vibranceFn(0.35), saturate(1.1), sCurve(0.35)) },
  { id: 'pop', name: 'Pop', fn: chain(saturate(1.45), sCurve(0.6)) },
  { id: 'warm', name: 'Warm Glow', fn: chain(temperature(1), lift(0.02), gammaAll(1.05)) },
  { id: 'cool', name: 'Cool Breeze', fn: chain(temperature(-1), saturate(0.92), gammaAll(1.03)) },
  { id: 'golden', name: 'Golden Hour', fn: chain(temperature(1.2), splitTone('#7a3d1a', '#ffc070', 0.35), sCurve(0.3), saturate(1.1)) },
  { id: 'teal', name: 'Cinematic', fn: chain(splitTone('#0d6b78', '#ff9a4d', 0.55, 0.45), sCurve(0.45), saturate(1.05)) },
  { id: 'fade', name: 'Film Fade', fn: chain(lift(0.09, 0.95), saturate(0.85), temperature(0.3), sCurve(0.15)) },
  { id: 'matte', name: 'Matte', fn: chain(sCurve(0.3), lift(0.12, 0.94), saturate(0.9)) },
  { id: 'vintage', name: 'Vintage', fn: chain(splitTone('#2f5a54', '#f0c98a', 0.4), lift(0.07, 0.93), saturate(0.75),
    channelCurve((x) => x, (x) => x, (x) => 0.08 + x * 0.8)) },
  { id: 'polaroid', name: 'Instant', fn: chain(lift(0.06, 0.96), splitTone('#1f5c4a', '#ffe0b0', 0.35), saturate(0.85), sCurve(0.2)) },
  { id: 'cross', name: 'Cross Process', fn: chain(channelCurve((x) => smooth(smooth(x)) * 0.6 + x * 0.4, (x) => mix(x, smooth(x), 0.7), (x) => 0.12 + x * 0.72), saturate(1.1)) },
  { id: 'bleach', name: 'Bleach Bypass', fn: (r, g, b) => { const l = lum(r, g, b), s = sCurve(0.8)(l, l, l)[0]; return saturate(0.45)(...[r, g, b].map((x) => mix(x, s, 0.5) + (x - 0.5) * 0.15)); } },
  { id: 'moody', name: 'Moody', fn: chain(saturate(0.7), splitTone('#1e3550', '#d9b48c', 0.35), gammaAll(0.9), sCurve(0.25)) },
  { id: 'pastel', name: 'Pastel', fn: chain(lift(0.14, 1), saturate(0.75), splitTone('#a6b8d8', '#ffd6e0', 0.35), sCurve(-0.3)) },
  { id: 'lomo', name: 'Lomo', fn: chain(saturate(1.35), sCurve(0.75), channelCurve((x) => x, (x) => x, (x) => mix(x, smooth(x), 0.6) * 0.9)) },
  { id: 'duotonePurple', name: 'Duotone Purple', fn: gradientMap({ from: '#2a0a4a', to: '#ffb36b' }) },
  { id: 'duotoneBlue', name: 'Duotone Blue', fn: gradientMap({ from: '#0b1f4d', to: '#7fffd4' }) },
  { id: 'sepia', name: 'Sepia', fn: chain(mono(), colorize('#a5783c', 0.85), lift(0.03, 0.97)) },
  { id: 'bw', name: 'Classic B&W', fn: chain(blackWhite({ reds: 40, yellows: 60, greens: 40, cyans: 60, blues: 20, magentas: 80 }), sCurve(0.25)) },
  { id: 'noir', name: 'Noir', fn: chain(blackWhite({ reds: 50, yellows: 70, greens: 35, cyans: 45, blues: 10, magentas: 60 }), sCurve(1), gammaAll(0.9)) },
  { id: 'softbw', name: 'Soft B&W', fn: chain(mono(), lift(0.08, 0.95), sCurve(-0.2)) },
];
export const LOOK = Object.fromEntries(LOOKS.map((l) => [l.id, l]));
export const lookCube = (id, amount) => makeCube(withAmount(LOOK[id]?.fn ?? ((r, g, b) => [r, g, b]), amount / 100));

/* ---- .cube files (Adobe / Resolve LUT format) ---- */

export function parseCube(text) {
  let size = 0, size1 = 0, title = '', dmin = [0, 0, 0], dmax = [1, 1, 1];
  const data = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const [k, ...rest] = line.split(/\s+/);
    if (k === 'TITLE') title = line.slice(5).trim().replace(/^"|"$/g, '');
    else if (k === 'LUT_3D_SIZE') size = parseInt(rest[0], 10);
    else if (k === 'LUT_1D_SIZE') size1 = parseInt(rest[0], 10);
    else if (k === 'DOMAIN_MIN') dmin = rest.map(Number);
    else if (k === 'DOMAIN_MAX') dmax = rest.map(Number);
    else if (/^[-+.\d]/.test(k)) data.push(Number(k), Number(rest[0]), Number(rest[1]));
  }
  const norm = (v, i) => (v - dmin[i]) / ((dmax[i] - dmin[i]) || 1);
  if (size) {
    if (size < 2 || size > 256 || data.length < size ** 3 * 3) throw new Error('This .cube file is incomplete');
    const at = (r, g, b, k) => data[((b * size + g) * size + r) * 3 + k];
    const sample = (r, g, b) => { // trilinear in the file's own grid
      const f = [r, g, b].map((x, i) => clamp01(norm(x, i)) * (size - 1));
      const i0 = f.map((x) => Math.min(size - 2, Math.floor(x))), t = f.map((x, i) => x - i0[i]);
      const o = [0, 0, 0];
      for (let c = 0; c < 8; c++) {
        const dr = c & 1, dg = (c >> 1) & 1, db = (c >> 2) & 1;
        const w = (dr ? t[0] : 1 - t[0]) * (dg ? t[1] : 1 - t[1]) * (db ? t[2] : 1 - t[2]);
        for (let k = 0; k < 3; k++) o[k] += w * at(i0[0] + dr, i0[1] + dg, i0[2] + db, k);
      }
      return o;
    };
    const n = Math.min(size, 65);
    return { title, ...makeCube(sample, n) };
  }
  if (size1) {
    if (data.length < size1 * 3) throw new Error('This .cube file is incomplete');
    const curve = (x, k) => { const f = clamp01(norm(x, k)) * (size1 - 1), i = Math.min(size1 - 2, Math.floor(f)); return mix(data[i * 3 + k], data[(i + 1) * 3 + k], f - i); };
    return { title, ...makeCube((r, g, b) => [curve(r, 0), curve(g, 1), curve(b, 2)], 33) };
  }
  throw new Error('No LUT_3D_SIZE in this file — is it a .cube LUT?');
}

// Compact storage for project files.
export const cubeToBase64 = (lut) => { let s = ''; for (let i = 0; i < lut.length; i += 0x8000) s += String.fromCharCode(...lut.subarray(i, i + 0x8000)); return btoa(s); };
export const cubeFromBase64 = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

// Apply a cube to RGBA pixels in JS (thumbnails).
export function applyCubeToPixels(px, { lut, n }) {
  for (let i = 0; i < px.length; i += 4) {
    const f = [px[i], px[i + 1], px[i + 2]].map((v) => (v / 255) * (n - 1));
    const i0 = f.map((x) => Math.min(n - 2, Math.floor(x))), t = f.map((x, k) => x - i0[k]);
    for (let k = 0; k < 3; k++) {
      let o = 0;
      for (let c = 0; c < 8; c++) {
        const dr = c & 1, dg = (c >> 1) & 1, db = (c >> 2) & 1;
        o += (dr ? t[0] : 1 - t[0]) * (dg ? t[1] : 1 - t[1]) * (db ? t[2] : 1 - t[2]) * lut[(((i0[2] + db) * n + i0[1] + dg) * n + i0[0] + dr) * 3 + k];
      }
      px[i + k] = Math.round(o);
    }
  }
  return px;
}

/* ---- Auto fixes ---- */

// Levels per channel (or shared) from a histogram, clipping `clip` of the darkest and brightest pixels.
export function autoLevels(hist, { perChannel = false, clip = 0.005 } = {}) {
  const bounds = (h) => {
    let total = 0;
    for (let i = 0; i < 256; i++) total += h[i];
    if (!total) return [0, 255];
    let lo = 0, hi = 255, acc = 0;
    while (lo < 255 && (acc += h[lo]) <= total * clip) lo++;
    acc = 0;
    while (hi > 0 && (acc += h[hi]) <= total * clip) hi--;
    return hi - lo < 8 ? [0, 255] : [lo, hi];
  };
  const shared = bounds(hist.l);
  const b = perChannel ? [bounds(hist.r), bounds(hist.g), bounds(hist.b)] : [shared, shared, shared];
  const lut = new Uint8Array(768);
  for (let c = 0; c < 3; c++)
    for (let i = 0; i < 256; i++) lut[c * 256 + i] = Math.round(clamp01((i - b[c][0]) / (b[c][1] - b[c][0])) * 255);
  return lut;
}
