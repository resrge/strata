// Free Transform: scale, rotate, skew, distort, perspective and warp pixels with on-canvas handles.
//
// The pixels being transformed are shown as a bitmap drawn through the canvas (fast, smooth
// preview). Only when the transform is applied does the engine resample the real pixels.
//
// Three models, from simplest to most general:
//   free   source box b, then document = translate(cx, cy) · rotate(angle) · scale(sx, sy) · translate(-b.center)
//   quad   the box's four corners placed anywhere (a perspective map; Skew / Distort / Perspective)
//   warp   a 4×4 grid of Bézier control points (a bicubic patch; Warp)
// A transform starts as `free` and moves to `quad` or `warp` when one of those modes is picked
// (or Ctrl-dragging a handle, as in Photoshop). Points are in document pixels; (u, v) in 0..1
// is a position in the source box.

const HIT = 8; // handle hit radius in screen pixels

const rot = (x, y, a) => {
  const c = Math.cos(a), s = Math.sin(a);
  return { x: x * c - y * s, y: x * s + y * c };
};

const ROTATE_CURSOR = `url("data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path d="M6 13a6 6 0 1 0 2-5" fill="none" stroke="#fff" stroke-width="4"/><path d="M6 13a6 6 0 1 0 2-5" fill="none" stroke="#000" stroke-width="1.6"/><path d="M4 4l5 .5-2.5 4.5z" fill="#000" stroke="#fff"/></svg>',
)}") 12 12, crosshair`;

export const TRANSFORM_MODES = [
  ['free', 'Free Transform'], ['scale', 'Scale'], ['rotate', 'Rotate'], ['skew', 'Skew'],
  ['distort', 'Distort'], ['perspective', 'Perspective'], ['warp', 'Warp'],
];

export const WARP_STYLES = [
  ['custom', 'Custom'], ['arc', 'Arc'], ['arch', 'Arch'], ['bulge', 'Bulge'], ['flag', 'Flag'],
  ['wave', 'Wave'], ['rise', 'Rise'], ['squeeze', 'Squeeze'], ['inflate', 'Inflate'],
];

// ---- small linear algebra ----

// 3×3 row-major inverse.
export function inv3(m) {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-12) return null;
  const k = 1 / det;
  return [A * k, -(b * i - c * h) * k, (b * f - c * e) * k,
    B * k, (a * i - c * g) * k, -(a * f - c * d) * k,
    C * k, -(a * h - b * g) * k, (a * e - b * d) * k];
}
const mul3 = (p, q) => {
  const r = new Array(9);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) r[i * 3 + j] = p[i * 3] * q[j] + p[i * 3 + 1] * q[3 + j] + p[i * 3 + 2] * q[6 + j];
  return r;
};

// The perspective map taking the unit square's corners (0,0) (1,0) (1,1) (0,1) to q[0..3] (Heckbert).
export function squareToQuad(q) {
  const [p0, p1, p2, p3] = q;
  const dx1 = p1.x - p2.x, dx2 = p3.x - p2.x, dx3 = p0.x - p1.x + p2.x - p3.x;
  const dy1 = p1.y - p2.y, dy2 = p3.y - p2.y, dy3 = p0.y - p1.y + p2.y - p3.y;
  let g = 0, h = 0;
  if (Math.abs(dx3) > 1e-9 || Math.abs(dy3) > 1e-9) {
    const den = dx1 * dy2 - dx2 * dy1;
    if (Math.abs(den) < 1e-12) return null;
    g = (dx3 * dy2 - dx2 * dy3) / den;
    h = (dx1 * dy3 - dx3 * dy1) / den;
  }
  return [p1.x - p0.x + g * p1.x, p3.x - p0.x + h * p3.x, p0.x,
    p1.y - p0.y + g * p1.y, p3.y - p0.y + h * p3.y, p0.y,
    g, h, 1];
}
const applyH = (M, u, v) => {
  const w = M[6] * u + M[7] * v + M[8];
  return { x: (M[0] * u + M[1] * v + M[2]) / w, y: (M[3] * u + M[4] * v + M[5]) / w };
};

// A quad is usable when it's convex and not folded.
export function isConvex(q) {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = q[i], b = q[(i + 1) % 4], c = q[(i + 2) % 4];
    const cr = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (Math.abs(cr) < 1e-6) return false;
    const s = Math.sign(cr);
    if (sign && s !== sign) return false;
    sign = s;
  }
  return true;
}

const bern = (t) => { const s = 1 - t; return [s * s * s, 3 * s * s * t, 3 * s * t * t, t * t * t]; };
const dbern = (t) => { const s = 1 - t; return [-3 * s * s, 3 * s * s - 6 * s * t, 6 * s * t - 3 * t * t, 3 * t * t]; };

