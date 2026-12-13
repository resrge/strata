// Pixels outside the canvas.
//
// The engine only stores what's on the canvas, so a layer's pixels beyond the canvas edge are
// kept here, on the layer object, as `off = { x, y, w, h, data }` (document coordinates, straight
// RGBA). Whatever lies inside the canvas is always transparent in `off`: those pixels live in the
// engine. Off images are never changed in place, so undo snapshots can share them.

// The parts of img that are outside a W×H canvas, trimmed to what's visible, or null.
export function trimOff(img, W, H) {
  if (!img || img.w <= 0 || img.h <= 0) return null;
  const { x, y, w, h, data } = img;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let j = 0; j < h; j++) {
    const Y = y + j, rowIn = Y >= 0 && Y < H;
    for (let i = 0; i < w; i++) {
      const X = x + i;
      if (rowIn && X >= 0 && X < W) continue;
      if (data[(j * w + i) * 4 + 3]) {
        if (i < x0) x0 = i;
        if (i > x1) x1 = i;
        if (j < y0) y0 = j;
        if (j > y1) y1 = j;
      }
    }
  }
  if (x1 < 0) return null;
  const ow = x1 - x0 + 1, oh = y1 - y0 + 1, out = new Uint8ClampedArray(ow * oh * 4);
  for (let j = 0; j < oh; j++) {
    const Y = y + y0 + j;
    out.set(data.subarray(((y0 + j) * w + x0) * 4, ((y0 + j) * w + x0 + ow) * 4), j * ow * 4);
    if (Y >= 0 && Y < H) { // clear the canvas part of this row
      const a = Math.max(0, -(x + x0)), b = Math.min(ow, W - (x + x0));
      if (b > a) out.fill(0, (j * ow + a) * 4, (j * ow + b) * 4);
    }
  }
  return { x: x + x0, y: y + y0, w: ow, h: oh, data: out };
}

// The part of img inside a W×H canvas, or null.
export function clipToCanvas(img, W, H) {
  if (!img) return null;
  const x0 = Math.max(0, img.x), y0 = Math.max(0, img.y);
  const x1 = Math.min(W, img.x + img.w), y1 = Math.min(H, img.y + img.h);
  if (x1 <= x0 || y1 <= y0) return null;
  const w = x1 - x0, h = y1 - y0, out = new Uint8ClampedArray(w * h * 4);
  let any = false;
  for (let j = 0; j < h; j++) {
    const src = ((y0 - img.y + j) * img.w + (x0 - img.x)) * 4;
    const row = img.data.subarray(src, src + w * 4);
    out.set(row, j * w * 4);
    if (!any) for (let k = 3; k < row.length; k += 4) if (row[k]) { any = true; break; }
  }
  return any ? { x: x0, y: y0, w, h, data: out } : null;
}

// Union of two images; where both have pixels, b wins (they normally don't overlap).
export function mergeImages(a, b) {
  if (!a) return b;
  if (!b) return a;
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
  const w = Math.max(a.x + a.w, b.x + b.w) - x, h = Math.max(a.y + a.h, b.y + b.h) - y;
  const out = new Uint8ClampedArray(w * h * 4);
  for (const img of [a, b]) {
    for (let j = 0; j < img.h; j++) {
      const dst = ((img.y - y + j) * w + (img.x - x)) * 4;
      for (let i = 0; i < img.w; i++) {
        const s = (j * img.w + i) * 4;
        if (img.data[s + 3]) out.set(img.data.subarray(s, s + 4), dst + i * 4);
      }
    }
  }
  return { x, y, w, h, data: out };
}

export const shiftImage = (img, dx, dy) => (img ? { ...img, x: img.x + dx, y: img.y + dy } : null);

// The largest image we'll build when transforming hidden pixels (OffscreenCanvas limits).
export const MAX_OFF_PIXELS = 120e6;
export const MAX_OFF_SIDE = 16384;

function imageCanvas(img) {
  const c = new OffscreenCanvas(img.w, img.h);
  c.getContext('2d').putImageData(new ImageData(img.data, img.w, img.h), 0, 0);
  return c;
}

// Map img through a forward affine m = [a, b, c, d, e, f] (x' = a·x + c·y + e, y' = b·x + d·y + f,
// canvas order). `exact` turns smoothing off (moves, 90° turns and flips). Returns null if too big.
export function renderAffine(img, m, { exact = false } = {}) {
  if (!img) return null;
  const [a, b, c, d, e, f] = m;
  const pts = [[img.x, img.y], [img.x + img.w, img.y], [img.x, img.y + img.h], [img.x + img.w, img.y + img.h]]
    .map(([x, y]) => [a * x + c * y + e, b * x + d * y + f]);
  const x0 = Math.floor(Math.min(...pts.map((p) => p[0]))), y0 = Math.floor(Math.min(...pts.map((p) => p[1])));
  const x1 = Math.ceil(Math.max(...pts.map((p) => p[0]))), y1 = Math.ceil(Math.max(...pts.map((p) => p[1])));
  const w = x1 - x0, h = y1 - y0;
  if (w <= 0 || h <= 0 || w > MAX_OFF_SIDE || h > MAX_OFF_SIDE || w * h > MAX_OFF_PIXELS) return null;
  const out = new OffscreenCanvas(w, h), ctx = out.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingEnabled = !exact;
  ctx.imageSmoothingQuality = 'high';
  ctx.setTransform(a, b, c, d, e - x0, f - y0);
  ctx.drawImage(imageCanvas(img), img.x, img.y);
  return { x: x0, y: y0, w, h, data: ctx.getImageData(0, 0, w, h).data };
}

// Render a Free Transform (any mode) of its bitmap into the document rectangle r.
export function renderTransform(ft, r) {
  if (r.w <= 0 || r.h <= 0 || r.w > MAX_OFF_SIDE || r.h > MAX_OFF_SIDE || r.w * r.h > MAX_OFF_PIXELS) return null;
  const out = new OffscreenCanvas(r.w, r.h), ctx = out.getContext('2d', { willReadFrequently: true });
  ctx.translate(-r.x, -r.y);
  ft.paintImage(ctx, 1);
  return { ...r, data: ctx.getImageData(0, 0, r.w, r.h).data };
}

// Cached drawable for an off image (for previews while dragging).
const drawables = new WeakMap();
export function offDrawable(img) {
  let c = drawables.get(img);
  if (!c) { c = imageCanvas(img); drawables.set(img, c); }
  return c;
}
