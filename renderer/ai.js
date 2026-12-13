// On-device AI (renderer/models, see README there): subject masks, object removal and upscaling,
// run with ONNX Runtime Web on the CPU's threads. Nothing leaves the computer.
//
//   subjectMask(rgba, w, h)              -> Uint8ClampedArray w*h (255 = subject)        IS-Net
//   inpaint(rgba, w, h, hole)            -> RGBA w*h*4, the hole filled                  MI-GAN
//   upscale(rgba, w, h, scale, onProgress, signal) -> { data, w, h }  (2 or 4)         Real-ESRGAN
//
// Images are straight-alpha RGBA. Models load the first time they're used and stay loaded.

let ortP = null;
const sessions = {};

function ort() {
  ortP ??= (async () => {
    const o = await import('./vendor/ort/ort.wasm.min.mjs');
    o.env.wasm.wasmPaths = new URL('./vendor/ort/', import.meta.url).href;
    const cores = navigator.hardwareConcurrency || 1;
    o.env.wasm.numThreads = globalThis.crossOriginIsolated ? Math.max(1, Math.min(8, cores - 1)) : 1;
    o.env.wasm.proxy = false;
    return o;
  })();
  return ortP;
}

function session(name) {
  sessions[name] ??= (async () => {
    const o = await ort();
    const bytes = await fetch(new URL(`./models/${name}.onnx`, import.meta.url)).then((r) => {
      if (!r.ok) throw new Error(`the ${name} model is missing`);
      return r.arrayBuffer();
    });
    return o.InferenceSession.create(bytes, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
  })();
  sessions[name].catch(() => { delete sessions[name]; }); // let a later try load it again
  return sessions[name];
}

export const preloadModel = (name) => session(name).catch(() => {});

async function run(name, input, dims) {
  const o = await ort();
  const s = await session(name);
  const out = await s.run({ [s.inputNames[0]]: new o.Tensor('float32', input, dims) });
  return out[s.outputNames[0]];
}

/* ---------- canvas helpers ---------- */

const canvasOf = (rgba, w, h) => {
  const c = new OffscreenCanvas(w, h);
  c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(rgba), w, h), 0, 0); // a copy: engine memory may be shared
  return c;
};

// Draw (part of) an image scaled into a new w × h canvas and read it back.
function resample(src, sx, sy, sw, sh, w, h, { background = null, smooth = 'high' } = {}) {
  const c = new OffscreenCanvas(w, h);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  if (background) { ctx.fillStyle = background; ctx.fillRect(0, 0, w, h); }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = smooth;
  ctx.drawImage(src, sx, sy, sw, sh, 0, 0, w, h);
  return ctx.getImageData(0, 0, w, h).data;
}

/* ---------- subject mask (IS-Net, 1024 × 1024) ---------- */

const SUBJECT = 1024;

export async function subjectMask(rgba, w, h) {
  const px = resample(canvasOf(rgba, w, h), 0, 0, w, h, SUBJECT, SUBJECT, { background: '#fff' });
  let max = 1;
  for (let i = 0; i < px.length; i += 4) max = Math.max(max, px[i], px[i + 1], px[i + 2]);
  const n = SUBJECT * SUBJECT, input = new Float32Array(3 * n);
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) input[k * n + i] = px[i * 4 + k] / max - 0.5;
  const pred = (await run('isnet', input, [1, 3, SUBJECT, SUBJECT])).data;
  let mn = Infinity, mx = -Infinity;
  for (let i = 0; i < n; i++) { const v = pred[i]; if (v < mn) mn = v; if (v > mx) mx = v; }
  const span = mx - mn || 1;
  const small = new ImageData(SUBJECT, SUBJECT);
  for (let i = 0; i < n; i++) {
    small.data[i * 4] = small.data[i * 4 + 1] = small.data[i * 4 + 2] = 255;
    small.data[i * 4 + 3] = Math.round(((pred[i] - mn) / span) * 255);
  }
  const s = new OffscreenCanvas(SUBJECT, SUBJECT);
  s.getContext('2d').putImageData(small, 0, 0);
  const big = resample(s, 0, 0, SUBJECT, SUBJECT, w, h);
  const mask = new Uint8ClampedArray(w * h);
  for (let i = 0; i < mask.length; i++) {
    const a = rgba[i * 4 + 3];
    mask[i] = a === 255 ? big[i * 4 + 3] : (big[i * 4 + 3] * a + 127) / 255; // transparent stays background
  }
  return mask;
}

/* ---------- inpainting (MI-GAN, 512 × 512) ---------- */

