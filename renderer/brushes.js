// Brushes: presets (shape, size, spacing, jitter, pressure), the built-in textured tips, Photoshop
// .abr import, and stroke smoothing.
//
// A preset: { id, name, tip: null (round) | tipId, size, hardness, flow, spacing (× size),
//   angle (°), roundness (%), scatter (× size), sizeJitter, angleJitter (°), opacityJitter (0..1),
//   pressureSize, pressureOpacity, smoothing (0..100) }
// Tips are grayscale images { w, h, data: Uint8Array (255 = paint) } kept apart from presets.

export const DYNAMICS = {
  spacing: 0.1, angle: 0, roundness: 100, scatter: 0, sizeJitter: 0, angleJitter: 0, opacityJitter: 0,
  pressureSize: true, pressureOpacity: false, smoothing: 0,
};

// Built-in presets. Tips named 'gen:*' are drawn by makeTip() the first time they're needed.
export const BUILTIN_PRESETS = [
  { id: 'hard-round', name: 'Hard Round', tip: null, size: 24, hardness: 100, flow: 100 },
  { id: 'soft-round', name: 'Soft Round', tip: null, size: 60, hardness: 0, flow: 100 },
  { id: 'airbrush', name: 'Airbrush', tip: null, size: 120, hardness: 0, flow: 8, spacing: 0.05, pressureOpacity: true },
  { id: 'inking', name: 'Inking Pen', tip: null, size: 8, hardness: 90, flow: 100, spacing: 0.05, smoothing: 45 },
  { id: 'pencil', name: 'Pencil', tip: 'gen:grain', size: 6, hardness: 100, flow: 85, spacing: 0.08, pressureOpacity: true, smoothing: 20 },
  { id: 'marker', name: 'Marker', tip: null, size: 30, hardness: 85, flow: 35, spacing: 0.04, roundness: 45, angle: 35 },
  { id: 'chalk', name: 'Chalk', tip: 'gen:chalk', size: 48, hardness: 100, flow: 90, spacing: 0.18, angleJitter: 180 },
  { id: 'charcoal', name: 'Charcoal', tip: 'gen:charcoal', size: 36, hardness: 100, flow: 75, spacing: 0.12, angleJitter: 30, pressureOpacity: true },
  { id: 'spatter', name: 'Spatter', tip: 'gen:spatter', size: 70, hardness: 100, flow: 100, spacing: 0.4, scatter: 0.6, sizeJitter: 0.5, angleJitter: 180 },
  { id: 'watercolor', name: 'Watercolor Wash', tip: 'gen:wash', size: 90, hardness: 100, flow: 12, spacing: 0.12, sizeJitter: 0.2, angleJitter: 180, pressureOpacity: true },
  { id: 'grass', name: 'Grass', tip: 'gen:grass', size: 80, hardness: 100, flow: 100, spacing: 0.3, scatter: 0.4, sizeJitter: 0.4, angleJitter: 20 },
  { id: 'stars', name: 'Sparkles', tip: 'gen:star', size: 40, hardness: 100, flow: 100, spacing: 1.2, scatter: 1.5, sizeJitter: 0.7, angleJitter: 45 },
];

/* ---------- a tiny seeded random, so tips look the same every time ---------- */
function rng(seed) {
  let s = seed >>> 0 || 1;
  return () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return (s >>> 0) / 4294967296; };
}