// Bicubic Bézier patch; pts = 16 points, row-major (index = row * 4 + column).
export function evalPatch(pts, u, v) {
  const bu = bern(u), bv = bern(v);
  let x = 0, y = 0;
  for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) {
    const w = bu[i] * bv[j], p = pts[j * 4 + i];
    x += w * p.x; y += w * p.y;
  }
  return { x, y };
}
function patchDeriv(pts, u, v) {
  const bu = bern(u), bv = bern(v), du = dbern(u), dv = dbern(v);
  let xu = 0, yu = 0, xv = 0, yv = 0;
  for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) {
    const p = pts[j * 4 + i];
    xu += du[i] * bv[j] * p.x; yu += du[i] * bv[j] * p.y;
    xv += bu[i] * dv[j] * p.x; yv += bu[i] * dv[j] * p.y;
  }
  return { xu, yu, xv, yv };
}

// Warp presets: control-point offsets in the frame of the shape (fractions of width / height).
// A = [0, 4/3, 4/3, 0] reproduces 4u(1-u) exactly (1 in the middle, 0 at the ends).
const A = [0, 4 / 3, 4 / 3, 0];
const S = [0, 1.6, -1.6, 0]; // one wave
const R = [0, 0, 1, 1];      // smooth step
const PRESETS = {
  arc: (i, j, b) => ({ dx: 0, dy: -b * 0.5 * A[i] * (1 - j / 6) }),
  arch: (i, j, b) => ({ dx: 0, dy: -b * 0.4 * A[i] }),
  bulge: (i, j, b) => ({ dx: 0, dy: b * 0.3 * A[i] * (j / 1.5 - 1) }),
  flag: (i, j, b) => ({ dx: 0, dy: -b * 0.25 * S[i] }),
  wave: (i, j, b) => ({ dx: 0, dy: -b * 0.25 * S[i] * (1 - j / 3 * 0.6) }),
  rise: (i, j, b) => ({ dx: 0, dy: -b * 0.4 * (R[i] - 0.5) }),
  squeeze: (i, j, b) => ({ dx: b * 0.25 * A[j] * (1 - i / 1.5), dy: 0 }),
  inflate: (i, j, b) => ({ dx: b * 0.2 * A[j] * (i / 1.5 - 1), dy: b * 0.2 * A[i] * (j / 1.5 - 1) }),
};

const CORNER_IDX = [0, 3, 15, 12];                       // patch points that are the corners (TL TR BR BL)
const CORNER_HANDLES = { 0: [1, 4], 3: [2, 7], 12: [8, 13], 15: [11, 14] };

export class FreeTransform {
  constructor({ viewport, bitmap, box, opacity = 1 }) {
    this.vp = viewport;
    this.bitmap = bitmap;
    this.box = box; // { x, y, w, h } of the source pixels
    this.opacity = opacity;
    this.bcx = box.x + box.w / 2;
    this.bcy = box.y + box.h / 2;
    this.cx = this.bcx;
    this.cy = this.bcy;
    this.sx = 1;
    this.sy = 1;
    this.angle = 0;
    this.drag = null;
    this.mode = 'free';  // free | quad | warp (the model)
    this.sub = 'free';   // what the handles do (TRANSFORM_MODES)
    this.q = null;       // quad corners TL TR BR BL
    this.wp = null;      // warp control points
    this.base = null;    // corners when Warp started (frame for the presets)
    this.warpStyle = 'custom';
    this.bend = 50;
  }

  // ---- model ----

