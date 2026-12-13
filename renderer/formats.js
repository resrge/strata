// 16-bit PNG and TIFF: open (to 8-bit with dithering) and save (8 or 16 bits per channel).
// Also reads the name of an embedded colour profile. Works in Electron, browsers and Node 18+.

/* ---------- zlib via Compression Streams ---------- */

async function streamAll(stream, bytes) {
  const out = new Blob([bytes]).stream().pipeThrough(stream);
  return new Uint8Array(await new Response(out).arrayBuffer());
}
export const inflate = (bytes) => streamAll(new DecompressionStream('deflate'), bytes);
export const deflate = (bytes) => streamAll(new CompressionStream('deflate'), bytes);

/* ---------- 16 → 8 bits with ordered dithering ---------- */

const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v + 0.5) / 16);
const to8 = (v16, x, y) => Math.min(255, Math.floor(v16 / 257 + BAYER[(y & 3) * 4 + (x & 3)] - 0.5 + 0.5));

/* ---------- PNG ---------- */

const PNG_SIG = [137, 80, 78, 71, 13, 10, 26, 10];
export const isPng = (b) => PNG_SIG.every((v, i) => b[i] === v);

function pngChunks(b) {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength), out = [];
  for (let o = 8; o + 8 <= b.length;) {
    const len = v.getUint32(o), type = String.fromCharCode(...b.subarray(o + 4, o + 8));
    out.push({ type, data: b.subarray(o + 8, o + 8 + len), at: o });
    o += 12 + len;
    if (type === 'IEND') break;
  }
  return out;
}

export function pngInfo(b) {
  if (!isPng(b)) return null;
  const ch = pngChunks(b), ih = ch.find((c) => c.type === 'IHDR');
  if (!ih) return null;
  const v = new DataView(ih.data.buffer, ih.data.byteOffset, ih.data.byteLength);
  const iccp = ch.find((c) => c.type === 'iCCP');
  return {
    w: v.getUint32(0), h: v.getUint32(4), depth: ih.data[8], colorType: ih.data[9], interlace: ih.data[12],
    profile: iccp ? latin1(iccp.data.subarray(0, iccp.data.indexOf(0))) : ch.some((c) => c.type === 'sRGB') ? 'sRGB' : null,
  };
}
const latin1 = (b) => String.fromCharCode(...b);

const paeth = (a, b, c) => { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); return pa <= pb && pa <= pc ? a : pb <= pc ? b : c; };

// Decodes a non-interlaced 16-bit PNG (grey, grey+alpha, RGB, RGBA) to 8-bit RGBA, dithered.
export async function decodePng16(b) {
  const info = pngInfo(b);
  if (!info || info.depth !== 16 || info.interlace) return null;
  const chans = { 0: 1, 2: 3, 4: 2, 6: 4 }[info.colorType];
  if (!chans) return null;
  const { w, h } = info, bpp = chans * 2, stride = w * bpp;
  const idat = pngChunks(b).filter((c) => c.type === 'IDAT');
  const z = new Uint8Array(idat.reduce((n, c) => n + c.data.length, 0));
  let o = 0;
  for (const c of idat) { z.set(c.data, o); o += c.data.length; }
  const raw = await inflate(z);
  if (raw.length < (stride + 1) * h) throw new Error('This PNG is cut short');
  const cur = new Uint8Array(stride), prev = new Uint8Array(stride), out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? cur[i - bpp] : 0, up = prev[i], c = i >= bpp ? prev[i - bpp] : 0;
      cur[i] = (row[i] + (f === 1 ? a : f === 2 ? up : f === 3 ? (a + up) >> 1 : f === 4 ? paeth(a, up, c) : 0)) & 255;
    }
    for (let x = 0; x < w; x++) {
      const s = (k) => (cur[x * bpp + k * 2] << 8) | cur[x * bpp + k * 2 + 1], d = (y * w + x) * 4;
      if (chans <= 2) { out[d] = out[d + 1] = out[d + 2] = to8(s(0), x, y); out[d + 3] = chans === 2 ? to8(s(1), x, y) : 255; }
      else { out[d] = to8(s(0), x, y); out[d + 1] = to8(s(1), x, y); out[d + 2] = to8(s(2), x, y); out[d + 3] = chans === 4 ? to8(s(3), x, y) : 255; }
    }
    prev.set(cur);
  }
  return { w, h, data: out, depth: 16, profile: info.profile };
}

