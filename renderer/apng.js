// Animated PNG (APNG) encoder — what Discord stickers use.
//
// encodeApng(frames, w, h, opts) -> Promise<Uint8Array>
//   frames: [{ data: RGBA Uint8ClampedArray (w*h*4, straight alpha), delay: ms }]
//   opts.colors  0 = full color with soft alpha (RGBA); 2..256 = a shared palette with 1-bit
//                transparency (much smaller, hard edges)
//   opts.dither  Floyd–Steinberg dithering in palette mode
//   opts.loop    0 = forever, n = play n times
//
// Frames after the first only store the rectangle that changed (blend "source", dispose
// "none"), so a small character moving on a transparent sticker stays small. Delays are kept to
// the millisecond (delay_num / 1000). Rows use the PNG filter that looks cheapest to compress,
// and the data is deflated with the browser's CompressionStream.
//
// encodeApngToFit(frames, w, h, maxBytes, opts) tries full color first, then smaller palettes.

import { buildHistogram, medianCut, makeLookup, mapFrame } from './gif.js';

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes, crc = 0xffffffff) {
  for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return crc;
}

async function deflate(bytes) {
  const cs = new CompressionStream('deflate'); // zlib wrapper, as PNG wants
  const stream = new Blob([bytes]).stream().pipeThrough(cs);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

// Filter each row (None/Sub/Up/Average/Paeth), picking the one with the smallest sum of
// absolute signed bytes — the usual "minimum sum" heuristic.
function filterRows(px, w, h, bpp) {
  const stride = w * bpp, out = new Uint8Array(h * (stride + 1));
  const cand = Array.from({ length: 5 }, () => new Uint8Array(stride));
  const zero = new Uint8Array(stride);
  for (let y = 0; y < h; y++) {
    const row = px.subarray(y * stride, (y + 1) * stride), up = y ? px.subarray((y - 1) * stride, y * stride) : zero;
    let best = 0, bestSum = Infinity;
    for (let f = 0; f < 5; f++) {
      const c = cand[f];
      let sum = 0;
      for (let i = 0; i < stride; i++) {
        const a = i >= bpp ? row[i - bpp] : 0, b = up[i], cc = i >= bpp ? up[i - bpp] : 0;
        let pred = 0;
        if (f === 1) pred = a;
        else if (f === 2) pred = b;
        else if (f === 3) pred = (a + b) >> 1;
        else if (f === 4) {
          const p = a + b - cc, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - cc);
          pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : cc;
        }
        const v = (row[i] - pred) & 0xff;
        c[i] = v;
        sum += v < 128 ? v : 256 - v;
        if (sum >= bestSum) break;
      }
      if (sum < bestSum) { bestSum = sum; best = f; }
    }
    // recompute the winner (the loop above may have stopped early on it)
    const c = cand[best], o = y * (stride + 1);
    out[o] = best;
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? row[i - bpp] : 0, b = up[i], cc = i >= bpp ? up[i - bpp] : 0;
      let pred = 0;
      if (best === 1) pred = a;
      else if (best === 2) pred = b;
      else if (best === 3) pred = (a + b) >> 1;
      else if (best === 4) {
        const p = a + b - cc, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - cc);
        pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : cc;
      }
      c[i] = (row[i] - pred) & 0xff;
    }
    out.set(c, o + 1);
  }
  return out;
}