  get isIdentity() {
    const eps = 1e-6;
    if (this.mode === 'free') {
      return Math.abs(this.sx - 1) < eps && Math.abs(this.sy - 1) < eps && Math.abs(this.angle) < eps &&
        Math.abs(this.cx - this.bcx) < eps && Math.abs(this.cy - this.bcy) < eps;
    }
    const { x, y, w, h } = this.box;
    if (this.mode === 'quad') {
      const ref = [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
      return this.q.every((p, i) => Math.hypot(p.x - ref[i].x, p.y - ref[i].y) < 1e-3);
    }
    return this.wp.every((p, k) => Math.hypot(p.x - (x + (w * (k % 4)) / 3), p.y - (y + (h * Math.floor(k / 4)) / 3)) < 1e-3);
  }

  // Canvas-style forward matrix of the free model [a, b, c, d, e, f].
  matrix() {
    const c = Math.cos(this.angle), s = Math.sin(this.angle);
    const a = c * this.sx, b = s * this.sx, cc = -s * this.sy, d = c * this.sy;
    return [a, b, cc, d, this.cx - (a * this.bcx + cc * this.bcy), this.cy - (b * this.bcx + d * this.bcy)];
  }

  // Inverse of the free model in the engine's layout: srcX = m0·x + m1·y + m2, srcY = m3·x + m4·y + m5.
  inverse() {
    const [a, b, c, d, e, f] = this.matrix();
    const det = a * d - b * c;
    const ia = d / det, ib = -b / det, ic = -c / det, id = a / det;
    return [ia, ic, -(ia * e + ic * f), ib, id, -(ib * e + id * f)];
  }

  // Source-space point -> document (free model).
  map(x, y) {
    const [a, b, c, d, e, f] = this.matrix();
    return { x: a * x + c * y + e, y: b * x + d * y + f };
  }

  // Box position (u, v in 0..1) -> document, whatever the model.
  mapUV(u, v) {
    const { x, y, w, h } = this.box;
    if (this.mode === 'free') return this.map(x + u * w, y + v * h);
    if (this.mode === 'quad') return applyH(squareToQuad(this.q), u, v);
    return evalPatch(this.wp, u, v);
  }

  // The perspective map source -> document of the quad model.
  _quadForward() {
    const { x, y, w, h } = this.box;
    const M = squareToQuad(this.q);
    return M && mul3(M, [1 / w, 0, -x / w, 0, 1 / h, -y / h, 0, 0, 1]);
  }

  // What the engine needs to resample: the inverse map (document -> source).
  engineMap() {
    if (this.mode === 'free') return this.inverse();
    if (this.mode === 'quad') return inv3(this._quadForward());
    const n = Math.max(8, Math.min(64, Math.round(Math.max(this.box.w, this.box.h) / 12)));
    const mesh = new Float32Array((n + 1) * (n + 1) * 2);
    for (let j = 0, k = 0; j <= n; j++)
      for (let i = 0; i <= n; i++, k += 2) {
        const p = evalPatch(this.wp, i / n, j / n);
        mesh[k] = p.x; mesh[k + 1] = p.y;
      }
    return { mesh, n, box: this.box };
  }

  corners() {
    if (this.mode === 'quad') return this.q.map((p) => ({ ...p }));
    if (this.mode === 'warp') return CORNER_IDX.map((k) => ({ ...this.wp[k] }));
    const { x, y, w, h } = this.box;
    return [this.map(x, y), this.map(x + w, y), this.map(x + w, y + h), this.map(x, y + h)];
  }

  center() {
    if (this.mode === 'free') return { x: this.cx, y: this.cy };
    return this.mapUV(0.5, 0.5);
  }

  handles() {
    if (this.mode === 'warp') return this.wp.map((p, k) => ({ k, ...p }));
    const out = [];
    for (const v of [-1, 0, 1])
      for (const u of [-1, 0, 1]) {
        if (!u && !v) continue;
        out.push({ u, v, ...this.mapUV((u + 1) / 2, (v + 1) / 2) });
      }
    return out;
  }

  // Destination area the engine has to fill.
  destBox() {
    const pts = this.mode === 'warp' ? this.wp : this.corners(); // a patch stays inside its control points
    const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
    return {
      x0: Math.floor(Math.min(...xs)) - 1, y0: Math.floor(Math.min(...ys)) - 1,
      x1: Math.ceil(Math.max(...xs)) + 1, y1: Math.ceil(Math.max(...ys)) + 1,
    };
  }

  // Supersampling: more when shrinking a lot, 2× when rotated or distorted (anti-aliased edges).
  supersample() {
    if (this.mode !== 'free') {
      const c = this.corners();
      let area = 0;
      for (let i = 0; i < 4; i++) area += c[i].x * c[(i + 1) % 4].y - c[(i + 1) % 4].x * c[i].y;
      const k = Math.sqrt(Math.abs(area / 2) / (this.box.w * this.box.h));
      return k < 0.35 ? 4 : 2;
    }
    const scale = Math.sqrt(Math.abs(this.sx * this.sy));
    if (scale < 0.35) return 4;
    if (scale < 0.75 || Math.abs(this.angle % (Math.PI / 2)) > 1e-6) return 2;
    return 1;
  }

  // (u, v) of a document point, or null when it's off the shape.
  uvAt(p) {
    if (this.mode === 'free') {
      const [m0, m1, m2, m3, m4, m5] = this.inverse();
      const { x, y, w, h } = this.box;
      return { u: (m0 * p.x + m1 * p.y + m2 - x) / w, v: (m3 * p.x + m4 * p.y + m5 - y) / h };
    }
    if (this.mode === 'quad') {
      const M = squareToQuad(this.q), I = M && inv3(M);
      if (!I) return null;
      const r = applyH(I, p.x, p.y);
      return { u: r.x, v: r.y };
    }
    // Warp: closest point on a coarse grid, then a few Newton steps.
    let best = null;
    const N = 20;
    for (let j = 0; j <= N; j++)
      for (let i = 0; i <= N; i++) {
        const q = evalPatch(this.wp, i / N, j / N), d = (q.x - p.x) ** 2 + (q.y - p.y) ** 2;
        if (!best || d < best.d) best = { u: i / N, v: j / N, d };
      }
    let { u, v } = best;
    for (let it = 0; it < 8; it++) {
      const q = evalPatch(this.wp, u, v), D = patchDeriv(this.wp, u, v);
      const det = D.xu * D.yv - D.xv * D.yu;
      if (Math.abs(det) < 1e-9) break;
      const ex = p.x - q.x, ey = p.y - q.y;
      u += (ex * D.yv - ey * D.xv) / det;
      v += (D.xu * ey - D.yu * ex) / det;
      u = Math.min(1.2, Math.max(-0.2, u)); v = Math.min(1.2, Math.max(-0.2, v));
    }
    const q = evalPatch(this.wp, u, v);
    return Math.hypot(q.x - p.x, q.y - p.y) < 2 / this.vp.zoom ? { u, v } : null;
  }

  isInside(p) {
    const r = this.uvAt(p);
    return !!r && r.u >= 0 && r.u <= 1 && r.v >= 0 && r.v <= 1;
  }

  // ---- modes ----

  get modeName() { return TRANSFORM_MODES.find(([id]) => id === this.sub)?.[1] ?? 'Free Transform'; }

  // Switch what the handles do. Skew / Distort / Perspective need the quad model, Warp the patch.
  setSub(sub) {
    if (['skew', 'distort', 'perspective'].includes(sub) && this.mode === 'free') this.toQuad();
    if (sub === 'warp' && this.mode !== 'warp') this.toWarp();
    if (sub !== 'warp' && this.mode === 'warp') return false; // a warp can't turn back into a box
    this.sub = sub;
    return true;
  }

  toQuad() {
    if (this.mode !== 'free') return;
    this.q = this.corners();
    this.mode = 'quad';
  }

  toWarp() {
    this.base = this.corners();
    const pts = [];
    for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) pts.push(this.mapUV(i / 3, j / 3));
    this.wp = pts;
    this.mode = 'warp';
    this.sub = 'warp';
    this.warpStyle = 'custom';
  }