const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(bytes) { let c = 0xffffffff; for (const b of bytes) c = CRC[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function chunk(type, data) {
  const out = new Uint8Array(12 + data.length), v = new DataView(out.buffer);
  v.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  v.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}
const concat = (parts) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };

// Adds an sRGB chunk (rendering intent: perceptual) after IHDR, so viewers know the colours are sRGB.
export function tagPngSrgb(b) {
  if (!isPng(b) || pngChunks(b).some((c) => c.type === 'sRGB' || c.type === 'iCCP')) return b;
  const ih = pngChunks(b).find((c) => c.type === 'IHDR'), end = ih.at + 12 + ih.data.length;
  return concat([b.subarray(0, end), chunk('sRGB', Uint8Array.of(0)), b.subarray(end)]);
}

// RGBA 8-bit -> 16-bit RGBA PNG (values × 257, so it round-trips exactly), Sub filter.
export async function encodePng16(rgba, w, h) {
  const stride = w * 8, raw = new Uint8Array((stride + 1) * h);
  for (let y = 0; y < h; y++) {
    const o = y * (stride + 1);
    raw[o] = 1; // Sub
    for (let x = 0; x < w; x++) for (let k = 0; k < 4; k++) {
      const v = rgba[(y * w + x) * 4 + k], p = x ? rgba[(y * w + x - 1) * 4 + k] : 0, i = o + 1 + x * 8 + k * 2;
      raw[i] = (v - p) & 255; raw[i + 1] = (v - p) & 255; // high and low byte are equal (v·257)
    }
  }
  const ih = new Uint8Array(13), v = new DataView(ih.buffer);
  v.setUint32(0, w); v.setUint32(4, h); ih[8] = 16; ih[9] = 6;
  return concat([Uint8Array.from(PNG_SIG), chunk('IHDR', ih), chunk('sRGB', Uint8Array.of(0)), chunk('IDAT', await deflate(raw)), chunk('IEND', new Uint8Array(0))]);
}

/* ---------- TIFF ---------- */

export const isTiff = (b) => (b[0] === 0x49 && b[1] === 0x49 && b[2] === 42 && b[3] === 0) || (b[0] === 0x4d && b[1] === 0x4d && b[2] === 0 && b[3] === 42);

function lzwDecode(src, expected) {
  const out = new Uint8Array(expected);
  const prefix = new Int32Array(4096), suffix = new Uint8Array(4096), first = new Uint8Array(4096), len = new Uint32Array(4096);
  for (let i = 0; i < 256; i++) { suffix[i] = first[i] = i; len[i] = 1; prefix[i] = -1; }
  let n = 0, bitPos = 0, codeLen = 9, next = 258, prev = -1;
  const total = src.length * 8;
  const write = (code) => { // the string for `code`, written back to front
    const l = len[code];
    let c = code, at = n + l - 1;
    while (c >= 0) { if (at < expected) out[at] = suffix[c]; at--; c = prefix[c]; }
    n += l;
  };
  while (n < expected && bitPos + codeLen <= total) {
    let code = 0;
    for (let i = 0; i < codeLen; i++, bitPos++) code = (code << 1) | ((src[bitPos >> 3] >> (7 - (bitPos & 7))) & 1);
    if (code === 257) break;
    if (code === 256) { codeLen = 9; next = 258; prev = -1; continue; }
    if (prev < 0) { write(code); prev = code; continue; }
    if (code < next) {
      write(code);
      if (next < 4096) { prefix[next] = prev; suffix[next] = first[code]; first[next] = first[prev]; len[next] = len[prev] + 1; next++; }
    } else {
      if (next >= 4096) break;
      prefix[next] = prev; suffix[next] = first[prev]; first[next] = first[prev]; len[next] = len[prev] + 1;
      write(next); next++;
    }
    prev = code;
    if (next + 1 >= (1 << codeLen) && codeLen < 12) codeLen++; // TIFF's "early change"
  }
  return out;
}

function packBitsDecode(src, expected) {
  const out = new Uint8Array(expected);
  let i = 0, n = 0;
  while (i < src.length && n < expected) {
    const c = (src[i++] << 24) >> 24;
    if (c >= 0) { for (let k = 0; k <= c && n < expected; k++) out[n++] = src[i++]; }
    else if (c !== -128) { const v = src[i++]; for (let k = 0; k < 1 - c && n < expected; k++) out[n++] = v; }
  }
  return out;
}

// Reads the first image of a TIFF: 8- or 16-bit grey/RGB(+alpha), strips or tiles,
// no compression, LZW, Deflate or PackBits, with or without the horizontal predictor.
export async function decodeTiff(b) {
  if (!isTiff(b)) return null;
  const le = b[0] === 0x49, v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const u16 = (o) => v.getUint16(o, le), u32 = (o) => v.getUint32(o, le);
  const ifd = u32(4), count = u16(ifd), tags = {};
  const SIZES = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8 };
  for (let i = 0; i < count; i++) {
    const e = ifd + 2 + i * 12, tag = u16(e), type = u16(e + 2), n = u32(e + 4), size = (SIZES[type] ?? 1) * n;
    const at = size <= 4 ? e + 8 : u32(e + 8);
    const vals = [];
    for (let k = 0; k < Math.min(n, 1 << 20); k++) vals.push(type === 3 ? u16(at + k * 2) : type === 4 ? u32(at + k * 4) : b[at + k]);
    tags[tag] = { vals, at, n, type };
  }
  const t = (id, d) => tags[id]?.vals[0] ?? d;
  const w = t(256), h = t(257), spp = t(277, 1), bits = t(258, 1), comp = t(259, 1), photo = t(262, 1), planar = t(284, 1), pred = t(317, 1);
  const fmt = t(339, 1);
  if (!w || !h) throw new Error('This TIFF has no image size');
  if (bits !== 8 && bits !== 16) throw new Error(`${bits}-bit TIFFs aren't supported (8 and 16-bit are)`);
  if (fmt !== 1) throw new Error('Floating-point TIFFs aren\'t supported yet');
  if (planar !== 1) throw new Error('This TIFF stores colours in separate planes, which isn\'t supported yet');
  if (photo === 5) throw new Error('CMYK TIFFs aren\'t supported yet — save it as RGB');
  if (photo > 2) throw new Error('This TIFF uses a colour model Strata can\'t read (palette, CMYK or Lab)');
  if (![1, 5, 8, 32946, 32773].includes(comp)) throw new Error('This TIFF uses a compression Strata can\'t read (JPEG, CCITT…) — save it with LZW, ZIP or none');
  const extra = tags[338]?.vals ?? [], alphaIdx = spp > (photo === 2 ? 3 : 1) ? (photo === 2 ? 3 : 1) : -1;
  const premult = alphaIdx >= 0 && extra[0] === 1;
  const bps = bits / 8, pxBytes = spp * bps;
  const tiled = !!tags[322];
  const bw = tiled ? t(322) : w, bh = tiled ? t(323) : t(278, h);
  const offsets = (tiled ? tags[324] : tags[273])?.vals ?? [], counts = (tiled ? tags[325] : tags[279])?.vals ?? [];
  const across = tiled ? Math.ceil(w / bw) : 1;
  const out = new Uint8ClampedArray(w * h * 4);
  for (let s = 0; s < offsets.length; s++) {
    const bx = tiled ? (s % across) * bw : 0, by = tiled ? Math.floor(s / across) * bh : s * bh;
    if (by >= h) break;
    const rows = tiled ? bh : Math.min(bh, h - by), rowBytes = bw * pxBytes, expected = rowBytes * rows;
    let data = b.subarray(offsets[s], offsets[s] + (counts[s] ?? expected));
    if (comp === 5) data = lzwDecode(data, expected);
    else if (comp === 8 || comp === 32946) data = await inflate(data);
    else if (comp === 32773) data = packBitsDecode(data, expected);
    const sample = bps === 2 ? (o) => (le ? data[o] | (data[o + 1] << 8) : (data[o] << 8) | data[o + 1]) : (o) => data[o];
    // undo the horizontal predictor in place (per sample, per row)
    let samples = null;
    if (pred === 2) {
      samples = new Uint16Array(bw * spp * rows);
      for (let y = 0; y < rows; y++) for (let x = 0; x < bw; x++) for (let k = 0; k < spp; k++) {
        const i = (y * bw + x) * spp + k, raw = sample(i * bps);
        samples[i] = x ? (samples[i - spp] + raw) & (bps === 2 ? 0xffff : 0xff) : raw;
      }
    }
    const get = (i) => (samples ? samples[i] : sample(i * bps));
    for (let y = 0; y < rows; y++) {
      const Y = by + y;
      if (Y >= h) break;
      for (let x = 0; x < bw; x++) {
        const X = bx + x;
        if (X >= w) break;
        const i = (y * bw + x) * spp, d = (Y * w + X) * 4;
        const c = (k) => (bps === 2 ? to8(get(i + k), X, Y) : get(i + k));
        let r, g, bl;
        if (photo === 2) { r = c(0); g = c(1); bl = c(2); }
        else { r = g = bl = c(0); if (photo === 0) r = g = bl = 255 - r; }
        const a = alphaIdx >= 0 ? c(alphaIdx) : 255;
        if (premult && a > 0 && a < 255) { r = Math.min(255, Math.round((r * 255) / a)); g = Math.min(255, Math.round((g * 255) / a)); bl = Math.min(255, Math.round((bl * 255) / a)); }
        out[d] = r; out[d + 1] = g; out[d + 2] = bl; out[d + 3] = a;
      }
    }
  }
  const icc = tags[34675];
  return { w, h, data: out, depth: bits, profile: icc ? iccName(b.subarray(icc.at, icc.at + icc.n)) : null };
}