function chunkWriter() {
  const parts = [];
  let size = 0;
  const u32 = (n) => new Uint8Array([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
  return {
    raw(bytes) { parts.push(bytes); size += bytes.length; },
    chunk(type, data) {
      const t = new TextEncoder().encode(type);
      this.raw(u32(data.length));
      this.raw(t);
      this.raw(data);
      this.raw(u32((crc32(data, crc32(t)) ^ 0xffffffff) >>> 0));
    },
    result() {
      const out = new Uint8Array(size);
      let o = 0;
      for (const p of parts) { out.set(p, o); o += p.length; }
      return out;
    },
  };
}

function be(...fields) { // [value, bytes] pairs -> big-endian bytes
  const out = [];
  for (const [v, n] of fields) for (let i = n - 1; i >= 0; i--) out.push((v / 2 ** (8 * i)) & 255);
  return new Uint8Array(out);
}

// The rectangle where two frames differ (pixel units), or null when they're identical.
function changedRect(a, b, w, h, bpp) {
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) {
    const o = y * w * bpp;
    for (let x = 0; x < w; x++) {
      const i = o + x * bpp;
      let same = true;
      for (let c = 0; c < bpp; c++) if (a[i + c] !== b[i + c]) { same = false; break; }
      if (!same) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    }
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

function crop(px, w, bpp, r) {
  const out = new Uint8Array(r.w * r.h * bpp);
  for (let y = 0; y < r.h; y++) out.set(px.subarray(((r.y + y) * w + r.x) * bpp, ((r.y + y) * w + r.x + r.w) * bpp), y * r.w * bpp);
  return out;
}

export async function encodeApng(frames, w, h, { colors = 0, dither = false, loop = 0 } = {}) {
  if (!frames.length) throw new Error('No frames to save');
  const palette = colors >= 2;
  let bpp = 4, planes, pal = null, T = -1;
  if (palette) {
    const cutoff = 128;
    const hist = buildHistogram(frames, cutoff);
    const needT = hist.transparent;
    const p = medianCut(hist, Math.max(2, Math.min(256, colors) - (needT ? 1 : 0)));
    T = needT ? p.length : -1;
    pal = p;
    const lookup = makeLookup(p);
    planes = frames.map((f) => mapFrame(f.data, w, h, p, lookup, T, cutoff, dither));
    bpp = 1;
  } else {
    // fully transparent pixels all become 0,0,0,0 so they compare (and compress) the same
    planes = frames.map((f) => {
      const d = new Uint8Array(f.data.buffer, f.data.byteOffset, f.data.length).slice();
      for (let i = 0; i < d.length; i += 4) if (d[i + 3] === 0) d[i] = d[i + 1] = d[i + 2] = 0;
      return d;
    });
  }

  const out = chunkWriter();
  out.raw(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  out.chunk('IHDR', be([w, 4], [h, 4], [8, 1], [palette ? 3 : 6, 1], [0, 1], [0, 1], [0, 1]));
  const n = planes.length, animated = n > 1;
  if (animated) out.chunk('acTL', be([n, 4], [Math.max(0, loop), 4]));
  if (palette) {
    const count = pal.length + (T >= 0 ? 1 : 0), plte = new Uint8Array(count * 3);
    pal.forEach((c, i) => plte.set(c, i * 3));
    out.chunk('PLTE', plte);
    if (T >= 0) { const trns = new Uint8Array(T + 1).fill(255); trns[T] = 0; out.chunk('tRNS', trns); }
  }
  let seq = 0;
  for (let k = 0; k < n; k++) {
    let r = { x: 0, y: 0, w, h };
    if (k > 0) r = changedRect(planes[k - 1], planes[k], w, h, bpp) ?? { x: 0, y: 0, w: 1, h: 1 };
    if (animated) {
      const delay = Math.max(1, Math.round(frames[k].delay ?? 100));
      out.chunk('fcTL', be([seq++, 4], [r.w, 4], [r.h, 4], [r.x, 4], [r.y, 4], [Math.min(65535, delay), 2], [1000, 2], [0, 1], [0, 1]));
    }
    const px = r.w === w && r.h === h ? planes[k] : crop(planes[k], w, bpp, r);
    const z = await deflate(filterRows(px, r.w, r.h, bpp));
    if (k === 0) out.chunk('IDAT', z);
    else {
      const d = new Uint8Array(z.length + 4);
      d.set(be([seq++, 4]));
      d.set(z, 4);
      out.chunk('fdAT', d);
    }
  }
  out.chunk('IEND', new Uint8Array(0));
  return out.result();
}

// Full color if it fits, otherwise the largest palette that does (or the smallest attempt).
export async function encodeApngToFit(frames, w, h, maxBytes, opts = {}) {
  const tries = [];
  for (const colors of [0, 256, 128, 64, 32]) {
    const bytes = await encodeApng(frames, w, h, { ...opts, colors });
    tries.push({ bytes, colors });
    if (bytes.length <= maxBytes) return { bytes, colors, fits: true };
  }
  const smallest = tries.reduce((a, b) => (b.bytes.length < a.bytes.length ? b : a));
  return { ...smallest, fits: false };
}

// Is this PNG animated (has an acTL chunk before the image data)?
export function isApng(bytes) {
  if (!(bytes[0] === 0x89 && bytes[1] === 0x50)) return false;
  let o = 8;
  while (o + 8 <= bytes.length) {
    const len = ((bytes[o] << 24) | (bytes[o + 1] << 16) | (bytes[o + 2] << 8) | bytes[o + 3]) >>> 0;
    const type = String.fromCharCode(bytes[o + 4], bytes[o + 5], bytes[o + 6], bytes[o + 7]);
    if (type === 'acTL') return true;
    if (type === 'IDAT') return false;
    o += 12 + len;
  }
  return false;
}