  // Point (u, v) of the frame the warp started from (bilinear over its corners).
  _frame(u, v) {
    const [a, b, c, d] = this.base;
    const top = { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u };
    const bot = { x: d.x + (c.x - d.x) * u, y: d.y + (c.y - d.y) * u };
    return { x: top.x + (bot.x - top.x) * v, y: top.y + (bot.y - top.y) * v };
  }

  setWarpStyle(style, bend = this.bend) {
    if (this.mode !== 'warp') this.toWarp();
    this.warpStyle = style;
    this.bend = bend;
    const f = PRESETS[style];
    const pts = [];
    for (let j = 0; j < 4; j++)
      for (let i = 0; i < 4; i++) {
        const o = f ? f(i, j, bend / 100) : { dx: 0, dy: 0 };
        pts.push(this._frame(i / 3 + o.dx, j / 3 + o.dy));
      }
    this.wp = pts;
  }

  // Apply a document-space function to every point of the shape.
  _mapPoints(fn) {
    if (this.mode === 'quad') this.q = this.q.map(fn);
    else if (this.mode === 'warp') { this.wp = this.wp.map(fn); if (this.base) this.base = this.base.map(fn); }
  }

  // Rotate by `deg` around the shape's center (90° steps and 180° from the menu).
  rotateBy(deg) {
    const a = (deg * Math.PI) / 180;
    if (this.mode === 'free') { this.angle += a; return; }
    const c = this.center();
    this._mapPoints((p) => { const r = rot(p.x - c.x, p.y - c.y, a); return { x: c.x + r.x, y: c.y + r.y }; });
  }

  // Flip across the shape's own vertical (horizontal flip) or horizontal axis.
  flip(horizontal) {
    if (this.mode === 'free') { if (horizontal) this.sx = -this.sx; else this.sy = -this.sy; return; }
    const c = this.center();
    this._mapPoints((p) => (horizontal ? { x: 2 * c.x - p.x, y: p.y } : { x: p.x, y: 2 * c.y - p.y }));
  }

  // ---- interaction ----

