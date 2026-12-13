// Animated GIF encoder.
//
// encodeGif(frames, w, h, opts) -> Uint8Array
//   frames: [{ data: RGBA Uint8ClampedArray (w*h*4, straight alpha), delay: ms }]
//   opts.colors      palette size, 2..256 (one entry is kept for transparency when needed)
//   opts.dither      Floyd–Steinberg dithering (smoother gradients, bigger files)
//   opts.loop        0 = forever, n = play n+1 times, -1 = once (no loop block)
//   opts.alphaCutoff pixels with alpha below this are transparent (GIF has 1-bit alpha)
//
// One palette is shared by all frames (median cut over a 15-bit color histogram). Frames after
// the first only store what changed: unchanged pixels become transparent and each frame is
// cropped to the area that changed, which usually shrinks animated emotes a lot. When a pixel
// turns transparent, the previous frame is disposed to the background first so nothing lingers.
//
// encodeGifToFit(frames, w, h, maxBytes, opts) tries progressively smaller palettes (and drops
// dithering) until the file fits, and reports what it used.

const MAX_SAMPLES = 600000;

// ---- palette ----

export function buildHistogram(frames, alphaCutoff) {
  const count = new Uint32Array(32768), sr = new Float64Array(32768), sg = new Float64Array(32768), sb = new Float64Array(32768);
  let total = 0;
  for (const f of frames) total += f.data.length / 4;
  const step = Math.max(1, Math.floor(total / MAX_SAMPLES));
  let transparent = false;
  for (const f of frames) {
    const d = f.data;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] < alphaCutoff) { transparent = true; continue; }
      if (((i >> 2) % step) !== 0) continue;
      const k = ((d[i] >> 3) << 10) | ((d[i + 1] >> 3) << 5) | (d[i + 2] >> 3);
      count[k]++; sr[k] += d[i]; sg[k] += d[i + 1]; sb[k] += d[i + 2];
    }
  }
  return { count, sr, sg, sb, transparent };
}

// Median cut over the occupied histogram bins.
export function medianCut(h, maxColors) {
  const bins = [];
  for (let k = 0; k < 32768; k++) if (h.count[k]) bins.push(k);
  if (!bins.length) return [[0, 0, 0]];
  const ch = (k, c) => (c === 0 ? k >> 10 : c === 1 ? (k >> 5) & 31 : k & 31);
  const makeBox = (list) => {
    let lo = [31, 31, 31], hi = [0, 0, 0], n = 0;
    for (const k of list) {
      n += h.count[k];
      for (let c = 0; c < 3; c++) { const v = ch(k, c); if (v < lo[c]) lo[c] = v; if (v > hi[c]) hi[c] = v; }
    }
    const ranges = [hi[0] - lo[0], hi[1] - lo[1] * 1, hi[2] - lo[2]];
    // green matters most to the eye, blue least
    const weighted = [ranges[0] * 1.0, ranges[1] * 1.2, ranges[2] * 0.8];
    const axis = weighted.indexOf(Math.max(...weighted));
    return { list, n, axis, score: n * (Math.max(...weighted) + 1) };
  };
  let boxes = [makeBox(bins)];
  while (boxes.length < maxColors) {
    let bi = -1;
    for (let i = 0; i < boxes.length; i++) if (boxes[i].list.length > 1 && (bi < 0 || boxes[i].score > boxes[bi].score)) bi = i;
    if (bi < 0) break;
    const b = boxes[bi];
    const sorted = b.list.slice().sort((p, q) => ch(p, b.axis) - ch(q, b.axis));
    let acc = 0, cut = 1;
    for (let i = 0; i < sorted.length; i++) {
      acc += h.count[sorted[i]];
      if (acc >= b.n / 2) { cut = Math.min(sorted.length - 1, Math.max(1, i + (i === 0 ? 1 : 0))); break; }
    }
    boxes.splice(bi, 1, makeBox(sorted.slice(0, cut)), makeBox(sorted.slice(cut)));
  }
  return boxes.map((b) => {
    let r = 0, g = 0, bl = 0, n = 0;
    for (const k of b.list) { r += h.sr[k]; g += h.sg[k]; bl += h.sb[k]; n += h.count[k]; }
    return [Math.round(r / n), Math.round(g / n), Math.round(bl / n)];
  });
}

