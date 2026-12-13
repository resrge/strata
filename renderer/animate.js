// Layer › Animate: one-click emote motions (Bounce, Shake, Spin, Pulse, Wiggle, Jelly, Float, Pop-in)
// and custom motion between a start and an end state.
//
// A motion is a list of per-frame parameters { dx, dy (px), sx, sy (scale), rot (degrees), op (0..1),
// delay (ms) }. Each frame's picture is the source layer moved by the affine map
//   doc = T(pivot + d) · R(rot) · S(sx, sy) · T(-pivot)
// so it scales and turns around the pivot (the middle, or the bottom middle so things squash on
// the "floor"). "Keep inside the canvas" shrinks and centers the whole motion when any frame would
// leave the canvas. Everything here is plain math; the app renders the frames with the engine.

const TAU = Math.PI * 2;
const easeOutBack = (t, k = 1.70158) => 1 + (k + 1) * (t - 1) ** 3 + k * (t - 1) ** 2;
export const EASINGS = {
  linear: (t) => t,
  inout: (t) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2),
  out: (t) => 1 - (1 - t) ** 3,
  in: (t) => t * t * t,
  back: (t) => easeOutBack(t),
  bounce: (t) => {
    const n = 7.5625, d = 2.75;
    if (t < 1 / d) return n * t * t;
    if (t < 2 / d) return n * (t -= 1.5 / d) * t + 0.75;
    if (t < 2.5 / d) return n * (t -= 2.25 / d) * t + 0.9375;
    return n * (t -= 2.625 / d) * t + 0.984375;
  },
};

// f(t, s, box): t in 0..1 (looping presets never reach 1), s = strength (1 = normal).
export const PRESETS = {
  bounce: {
    name: 'Bounce', frames: 14, delay: 40, pivot: 'bottom', loop: true,
    f: (t, s, b) => {
      const h = Math.abs(Math.sin(Math.PI * t));
      const g = Math.max(0, 1 - h / 0.25); // squash when it lands
      return { dy: -0.22 * s * h * b.h, sx: 1 + 0.1 * s * g, sy: 1 - 0.12 * s * g };
    },
  },
  shake: {
    name: 'Shake', frames: 12, delay: 30, pivot: 'center', loop: true,
    f: (t, s, b) => ({ dx: 0.05 * s * b.w * Math.sin(TAU * 3 * t), rot: 3 * s * Math.sin(TAU * 3 * t + Math.PI / 2) }),
  },
  spin: {
    name: 'Spin', frames: 16, delay: 40, pivot: 'center', loop: true,
    f: (t, s) => ({ rot: 360 * t * (s < 0 ? -1 : 1) }),
  },
  pulse: {
    name: 'Pulse', frames: 12, delay: 50, pivot: 'center', loop: true,
    f: (t, s) => { const k = 1 + 0.15 * s * Math.sin(Math.PI * t) ** 2; return { sx: k, sy: k }; },
  },
  wiggle: {
    name: 'Wiggle', frames: 12, delay: 50, pivot: 'bottom', loop: true,
    f: (t, s) => ({ rot: 12 * s * Math.sin(TAU * t) }),
  },
  jelly: {
    name: 'Jelly', frames: 12, delay: 40, pivot: 'bottom', loop: true,
    f: (t, s) => { const a = Math.sin(TAU * t); return { sx: 1 + 0.12 * s * a, sy: 1 - 0.12 * s * a }; },
  },
  float: {
    name: 'Float', frames: 16, delay: 60, pivot: 'center', loop: true,
    f: (t, s, b) => ({ dy: -0.08 * s * b.h * Math.sin(TAU * t), rot: 2 * s * Math.sin(TAU * t + Math.PI / 2) }),
  },
  pop: {
    name: 'Pop in', frames: 10, delay: 40, pivot: 'center', loop: false, hold: 1500,
    f: (t, s) => {
      const k = Math.max(0.01, t === 0 ? 0.01 : 1 + (easeOutBack(t, 1.70158 * s) - 1));
      return { sx: k, sy: k, op: Math.min(1, t * 3) };
    },
  },
};

const DEFAULT = { dx: 0, dy: 0, sx: 1, sy: 1, rot: 0, op: 1 };