  hit(p) {
    const s = this.vp.toScreen(p.x, p.y);
    if (this.mode === 'warp') {
      let best = null;
      for (const h of this.handles()) {
        const hs = this.vp.toScreen(h.x, h.y), d = Math.hypot(hs.x - s.x, hs.y - s.y);
        if (d <= HIT && (!best || d < best.d)) best = { type: 'point', k: h.k, d };
      }
      if (best) return best;
      const uv = this.uvAt(p);
      return uv && uv.u >= 0 && uv.u <= 1 && uv.v >= 0 && uv.v <= 1 ? { type: 'mesh', ...uv } : { type: 'none' };
    }
    for (const h of this.handles()) {
      const hs = this.vp.toScreen(h.x, h.y);
      if (Math.hypot(hs.x - s.x, hs.y - s.y) <= HIT) return { type: 'scale', u: h.u, v: h.v, hx: hs.x, hy: hs.y };
    }
    if (this.isInside(p)) return { type: 'move' };
    return { type: this.sub === 'free' || this.sub === 'rotate' ? 'rotate' : 'none' };
  }

  cursorAt(p, mods = {}) {
    const h = this.drag ?? this.hit(p);
    if (h.type === 'move' || h.type === 'mesh') return 'move';
    if (h.type === 'rotate') return ROTATE_CURSOR;
    if (h.type === 'none') return 'default';
    if (h.type === 'point') return 'crosshair';
    const sub = this.drag?.sub ?? this._subFor(h, mods);
    if (sub === 'rotate') return ROTATE_CURSOR;
    if (sub === 'distort' || sub === 'perspective' || sub === 'skew') return 'crosshair';
    const c = this.vp.toScreen(this.center().x, this.center().y);
    const hp = this.mapUV((h.u + 1) / 2, (h.v + 1) / 2), hs = this.vp.toScreen(hp.x, hp.y);
    const deg = (((Math.atan2(hs.y - c.y, hs.x - c.x) * 180) / Math.PI) % 180 + 180) % 180;
    return deg < 22.5 || deg >= 157.5 ? 'ew-resize' : deg < 67.5 ? 'nwse-resize' : deg < 112.5 ? 'ns-resize' : 'nesw-resize';
  }

  // Photoshop's shortcuts while dragging a handle: Ctrl distorts a corner, Ctrl+Shift skews an
  // edge, Ctrl+Alt+Shift drags a corner in perspective.
  _subFor(h, { ctrl = false, shift = false, alt = false } = {}) {
    if (!ctrl || h.type !== 'scale') return this.sub;
    const corner = h.u && h.v;
    if (corner) return shift && alt ? 'perspective' : 'distort';
    return shift ? 'skew' : 'distort';
  }

  down(p, mods = {}) {
    const h = this.hit(p);
    const sub = this._subFor(h, mods);
    if (h.type === 'scale' && ['skew', 'distort', 'perspective'].includes(sub)) this.toQuad();
    const c = this.center();
    this.drag = {
      ...h,
      sub,
      p0: p,
      c0: c,
      cx0: this.cx, cy0: this.cy, sx0: this.sx, sy0: this.sy, a0: this.angle,
      q0: this.q?.map((q) => ({ ...q })),
      wp0: this.wp?.map((q) => ({ ...q })),
      start: Math.atan2(p.y - c.y, p.x - c.x),
    };
    return this.drag.type;
  }