// Draw a built-in tip (browser only: uses a canvas).
export function makeTip(id, S = 128) {
  const c = new OffscreenCanvas(S, S), g = c.getContext('2d', { willReadFrequently: true });
  const r = rng([...id].reduce((h, ch) => h * 31 + ch.charCodeAt(0), 7));
  g.fillStyle = '#fff';
  const dot = (x, y, rad, a = 1) => { g.globalAlpha = a; g.beginPath(); g.arc(x, y, rad, 0, Math.PI * 2); g.fill(); };
  switch (id) {
    case 'gen:grain':
      for (let i = 0; i < 900; i++) { const a = r() * Math.PI * 2, d = Math.sqrt(r()) * S * 0.46; dot(S / 2 + Math.cos(a) * d, S / 2 + Math.sin(a) * d, 1 + r() * 2.2, 0.35 + r() * 0.6); }
      break;
    case 'gen:chalk':
      for (let i = 0; i < 1400; i++) { const a = r() * Math.PI * 2, d = Math.pow(r(), 0.7) * S * 0.47; dot(S / 2 + Math.cos(a) * d, S / 2 + Math.sin(a) * d * 0.8, 0.8 + r() * 2.5, r() < 0.25 ? 0.15 : 0.8); }
      break;
    case 'gen:charcoal':
      for (let i = 0; i < 70; i++) {
        g.globalAlpha = 0.25 + r() * 0.5;
        g.lineWidth = 1 + r() * 4;
        g.strokeStyle = '#fff';
        g.beginPath();
        const x = S * (0.15 + r() * 0.7), y = S * (0.1 + r() * 0.2);
        g.moveTo(x, y);
        g.lineTo(x + (r() - 0.5) * S * 0.15, S * (0.7 + r() * 0.2));
        g.stroke();
      }
      break;
    case 'gen:spatter':
      for (let i = 0; i < 26; i++) { const a = r() * Math.PI * 2, d = Math.pow(r(), 0.6) * S * 0.42; dot(S / 2 + Math.cos(a) * d, S / 2 + Math.sin(a) * d, 2 + Math.pow(r(), 3) * 12, 0.9); }
      break;
    case 'gen:wash': {
      const grd = g.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S * 0.48);
      grd.addColorStop(0, 'rgba(255,255,255,0.55)'); grd.addColorStop(0.75, 'rgba(255,255,255,0.75)'); grd.addColorStop(0.92, 'rgba(255,255,255,1)'); grd.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = grd;
      g.beginPath();
      for (let k = 0; k <= 24; k++) { const a = (k / 24) * Math.PI * 2, rad = S * (0.4 + r() * 0.08); g.lineTo(S / 2 + Math.cos(a) * rad, S / 2 + Math.sin(a) * rad); }
      g.fill();
      break;
    }
    case 'gen:grass':
      g.strokeStyle = '#fff';
      for (let i = 0; i < 9; i++) {
        const x = S * (0.2 + r() * 0.6), lean = (r() - 0.5) * S * 0.5;
        g.globalAlpha = 0.85; g.lineWidth = 2 + r() * 3; g.lineCap = 'round';
        g.beginPath(); g.moveTo(x, S * 0.98); g.quadraticCurveTo(x + lean * 0.3, S * 0.5, x + lean, S * (0.05 + r() * 0.3)); g.stroke();
      }
      break;
    case 'gen:star':
      g.beginPath();
      for (let k = 0; k < 8; k++) { const a = (k / 8) * Math.PI * 2, rad = k % 2 ? S * 0.1 : S * 0.48; g.lineTo(S / 2 + Math.cos(a) * rad, S / 2 + Math.sin(a) * rad); }
      g.fill();
      break;
    default: dot(S / 2, S / 2, S * 0.48);
  }
  const d = g.getImageData(0, 0, S, S).data, out = new Uint8Array(S * S);
  for (let i = 0; i < out.length; i++) out[i] = d[i * 4 + 3];
  return { w: S, h: S, data: out };
}

/* ---------- per-dab dynamics ---------- */

// Where and how the next dab lands. `rand` is a () => 0..1 function; `pressure` 0..1.
export function dabParams(b, x, y, pressure, rand, strokeAngle = 0) {
  const p = Math.max(0.02, Math.min(1, pressure));
  let size = b.size * (b.pressureSize ? p : 1);
  if (b.sizeJitter) size *= 1 - b.sizeJitter * rand();
  let alpha = (b.flow / 100) * (b.pressureOpacity ? p : 1);
  if (b.opacityJitter) alpha *= 1 - b.opacityJitter * rand();
  let angle = ((b.angle ?? 0) * Math.PI) / 180;
  if (b.angleJitter) angle += (((rand() * 2 - 1) * b.angleJitter) * Math.PI) / 180;
  if (b.followStroke) angle += strokeAngle;
  let dx = 0, dy = 0;
  if (b.scatter) { const a = rand() * Math.PI * 2, d = rand() * b.scatter * b.size; dx = Math.cos(a) * d; dy = Math.sin(a) * d; }
  return { x: x + dx, y: y + dy, size: Math.max(0.5, size), alpha: Math.max(0, Math.min(1, alpha)), angle, roundness: (b.roundness ?? 100) / 100 };
}

// "Pulled string" smoothing: the brush trails the pointer on a string `radius` long, so small
// wobbles never reach the canvas. Returns the new brush position (or null if it didn't move).
export function smoothStep(at, target, radius) {
  const dx = target.x - at.x, dy = target.y - at.y, d = Math.hypot(dx, dy);
  if (d <= radius) return null;
  const k = (d - radius) / d;
  return { x: at.x + dx * k, y: at.y + dy * k };
}
export const smoothingRadius = (smoothing, zoom) => (smoothing / 100) * 40 / Math.max(0.05, zoom); // 40 screen px at 100%

/* ---------- Photoshop .abr (sampled brushes, versions 1, 2, 6 and 10) ---------- */

function reader(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let o = 0;
  return {
    get pos() { return o; }, set pos(p) { o = p; }, get left() { return bytes.length - o; },
    u8: () => v.getUint8(o++), u16: () => { const x = v.getUint16(o); o += 2; return x; },
    i16: () => { const x = v.getInt16(o); o += 2; return x; }, u32: () => { const x = v.getUint32(o); o += 4; return x; },
    i32: () => { const x = v.getInt32(o); o += 4; return x; }, str4: () => String.fromCharCode(...bytes.subarray(o, (o += 4))),
    bytes: (n) => bytes.subarray(o, (o += n)), skip: (n) => { o += n; },
  };
}