// Nearest palette entry for each 15-bit color, filled in on demand.
export function makeLookup(palette) {
  const table = new Int16Array(32768).fill(-1);
  return (r, g, b) => {
    const k = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    let idx = table[k];
    if (idx >= 0) return idx;
    let best = Infinity;
    const R = (r & 0xf8) | 4, G = (g & 0xf8) | 4, B = (b & 0xf8) | 4;
    for (let i = 0; i < palette.length; i++) {
      const p = palette[i], dr = p[0] - R, dg = p[1] - G, db = p[2] - B;
      const d = dr * dr * 2 + dg * dg * 4 + db * db * 3;
      if (d < best) { best = d; idx = i; }
    }
    table[k] = idx;
    return idx;
  };
}

// RGBA -> palette indices (T = transparent index).
export function mapFrame(data, w, h, palette, lookup, T, alphaCutoff, dither) {
  const out = new Uint8Array(w * h);
  if (!dither) {
    for (let p = 0, i = 0; p < w * h; p++, i += 4) out[p] = data[i + 3] < alphaCutoff ? T : lookup(data[i], data[i + 1], data[i + 2]);
    return out;
  }
  // Floyd–Steinberg on a float copy, opaque pixels only
  const err = new Float32Array(w * h * 3);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const p = y * w + x, i = p * 4;
      if (data[i + 3] < alphaCutoff) { out[p] = T; continue; }
      const r = Math.max(0, Math.min(255, data[i] + err[p * 3])), g = Math.max(0, Math.min(255, data[i + 1] + err[p * 3 + 1])), b = Math.max(0, Math.min(255, data[i + 2] + err[p * 3 + 2]));
      const idx = lookup(r | 0, g | 0, b | 0), c = palette[idx];
      out[p] = idx;
      const er = r - c[0], eg = g - c[1], eb = b - c[2];
      const spread = (dx, dy, f) => {
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || xx >= w || yy >= h) return;
        const q = yy * w + xx;
        if (data[q * 4 + 3] < alphaCutoff) return;
        err[q * 3] += er * f; err[q * 3 + 1] += eg * f; err[q * 3 + 2] += eb * f;
      };
      spread(1, 0, 7 / 16); spread(-1, 1, 3 / 16); spread(0, 1, 5 / 16); spread(1, 1, 1 / 16);
    }
  return out;
}

// ---- LZW ----

function lzw(indices, minCode, out) {
  out.byte(minCode);
  const clear = 1 << minCode, eoi = clear + 1;
  let codeSize = minCode + 1, next = eoi + 1;
  let dict = new Map();
  let bitBuf = 0, bitLen = 0;
  const block = [];
  const flushBlock = () => { out.byte(block.length); for (const b of block) out.byte(b); block.length = 0; };
  const emit = (code) => {
    bitBuf |= code << bitLen;
    bitLen += codeSize;
    while (bitLen >= 8) {
      block.push(bitBuf & 0xff);
      if (block.length === 255) flushBlock();
      bitBuf >>>= 8;
      bitLen -= 8;
    }
  };
  emit(clear);
  let prefix = indices[0];
  for (let i = 1; i < indices.length; i++) {
    const c = indices[i], key = prefix * 4096 + c;
    const hit = dict.get(key);
    if (hit !== undefined) { prefix = hit; continue; }
    emit(prefix);
    if (next < 4096) {
      dict.set(key, next++);
      if (next > (1 << codeSize) && codeSize < 12) codeSize++;
    } else {
      emit(clear);
      dict = new Map();
      codeSize = minCode + 1;
      next = eoi + 1;
    }
    prefix = c;
  }
  emit(prefix);
  emit(eoi);
  if (bitLen > 0) { block.push(bitBuf & 0xff); if (block.length === 255) flushBlock(); }
  if (block.length) flushBlock();
  out.byte(0);
}

function byteWriter() {
  let buf = new Uint8Array(1 << 16), n = 0;
  const grow = (k) => { if (n + k > buf.length) { const b = new Uint8Array(Math.max(buf.length * 2, n + k)); b.set(buf); buf = b; } };
  return {
    byte(v) { grow(1); buf[n++] = v & 0xff; },
    word(v) { grow(2); buf[n++] = v & 0xff; buf[n++] = (v >> 8) & 0xff; },
    bytes(a) { grow(a.length); buf.set(a, n); n += a.length; },
    str(s) { for (let i = 0; i < s.length; i++) this.byte(s.charCodeAt(i)); },
    result() { return buf.slice(0, n); },
  };
}

// ---- encoder ----