  move(p, { shift = false, alt = false } = {}) {
    const d = this.drag;
    if (!d) return;
    const dx0 = p.x - d.p0.x, dy0 = p.y - d.p0.y;
    if (this.mode === 'warp') return this._moveWarp(d, dx0, dy0, shift);
    if (d.type === 'none') return;
    if (d.type === 'move') {
      let dx = dx0, dy = dy0;
      if (shift) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0; }
      if (this.mode === 'free') { this.cx = d.cx0 + dx; this.cy = d.cy0 + dy; }
      else this.q = d.q0.map((q) => ({ x: q.x + dx, y: q.y + dy }));
      return;
    }
    const rotating = d.type === 'rotate' || (d.type === 'scale' && d.sub === 'rotate');
    if (rotating) {
      let a = Math.atan2(p.y - d.c0.y, p.x - d.c0.x) - d.start;
      if (shift) {
        const total = (this.mode === 'free' ? d.a0 : 0) + a;
        a = Math.round(total / (Math.PI / 12)) * (Math.PI / 12) - (this.mode === 'free' ? d.a0 : 0);
      }
      if (this.mode === 'free') this.angle = d.a0 + a;
      else this.q = d.q0.map((q) => { const r = rot(q.x - d.c0.x, q.y - d.c0.y, a); return { x: d.c0.x + r.x, y: d.c0.y + r.y }; });
      return;
    }
    if (this.mode === 'free') return this.scaleTo(p, d, shift, alt);
    const next = this._quadDrag(d, dx0, dy0, shift, alt);
    if (next && isConvex(next)) this.q = next;
  }

  // Corner index (TL TR BR BL) of a handle, or the two corners of an edge handle.
  static _cornerOf(u, v) { return u < 0 ? (v < 0 ? 0 : 3) : (v < 0 ? 1 : 2); }
  static _edgeOf(u, v) {
    if (v < 0) return [0, 1];
    if (u > 0) return [1, 2];
    if (v > 0) return [3, 2];
    return [0, 3];
  }

  _quadDrag(d, dx, dy, shift, alt) {
    const q = d.q0.map((p) => ({ ...p }));
    const corner = d.u && d.v;
    const along = (a, b) => { // unit vector from a to b and the drag projected onto it
      const L = Math.hypot(b.x - a.x, b.y - a.y) || 1, ux = (b.x - a.x) / L, uy = (b.y - a.y) / L;
      return { ux, uy, t: dx * ux + dy * uy };
    };
    const H_NEIGHBOR = [1, 0, 3, 2], V_NEIGHBOR = [3, 2, 1, 0];
    switch (d.sub) {
      case 'distort': {
        if (corner) {
          const i = FreeTransform._cornerOf(d.u, d.v);
          q[i] = { x: q[i].x + dx, y: q[i].y + dy };
        } else {
          for (const i of FreeTransform._edgeOf(d.u, d.v)) q[i] = { x: q[i].x + dx, y: q[i].y + dy };
        }
        return q;
      }
      case 'skew':
      case 'perspective': {
        if (corner) {
          const i = FreeTransform._cornerOf(d.u, d.v);
          const h = along(q[H_NEIGHBOR[i]], q[i]), v = along(q[V_NEIGHBOR[i]], q[i]);
          const useH = Math.abs(h.t) >= Math.abs(v.t), m = useH ? h : v, partner = useH ? H_NEIGHBOR[i] : V_NEIGHBOR[i];
          q[i] = { x: q[i].x + m.ux * m.t, y: q[i].y + m.uy * m.t };
          if (d.sub === 'perspective') q[partner] = { x: q[partner].x - m.ux * m.t, y: q[partner].y - m.uy * m.t };
        } else {
          const [a, b] = FreeTransform._edgeOf(d.u, d.v), m = along(q[a], q[b]);
          for (const i of [a, b]) q[i] = { x: q[i].x + m.ux * m.t, y: q[i].y + m.uy * m.t };
        }
        return q;
      }
      default: { // free / scale on a quad: scale along the document axes
        const hp = this.mapUVFrom(d.q0, (d.u + 1) / 2, (d.v + 1) / 2);
        const anchor = alt ? d.c0 : this.mapUVFrom(d.q0, (1 - d.u) / 2, (1 - d.v) / 2);
        const ex = hp.x - anchor.x, ey = hp.y - anchor.y;
        let kx = Math.abs(ex) > 1e-6 ? (hp.x + dx - anchor.x) / ex : 1;
        let ky = Math.abs(ey) > 1e-6 ? (hp.y + dy - anchor.y) / ey : 1;
        if (!corner) { // an edge scales along its dominant axis
          if (Math.abs(ex) >= Math.abs(ey)) ky = shift ? kx : 1; else kx = shift ? ky : 1;
        } else if (!shift) {
          const k = Math.abs(kx - 1) > Math.abs(ky - 1) ? kx : ky;
          kx = ky = k;
        }
        return q.map((p) => ({ x: anchor.x + (p.x - anchor.x) * kx, y: anchor.y + (p.y - anchor.y) * ky }));
      }
    }
  }

  mapUVFrom(q, u, v) { return applyH(squareToQuad(q), u, v); }

  _moveWarp(d, dx, dy, shift) {
    if (shift) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0; }
    const pts = d.wp0.map((p) => ({ ...p }));
    if (d.type === 'point') {
      const ks = [d.k, ...(CORNER_HANDLES[d.k] ?? [])]; // a corner brings its handles along
      for (const k of ks) pts[k] = { x: pts[k].x + dx, y: pts[k].y + dy };
    } else if (d.type === 'mesh') {
      // Drag the surface: move every control point by its weight at the grabbed spot,
      // scaled so the grabbed spot follows the pointer exactly.
      const bu = bern(d.u), bv = bern(d.v);
      let s2 = 0;
      for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) s2 += (bu[i] * bv[j]) ** 2;
      for (let j = 0; j < 4; j++)
        for (let i = 0; i < 4; i++) {
          const w = (bu[i] * bv[j]) / s2, k = j * 4 + i;
          pts[k] = { x: pts[k].x + dx * w, y: pts[k].y + dy * w };
        }
    } else return;
    this.wp = pts;
    this.warpStyle = 'custom';
  }

  // Corners scale proportionally unless Shift is held; edges scale one axis unless Shift is held.
  // Alt scales around the center instead of the opposite handle.
  scaleTo(p, d, shift, alt) {
    const { u, v, sx0, sy0, a0, cx0, cy0 } = d;
    const w = this.box.w, h = this.box.h;
    const proportional = u && v ? !shift : shift;
    let anchor, nsx, nsy;
    if (alt) {
      anchor = { x: cx0, y: cy0 };
      const q = rot(p.x - anchor.x, p.y - anchor.y, -a0);
      nsx = u ? q.x / ((u * w) / 2) : sx0;
      nsy = v ? q.y / ((v * h) / 2) : sy0;
    } else {
      const r = rot((-u * w * sx0) / 2, (-v * h * sy0) / 2, a0);
      anchor = { x: cx0 + r.x, y: cy0 + r.y };
      const q = rot(p.x - anchor.x, p.y - anchor.y, -a0);
      nsx = u ? q.x / (u * w) : sx0;
      nsy = v ? q.y / (v * h) : sy0;
    }
    if (proportional) {
      const k = u && v ? (Math.abs(nsx / sx0) > Math.abs(nsy / sy0) ? nsx / sx0 : nsy / sy0) : u ? nsx / sx0 : nsy / sy0;
      nsx = sx0 * k;
      nsy = sy0 * k;
    }
    if (Math.abs(nsx * w) < 1) nsx = (Math.sign(nsx) || 1) / w;
    if (Math.abs(nsy * h) < 1) nsy = (Math.sign(nsy) || 1) / h;
    this.sx = nsx;
    this.sy = nsy;
    if (alt) {
      this.cx = cx0;
      this.cy = cy0;
    } else {
      const r = rot((-u * w * nsx) / 2, (-v * h * nsy) / 2, a0);
      this.cx = anchor.x - r.x;
      this.cy = anchor.y - r.y;
    }
  }

  up() {
    const had = !!this.drag;
    this.drag = null;
    return had;
  }

  // Numeric entry from the options bar (percent and degrees). Keeps the center. Free model only.
  setNumeric({ w, h, angle }) {
    if (this.mode !== 'free') return;
    if (w !== undefined && Number.isFinite(w) && w !== 0) this.sx = (Math.sign(this.sx) || 1) * Math.abs(w) / 100;
    if (h !== undefined && Number.isFinite(h) && h !== 0) this.sy = (Math.sign(this.sy) || 1) * Math.abs(h) / 100;
    if (angle !== undefined && Number.isFinite(angle)) this.angle = (angle * Math.PI) / 180;
  }

  get numbers() {
    let deg = ((this.angle * 180) / Math.PI) % 360;
    if (deg > 180) deg -= 360;
    if (deg <= -180) deg += 360;
    return { w: Math.abs(this.sx) * 100, h: Math.abs(this.sy) * 100, angle: deg };
  }

  // ---- drawing ----

  // Paint the transformed bitmap into ctx, whose current transform maps document pixels
  // (pxPerDoc device pixels each). Used for the on-screen preview and for rendering hidden pixels.
  paintImage(ctx, pxPerDoc = 1) {
    ctx.save();
    ctx.globalAlpha *= this.opacity;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    if (this.mode === 'free') {
      const [a, b, c, d, e, f] = this.matrix();
      ctx.transform(a, b, c, d, e, f);
      ctx.drawImage(this.bitmap, this.box.x, this.box.y);
    } else {
      this._paintMesh(ctx, this.mode === 'quad' ? 10 : 16, 0.8 / pxPerDoc);
    }
    ctx.restore();
  }

  // The bitmap through a triangle mesh (each triangle mapped affinely, clipped, slightly
  // enlarged so neighbours overlap and no seams show).
  _paintMesh(ctx, n, grow) {
    const bw = this.bitmap.width, bh = this.bitmap.height;
    const grid = [];
    for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) grid.push(this.mapUV(i / n, j / n));
    const tri = (s0, s1, s2, d0, d1, d2) => {
      const sx1 = s1.x - s0.x, sy1 = s1.y - s0.y, sx2 = s2.x - s0.x, sy2 = s2.y - s0.y;
      const det = sx1 * sy2 - sx2 * sy1;
      if (Math.abs(det) < 1e-9) return;
      const dx1 = d1.x - d0.x, dy1 = d1.y - d0.y, dx2 = d2.x - d0.x, dy2 = d2.y - d0.y;
      const a = (dx1 * sy2 - dx2 * sy1) / det, c = (dx2 * sx1 - dx1 * sx2) / det;
      const b = (dy1 * sy2 - dy2 * sy1) / det, d = (dy2 * sx1 - dy1 * sx2) / det;
      const e = d0.x - a * s0.x - c * s0.y, f = d0.y - b * s0.x - d * s0.y;
      const gx = (d0.x + d1.x + d2.x) / 3, gy = (d0.y + d1.y + d2.y) / 3;
      ctx.save();
      ctx.beginPath();
      [d0, d1, d2].forEach((q, i) => {
        const L = Math.hypot(q.x - gx, q.y - gy) || 1;
        const x = q.x + ((q.x - gx) / L) * grow, y = q.y + ((q.y - gy) / L) * grow;
        if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
      });
      ctx.closePath();
      ctx.clip();
      ctx.transform(a, b, c, d, e, f);
      const x0 = Math.max(0, Math.floor(Math.min(s0.x, s1.x, s2.x)) - 2), y0 = Math.max(0, Math.floor(Math.min(s0.y, s1.y, s2.y)) - 2);
      const x1 = Math.min(bw, Math.ceil(Math.max(s0.x, s1.x, s2.x)) + 2), y1 = Math.min(bh, Math.ceil(Math.max(s0.y, s1.y, s2.y)) + 2);
      if (x1 > x0 && y1 > y0) ctx.drawImage(this.bitmap, x0, y0, x1 - x0, y1 - y0, x0, y0, x1 - x0, y1 - y0);
      ctx.restore();
    };
    const sp = (i, j) => ({ x: (bw * i) / n, y: (bh * j) / n });
    for (let j = 0; j < n; j++)
      for (let i = 0; i < n; i++) {
        const g00 = grid[j * (n + 1) + i], g10 = grid[j * (n + 1) + i + 1];
        const g01 = grid[(j + 1) * (n + 1) + i], g11 = grid[(j + 1) * (n + 1) + i + 1];
        tri(sp(i, j), sp(i + 1, j), sp(i, j + 1), g00, g10, g01);
        tri(sp(i + 1, j), sp(i + 1, j + 1), sp(i, j + 1), g10, g11, g01);
      }
  }

  draw(ctx) {
    const vp = this.vp;
    ctx.save();
    ctx.translate(vp.panX, vp.panY);
    ctx.scale(vp.zoom, vp.zoom);
    this.paintImage(ctx, vp.zoom);
    ctx.restore();

    const line = (pts, close) => {
      ctx.beginPath();
      pts.forEach((q, i) => { const s = vp.toScreen(q.x, q.y); if (i) ctx.lineTo(s.x, s.y); else ctx.moveTo(s.x, s.y); });
      if (close) ctx.closePath();
    };
    const stroke = (w = 1) => {
      ctx.lineWidth = w + 2;
      ctx.strokeStyle = 'rgba(0,0,0,0.6)';
      ctx.stroke();
      ctx.lineWidth = w;
      ctx.strokeStyle = '#4a8dff';
      ctx.stroke();
    };

    if (this.mode === 'warp') {
      const N = 24;
      for (const t of [0, 1 / 3, 2 / 3, 1]) { // grid lines at thirds, outline included
        line(Array.from({ length: N + 1 }, (_, i) => this.mapUV(i / N, t)));
        stroke(t === 0 || t === 1 ? 1 : 0.6);
        line(Array.from({ length: N + 1 }, (_, i) => this.mapUV(t, i / N)));
        stroke(t === 0 || t === 1 ? 1 : 0.6);
      }
      ctx.lineWidth = 1;
      ctx.strokeStyle = 'rgba(255,255,255,0.7)';
      for (const [k, hs] of Object.entries(CORNER_HANDLES))
        for (const h of hs) { line([this.wp[k], this.wp[h]]); ctx.stroke(); }
      for (let k = 0; k < 16; k++) {
        const s = vp.toScreen(this.wp[k].x, this.wp[k].y);
        ctx.fillStyle = '#fff';
        ctx.strokeStyle = '#1b1b1d';
        if (CORNER_IDX.includes(k)) {
          ctx.fillRect(Math.round(s.x) - 4, Math.round(s.y) - 4, 8, 8);
          ctx.strokeRect(Math.round(s.x) - 4.5, Math.round(s.y) - 4.5, 9, 9);
        } else {
          ctx.beginPath();
          ctx.arc(s.x, s.y, 3.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
      }
      return;
    }

    line(this.corners(), true);
    stroke();
    for (const h of this.handles()) {
      const s = vp.toScreen(h.x, h.y);
      ctx.fillStyle = '#fff';
      ctx.strokeStyle = '#1b1b1d';
      ctx.fillRect(Math.round(s.x) - 4, Math.round(s.y) - 4, 8, 8);
      ctx.strokeRect(Math.round(s.x) - 4.5, Math.round(s.y) - 4.5, 9, 9);
    }
    const cc = this.center(), c0 = vp.toScreen(cc.x, cc.y);
    ctx.beginPath();
    ctx.arc(c0.x, c0.y, 4, 0, Math.PI * 2);
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 2.5;
    ctx.stroke();
    ctx.strokeStyle = '#1b1b1d';
    ctx.lineWidth = 1;
    ctx.stroke();
  }
}
