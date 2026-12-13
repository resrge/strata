// Rulers, guides, grid and snapping.
//
// Everything here works in document pixels. Units (px, in, cm, mm, pt, %) only matter for the
// numbers on the rulers and in dialogs; they're converted with the document's resolution.

export const UNITS = [
  ['px', 'Pixels'], ['in', 'Inches'], ['cm', 'Centimeters'], ['mm', 'Millimeters'], ['pt', 'Points'], ['pct', 'Percent'],
];

// Document pixels per unit. `size` is the document dimension along the axis (for percent).
export function pxPerUnit(unit, ppi, size) {
  switch (unit) {
    case 'in': return ppi;
    case 'cm': return ppi / 2.54;
    case 'mm': return ppi / 25.4;
    case 'pt': return ppi / 72;
    case 'pct': return size / 100;
    default: return 1;
  }
}
export const toUnit = (px, unit, ppi, size) => px / pxPerUnit(unit, ppi, size);
export const fromUnit = (v, unit, ppi, size) => v * pxPerUnit(unit, ppi, size);

export function formatUnit(v, unit) {
  const r = unit === 'px' ? Math.round(v * 10) / 10 : Math.round(v * 100) / 100;
  return `${r}${unit === 'pct' ? '%' : unit === 'px' ? ' px' : ` ${unit}`}`;
}

// A "nice" ruler step (1, 2, 5 × 10ⁿ) so labelled ticks are at least `minPx` screen pixels apart.
export function niceStep(unitsPerScreenPx, minPx = 60) {
  const raw = unitsPerScreenPx * minPx;
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  for (const m of [1, 2, 5, 10]) if (m * p >= raw) return m * p;
  return 10 * p;
}

/*
 * Rulers: two thin canvases along the top and left of the view. They show the document
 * position under each screen pixel and a marker for the pointer.
 */
export class Rulers {
  constructor({ top, left, viewport, getUnit, getPpi }) {
    this.top = top;
    this.left = left;
    this.vp = viewport;
    this.getUnit = getUnit;
    this.getPpi = getPpi;
    this.pointer = null; // document point under the pointer
  }

  draw() {
    if (this.top.offsetParent === null) return; // hidden
    for (const [cv, horizontal] of [[this.top, true], [this.left, false]]) this._draw(cv, horizontal);
  }

  _draw(cv, horizontal) {
    const dpr = window.devicePixelRatio || 1;
    const r = cv.getBoundingClientRect();
    const W = Math.max(1, Math.round(r.width * dpr)), H = Math.max(1, Math.round(r.height * dpr));
    if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
    const ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const len = horizontal ? r.width : r.height, thick = horizontal ? r.height : r.width;
    const css = getComputedStyle(cv);
    ctx.fillStyle = css.getPropertyValue('--ruler-bg') || '#2a2a2e';
    ctx.fillRect(0, 0, r.width, r.height);
    const vp = this.vp, e = vp.engine;
    if (!e || !vp.docCanvas) return;
    // The view canvas sits right next to the rulers, so screen offsets line up when we account for the gap.
    const view = vp.canvas.getBoundingClientRect();
    const off = horizontal ? view.left - r.left : view.top - r.top;
    const pan = (horizontal ? vp.panX : vp.panY) + off;
    const unit = this.getUnit(), ppi = this.getPpi();
    const size = horizontal ? e.width : e.height;
    const ppu = pxPerUnit(unit, ppi, size); // document px per unit
    const scale = vp.zoom * ppu;            // screen px per unit
    const step = niceStep(1 / scale);
    const lead = Math.round(step / Math.pow(10, Math.floor(Math.log10(step) + 1e-9)));
    let n = lead === 5 ? 5 : lead === 2 ? 4 : 10;
    while (n > 1 && (step / n) * scale < 4) n = n === 10 ? 5 : n === 4 ? 2 : 1;
    const minor = step / n;
    const startU = Math.floor(-pan / scale / step) * step, endU = (len - pan) / scale;
    ctx.strokeStyle = css.getPropertyValue('--ruler-tick') || '#77777d';
    ctx.fillStyle = css.getPropertyValue('--ruler-text') || '#b4b4bb';
    ctx.font = '10px system-ui, sans-serif';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let u = startU; u <= endU + step; u += step) {
      for (let k = 0; k < n; k++) {
        const v = u + k * minor, s = Math.round(pan + v * scale) + 0.5;
        if (s < 0 || s > len) continue;
        const tl = k === 0 ? thick : (n % 2 === 0 && k === n / 2 ? thick * 0.45 : thick * 0.25);
        if (horizontal) { ctx.moveTo(s, thick); ctx.lineTo(s, thick - tl); } else { ctx.moveTo(thick, s); ctx.lineTo(thick - tl, s); }
      }
      const s = Math.round(pan + u * scale);
      if (s < -40 || s > len) continue;
      const label = String(Math.round(u * 1000) / 1000);
      if (horizontal) ctx.fillText(label, s + 3, 10);
      else {
        ctx.save();
        ctx.translate(10, s + 3);
        ctx.rotate(-Math.PI / 2);
        ctx.textAlign = 'right';
        ctx.fillText(label, 0, 0);
        ctx.restore();
      }
    }
    ctx.stroke();
    // edge line towards the canvas
    ctx.beginPath();
    if (horizontal) { ctx.moveTo(0, thick - 0.5); ctx.lineTo(len, thick - 0.5); } else { ctx.moveTo(thick - 0.5, 0); ctx.lineTo(thick - 0.5, len); }
    ctx.strokeStyle = css.getPropertyValue('--ruler-edge') || '#3b3b40';
    ctx.stroke();
    if (this.pointer) {
      const s = Math.round(pan + (horizontal ? this.pointer.x : this.pointer.y) * vp.zoom) + 0.5;
      ctx.beginPath();
      if (horizontal) { ctx.moveTo(s, 0); ctx.lineTo(s, thick); } else { ctx.moveTo(0, s); ctx.lineTo(thick, s); }
      ctx.strokeStyle = '#4a8dff';
      ctx.stroke();
    }
  }
}