const PAINT = 512;

// The part of the picture the model looks at: the hole's box, grown so there's context around it,
// made square, and kept inside the image.
export function inpaintWindow(box, w, h) {
  const side = Math.min(Math.max(w, h), Math.max(64, Math.round(Math.max(box.w, box.h) * 2.2)));
  const cx = box.x + box.w / 2, cy = box.y + box.h / 2;
  const sw = Math.min(w, side), sh = Math.min(h, side);
  const x = Math.round(Math.min(Math.max(0, cx - sw / 2), w - sw));
  const y = Math.round(Math.min(Math.max(0, cy - sh / 2), h - sh));
  return { x, y, w: Math.round(sw), h: Math.round(sh) };
}

// hole: Uint8Array w*h, >0 = remove. Returns a copy of rgba with the hole filled (edges blended).
export async function inpaint(rgba, w, h, hole) {
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (hole[y * w + x]) {
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  if (x1 < 0) return rgba.slice();
  const win = inpaintWindow({ x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 }, w, h);
  // grow the hole a little: the model fills cleaner when the hole edge isn't on the object's edge
  const grow = Math.max(2, Math.round(Math.max(win.w, win.h) / 160));
  const holeWin = new Uint8Array(win.w * win.h);
  for (let y = 0; y < win.h; y++) for (let x = 0; x < win.w; x++) {
    if (!hole[(win.y + y) * w + win.x + x]) continue;
    for (let dy = -grow; dy <= grow; dy++) for (let dx = -grow; dx <= grow; dx++) {
      const X = x + dx, Y = y + dy;
      if (X >= 0 && Y >= 0 && X < win.w && Y < win.h && dx * dx + dy * dy <= grow * grow) holeWin[Y * win.w + X] = 1;
    }
  }
  const src = canvasOf(rgba, w, h);
  const img = resample(src, win.x, win.y, win.w, win.h, PAINT, PAINT, { background: '#808080' });
  // the hole at model size (soft edges from smooth scaling, then thresholded)
  const hm = new ImageData(win.w, win.h);
  for (let i = 0; i < holeWin.length; i++) hm.data[i * 4 + 3] = holeWin[i] ? 255 : 0;
  const hc = new OffscreenCanvas(win.w, win.h);
  hc.getContext('2d').putImageData(hm, 0, 0);
  const holeSmall = resample(hc, 0, 0, win.w, win.h, PAINT, PAINT);
  const n = PAINT * PAINT, input = new Float32Array(4 * n);
  for (let i = 0; i < n; i++) {
    const known = holeSmall[i * 4 + 3] > 10 ? 0 : 1;
    input[i] = known - 0.5;
    for (let k = 0; k < 3; k++) input[(k + 1) * n + i] = (img[i * 4 + k] / 127.5 - 1) * known;
  }
  const out = (await run('inpaint', input, [1, 4, PAINT, PAINT])).data;
  const filled = new ImageData(PAINT, PAINT);
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < 3; k++) filled.data[i * 4 + k] = Math.round(out[k * n + i] * 127.5 + 127.5);
    filled.data[i * 4 + 3] = 255;
  }
  const fc = new OffscreenCanvas(PAINT, PAINT);
  fc.getContext('2d').putImageData(filled, 0, 0);
  const back = resample(fc, 0, 0, PAINT, PAINT, win.w, win.h);
  // blend back with a soft edge just outside the hole
  const feather = Math.max(1, grow);
  const soft = featherMask(holeWin, win.w, win.h, feather);
  const result = rgba.slice();
  for (let y = 0; y < win.h; y++) for (let x = 0; x < win.w; x++) {
    const m = soft[y * win.w + x];
    if (!m) continue;
    const i = ((win.y + y) * w + win.x + x) * 4, j = (y * win.w + x) * 4, t = m / 255;
    for (let k = 0; k < 3; k++) result[i + k] = Math.round(result[i + k] * (1 - t) + back[j + k] * t);
    result[i + 3] = Math.round(result[i + 3] * (1 - t) + 255 * t);
  }
  return result;
}

