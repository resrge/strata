// Vector paths: the data behind the Pen tool, the Paths panel and Shape layers.
//
// A path is { subpaths: [{ closed, pts: [anchor, …] }] }. Each anchor is
// { x, y, ix, iy, ox, oy, smooth }: its position plus the absolute positions of
// its incoming and outgoing Bézier handles (equal to x, y when there's no handle).
// Everything is in document pixels.

export const anchor = (x, y) => ({ x, y, ix: x, iy: y, ox: x, oy: y, smooth: false });
export const emptyPath = () => ({ subpaths: [] });
export const clonePath = (p) => structuredClone(p);
export const hasHandles = (a) => a.ix !== a.x || a.iy !== a.y || a.ox !== a.x || a.oy !== a.y;

// Apply fn(x, y) -> [x, y] to every point of a path (returns a new path).
export function mapPath(path, fn) {
  return {
    subpaths: path.subpaths.map((sp) => ({
      closed: sp.closed,
      pts: sp.pts.map((a) => {
        const [x, y] = fn(a.x, a.y), [ix, iy] = fn(a.ix, a.iy), [ox, oy] = fn(a.ox, a.oy);
        return { x, y, ix, iy, ox, oy, smooth: a.smooth };
      }),
    })),
  };
}
export const translatePath = (p, dx, dy) => mapPath(p, (x, y) => [x + dx, y + dy]);

// The segments of a subpath as cubic Béziers [p0, c0, c1, p1].
function* segments(sp) {
  const n = sp.pts.length;
  const last = sp.closed ? n : n - 1;
  for (let i = 0; i < last; i++) {
    const a = sp.pts[i], b = sp.pts[(i + 1) % n];
    yield [a.x, a.y, a.ox, a.oy, b.ix, b.iy, b.x, b.y, i];
  }
}

const bez = (p0, c0, c1, p1, t) => {
  const u = 1 - t;
  return u * u * u * p0 + 3 * u * u * t * c0 + 3 * u * t * t * c1 + t * t * t * p1;
};

// Points along each subpath (closed ones are polygons). tol ≈ max error in pixels.
export function flatten(path, tol = 0.25) {
  const out = [];
  for (const sp of path.subpaths) {
    if (!sp.pts.length) continue;
    const pts = [sp.pts[0].x, sp.pts[0].y];
    for (const [x0, y0, cx0, cy0, cx1, cy1, x1, y1] of segments(sp)) {
      const straight = cx0 === x0 && cy0 === y0 && cx1 === x1 && cy1 === y1;
      const len = Math.hypot(cx0 - x0, cy0 - y0) + Math.hypot(cx1 - cx0, cy1 - cy0) + Math.hypot(x1 - cx1, y1 - cy1);
      const steps = straight ? 1 : Math.max(2, Math.min(400, Math.ceil(Math.sqrt(len / tol))));
      for (let s = 1; s <= steps; s++) {
        const t = s / steps;
        pts.push(bez(x0, cx0, cx1, x1, t), bez(y0, cy0, cy1, y1, t));
      }
    }
    if (sp.closed && pts.length > 2) pts.length -= 2; // last point repeats the first
    out.push({ closed: sp.closed, pts });
  }
  return out;
}

export function pathBounds(path) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const { pts } of flatten(path, 1)) {
    for (let i = 0; i < pts.length; i += 2) {
      x0 = Math.min(x0, pts[i]); x1 = Math.max(x1, pts[i]);
      y0 = Math.min(y0, pts[i + 1]); y1 = Math.max(y1, pts[i + 1]);
    }
  }
  return x0 === Infinity ? null : { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

// Canvas Path2D, optionally through a point mapping (e.g. document -> screen).
export function toPath2D(path, map = (x, y) => [x, y]) {
  const p2 = new Path2D();
  for (const sp of path.subpaths) {
    if (!sp.pts.length) continue;
    const [sx, sy] = map(sp.pts[0].x, sp.pts[0].y);
    p2.moveTo(sx, sy);
    for (const [, , cx0, cy0, cx1, cy1, x1, y1] of segments(sp)) {
      const [a, b] = map(cx0, cy0), [c, d] = map(cx1, cy1), [e, f] = map(x1, y1);
      p2.bezierCurveTo(a, b, c, d, e, f);
    }
    if (sp.closed) p2.closePath();
  }
  return p2;
}

/* ---- shapes ---- */

const K = 0.5522847498; // circle by four cubics

export function rectPath(x, y, w, h) {
  return { subpaths: [{ closed: true, pts: [anchor(x, y), anchor(x + w, y), anchor(x + w, y + h), anchor(x, y + h)] }] };
}

export function roundRectPath(x, y, w, h, r) {
  r = Math.max(0, Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2));
  if (r < 0.5) return rectPath(x, y, w, h);
  const k = r * K, pts = [];
  const add = (ax, ay, ix, iy, ox, oy) => pts.push({ x: ax, y: ay, ix, iy, ox, oy, smooth: true });
  add(x + r, y, x + r - k, y, x + r, y);              // top edge start
  add(x + w - r, y, x + w - r, y, x + w - r + k, y);  // top edge end
  add(x + w, y + r, x + w, y + r - k, x + w, y + r);
  add(x + w, y + h - r, x + w, y + h - r, x + w, y + h - r + k);
  add(x + w - r, y + h, x + w - r + k, y + h, x + w - r, y + h);
  add(x + r, y + h, x + r, y + h, x + r - k, y + h);
  add(x, y + h - r, x, y + h - r + k, x, y + h - r);
  add(x, y + r, x, y + r, x, y + r - k);
  return { subpaths: [{ closed: true, pts }] };
}

