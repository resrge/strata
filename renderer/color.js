// Pro color: channel views, Color Range, and a CMYK soft proof. Pure functions over RGBA bytes.

/* ---------- channels ---------- */

export const CHANNELS = [
  { id: 'rgb', name: 'RGB', key: '2' },
  { id: 'r', name: 'Red', key: '3', k: 0 },
  { id: 'g', name: 'Green', key: '4', k: 1 },
  { id: 'b', name: 'Blue', key: '5', k: 2 },
];

// Show one channel as grey (in place).
export function channelView(data, k) {
  for (let i = 0; i < data.length; i += 4) { const v = data[i + k]; data[i] = data[i + 1] = data[i + 2] = v; }
}

// A channel as a selection mask (bright = selected), alpha-weighted.
export function channelMask(rgba, k) {
  const n = rgba.length / 4, m = new Uint8Array(n);
  for (let i = 0; i < n; i++) m[i] = Math.round((rgba[i * 4 + k] * rgba[i * 4 + 3]) / 255);
  return m;
}

/* ---------- Color Range ---------- */

const srgbToLin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
const LIN = Float32Array.from({ length: 256 }, (_, i) => srgbToLin(i));
const fLab = (t) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);

export function rgbToLab(r, g, b) {
  const R = LIN[r], G = LIN[g], B = LIN[b];
  const x = (0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047, y = 0.2126 * R + 0.7152 * G + 0.0722 * B, z = (0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883;
  const fx = fLab(x), fy = fLab(y), fz = fLab(z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

export function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, d = max - min;
  if (!d) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  let h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h *= 60; if (h < 0) h += 360;
  return [h, s, l];
}

export const RANGE_PRESETS = [
  ['sampled', 'Sampled Colors'], ['reds', 'Reds'], ['yellows', 'Yellows'], ['greens', 'Greens'], ['cyans', 'Cyans'], ['blues', 'Blues'], ['magentas', 'Magentas'],
  ['highlights', 'Highlights'], ['midtones', 'Midtones'], ['shadows', 'Shadows'], ['skin', 'Skin Tones'],
];
const HUES = { reds: 0, yellows: 60, greens: 120, cyans: 180, blues: 240, magentas: 300 };
const smooth = (e0, e1, x) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };

// How selected each pixel is (0..255). opts: { mode, samples: [[r,g,b]...], fuzziness 0..200, invert }
export function colorRange(rgba, opts) {
  const n = rgba.length / 4, out = new Uint8Array(n), mode = opts.mode ?? 'sampled', fuzz = Math.max(1, opts.fuzziness ?? 40);
  const labs = (opts.samples ?? []).map(([r, g, b]) => rgbToLab(r, g, b));
  for (let i = 0; i < n; i++) {
    const r = rgba[i * 4], g = rgba[i * 4 + 1], b = rgba[i * 4 + 2];
    let v = 0;
    if (mode === 'sampled') {
      if (labs.length) {
        const [L, A, B] = rgbToLab(r, g, b);
        let d = Infinity;
        for (const s of labs) d = Math.min(d, Math.hypot((L - s[0]) * 0.75, A - s[1], B - s[2]));
        v = 1 - smooth(fuzz * 0.15, fuzz * 0.6 + 4, d);
      }
    } else if (mode in HUES) {
      const [h, s, l] = rgbToHsl(r, g, b);
      let dh = Math.abs(h - HUES[mode]); if (dh > 180) dh = 360 - dh;
      v = (1 - smooth(15, 45, dh)) * smooth(0.08, 0.3, s) * smooth(0.04, 0.15, l) * (1 - smooth(0.9, 0.98, l));
    } else if (mode === 'highlights' || mode === 'midtones' || mode === 'shadows') {
      const l = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
      v = mode === 'highlights' ? smooth(0.55, 0.8, l) : mode === 'shadows' ? 1 - smooth(0.2, 0.45, l) : smooth(0.2, 0.4, l) * (1 - smooth(0.6, 0.8, l));
    } else if (mode === 'skin') {
      const [h, s, l] = rgbToHsl(r, g, b);
      const hh = h > 300 ? h - 360 : h;
      v = smooth(-15, 2, hh) * (1 - smooth(40, 55, hh)) * smooth(0.12, 0.25, s) * (1 - smooth(0.75, 0.92, s)) * smooth(0.18, 0.3, l) * (1 - smooth(0.88, 0.96, l));
    }
    v *= rgba[i * 4 + 3] / 255;
    out[i] = Math.round((opts.invert ? 1 - v : v) * 255);
  }
  return out;
}

/* ---------- CMYK soft proof (approximate U.S. Web Coated SWOP) ---------- */

// Solid inks on coated paper (linear-light sRGB, relative to the paper), with dot gain.
// Separation inverts this little print model, so neutrals print neutral and colours the inks
// can't reach are clipped the way a real conversion clips them.
const INK = { c: [0.0, 0.42, 0.86], m: [0.84, 0.0, 0.26], y: [1.0, 0.89, 0.0], k: [0.03, 0.026, 0.027] };
const DOT_GAIN = 0.18, INK_LIMIT = 3.0;
const linToSrgb = (v) => { v = Math.min(1, Math.max(0, v)); return Math.round(255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055)); };
const gain = (t) => t + DOT_GAIN * 2 * t * (1 - t);

// What CMYK (0..1) looks like on paper, as linear RGB relative to paper white.
export function cmykToLinear(c, m, y, k) {
  const out = [1, 1, 1];
  for (const [ink, t0] of [[INK.c, c], [INK.m, m], [INK.y, y], [INK.k, k]]) {
    const t = gain(t0);
    for (let j = 0; j < 3; j++) out[j] *= 1 - t + t * ink[j];
  }
  return out;
}

const clamp01 = (v) => Math.min(1, Math.max(0, v));

// sRGB (0..255) -> CMYK 0..1: black from the grey component (medium GCR), then C, M and Y
// solved so the print matches the colour as closely as the inks allow; total ink ≤ 300%.
export function rgbToCmyk(r, g, b) {
  const T = [LIN[r], LIN[g], LIN[b]].map((v) => Math.max(v, 1e-4));
  const lo = 1 - Math.max(r, g, b) / 255; // how dark the lightest channel is
  const k = clamp01((lo - 0.15) / 0.85) ** 1.3 * 0.92;
  const goal = T.map(Math.cbrt); // compare roughly the way eyes do (like Lab's cube root)
  const err = (v) => { const o = cmykToLinear(v[0], v[1], v[2], k); return o.map((x, j) => Math.cbrt(x) - goal[j]); };
  let v = [1 - r / 255, 1 - g / 255, 1 - b / 255].map((x) => clamp01((x - k) / (1 - k || 1)));
  for (let it = 0; it < 12; it++) {
    const e0 = err(v), J = [[], [], []], h = 1e-3;
    for (let q = 0; q < 3; q++) {
      const vq = v.slice(); vq[q] = Math.min(1, vq[q] + h);
      const d = vq[q] - v[q] || -h; if (!(vq[q] - v[q])) vq[q] = v[q] - h;
      const e1 = err(vq);
      for (let j = 0; j < 3; j++) J[j][q] = (e1[j] - e0[j]) / d;
    }
    // least-squares step: (JᵀJ + λI) δ = -Jᵀe
    const A = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], bv = [0, 0, 0];
    for (let p = 0; p < 3; p++) { for (let q = 0; q < 3; q++) for (let j = 0; j < 3; j++) A[p][q] += J[j][p] * J[j][q]; for (let j = 0; j < 3; j++) bv[p] -= J[j][p] * e0[j]; A[p][p] += 1e-4; }
    const det = A[0][0] * (A[1][1] * A[2][2] - A[1][2] * A[2][1]) - A[0][1] * (A[1][0] * A[2][2] - A[1][2] * A[2][0]) + A[0][2] * (A[1][0] * A[2][1] - A[1][1] * A[2][0]);
    if (!det) break;
    const solve = (col) => { const M = A.map((row, i) => row.map((x, j) => (j === col ? bv[i] : x))); return (M[0][0] * (M[1][1] * M[2][2] - M[1][2] * M[2][1]) - M[0][1] * (M[1][0] * M[2][2] - M[1][2] * M[2][0]) + M[0][2] * (M[1][0] * M[2][1] - M[1][1] * M[2][0])) / det; };
    const step = [solve(0), solve(1), solve(2)];
    v = v.map((x, q) => clamp01(x + step[q]));
    if (Math.max(...step.map(Math.abs)) < 1e-4) break;
  }
  let [c, m, y] = v;
  const total = c + m + y + k;
  if (total > INK_LIMIT) { const s = (INK_LIMIT - k) / (c + m + y); c *= s; m *= s; y *= s; }
  return [c, m, y, k];
}