// Draw the grid over the document (screen space). spacing in document px, subdivisions ≥ 1.
export function drawGrid(ctx, vp, { spacing, subdivisions, color }) {
  const e = vp.engine, z = vp.zoom;
  if (!e || spacing <= 0) return;
  const sub = spacing / Math.max(1, subdivisions);
  const showSub = sub * z >= 5 && subdivisions > 1;
  const major = spacing * z >= 4;
  if (!major) return;
  const x0 = Math.max(0, -vp.panX / z), x1 = Math.min(e.width, (vp.cw - vp.panX) / z);
  const y0 = Math.max(0, -vp.panY / z), y1 = Math.min(e.height, (vp.ch - vp.panY) / z);
  const lines = (step, alpha) => {
    ctx.beginPath();
    const sy0 = vp.panY + y0 * z, sy1 = vp.panY + y1 * z, sx0 = vp.panX + x0 * z, sx1 = vp.panX + x1 * z;
    for (let x = Math.ceil(x0 / step) * step; x <= x1 + 1e-6; x += step) {
      const s = Math.round(vp.panX + x * z) + 0.5;
      ctx.moveTo(s, sy0); ctx.lineTo(s, sy1);
    }
    for (let y = Math.ceil(y0 / step) * step; y <= y1 + 1e-6; y += step) {
      const s = Math.round(vp.panY + y * z) + 0.5;
      ctx.moveTo(sx0, s); ctx.lineTo(sx1, s);
    }
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.globalAlpha = 1;
  };
  if (showSub) lines(sub, 0.25);
  lines(spacing, 0.6);
}

export function drawGuides(ctx, vp, guides, { color = '#00c8ff', active = null } = {}) {
  const z = vp.zoom;
  ctx.lineWidth = 1;
  for (const g of guides) {
    ctx.beginPath();
    if (g.o === 'v') {
      const s = Math.round(vp.panX + g.p * z) + 0.5;
      ctx.moveTo(s, 0); ctx.lineTo(s, vp.ch);
    } else {
      const s = Math.round(vp.panY + g.p * z) + 0.5;
      ctx.moveTo(0, s); ctx.lineTo(vp.cw, s);
    }
    ctx.strokeStyle = g === active ? '#ffffff' : color;
    ctx.stroke();
  }
}

/*
 * Snapping. Targets are lines: { o: 'v' | 'h', p, kind, from?, to? } (kind: guide, grid, doc,
 * layer, selection). snapMove() aligns any of a moving box's edges / centers to the nearest target;
 * snapPoint() snaps a single point. Both return what they snapped to, for smart-guide drawing.
 */