export function ellipsePath(cx, cy, rx, ry) {
  const kx = rx * K, ky = ry * K;
  const pts = [
    { x: cx + rx, y: cy, ix: cx + rx, iy: cy - ky, ox: cx + rx, oy: cy + ky, smooth: true },
    { x: cx, y: cy + ry, ix: cx + kx, iy: cy + ry, ox: cx - kx, oy: cy + ry, smooth: true },
    { x: cx - rx, y: cy, ix: cx - rx, iy: cy + ky, ox: cx - rx, oy: cy - ky, smooth: true },
    { x: cx, y: cy - ry, ix: cx - kx, iy: cy - ry, ox: cx + kx, oy: cy - ry, smooth: true },
  ];
  return { subpaths: [{ closed: true, pts }] };
}

// Regular polygon or star (inset 0..99 %: how far the inner points go in).
export function polygonPath(cx, cy, r, sides, inset = 0, rotation = -Math.PI / 2) {
  sides = Math.max(3, Math.round(sides));
  const pts = [];
  const n = inset > 0 ? sides * 2 : sides;
  for (let i = 0; i < n; i++) {
    const a = rotation + (i * Math.PI * 2) / n;
    const rr = inset > 0 && i % 2 ? r * (1 - inset / 100) : r;
    pts.push(anchor(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr));
  }
  return { subpaths: [{ closed: true, pts }] };
}

// A line of the given weight, as a filled shape (like Photoshop's Line tool).
export function linePath(x0, y0, x1, y1, weight) {
  const len = Math.hypot(x1 - x0, y1 - y0) || 1;
  const nx = (-(y1 - y0) / len) * weight / 2, ny = ((x1 - x0) / len) * weight / 2;
  return { subpaths: [{ closed: true, pts: [anchor(x0 + nx, y0 + ny), anchor(x1 + nx, y1 + ny), anchor(x1 - nx, y1 - ny), anchor(x0 - nx, y0 - ny)] }] };
}

/* ---- rendering a Shape layer ---- */
// shape = { path, fill: [r,g,b] | null, stroke: { color, width } | null }. Returns { x, y, w, h, data } or null.
export function renderShape(shape) {
  const b = pathBounds(shape.path);
  if (!b) return null;
  const sw = shape.stroke?.width > 0 ? shape.stroke.width : 0;
  const pad = Math.ceil(sw / 2) + 2;
  const x = Math.floor(b.x) - pad, y = Math.floor(b.y) - pad;
  const w = Math.ceil(b.x + b.w) + pad - x, h = Math.ceil(b.y + b.h) + pad - y;
  if (w <= 0 || h <= 0 || w * h > 400e6) return null;
  const cv = new OffscreenCanvas(w, h);
  const ctx = cv.getContext('2d');
  const p2 = toPath2D(shape.path, (px, py) => [px - x, py - y]);
  const css = (c) => `rgb(${c[0]},${c[1]},${c[2]})`;
  if (shape.fill) { ctx.fillStyle = css(shape.fill); ctx.fill(p2, 'evenodd'); }
  if (sw) {
    ctx.strokeStyle = css(shape.stroke.color);
    ctx.lineWidth = sw;
    ctx.lineJoin = 'miter';
    ctx.stroke(p2);
  }
  return { x, y, w, h, data: ctx.getImageData(0, 0, w, h).data };
}

/* ---- hit testing (tol in document pixels) ---- */

// Nearest anchor or handle: { si, ai, part: 'anchor' | 'in' | 'out' } or null.
export function hitPoint(path, x, y, tol, withHandles = true) {
  let best = null, bd = tol * tol;
  path.subpaths.forEach((sp, si) => sp.pts.forEach((a, ai) => {
    const parts = [['anchor', a.x, a.y]];
    if (withHandles) parts.push(['in', a.ix, a.iy], ['out', a.ox, a.oy]);
    for (const [part, px, py] of parts) {
      if (part !== 'anchor' && px === a.x && py === a.y) continue;
      const d = (px - x) ** 2 + (py - y) ** 2;
      if (d < bd || (d === bd && part === 'anchor')) { bd = d; best = { si, ai, part }; }
    }
  }));
  return best;
}

// Nearest point on a segment: { si, seg (index of its first anchor), t } or null.
export function hitSegment(path, x, y, tol) {
  let best = null, bd = tol * tol;
  path.subpaths.forEach((sp, si) => {
    for (const [x0, y0, cx0, cy0, cx1, cy1, x1, y1, i] of segments(sp)) {
      for (let s = 0; s <= 40; s++) {
        const t = s / 40, px = bez(x0, cx0, cx1, x1, t), py = bez(y0, cy0, cy1, y1, t);
        const d = (px - x) ** 2 + (py - y) ** 2;
        if (d < bd) { bd = d; best = { si, seg: i, t }; }
      }
    }
  });
  return best;
}

