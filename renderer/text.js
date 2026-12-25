// Text layers: layout, rendering to pixels, and the on-canvas editor.
//
// A text layer keeps its properties ({ content, font, size, bold, italic, align,
// color, x, y }) and its pixels are re-rendered from them whenever they change.
// 0.21 adds (all optional): tracking (1/1000 em), leading (% of size), underline, strike,
// caps, fill ({ type: 'gradient', c0, c1, angle } instead of the flat color),
// extrude ({ depth, angle, color } — a 3D block behind the letters),
// warp ({ style, bend } — Arc, Arch, Bulge, Flag, Wave, Rise, Fish, Squeeze)
// and onPath ({ pts: [[x, y]…], offset } — the text runs along a line).
// (x, y) is the anchor: the baseline of the first line, at its left / center /
// right depending on the alignment — like point text in Photoshop.

export const FONTS = [
  'Arial', 'Segoe UI', 'Helvetica', 'Verdana', 'Tahoma', 'Trebuchet MS', 'Calibri',
  'Georgia', 'Times New Roman', 'Garamond', 'Cambria',
  'Courier New', 'Consolas', 'Impact', 'Comic Sans MS', 'system-ui',
];

const LEADING = 1.2;
const leadingOf = (t) => (t.leading ? t.leading / 100 : LEADING);
export const shownText = (t) => (t.caps ? t.content.toUpperCase() : t.content);
const spacingPx = (t, scale = 1) => ((t.tracking ?? 0) / 1000) * t.size * scale;
const family = (f) => (f === 'system-ui' ? 'system-ui' : `"${f}", system-ui, sans-serif`);
export const fontString = (t, scale = 1) =>
  `${t.italic ? 'italic ' : ''}${t.bold ? 'bold ' : ''}${t.size * scale}px ${family(t.font)}`;

let measureCtx = null;
function mctx() {
  measureCtx ??= new OffscreenCanvas(1, 1).getContext('2d');
  return measureCtx;
}

// Layout in document pixels.
export function layoutText(t) {
  const ctx = mctx();
  ctx.font = fontString(t);
  ctx.letterSpacing = `${spacingPx(t)}px`;
  const lines = shownText(t).split('\n');
  const widths = lines.map((l) => ctx.measureText(l).width);
  const m = ctx.measureText('Hgjy');
  const asc = m.fontBoundingBoxAscent || t.size * 0.8;
  const desc = m.fontBoundingBoxDescent || t.size * 0.25;
  const lh = t.size * leadingOf(t);
  const maxW = Math.max(1, ...widths);
  const left = t.x - (t.align === 'center' ? maxW / 2 : t.align === 'right' ? maxW : 0);
  return { lines, widths, asc, desc, lh, maxW, left, top: t.y - asc, height: (lines.length - 1) * lh + asc + desc };
}

export const textBounds = (t) => {
  const L = layoutText(t);
  return { x: L.left, y: L.top, w: L.maxW, h: L.height };
};

const css = (c) => `rgb(${c[0]}, ${c[1]}, ${c[2]})`;

// The paint for the letters: flat color or a gradient across the text box.
function fillStyle(ctx, t, box) {
  const f = t.fill;
  if (!f || f.type !== 'gradient') return css(t.color);
  const a = ((f.angle ?? 90) * Math.PI) / 180, cx = box.x + box.w / 2, cy = box.y + box.h / 2;
  const r = (Math.abs(Math.cos(a)) * box.w + Math.abs(Math.sin(a)) * box.h) / 2;
  const g = ctx.createLinearGradient(cx - Math.cos(a) * r, cy - Math.sin(a) * r, cx + Math.cos(a) * r, cy + Math.sin(a) * r);
  g.addColorStop(0, css(f.c0 ?? t.color));
  if (f.mid) g.addColorStop(0.5, css(f.mid));
  g.addColorStop(1, css(f.c1 ?? t.color));
  return g;
}

// Draw the lines (and underline / strike) with the current fill at (ox, oy) = top-left of the layout.
function paintLines(ctx, t, L, ox, oy, style) {
  ctx.fillStyle = style;
  L.lines.forEach((line, i) => {
    const off = t.align === 'center' ? (L.maxW - L.widths[i]) / 2 : t.align === 'right' ? L.maxW - L.widths[i] : 0;
    const base = oy + L.asc + i * L.lh;
    ctx.fillText(line, ox + off, base);
    const th = Math.max(1, t.size / 16);
    if (t.underline) ctx.fillRect(ox + off, base + t.size * 0.1, L.widths[i], th);
    if (t.strike) ctx.fillRect(ox + off, base - t.size * 0.3, L.widths[i], th);
  });
}

