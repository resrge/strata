// Smart Objects: the bookkeeping that doesn't need the engine.
//
// A smart layer is a normal pixel layer whose pixels are rebuilt from stored contents:
//   node.smart = { cid, box: { x, y, w, h }, xf, filters: [{ kind, quick?, values, on, name }] }
// `cid` points into the document's contents store: { w, h, data (RGBA), doc (.strata bytes or null),
// docCrop (box to crop the embedded document to when it's opened, or null), name }.
// `box` is where the untransformed contents sit in the document; `xf` is the saved Free
// Transform state (see transform.js), so scaling, rotating and warping never lose quality.

export const XF_KEYS = ['mode', 'sub', 'sx', 'sy', 'angle', 'cx', 'cy', 'q', 'wp', 'base', 'warpStyle', 'bend'];

export function captureXf(ft) {
  const xf = {};
  for (const k of XF_KEYS) if (ft[k] !== undefined && ft[k] !== null) xf[k] = structuredClone(ft[k]);
  return xf;
}

export const identityXf = (box) => ({ mode: 'free', sub: 'free', sx: 1, sy: 1, angle: 0, cx: box.x + box.w / 2, cy: box.y + box.h / 2 });

// Canvas-style forward matrix [a, b, c, d, e, f] of a free-mode transform.
export function freeMatrix(xf, box) {
  const bcx = box.x + box.w / 2, bcy = box.y + box.h / 2;
  const c = Math.cos(xf.angle ?? 0), s = Math.sin(xf.angle ?? 0), sx = xf.sx ?? 1, sy = xf.sy ?? 1;
  const a = c * sx, b = s * sx, cc = -s * sy, d = c * sy;
  const cx = xf.cx ?? bcx, cy = xf.cy ?? bcy;
  return [a, b, cc, d, cx - (a * bcx + cc * bcy), cy - (b * bcx + d * bcy)];
}

const apply = (m, p) => ({ x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5] });

// Corners (TL TR BR BL) of the transformed contents, for free and quad modes.
export function xfCorners(xf, box) {
  if (xf.mode === 'quad') return xf.q.map((p) => ({ ...p }));
  if (xf.mode === 'warp') return [xf.wp[0], xf.wp[3], xf.wp[15], xf.wp[12]].map((p) => ({ ...p }));
  const m = freeMatrix(xf, box), { x, y, w, h } = box;
  return [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }].map((p) => apply(m, p));
}

// The engine's inverse-map layout (srcX = m0·x + m1·y + m2, srcY = m3·x + m4·y + m5) inverted
// into a canvas-style forward matrix [a, b, c, d, e, f].
export function forwardOf(inv) {
  const [m0, m1, m2, m3, m4, m5] = inv;
  const det = m0 * m4 - m1 * m3;
  if (!det) return null;
  const a = m4 / det, c = -m1 / det, b = -m3 / det, d = m0 / det;
  return [a, b, c, d, -(a * m2 + c * m5), -(b * m2 + d * m5)];
}

// A whole-document change (crop, canvas size, image size, rotate, flip) applied to a smart
// layer's placement. F is the forward map old document -> new document.
export function xfThrough(xf, box, F) {
  const out = structuredClone(xf);
  const map = (p) => apply(F, p);
  if (xf.mode === 'quad') { out.q = xf.q.map(map); return out; }
  if (xf.mode === 'warp') { out.wp = xf.wp.map(map); if (xf.base) out.base = xf.base.map(map); return out; }
  const c0 = map({ x: xf.cx ?? box.x + box.w / 2, y: xf.cy ?? box.y + box.h / 2 });
  // linear part L = [[F0 F2] [F1 F3]]: a turn, a uniform scale and maybe a mirror stay a free transform
  const [p, q, r, s] = [F[0], F[2], F[1], F[3]]; // L = [[p q] [r s]]
  const det = p * s - q * r;
  const k = Math.sqrt(Math.abs(det));
  const mirrored = det < 0;
  const conformal = mirrored ? Math.abs(p + s) < 1e-6 * k && Math.abs(q - r) < 1e-6 * k : Math.abs(p - s) < 1e-6 * k && Math.abs(q + r) < 1e-6 * k;
  if (conformal && k > 0) {
    let angle = xf.angle ?? 0, sx = xf.sx ?? 1;
    if (mirrored) { angle = -angle; sx = -sx; }       // a mirror in x first: diag(-1, 1)
    const phi = mirrored ? Math.atan2(-r, -p) : Math.atan2(r, p);
    Object.assign(out, { angle: angle + phi, sx: sx * k, sy: (xf.sy ?? 1) * k, cx: c0.x, cy: c0.y });
    return out;
  }
  if (Math.abs(q) < 1e-9 && Math.abs(r) < 1e-9 && Math.abs(Math.sin(xf.angle ?? 0)) < 1e-9) { // stretch, no turn
    Object.assign(out, { sx: (xf.sx ?? 1) * p, sy: (xf.sy ?? 1) * s, cx: c0.x, cy: c0.y });
    return out;
  }
  out.mode = 'quad';
  out.sub = 'distort';
  out.q = xfCorners(xf, box).map(map);
  return out;
}

// Moved by (dx, dy) with the Move tool.
export function xfShift(xf, box, dx, dy) {
  return xfThrough(xf, box, [1, 0, 0, 1, dx, dy]);
}

// Where new contents go so they fill (cover) or fit inside the old frame, centred, keeping
// the old frame's turn: returns { box, xf }.
export function fitContents(w, h, oldBox, oldXf, how = 'fill') {
  const corners = xfCorners(oldXf, oldBox);
  const fw = Math.hypot(corners[1].x - corners[0].x, corners[1].y - corners[0].y);
  const fh = Math.hypot(corners[3].x - corners[0].x, corners[3].y - corners[0].y);
  const cx = (corners[0].x + corners[2].x) / 2, cy = (corners[0].y + corners[2].y) / 2;
  const k = how === 'fit' ? Math.min(fw / w, fh / h) : Math.max(fw / w, fh / h);
  const angle = Math.atan2(corners[1].y - corners[0].y, corners[1].x - corners[0].x);
  const box = { x: Math.round(cx - w / 2), y: Math.round(cy - h / 2), w, h };
  return { box, xf: { mode: 'free', sub: 'free', sx: k, sy: k, angle, cx, cy } };
}

// The contents' size changed (edited in their own tab): keep the same centre and scale.
export function resizeContents(box, xf, w, h) {
  const cx = box.x + box.w / 2, cy = box.y + box.h / 2;
  const nb = { x: Math.round(cx - w / 2), y: Math.round(cy - h / 2), w, h };
  if (xf.mode !== 'free') return { box: nb, xf }; // the quad / warp keeps its corners
  const dx = nb.x + w / 2 - cx, dy = nb.y + h / 2 - cy; // rounding: keep the centre exact
  return { box: nb, xf: { ...xf, cx: (xf.cx ?? cx) + dx, cy: (xf.cy ?? cy) + dy } };
}

export const smartLabel = (s) => (s.filters?.length ? `Smart Object · ${s.filters.length} filter${s.filters.length === 1 ? '' : 's'}` : 'Smart Object');