// Split segment `seg` of subpath si at t, inserting a smooth anchor (de Casteljau).
export function insertAnchor(path, si, seg, t) {
  const p = clonePath(path), sp = p.subpaths[si], n = sp.pts.length;
  const a = sp.pts[seg], b = sp.pts[(seg + 1) % n];
  const lerp = (u, v) => u + (v - u) * t;
  const q0x = lerp(a.x, a.ox), q0y = lerp(a.y, a.oy), q1x = lerp(a.ox, b.ix), q1y = lerp(a.oy, b.iy), q2x = lerp(b.ix, b.x), q2y = lerp(b.iy, b.y);
  const r0x = lerp(q0x, q1x), r0y = lerp(q0y, q1y), r1x = lerp(q1x, q2x), r1y = lerp(q1y, q2y);
  const mx = lerp(r0x, r1x), my = lerp(r0y, r1y);
  const curved = hasHandles(a) || hasHandles(b);
  a.ox = curved ? q0x : a.x; a.oy = curved ? q0y : a.y;
  b.ix = curved ? q2x : b.x; b.iy = curved ? q2y : b.y;
  const m = curved ? { x: mx, y: my, ix: r0x, iy: r0y, ox: r1x, oy: r1y, smooth: true } : anchor(mx, my);
  sp.pts.splice(seg + 1, 0, m);
  return p;
}

/* ---- selection outline -> path ---- */

// Chain pixel-edge segments (x0,y0,x1,y1 …) into closed polygons, then simplify.
export function pathFromOutline(segs, tolerance = 1.5) {
  const n = segs.length / 4;
  const key = (x, y) => x * 65536 + y;
  const at = new Map();
  const add = (k, i) => { const l = at.get(k); if (l) l.push(i); else at.set(k, [i]); };
  for (let i = 0; i < n; i++) { add(key(segs[i * 4], segs[i * 4 + 1]), i); add(key(segs[i * 4 + 2], segs[i * 4 + 3]), i); }
  const used = new Uint8Array(n);
  const subpaths = [];
  for (let s = 0; s < n; s++) {
    if (used[s]) continue;
    used[s] = 1;
    const loop = [segs[s * 4], segs[s * 4 + 1]];
    let cx = segs[s * 4 + 2], cy = segs[s * 4 + 3];
    for (;;) {
      loop.push(cx, cy);
      const next = at.get(key(cx, cy))?.find((i) => !used[i]);
      if (next === undefined) break;
      used[next] = 1;
      const o = next * 4;
      if (segs[o] === cx && segs[o + 1] === cy) { cx = segs[o + 2]; cy = segs[o + 3]; } else { cx = segs[o]; cy = segs[o + 1]; }
    }
    if (loop.length < 8) continue;
    const simple = simplifyClosed(loop, tolerance);
    if (simple.length >= 6) {
      const pts = [];
      for (let i = 0; i < simple.length; i += 2) pts.push(anchor(simple[i], simple[i + 1]));
      subpaths.push({ closed: true, pts });
    }
  }
  return { subpaths };
}

// Douglas–Peucker on a closed polyline (flat x,y array; may repeat the first point at the end).
function simplifyClosed(pts, tol) {
  const n = pts.length / 2;
  if (pts[0] === pts[(n - 1) * 2] && pts[1] === pts[(n - 1) * 2 + 1]) pts = pts.slice(0, -2);
  const m = pts.length / 2;
  if (m < 4) return pts;
  // split at the point farthest from the first, simplify both halves
  let far = 0, fd = -1;
  for (let i = 1; i < m; i++) {
    const d = (pts[i * 2] - pts[0]) ** 2 + (pts[i * 2 + 1] - pts[1]) ** 2;
    if (d > fd) { fd = d; far = i; }
  }
  const keep = new Uint8Array(m + 1);
  keep[0] = keep[far] = keep[m] = 1;
  const P = (i) => [pts[(i % m) * 2], pts[(i % m) * 2 + 1]];
  const dp = (a, b) => {
    const stack = [[a, b]];
    while (stack.length) {
      const [i, j] = stack.pop();
      const [ax, ay] = P(i), [bx, by] = P(j);
      const L = Math.hypot(bx - ax, by - ay) || 1;
      let md = -1, mi = -1;
      for (let k = i + 1; k < j; k++) {
        const [px, py] = P(k);
        const d = Math.abs((bx - ax) * (ay - py) - (ax - px) * (by - ay)) / L;
        if (d > md) { md = d; mi = k; }
      }
      if (md > tol) { keep[mi] = 1; stack.push([i, mi], [mi, j]); }
    }
  };
  dp(0, far);
  dp(far, m);
  const out = [];
  for (let i = 0; i < m; i++) if (keep[i]) out.push(pts[i * 2], pts[i * 2 + 1]);
  return out;
}