export function encodeGif(frames, w, h, { colors = 256, dither = false, loop = 0, alphaCutoff = 128 } = {}) {
  if (!frames.length) throw new Error('No frames to save');
  const hist = buildHistogram(frames, alphaCutoff);
  // a frame that differs from the one before uses transparency for "unchanged", so keep a slot
  const needT = hist.transparent || frames.length > 1;
  const maxColors = Math.max(2, Math.min(256, colors) - (needT ? 1 : 0));
  const palette = medianCut(hist, maxColors);
  const T = needT ? palette.length : -1;
  const used = palette.length + (needT ? 1 : 0);
  let bits = 1;
  while ((1 << bits) < used) bits++;
  const lookup = makeLookup(palette);
  const idx = frames.map((f) => mapFrame(f.data, w, h, palette, lookup, T, alphaCutoff, dither));

  // frame k needs a cleared canvas when a pixel goes from opaque to transparent
  const n = idx.length;
  const needsClear = new Array(n).fill(false);
  if (T >= 0) {
    for (let k = 0; k < n; k++) {
      const a = idx[(k - 1 + n) % n], b = idx[k];
      if (n === 1) break;
      for (let p = 0; p < w * h; p++) if (b[p] === T && a[p] !== T) { needsClear[k] = true; break; }
    }
  }

  const out = byteWriter();
  out.str('GIF89a');
  out.word(w); out.word(h);
  out.byte(0x80 | ((bits - 1) << 4) | (bits - 1)); // global color table, color resolution, size
  out.byte(needT ? T : 0); // background color index
  out.byte(0);
  for (let i = 0; i < 1 << bits; i++) {
    const c = palette[i] ?? [0, 0, 0];
    out.byte(c[0]); out.byte(c[1]); out.byte(c[2]);
  }
  if (n > 1 && loop >= 0) { // NETSCAPE2.0 looping
    out.byte(0x21); out.byte(0xff); out.byte(11); out.str('NETSCAPE2.0');
    out.byte(3); out.byte(1); out.word(loop); out.byte(0);
  }
  const minCode = Math.max(2, bits);
  for (let k = 0; k < n; k++) {
    const canDiff = k > 0 && T >= 0 && !needsClear[k];
    const nextClears = n > 1 && needsClear[(k + 1) % n];
    let data = idx[k];
    if (canDiff) {
      const prev = idx[k - 1];
      data = new Uint8Array(w * h);
      for (let p = 0; p < w * h; p++) data[p] = idx[k][p] === prev[p] ? T : idx[k][p];
    }
    // crop to what's drawn, unless this frame must clear the whole canvas afterwards
    let x0 = 0, y0 = 0, x1 = w - 1, y1 = h - 1;
    if (canDiff && !nextClears) {
      x0 = w; y0 = h; x1 = -1; y1 = -1;
      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++)
          if (data[y * w + x] !== T) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      if (x1 < 0) { x0 = y0 = x1 = y1 = 0; } // nothing changed: a 1-pixel transparent frame keeps the timing
    }
    const fw = x1 - x0 + 1, fh = y1 - y0 + 1;
    const cs = Math.max(2, Math.round((frames[k].delay ?? 100) / 10));
    out.byte(0x21); out.byte(0xf9); out.byte(4);
    out.byte(((nextClears ? 2 : 1) << 2) | (T >= 0 ? 1 : 0));
    out.word(n > 1 ? cs : 0);
    out.byte(T >= 0 ? T : 0);
    out.byte(0);
    out.byte(0x2c); out.word(x0); out.word(y0); out.word(fw); out.word(fh); out.byte(0);
    let sub = data;
    if (fw !== w || fh !== h) {
      sub = new Uint8Array(fw * fh);
      for (let y = 0; y < fh; y++) sub.set(data.subarray((y0 + y) * w + x0, (y0 + y) * w + x0 + fw), y * fw);
    }
    lzw(sub, minCode, out);
  }
  out.byte(0x3b);
  return out.result();
}

// Smallest-loss settings that fit in maxBytes, or the smallest attempt if none fits.
export function encodeGifToFit(frames, w, h, maxBytes, opts = {}) {
  const tries = [];
  const dither = opts.dither ?? false;
  for (const colors of [256, 192, 128, 96, 64, 48, 32, 24, 16]) {
    for (const d of dither ? [true, false] : [false]) {
      const bytes = encodeGif(frames, w, h, { ...opts, colors, dither: d });
      tries.push({ bytes, colors, dither: d });
      if (bytes.length <= maxBytes) return { bytes, colors, dither: d, fits: true };
    }
  }
  const smallest = tries.reduce((a, b) => (b.bytes.length < a.bytes.length ? b : a));
  return { ...smallest, fits: false };
}