// RGBA 8-bit -> TIFF (Intel byte order), 8 or 16 bits per channel, Deflate (with predictor) or none.
export async function encodeTiff(rgba, w, h, { depth = 8, compress = true, ppi = 72 } = {}) {
  const bps = depth / 8, rowBytes = w * 4 * bps, rowsPer = Math.max(1, Math.floor(262144 / rowBytes));
  const strips = [];
  for (let y0 = 0; y0 < h; y0 += rowsPer) {
    const rows = Math.min(rowsPer, h - y0), raw = new Uint8Array(rowBytes * rows);
    for (let y = 0; y < rows; y++) for (let x = 0; x < w; x++) for (let k = 0; k < 4; k++) {
      const s = (y0 + y) * w * 4 + x * 4 + k;
      const d = compress ? rgba[s] - (x ? rgba[s - 4] : 0) : rgba[s]; // horizontal predictor
      const o = y * rowBytes + (x * 4 + k) * bps;
      if (bps === 2) { const u = (d * 257) & 0xffff; raw[o] = u & 255; raw[o + 1] = u >> 8; } else raw[o] = d & 255;
    }
    strips.push(compress ? await deflate(raw) : raw);
  }
  // header + IFD + values + strips
  const entries = [
    [256, 4, [w]], [257, 4, [h]], [258, 3, [depth, depth, depth, depth]], [259, 3, [compress ? 8 : 1]], [262, 3, [2]],
    [273, 4, strips.map(() => 0)], [277, 3, [4]], [278, 4, [rowsPer]], [279, 4, strips.map((s) => s.length)],
    [282, 5, [ppi, 1]], [283, 5, [ppi, 1]], [284, 3, [1]], [296, 3, [2]], [305, 2, [...'Strata\0'].map((c) => c.charCodeAt(0))],
    [317, 3, [compress ? 2 : 1]], [338, 3, [2]],
  ];
  const ifdAt = 8, ifdSize = 2 + entries.length * 12 + 4;
  let extraAt = ifdAt + ifdSize;
  const extras = [];
  const layout = entries.map(([tag, type, vals]) => {
    const size = { 2: 1, 3: 2, 4: 4, 5: 4 }[type] * vals.length;
    if (size <= 4) return { tag, type, vals, inline: true };
    const at = extraAt; extraAt += size + (size & 1);
    extras.push({ at, type, vals });
    return { tag, type, vals, at };
  });
  let dataAt = extraAt;
  const stripAt = strips.map((s) => { const a = dataAt; dataAt += s.length; return a; });
  layout.find((e) => e.tag === 273).vals = stripAt;
  const out = new Uint8Array(dataAt), v = new DataView(out.buffer);
  out.set([0x49, 0x49, 42, 0]); v.setUint32(4, ifdAt, true);
  v.setUint16(ifdAt, layout.length, true);
  const put = (o, type, vals) => vals.forEach((x, i) => {
    if (type === 3) v.setUint16(o + i * 2, x, true); else if (type === 4 || type === 5) v.setUint32(o + i * 4, x, true); else out[o + i] = x;
  });
  layout.forEach((e, i) => {
    const o = ifdAt + 2 + i * 12;
    v.setUint16(o, e.tag, true); v.setUint16(o + 2, e.type, true); v.setUint32(o + 4, e.type === 5 ? e.vals.length / 2 : e.vals.length, true);
    if (e.inline) put(o + 8, e.type, e.vals); else { v.setUint32(o + 8, e.at, true); put(e.at, e.type, e.vals); }
  });
  v.setUint32(ifdAt + 2 + layout.length * 12, 0, true);
  strips.forEach((s, i) => out.set(s, stripAt[i]));
  return out;
}