// Render to straight RGBA: { x, y, w, h, data } in document pixels.
export function renderText(t) {
  if (t.onPath?.pts?.length > 1) return renderOnPath(t);
  const L = layoutText(t);
  const ex = t.extrude?.depth > 0 ? t.extrude : null;
  const exDx = ex ? Math.cos(((ex.angle ?? 45) * Math.PI) / 180) * ex.depth : 0;
  const exDy = ex ? Math.sin(((ex.angle ?? 45) * Math.PI) / 180) * ex.depth : 0;
  const pad = Math.ceil(t.size * 0.3) + 2 + Math.ceil(Math.max(Math.abs(exDx), Math.abs(exDy))); // italic overhang, AA, extrude
  const x0 = Math.floor(L.left) - pad, y0 = Math.floor(L.top) - pad;
  const fx = L.left - Math.floor(L.left), fy = L.top - Math.floor(L.top);
  const w = Math.ceil(L.maxW + fx) + pad * 2, h = Math.ceil(L.height + fy) + pad * 2;
  const c = new OffscreenCanvas(w, h);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.font = fontString(t);
  ctx.letterSpacing = `${spacingPx(t)}px`;
  ctx.textBaseline = 'alphabetic';
  const ox = pad + fx, oy = pad + fy;
  if (ex) { // a solid block: the letters stamped every pixel along the depth, darker toward the back
    const steps = Math.ceil(Math.hypot(exDx, exDy));
    const col = ex.color ?? [Math.round(t.color[0] * 0.45), Math.round(t.color[1] * 0.45), Math.round(t.color[2] * 0.45)];
    for (let k = steps; k >= 1; k--) {
      const s = k / steps, shade = 1 - 0.35 * s;
      paintLines(ctx, t, L, ox + exDx * s, oy + exDy * s, css(col.map((v) => Math.round(v * shade))));
    }
  }
  paintLines(ctx, t, L, ox, oy, fillStyle(ctx, t, { x: ox, y: oy, w: L.maxW, h: L.height }));
  let img = { x: x0, y: y0, w, h, data: ctx.getImageData(0, 0, w, h).data };
  if (t.warp?.style && t.warp.style !== 'none' && t.warp.bend) img = warpImage(img, t.warp, { x: L.left, y: L.top, w: L.maxW, h: L.height });
  return img;
}

/* ---------- Warp Text ---------- */

export const TEXT_WARPS = [
  ['none', 'None'], ['arc', 'Arc'], ['arch', 'Arch'], ['bulge', 'Bulge'], ['flag', 'Flag'],
  ['wave', 'Wave'], ['rise', 'Rise'], ['fish', 'Fish'], ['squeeze', 'Squeeze'], ['inflate', 'Inflate'],
];

// Forward warp of a point in the text box (u, v in 0..1) -> offset in box units, for bend b in -1..1.
export function warpOffset(style, u, v, b) {
  const x = u * 2 - 1, y = v * 2 - 1; // -1..1
  switch (style) {
    case 'arch': return [0, -b * (1 - x * x) * 0.5];
    case 'bulge': return [0, -b * (1 - x * x) * y * 0.5];
    case 'flag': return [0, b * Math.sin(x * Math.PI) * 0.25];
    case 'wave': return [0, b * Math.sin(x * Math.PI) * 0.25 * (1 - y * 0.5)];
    case 'rise': return [0, -b * x * 0.35];
    case 'fish': return [0, -b * Math.sin(x * Math.PI) * y * 0.3];
    case 'squeeze': return [0, b * (x * x) * y * 0.4];
    case 'inflate': return [b * x * (1 - y * y) * 0.25, -b * (1 - x * x) * y * 0.5];
    default: return [0, 0];
  }
}