export class Snapper {
  constructor() {
    this.targets = { v: [], h: [] };
    this.grid = null; // { spacing, subdivisions } when snapping to the grid
  }

  setTargets(lines, grid = null) {
    this.targets = { v: lines.filter((l) => l.o === 'v'), h: lines.filter((l) => l.o === 'h') };
    this.grid = grid;
  }

  // Closest target to any of `values` along one axis, within `tol` document px.
  _axis(o, values, tol) {
    let best = null;
    for (const t of this.targets[o]) {
      for (let i = 0; i < values.length; i++) {
        const d = t.p - values[i];
        if (Math.abs(d) <= tol && (!best || Math.abs(d) < Math.abs(best.d) - 1e-9 || (Math.abs(Math.abs(d) - Math.abs(best.d)) < 1e-9 && rank(t) < rank(best.t)))) best = { d, t, i };
      }
    }
    if (this.grid) {
      const step = this.grid.spacing / Math.max(1, this.grid.subdivisions);
      for (let i = 0; i < values.length; i++) {
        const p = Math.round(values[i] / step) * step, d = p - values[i];
        if (Math.abs(d) <= tol && (!best || Math.abs(d) < Math.abs(best.d) - 1e-9)) best = { d, t: { o, p, kind: 'grid' }, i };
      }
    }
    return best;
  }

  // box: { x, y, w, h } at its current (unsnapped) position. Returns { dx, dy, lines } to add.
  snapMove(box, tol) {
    const xs = [box.x, box.x + box.w / 2, box.x + box.w], ys = [box.y, box.y + box.h / 2, box.y + box.h];
    const bx = this._axis('v', xs, tol), by = this._axis('h', ys, tol);
    const lines = [];
    if (bx) lines.push({ ...bx.t, at: xs[bx.i] + bx.d });
    if (by) lines.push({ ...by.t, at: ys[by.i] + by.d });
    return { dx: bx?.d ?? 0, dy: by?.d ?? 0, lines };
  }

  snapPoint(p, tol) {
    const bx = this._axis('v', [p.x], tol), by = this._axis('h', [p.y], tol);
    const lines = [];
    if (bx) lines.push(bx.t);
    if (by) lines.push(by.t);
    return { x: p.x + (bx?.d ?? 0), y: p.y + (by?.d ?? 0), lines };
  }
}
const RANK = { guide: 0, doc: 1, selection: 2, layer: 3, grid: 4 };
const rank = (t) => RANK[t.kind] ?? 5;

// Lines for a box: its edges and centers.
export function boxLines(b, kind) {
  return [
    { o: 'v', p: b.x, kind, from: b.y, to: b.y + b.h }, { o: 'v', p: b.x + b.w / 2, kind, from: b.y, to: b.y + b.h, center: true },
    { o: 'v', p: b.x + b.w, kind, from: b.y, to: b.y + b.h },
    { o: 'h', p: b.y, kind, from: b.x, to: b.x + b.w }, { o: 'h', p: b.y + b.h / 2, kind, from: b.x, to: b.x + b.w, center: true },
    { o: 'h', p: b.y + b.h, kind, from: b.x, to: b.x + b.w },
  ];
}

// Smart guides: the lines something snapped to, drawn in magenta across both boxes.
export function drawSmartGuides(ctx, vp, lines, moving = null) {
  ctx.save();
  ctx.strokeStyle = '#ff3dcf';
  ctx.lineWidth = 1;
  for (const l of lines) {
    if (l.kind === 'guide' || l.kind === 'grid') continue; // those are visible already
    let a = l.from ?? 0, b = l.to ?? (l.o === 'v' ? vp.engine.height : vp.engine.width);
    if (moving) {
      a = Math.min(a, l.o === 'v' ? moving.y : moving.x);
      b = Math.max(b, l.o === 'v' ? moving.y + moving.h : moving.x + moving.w);
    }
    ctx.beginPath();
    if (l.o === 'v') {
      const s = Math.round(vp.panX + l.p * vp.zoom) + 0.5;
      ctx.moveTo(s, vp.panY + a * vp.zoom); ctx.lineTo(s, vp.panY + b * vp.zoom);
    } else {
      const s = Math.round(vp.panY + l.p * vp.zoom) + 0.5;
      ctx.moveTo(vp.panX + a * vp.zoom, s); ctx.lineTo(vp.panX + b * vp.zoom, s);
    }
    ctx.stroke();
  }
  ctx.restore();
}