// The frames of a preset (or a custom motion) for a content box b = { x, y, w, h }.
// custom: { from: { dx, dy, scale, rot, op }, to: {...}, easing, pingpong } (scale/op in %)
export function motionFrames(id, { frames, delay, strength = 1, custom = null } = {}, b) {
  if (id === 'custom') {
    const n = Math.max(2, Math.round(frames ?? 12));
    const ease = EASINGS[custom?.easing ?? 'inout'] ?? EASINGS.linear;
    const A = { dx: 0, dy: 0, scale: 100, rot: 0, op: 100, ...custom?.from }, B = { dx: 0, dy: 0, scale: 100, rot: 0, op: 100, ...custom?.to };
    const at = (t) => {
      const e = ease(t), mix = (k) => A[k] + (B[k] - A[k]) * e;
      const sc = mix('scale') / 100;
      return { dx: mix('dx'), dy: mix('dy'), sx: sc, sy: sc, rot: mix('rot'), op: Math.max(0, Math.min(1, mix('op') / 100)) };
    };
    const out = [];
    for (let i = 0; i < n; i++) out.push({ ...DEFAULT, ...at(i / (n - 1)), delay: delay ?? 50 });
    if (custom?.pingpong) for (let i = n - 2; i > 0; i--) out.push({ ...out[i] });
    return out;
  }
  const p = PRESETS[id];
  if (!p) throw new Error(`Unknown motion ${id}`);
  const n = Math.max(2, Math.round(frames ?? p.frames));
  const out = [];
  for (let i = 0; i < n; i++) {
    const t = p.loop ? i / n : i / (n - 1);
    out.push({ ...DEFAULT, ...p.f(t, strength, b), delay: delay ?? p.delay });
  }
  if (p.hold) out[out.length - 1].delay = p.hold;
  return out;
}

export const pivotOf = (id, b) => {
  const where = id === 'custom' ? 'center' : PRESETS[id]?.pivot ?? 'center';
  return where === 'bottom' ? [b.x + b.w / 2, b.y + b.h] : [b.x + b.w / 2, b.y + b.h / 2];
};

// Affine maps are [a, b, c, d, e, f]: x' = a·x + b·y + c, y' = d·x + e·y + f.
export function affineFor(p, [px, py]) {
  const r = (p.rot * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
  const a = c * p.sx, b = -s * p.sy, d = s * p.sx, e = c * p.sy;
  return [a, b, px + p.dx - (a * px + b * py), d, e, py + p.dy - (d * px + e * py)];
}

export function compose(m, n) { // m · n (apply n first)
  return [
    m[0] * n[0] + m[1] * n[3], m[0] * n[1] + m[1] * n[4], m[0] * n[2] + m[1] * n[5] + m[2],
    m[3] * n[0] + m[4] * n[3], m[3] * n[1] + m[4] * n[4], m[3] * n[2] + m[4] * n[5] + m[5],
  ];
}

export function invert(m) {
  const [a, b, c, d, e, f] = m, det = a * e - b * d;
  if (Math.abs(det) < 1e-12) return null;
  return [e / det, -b / det, (b * f - c * e) / det, -d / det, a / det, (c * d - a * f) / det];
}

export const apply = (m, x, y) => [m[0] * x + m[1] * y + m[2], m[3] * x + m[4] * y + m[5]];

export function mappedBox(m, b) {
  const pts = [[b.x, b.y], [b.x + b.w, b.y], [b.x, b.y + b.h], [b.x + b.w, b.y + b.h]].map(([x, y]) => apply(m, x, y));
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}

// One extra map applied to every frame so the whole motion fits the canvas (identity if it already does).
export function fitInside(maps, b, W, H, margin = 2) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const m of maps) {
    const r = mappedBox(m, b);
    x0 = Math.min(x0, r.x0); y0 = Math.min(y0, r.y0); x1 = Math.max(x1, r.x1); y1 = Math.max(y1, r.y1);
  }
  if (x0 >= -0.5 && y0 >= -0.5 && x1 <= W + 0.5 && y1 <= H + 0.5) return [1, 0, 0, 0, 1, 0];
  const k = Math.min(1, (W - 2 * margin) / (x1 - x0), (H - 2 * margin) / (y1 - y0));
  // shrink about the motion's middle, then move that middle into the canvas (centered if it was too big)
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  const hw = ((x1 - x0) * k) / 2, hh = ((y1 - y0) * k) / 2;
  const tx = Math.min(Math.max(cx, hw + margin), W - hw - margin), ty = Math.min(Math.max(cy, hh + margin), H - hh - margin);
  return [k, 0, tx - k * cx, 0, k, ty - k * cy];
}

// Everything the app needs for each frame: the forward map, its inverse (what the engine wants),
// where it lands (clipped to the canvas) and the opacity.
export function planMotion(id, opts, b, W, H) {
  const frames = motionFrames(id, opts, b);
  const pivot = pivotOf(id, b);
  let maps = frames.map((p) => affineFor(p, pivot));
  if (opts.keepInside) {
    const g = fitInside(maps, b, W, H);
    maps = maps.map((m) => compose(g, m));
  }
  return frames.map((p, i) => {
    const r = mappedBox(maps[i], b);
    const box = { x0: Math.max(0, Math.floor(r.x0)), y0: Math.max(0, Math.floor(r.y0)), x1: Math.min(W, Math.ceil(r.x1)), y1: Math.min(H, Math.ceil(r.y1)) };
    return { map: maps[i], inverse: invert(maps[i]), box, op: p.op, delay: Math.max(10, Math.round(p.delay)) };
  });
}