// Resample a rendered text image through a warp. Arc bends the lines around a circle; the
// others push pixels up and down (a few push sideways). Returns a new image (bigger if needed).
function warpImage(img, warp, box) {
  const b = Math.max(-1, Math.min(1, warp.bend / 100));
  const bw = Math.max(1, box.w), bh = Math.max(1, box.h);
  const grow = Math.ceil(Math.abs(b) * Math.max(bw, bh) * 0.6) + 2;
  const out = { x: img.x - grow, y: img.y - grow, w: img.w + grow * 2, h: img.h + grow * 2 };
  out.data = new Uint8ClampedArray(out.w * out.h * 4);
  const src = img.data, W = img.w, H = img.h;
  const sample = (sx, sy, o) => { // bilinear, premultiplied
    const x0 = Math.floor(sx), y0 = Math.floor(sy), ax = sx - x0, ay = sy - y0;
    let r = 0, g = 0, bb = 0, a = 0;
    for (const [dx, dy, wgt] of [[0, 0, (1 - ax) * (1 - ay)], [1, 0, ax * (1 - ay)], [0, 1, (1 - ax) * ay], [1, 1, ax * ay]]) {
      const xx = x0 + dx, yy = y0 + dy;
      if (xx < 0 || yy < 0 || xx >= W || yy >= H || !wgt) continue;
      const i = (yy * W + xx) * 4, al = src[i + 3] * wgt;
      r += src[i] * al; g += src[i + 1] * al; bb += src[i + 2] * al; a += al;
    }
    if (a > 0.5) { out.data[o] = r / a; out.data[o + 1] = g / a; out.data[o + 2] = bb / a; out.data[o + 3] = a; }
  };
  const cx = box.x + bw / 2;
  if (warp.style === 'arc') {
    // lines follow a circle: bend 100% = a half circle across the text width
    const ang = b * Math.PI, R = bw / Math.max(1e-6, Math.abs(ang)), sgn = Math.sign(b) || 1;
    const ccy = box.y + (sgn > 0 ? R : bh - R); // circle centre (below the text for an upward arc)
    for (let y = 0; y < out.h; y++) for (let x = 0; x < out.w; x++) {
      const dx = out.x + x + 0.5 - cx, dy = out.y + y + 0.5 - ccy;
      const theta = Math.atan2(dx, -sgn * dy), r = Math.hypot(dx, dy);
      const u = theta / ang * sgn + 0.5;
      if (u < 0 || u > 1) continue;
      const v = sgn > 0 ? (R - r) / bh : (r - (R - bh)) / bh;
      const sx = box.x + u * bw - img.x - 0.5, sy = box.y + v * bh - img.y - 0.5;
      sample(sx, sy, (y * out.w + x) * 4);
    }
    return out;
  }
  // displacement warps: invert by a few fixed-point steps (offsets are smooth)
  for (let y = 0; y < out.h; y++) for (let x = 0; x < out.w; x++) {
    const px = out.x + x + 0.5, py = out.y + y + 0.5;
    let u = (px - box.x) / bw, v = (py - box.y) / bh;
    for (let it = 0; it < 4; it++) {
      const [ou, ov] = warpOffset(warp.style, u, v, b);
      u = (px - box.x) / bw - ou; v = (py - box.y) / bh - ov;
    }
    sample(box.x + u * bw - img.x - 0.5, box.y + v * bh - img.y - 0.5, (y * out.w + x) * 4);
  }
  return out;
}

/* ---------- Type on a path ---------- */