/* ---------- colour profiles ---------- */

// The description of an ICC profile ('desc' or 'mluc'), or null.
export function iccName(p) {
  if (!p || p.length < 132) return null;
  const v = new DataView(p.buffer, p.byteOffset, p.byteLength), n = v.getUint32(128);
  for (let i = 0; i < n && 132 + i * 12 + 12 <= p.length; i++) {
    const e = 132 + i * 12, sig = latin1(p.subarray(e, e + 4)), off = v.getUint32(e + 4), len = v.getUint32(e + 8);
    if (sig !== 'desc' || off + len > p.length) continue;
    const type = latin1(p.subarray(off, off + 4));
    if (type === 'desc') { const l = v.getUint32(off + 8); return latin1(p.subarray(off + 12, off + 12 + Math.max(0, l - 1))).trim() || null; }
    if (type === 'mluc') {
      const so = v.getUint32(off + 20 + 4), sl = v.getUint32(off + 20); // first record: length, offset
      let s = '';
      for (let k = 0; k < sl; k += 2) s += String.fromCharCode(v.getUint16(off + so + k));
      return s.trim() || null;
    }
  }
  return null;
}

// The colour profile a JPEG/PNG/WebP/TIFF carries (its name), if any.
export function embeddedProfile(b) {
  if (isPng(b)) return pngInfo(b)?.profile ?? null;
  if (b[0] === 0xff && b[1] === 0xd8) { // JPEG: APP2 ICC_PROFILE segments
    const parts = [];
    for (let o = 2; o + 4 < b.length;) {
      if (b[o] !== 0xff) break;
      const m = b[o + 1], len = (b[o + 2] << 8) | b[o + 3];
      if (m === 0xda) break;
      if (m === 0xe2 && latin1(b.subarray(o + 4, o + 15)) === 'ICC_PROFILE') parts.push([b[o + 16], b.subarray(o + 18, o + 2 + len)]);
      o += 2 + len;
    }
    if (!parts.length) return null;
    parts.sort((a, c) => a[0] - c[0]);
    return iccName(concat(parts.map((x) => x[1])));
  }
  if (latin1(b.subarray(0, 4)) === 'RIFF' && latin1(b.subarray(8, 12)) === 'WEBP') {
    for (let o = 12; o + 8 < b.length;) {
      const id = latin1(b.subarray(o, o + 4)), len = b[o + 4] | (b[o + 5] << 8) | (b[o + 6] << 16) | (b[o + 7] << 24);
      if (id === 'ICCP') return iccName(b.subarray(o + 8, o + 8 + len));
      o += 8 + len + (len & 1);
    }
  }
  return null;
}

// Profiles that need no conversion.
export const isSrgbName = (n) => !n || /s ?rgb|IEC ?61966-2[.-]1/i.test(n);