// PackBits rows: `h` 16-bit row lengths, then the rows.
function unpackRows(r, w, h, depth) {
  const bpp = depth === 16 ? 2 : 1;
  const lens = [];
  for (let y = 0; y < h; y++) lens.push(r.u16());
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const end = r.pos + lens[y], row = new Uint8Array(w * bpp);
    let n = 0;
    while (r.pos < end && n < row.length) {
      let c = r.u8();
      if (c > 127) { c = 257 - c; const val = r.u8(); for (let i = 0; i < c && n < row.length; i++) row[n++] = val; }
      else if (c < 128) { for (let i = 0; i <= c && n < row.length; i++) row[n++] = r.u8(); }
    }
    r.pos = end;
    for (let x = 0; x < w; x++) out[y * w + x] = row[x * bpp];
  }
  return out;
}

function sampleData(r, w, h, depth, compressed) {
  if (w <= 0 || h <= 0 || w > 5000 || h > 5000) throw new Error('A brush in this file has an odd size');
  if (compressed) return unpackRows(r, w, h, depth);
  const bpp = depth === 16 ? 2 : 1, raw = r.bytes(w * h * bpp), out = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) out[i] = raw[i * bpp];
  return out;
}

// -> [{ name, w, h, data }] (data: 255 = paint). Throws with a plain message when it can't.
export function parseAbr(bytes, baseName = 'Brush') {
  const r = reader(bytes);
  const version = r.u16();
  const out = [];
  if (version === 1 || version === 2) {
    const count = r.u16();
    for (let i = 0; i < count && r.left > 6; i++) {
      const type = r.u16(), size = r.u32(), next = r.pos + size;
      if (type === 2) { // sampled
        r.skip(4); // misc
        r.skip(2); // spacing
        if (version === 2) { const n = r.u32(); r.skip(n * 2); } // unicode name
        r.skip(1); // antialias
        r.skip(8); // short bounds
        const top = r.i32(), left = r.i32(), bottom = r.i32(), right = r.i32();
        const depth = r.u16(), comp = r.u8();
        const w = right - left, h = bottom - top;
        out.push({ name: `${baseName} ${out.length + 1}`, w, h, data: sampleData(r, w, h, depth, comp) });
      }
      r.pos = next;
    }
    return out;
  }
  if (version !== 6 && version !== 10) throw new Error(`This .abr is version ${version}; Strata reads versions 1, 2, 6 and 10`);
  const sub = r.u16();
  // find the 'samp' section
  while (r.left > 12) {
    const sig = r.str4(), key = r.str4(), len = r.u32();
    const end = r.pos + len;
    if (sig !== '8BIM') throw new Error('This .abr file looks damaged');
    if (key !== 'samp') { r.pos = r.pos + len; continue; }
    while (r.pos < end - 4) {
      const bsize = r.u32();
      let bend = bsize;
      while (bend % 4) bend++;
      const next = r.pos + bend;
      try {
        r.skip(sub === 1 ? 47 : 301); // id string and settings that don't matter here
        const top = r.i32(), left = r.i32(), bottom = r.i32(), right = r.i32();
        const depth = r.u16(), comp = r.u8();
        const w = right - left, h = bottom - top;
        out.push({ name: `${baseName} ${out.length + 1}`, w, h, data: sampleData(r, w, h, depth, comp) });
      } catch { /* skip a brush we can't read */ }
      r.pos = next;
    }
    break;
  }
  if (!out.length) throw new Error('No sampled brushes found in this .abr file');
  return out;
}

// Fit a tip into maxSide px (keeps big imported tips light). Tip in, tip out.
export function shrinkTip(tip, maxSide = 256) {
  const k = maxSide / Math.max(tip.w, tip.h);
  if (k >= 1) return tip;
  const w = Math.max(1, Math.round(tip.w * k)), h = Math.max(1, Math.round(tip.h * k)), data = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { // box filter
    const x0 = Math.floor(x / k), x1 = Math.min(tip.w, Math.ceil((x + 1) / k)), y0 = Math.floor(y / k), y1 = Math.min(tip.h, Math.ceil((y + 1) / k));
    let s = 0, n = 0;
    for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) { s += tip.data[yy * tip.w + xx]; n++; }
    data[y * w + x] = n ? Math.round(s / n) : 0;
  }
  return { ...tip, w, h, data };
}

// Tips are stored as base64 so presets can be saved as JSON.
export function tipToB64(t) {
  let bin = '';
  for (let i = 0; i < t.data.length; i += 8192) bin += String.fromCharCode(...t.data.subarray(i, i + 8192));
  return { w: t.w, h: t.h, b64: btoa(bin) };
}
export const tipFromB64 = (t) => ({ w: t.w, h: t.h, data: Uint8Array.from(atob(t.b64), (c) => c.charCodeAt(0)) });