// Arc-length table of a polyline [[x, y]…].
export function polyLengths(pts) {
  const acc = [0];
  for (let i = 1; i < pts.length; i++) acc.push(acc[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  return acc;
}

// Point and direction at distance d along the polyline.
export function pointAt(pts, acc, d) {
  const total = acc[acc.length - 1];
  d = Math.max(0, Math.min(total, d));
  let i = 1;
  while (i < acc.length - 1 && acc[i] < d) i++;
  const seg = acc[i] - acc[i - 1] || 1, f = (d - acc[i - 1]) / seg;
  const [x0, y0] = pts[i - 1], [x1, y1] = pts[i];
  return { x: x0 + (x1 - x0) * f, y: y0 + (y1 - y0) * f, a: Math.atan2(y1 - y0, x1 - x0) };
}

function renderOnPath(t) {
  const pts = t.onPath.pts, acc = polyLengths(pts), total = acc[acc.length - 1];
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const pad = Math.ceil(t.size * 1.6) + 4;
  const x0 = Math.floor(Math.min(...xs)) - pad, y0 = Math.floor(Math.min(...ys)) - pad;
  const w = Math.ceil(Math.max(...xs)) + pad - x0, h = Math.ceil(Math.max(...ys)) + pad - y0;
  const c = new OffscreenCanvas(Math.max(1, w), Math.max(1, h));
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.font = fontString(t);
  ctx.textBaseline = 'alphabetic';
  const text = shownText(t).replace(/\n/g, ' ');
  const chars = [...text], gap = spacingPx(t);
  const widths = chars.map((ch) => ctx.measureText(ch).width + gap);
  const run = widths.reduce((a, b) => a + b, 0);
  let d = (t.onPath.offset ?? 0) + (t.align === 'center' ? (total - run) / 2 : t.align === 'right' ? total - run : 0);
  ctx.fillStyle = fillStyle(ctx, t, { x: 0, y: 0, w, h });
  chars.forEach((ch, i) => {
    const mid = d + widths[i] / 2;
    if (mid >= 0 && mid <= total) {
      const p = pointAt(pts, acc, mid);
      ctx.save();
      ctx.translate(p.x - x0, p.y - y0);
      ctx.rotate(p.a);
      ctx.fillText(ch, -(widths[i] - gap) / 2, -(t.baselineShift ?? 0));
      ctx.restore();
    }
    d += widths[i];
  });
  return { x: x0, y: y0, w: c.width, h: c.height, data: ctx.getImageData(0, 0, c.width, c.height).data };
}

// Bounds for hit testing (warped or path text uses the painted area).
export function paintedBounds(t) {
  if (!(t.onPath?.pts?.length > 1) && !(t.warp?.style && t.warp.style !== 'none' && t.warp.bend) && !(t.extrude?.depth > 0)) return null;
  const r = renderText(t), d = r.data;
  let x0 = r.w, y0 = r.h, x1 = -1, y1 = -1;
  for (let y = 0; y < r.h; y++) for (let x = 0; x < r.w; x++) if (d[(y * r.w + x) * 4 + 3] > 8) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  return x1 < 0 ? null : { x: r.x + x0, y: r.y + y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

/* ---------- Text style presets (thumbnail text) ---------- */

// Each sets text properties and a layer style (fx in templates.js form: hex colors).
export const TEXT_STYLES = [
  { id: 'plain', name: 'Plain', text: { fill: null, extrude: null }, fx: null },
  { id: 'outline', name: 'Bold Outline', text: { color: '#ffffff', bold: true, fill: null, extrude: null }, fx: { stroke: { on: true, color: '#000000', size: 8, position: 'outside', opacity: 100 }, shadow: { on: true, color: '#000000', opacity: 60, angle: 90, distance: 6, spread: 0, size: 10 } } },
  { id: 'yt-pop', name: 'YouTube Pop', text: { color: '#ffe600', bold: true, fill: null, extrude: null, caps: true }, fx: { stroke: { on: true, color: '#000000', size: 12, position: 'outside', opacity: 100 }, shadow: { on: true, color: '#000000', opacity: 85, angle: 120, distance: 12, spread: 30, size: 4 } } },
  { id: 'extrude', name: '3D Block', text: { color: '#ffffff', bold: true, fill: null, extrude: { depth: 14, angle: 60, color: '#b3121f' } }, fx: { stroke: { on: true, color: '#1a0508', size: 4, position: 'outside', opacity: 100 } } },
  { id: 'fire', name: 'Gradient Fire', text: { bold: true, fill: { type: 'gradient', c0: '#fff35c', mid: '#ff8a00', c1: '#e3001b', angle: 90 }, extrude: null }, fx: { stroke: { on: true, color: '#2b0000', size: 6, position: 'outside', opacity: 100 }, glow: { on: true, color: '#ff7a00', opacity: 60, spread: 0, size: 24 } } },
  { id: 'neon', name: 'Neon', text: { color: '#ffffff', fill: null, extrude: null }, fx: { glow: { on: true, color: '#ff2bd6', opacity: 95, spread: 10, size: 28 }, stroke: { on: true, color: '#ff63e4', size: 3, position: 'outside', opacity: 100 } } },
  { id: 'chrome', name: 'Chrome', text: { bold: true, fill: { type: 'gradient', c0: '#ffffff', mid: '#8a93a3', c1: '#f4f6fa', angle: 90 }, extrude: { depth: 6, angle: 90, color: '#3c414b' } }, fx: { stroke: { on: true, color: '#20242b', size: 3, position: 'outside', opacity: 100 } } },
  { id: 'sticker', name: 'Sticker', text: { color: '#2b6bff', bold: true, fill: null, extrude: null }, fx: { stroke: { on: true, color: '#ffffff', size: 14, position: 'outside', opacity: 100 }, shadow: { on: true, color: '#000000', opacity: 45, angle: 110, distance: 8, spread: 0, size: 12 } } },
  { id: 'gaming', name: 'Gamer Green', text: { color: '#39ff14', bold: true, fill: null, extrude: { depth: 8, angle: 45, color: '#0a3d00' }, caps: true }, fx: { stroke: { on: true, color: '#000000', size: 5, position: 'outside', opacity: 100 }, glow: { on: true, color: '#39ff14', opacity: 50, spread: 0, size: 20 } } },
  { id: 'soft', name: 'Soft Shadow', text: { color: '#ffffff', fill: null, extrude: null }, fx: { shadow: { on: true, color: '#000000', opacity: 55, angle: 90, distance: 4, spread: 0, size: 18 } } },
];

export const hexRgb = (h) => [1, 3, 5].map((i) => parseInt(String(h).slice(i, i + 2), 16));

// A style's text properties with colors as [r, g, b].
export function styleTextProps(style) {
  const o = { ...style.text };
  if (typeof o.color === 'string') o.color = hexRgb(o.color);
  if (o.fill) o.fill = { ...o.fill, c0: hexRgb(o.fill.c0), c1: hexRgb(o.fill.c1), ...(o.fill.mid ? { mid: hexRgb(o.fill.mid) } : {}) };
  if (o.extrude) o.extrude = { ...o.extrude, color: hexRgb(o.extrude.color) };
  return o;
}

export const layerNameFor = (content) => {
  const first = content.split('\n').find((l) => l.trim()) ?? 'Text';
  return first.trim().length > 30 ? `${first.trim().slice(0, 30)}…` : first.trim();
};

/**
 * A textarea laid over the canvas, styled to match the text exactly at the
 * current zoom, so typing looks like typing into the image.
 */
export class TextEditor {
  constructor({ viewport, container, props, onChange, onCommit, onCancel }) {
    this.vp = viewport;
    this.props = props;
    this.onChange = onChange;
    const el = (this.el = document.createElement('textarea'));
    el.className = 'text-editor';
    el.spellcheck = false;
    el.wrap = 'off';
    el.value = props.content;
    el.addEventListener('input', () => {
      this.props.content = el.value;
      this.position();
      onChange?.();
    });
    el.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape') { e.preventDefault(); onCancel(); }
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); onCommit(); }
    });
    container.append(el);
    this.position();
    // Focus after the click that opened us has finished (the canvas would take focus back).
    const focus = () => {
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    };
    focus();
    setTimeout(focus, 0);
  }

  position() {
    const t = this.props, z = this.vp.zoom, el = this.el;
    const L = layoutText({ ...t, content: t.content || ' ' });
    const caret = Math.max(2, t.size * 0.15); // room for the caret after the last character
    const w = (L.maxW + caret) * z, h = L.lines.length * L.lh * z;
    // CSS centers the font's ascent+descent inside each line box; line up the first baseline with y.
    const topDoc = t.y - ((L.lh - (L.asc + L.desc)) / 2 + L.asc);
    const leftDoc = L.left - (t.align === 'center' ? caret / 2 : t.align === 'right' ? caret : 0);
    const s = this.vp.toScreen(leftDoc, topDoc);
    Object.assign(el.style, {
      left: `${s.x}px`,
      top: `${s.y}px`,
      width: `${Math.max(w, 8)}px`,
      height: `${h}px`,
      font: fontString(t, z),
      letterSpacing: `${spacingPx(t, z)}px`,
      textTransform: t.caps ? 'uppercase' : 'none',
      lineHeight: `${L.lh * z}px`,
      color: `rgb(${t.color[0]}, ${t.color[1]}, ${t.color[2]})`,
      textAlign: t.align,
    });
  }

  destroy() {
    this.el.remove();
  }
}