// 0/1 mask -> 0..255 with a linear ramp `r` px wide outside it (inside stays 255).
export function featherMask(m, w, h, r) {
  const out = new Uint8ClampedArray(w * h);
  const dist = new Float32Array(w * h).fill(Infinity);
  for (let i = 0; i < m.length; i++) if (m[i]) dist[i] = 0;
  // two-pass chamfer distance
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (x) dist[i] = Math.min(dist[i], dist[i - 1] + 1);
    if (y) dist[i] = Math.min(dist[i], dist[i - w] + 1);
    if (x && y) dist[i] = Math.min(dist[i], dist[i - w - 1] + 1.414);
    if (x < w - 1 && y) dist[i] = Math.min(dist[i], dist[i - w + 1] + 1.414);
  }
  for (let y = h - 1; y >= 0; y--) for (let x = w - 1; x >= 0; x--) {
    const i = y * w + x;
    if (x < w - 1) dist[i] = Math.min(dist[i], dist[i + 1] + 1);
    if (y < h - 1) dist[i] = Math.min(dist[i], dist[i + w] + 1);
    if (x < w - 1 && y < h - 1) dist[i] = Math.min(dist[i], dist[i + w + 1] + 1.414);
    if (x && y < h - 1) dist[i] = Math.min(dist[i], dist[i + w - 1] + 1.414);
  }
  for (let i = 0; i < out.length; i++) out[i] = dist[i] === 0 ? 255 : dist[i] <= r ? Math.round(255 * (1 - dist[i] / (r + 1))) : 0;
  return out;
}

/* ---------- upscaling (Real-ESRGAN compact, 4×, tiled) ---------- */

const TILE = 192, PAD = 12;

// Tiles that cover a w × h image, each with up to PAD px of context on every side.
export function tilesFor(w, h, tile = TILE, pad = PAD) {
  const out = [];
  for (let y = 0; y < h; y += tile) for (let x = 0; x < w; x += tile) {
    const tw = Math.min(tile, w - x), th = Math.min(tile, h - y);
    const px0 = Math.max(0, x - pad), py0 = Math.max(0, y - pad), px1 = Math.min(w, x + tw + pad), py1 = Math.min(h, y + th + pad);
    out.push({ x, y, w: tw, h: th, ix: px0, iy: py0, iw: px1 - px0, ih: py1 - py0 });
  }
  return out;
}

export async function upscale(rgba, w, h, scale = 4, onProgress = null, signal = null) {
  const W = w * 4, H = h * 4, out = new Uint8ClampedArray(W * H * 4);
  const tiles = tilesFor(w, h);
  let done = 0;
  for (const t of tiles) {
    if (signal?.aborted) throw new DOMException('Stopped', 'AbortError');
    const n = t.iw * t.ih, input = new Float32Array(3 * n);
    for (let y = 0; y < t.ih; y++) for (let x = 0; x < t.iw; x++) {
      const i = ((t.iy + y) * w + t.ix + x) * 4, j = y * t.iw + x;
      for (let k = 0; k < 3; k++) input[k * n + j] = rgba[i + k] / 255;
    }
    const y4 = (await run('upscale4x', input, [1, 3, t.ih, t.iw])).data;
    const ow = t.iw * 4, on = ow * t.ih * 4;
    // copy the tile's own part (without its context) into place
    for (let y = 0; y < t.h * 4; y++) for (let x = 0; x < t.w * 4; x++) {
      const sx = x + (t.x - t.ix) * 4, sy = y + (t.y - t.iy) * 4, si = sy * ow + sx;
      const d = ((t.y * 4 + y) * W + t.x * 4 + x) * 4;
      for (let k = 0; k < 3; k++) out[d + k] = Math.round(Math.min(1, Math.max(0, y4[k * on + si])) * 255);
      out[d + 3] = 255;
    }
    done++;
    onProgress?.(done / tiles.length);
    await new Promise((r) => setTimeout(r, 0)); // let the progress bar paint
  }
  // transparency: scaled smoothly (the model only does color)
  const hasAlpha = rgba.some((v, i) => (i & 3) === 3 && v < 255);
  if (hasAlpha) {
    const a = new ImageData(w, h);
    for (let i = 0; i < w * h; i++) a.data[i * 4 + 3] = rgba[i * 4 + 3];
    const ac = new OffscreenCanvas(w, h);
    ac.getContext('2d').putImageData(a, 0, 0);
    const A = resample(ac, 0, 0, w, h, W, H);
    for (let i = 0; i < W * H; i++) out[i * 4 + 3] = A[i * 4 + 3];
  }
  if (scale === 4) return { data: out, w: W, h: H };
  // 2×: the 4× result shrunk by half looks better than a 2× model would
  const big = new OffscreenCanvas(W, H);
  big.getContext('2d').putImageData(new ImageData(out, W, H), 0, 0);
  const half = resample(big, 0, 0, W, H, w * 2, h * 2);
  return { data: new Uint8ClampedArray(half), w: w * 2, h: h * 2 };
}