// 33³ lookup: RGB -> proofed RGB (+ out-of-gamut flag). Built once.
let proofLut = null;
export function buildProofLut() {
  if (proofLut) return proofLut;
  const N = 33, lut = new Uint8Array(N * N * N * 4);
  for (let bi = 0; bi < N; bi++) for (let gi = 0; gi < N; gi++) for (let ri = 0; ri < N; ri++) {
    const r = Math.min(255, ri * 8), g = Math.min(255, gi * 8), b = Math.min(255, bi * 8);
    const lin = cmykToLinear(...rgbToCmyk(r, g, b));
    const pr = linToSrgb(lin[0]), pg = linToSrgb(lin[1]), pb = linToSrgb(lin[2]);
    const o = ((bi * N + gi) * N + ri) * 4;
    lut[o] = pr; lut[o + 1] = pg; lut[o + 2] = pb;
    const a = rgbToLab(r, g, b), p = rgbToLab(pr, pg, pb);
    lut[o + 3] = Math.hypot(a[0] - p[0], a[1] - p[1], a[2] - p[2]) > 10 ? 1 : 0;
  }
  return (proofLut = lut);
}

// Soft-proof (in place). gamut: grey out colours that won't print.
export function proofPixels(data, gamut = false, proof = true) {
  const lut = buildProofLut(), N = 33;
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const fr = r / 8, fg = g / 8, fb = b / 8;
    const r0 = Math.min(31, fr | 0), g0 = Math.min(31, fg | 0), b0 = Math.min(31, fb | 0);
    const tr = fr - r0, tg = fg - g0, tb = fb - b0;
    const o = ((b0 * N + g0) * N + r0) * 4, dR = 4, dG = N * 4, dB = N * N * 4;
    if (gamut) {
      const on = (((b0 + (tb > 0.5)) * N + g0 + (tg > 0.5)) * N + r0 + (tr > 0.5)) * 4;
      if (lut[on + 3]) { data[i] = data[i + 1] = data[i + 2] = 128; continue; }
    }
    if (!proof) continue;
    for (let k = 0; k < 3; k++) {
      const c00 = lut[o + k] + (lut[o + dR + k] - lut[o + k]) * tr;
      const c10 = lut[o + dG + k] + (lut[o + dG + dR + k] - lut[o + dG + k]) * tr;
      const c01 = lut[o + dB + k] + (lut[o + dB + dR + k] - lut[o + dB + k]) * tr;
      const c11 = lut[o + dB + dG + k] + (lut[o + dB + dG + dR + k] - lut[o + dB + dG + k]) * tr;
      const c0 = c00 + (c10 - c00) * tg, c1 = c01 + (c11 - c01) * tg;
      data[i + k] = Math.round(c0 + (c1 - c0) * tb);
    }
  }
}

// CMYK percentages for readouts.
export function cmykPercent(r, g, b) {
  return rgbToCmyk(r, g, b).map((v) => Math.round(v * 100));
}
