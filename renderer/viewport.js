// The canvas view: shows the composited document with zoom and pan,
// and only pushes the regions the engine reports as changed.

const ZOOM_STEPS = [
  0.01, 0.02, 0.03, 0.04, 0.05, 0.0625, 0.0833, 0.125, 0.1667, 0.25, 0.3333, 0.5, 0.6667,
  1, 2, 3, 4, 5, 6, 7, 8, 12, 16, 24, 32, 48, 64,
];
const MIN_ZOOM = 0.01;
const MAX_ZOOM = 64;

// Join edge segments that share endpoints into continuous polylines, so the
// dash pattern flows smoothly along curves instead of restarting every pixel.
function chainSegments(segs) {
  const n = segs.length / 4;
  const key = (x, y) => x * 65536 + y;
  const at = new Map(); // endpoint -> segment indices
  const add = (k, i) => { const l = at.get(k); if (l) l.push(i); else at.set(k, [i]); };
  for (let i = 0; i < n; i++) {
    add(key(segs[i * 4], segs[i * 4 + 1]), i);
    add(key(segs[i * 4 + 2], segs[i * 4 + 3]), i);
  }
  const used = new Uint8Array(n);
  const path = new Path2D();
  for (let s = 0; s < n; s++) {
    if (used[s]) continue;
    used[s] = 1;
    path.moveTo(segs[s * 4], segs[s * 4 + 1]);
    let cx = segs[s * 4 + 2], cy = segs[s * 4 + 3];
    path.lineTo(cx, cy);
    for (;;) {
      const list = at.get(key(cx, cy));
      const next = list?.find((i) => !used[i]);
      if (next === undefined) break;
      used[next] = 1;
      const o = next * 4;
      if (segs[o] === cx && segs[o + 1] === cy) { cx = segs[o + 2]; cy = segs[o + 3]; }
      else { cx = segs[o]; cy = segs[o + 1]; }
      path.lineTo(cx, cy);
    }
  }
  return path;
}

export class Viewport {
  constructor(canvas, engine, onViewChange) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.engine = engine;
    this.onViewChange = onViewChange;
    this.zoom = 1;
    this.panX = 0;
    this.panY = 0;
    this.fitMode = null;           // 'fit' | 'fit-cap' while the view is "fit on screen": resizing refits
    this.cursor = null; // { x, y, r } in document pixels
    this.docCanvas = null;
    this.docCtx = null;
    this.needsDraw = true;
    this.cw = 0;
    this.ch = 0;
    this.ants = null;              // Path2D of the selection edge, in document pixels
    this.antsOffset = { x: 0, y: 0 };
    this.antsPhase = 0;
    this.antsTime = 0;
    this.overlay = null;           // (ctx) => void, draws tool previews in screen space
    this.onion = null;             // [{ canvas, alpha }] neighbouring animation frames (onion skin)
    this.onFrame = null;           // called at the start of every animation frame

    this.setChecker(8, false);

    new ResizeObserver(() => this.resize()).observe(canvas);
    this.resize();
    const loop = () => { this.frame(); requestAnimationFrame(loop); };
    requestAnimationFrame(loop);
  }

  resize() {
    const dpr = window.devicePixelRatio || 1;
    const r = this.canvas.getBoundingClientRect();
    const firstSize = this.cw === 0, oldW = this.cw, oldH = this.ch;
    this.cw = r.width;
    this.ch = r.height;
    this.canvas.width = Math.max(1, Math.round(r.width * dpr));
    this.canvas.height = Math.max(1, Math.round(r.height * dpr));
    if (this.docCanvas && r.width > 0 && r.height > 0) {
      if (firstSize || this.fitMode) this.fit(firstSize || this.fitMode === 'fit-cap');
      else if (oldW > 0 && oldH > 0) {
        // keep whatever was in the middle of the window in the middle (maximize, snap, resize)
        this.panX += Math.round((r.width - oldW) / 2);
        this.panY += Math.round((r.height - oldH) / 2);
        this.changed();
      }
    }
    this.needsDraw = true;
  }

  // view = { zoom, panX, panY, fitMode } to restore (switching tabs), otherwise fit on screen.
  attachDocument(view = null) {
    const { width, height } = this.engine;
    this.docCanvas = document.createElement('canvas');
    this.docCanvas.width = width;
    this.docCanvas.height = height;
    this.docCtx = this.docCanvas.getContext('2d', { willReadFrequently: false });
    this.ants = null;
    this.antsOffset = { x: 0, y: 0 };
    this.engine.compositeAll();
    this.upload({ x: 0, y: 0, w: width, h: height });
    if (view) this.setView(view);
    else this.fit(true);
  }

  getView() { return { zoom: this.zoom, panX: this.panX, panY: this.panY, fitMode: this.fitMode, cw: this.cw, ch: this.ch }; }

  setView(v) {
    if (v.fitMode) return this.fit(v.fitMode === 'fit-cap');
    this.zoom = v.zoom;
    this.panX = v.panX + Math.round(((this.cw - (v.cw ?? this.cw)) / 2));
    this.panY = v.panY + Math.round(((this.ch - (v.ch ?? this.ch)) / 2));
    this.fitMode = null;
    this.changed();
  }

  // Transparency checkerboard: square size in screen px, light or dark.
  setChecker(size = 8, dark = false) {
    const tile = document.createElement('canvas');
    tile.width = tile.height = size * 2;
    const t = tile.getContext('2d');
    t.fillStyle = dark ? '#3a3a3e' : '#ffffff'; t.fillRect(0, 0, size * 2, size * 2);
    t.fillStyle = dark ? '#2c2c30' : '#d6d6d6'; t.fillRect(0, 0, size, size); t.fillRect(size, size, size, size);
    this.checker = this.ctx.createPattern(tile, 'repeat');
    this.needsDraw = true;
  }

  upload(r) {
    if (!this.docCtx || r.w <= 0 || r.h <= 0) return;
    if (this.displayFilter) {
      // what's on screen is filtered (one channel, CMYK proof); the document itself isn't touched
      const x = Math.max(0, r.x), y = Math.max(0, r.y);
      const w = Math.min(this.engine.width, r.x + r.w) - x, h = Math.min(this.engine.height, r.y + r.h) - y;
      if (w <= 0 || h <= 0) return;
      const img = new ImageData(w, h), src = this.engine.outputPixels(), W = this.engine.width;
      for (let row = 0; row < h; row++) { const o = ((y + row) * W + x) * 4; img.data.set(src.subarray(o, o + w * 4), row * w * 4); }
      this.displayFilter(img.data);
      this.docCtx.putImageData(img, x, y);
    } else this.engine.putOutput(this.docCtx, r);
    this.needsDraw = true;
  }

  // Redraw the whole document through the display filter (after turning one on or off).
  refreshDisplay() {
    if (this.engine?.width) this.upload({ x: 0, y: 0, w: this.engine.width, h: this.engine.height });
  }

  // Called every animation frame: composite whatever changed, then redraw if needed.
  frame() {
    if (!this.docCanvas) return;
    this.onFrame?.();
    this.flushParallel();
    const now = performance.now();
    if (this.ants && !this.antsHidden && now - this.antsTime > 140) {
      this.antsTime = now;
      this.antsPhase = (this.antsPhase + 1) % 8;
      this.needsDraw = true;
    }
    if (this.needsDraw) this.draw();
  }

  // Composite whatever changed and push it to the screen buffer now.
  flush() {
    const r = this.engine.compositeDirty();
    if (r) this.upload(r);
  }

  // Per-frame version: big recomposites are spread over the engine threads and land
  // a moment later; small ones (painting) are done straight away.
  flushParallel() {
    if (this.compositing) return;
    const r = this.engine.compositeDirtyParallel();
    if (!r) return;
    if (!r.then) { this.upload(r); return; }
    this.compositing = true;
    r.then((rect) => { this.compositing = false; if (this.docCtx) this.upload(rect); if (this.needsDraw) this.draw(); },
      (err) => { this.compositing = false; console.error(err); });
  }

  // segs: Int32Array of x0,y0,x1,y1 pixel-edge segments (or empty for none).
  setSelectionOutline(segs) {
    if (!segs.length) {
      this.ants = null;
    } else {
      this.ants = chainSegments(segs);
    }
    this.needsDraw = true;
  }

  drawAnts() {
    const { ctx, zoom } = this;
    const dpr = window.devicePixelRatio || 1;
    const ox = this.panX + this.antsOffset.x * zoom, oy = this.panY + this.antsOffset.y * zoom;
    ctx.save();
    ctx.setTransform(dpr * zoom, 0, 0, dpr * zoom, dpr * ox, dpr * oy);
    const unit = 1 / zoom;
    ctx.lineWidth = unit;
    ctx.setLineDash([4 * unit, 4 * unit]);
    ctx.lineDashOffset = -this.antsPhase * unit;
    ctx.strokeStyle = '#000';
    ctx.stroke(this.ants);
    ctx.lineDashOffset = -(this.antsPhase + 4) * unit;
    ctx.strokeStyle = '#fff';
    ctx.stroke(this.ants);
    ctx.restore();
  }

  // Document point at the middle of the visible area.
  centerDoc() {
    return { x: (this.cw / 2 - this.panX) / this.zoom, y: (this.ch / 2 - this.panY) / this.zoom };
  }

  // Screen-space position of a document point.
  toScreen(x, y) {
    return { x: this.panX + x * this.zoom, y: this.panY + y * this.zoom };
  }

  requestDraw() { this.needsDraw = true; }

  draw() {
    this.needsDraw = false;
    const { ctx, cw, ch, zoom } = this;
    const dpr = window.devicePixelRatio || 1;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#232326';
    ctx.fillRect(0, 0, cw, ch);
    if (!this.docCanvas) return;

    const w = this.engine.width * zoom;
    const h = this.engine.height * zoom;
    const x = this.panX, y = this.panY;

    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.55)';
    ctx.shadowBlur = 18;
    ctx.fillStyle = '#000';
    ctx.fillRect(x, y, w, h);
    ctx.restore();

    ctx.fillStyle = this.checker;
    ctx.fillRect(x, y, w, h);

    ctx.imageSmoothingEnabled = zoom < 1;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(this.docCanvas, x, y, w, h);
    if (this.onion) { // onion skin: the neighbouring animation frames, faint
      ctx.save();
      for (const o of this.onion) {
        ctx.globalAlpha = o.alpha;
        ctx.drawImage(o.canvas, x, y, w, h);
      }
      ctx.restore();
    }

    if (zoom >= 12) this.drawPixelGrid(x, y, w, h);
    if (this.ants && !this.antsHidden) this.drawAnts();
    if (this.overlay) {
      ctx.save();
      this.overlay(ctx);
      ctx.restore();
    }
    if (this.cursor) this.drawBrushCursor();
  }

  drawPixelGrid(x, y, w, h) {
    const { ctx, zoom, cw, ch } = this;
    const x0 = Math.max(0, Math.floor(-x / zoom)), x1 = Math.min(this.engine.width, Math.ceil((cw - x) / zoom));
    const y0 = Math.max(0, Math.floor(-y / zoom)), y1 = Math.min(this.engine.height, Math.ceil((ch - y) / zoom));
    ctx.beginPath();
    for (let i = x0; i <= x1; i++) { const sx = Math.round(x + i * zoom) + 0.5; ctx.moveTo(sx, Math.max(y, 0)); ctx.lineTo(sx, Math.min(y + h, ch)); }
    for (let j = y0; j <= y1; j++) { const sy = Math.round(y + j * zoom) + 0.5; ctx.moveTo(Math.max(x, 0), sy); ctx.lineTo(Math.min(x + w, cw), sy); }
    ctx.strokeStyle = 'rgba(128,128,128,0.35)';
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  drawBrushCursor() {
    const { ctx, zoom } = this;
    const sx = this.panX + this.cursor.x * zoom;
    const sy = this.panY + this.cursor.y * zoom;
    const r = Math.max(1, this.cursor.r * zoom);
    ctx.beginPath();
    ctx.arc(sx, sy, r, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(0,0,0,0.75)';
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.strokeStyle = 'rgba(255,255,255,0.95)';
    ctx.lineWidth = 1;
    ctx.stroke();
    if (r < 6) {
      ctx.beginPath();
      ctx.moveTo(sx - 8, sy); ctx.lineTo(sx - 3, sy);
      ctx.moveTo(sx + 3, sy); ctx.lineTo(sx + 8, sy);
      ctx.moveTo(sx, sy - 8); ctx.lineTo(sx, sy - 3);
      ctx.moveTo(sx, sy + 3); ctx.lineTo(sx, sy + 8);
      ctx.stroke();
    }
  }

  setCursor(c) {
    this.cursor = c;
    this.needsDraw = true;
  }

  // Screen (client) coordinates -> document pixel coordinates.
  toDoc(clientX, clientY) {
    const r = this.canvas.getBoundingClientRect();
    return { x: (clientX - r.left - this.panX) / this.zoom, y: (clientY - r.top - this.panY) / this.zoom };
  }

  toLocal(clientX, clientY) {
    const r = this.canvas.getBoundingClientRect();
    return { x: clientX - r.left, y: clientY - r.top };
  }

  setZoom(z, sx = this.cw / 2, sy = this.ch / 2) {
    z = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));
    const dx = (sx - this.panX) / this.zoom, dy = (sy - this.panY) / this.zoom;
    this.zoom = z;
    this.panX = Math.round(sx - dx * z);
    this.panY = Math.round(sy - dy * z);
    this.fitMode = null;
    this.changed();
  }

  zoomStep(dir, sx, sy) {
    const z = this.zoom;
    const next = dir > 0
      ? ZOOM_STEPS.find((s) => s > z * 1.001) ?? MAX_ZOOM
      : [...ZOOM_STEPS].reverse().find((s) => s < z / 1.001) ?? MIN_ZOOM;
    this.setZoom(next, sx, sy);
  }

  panBy(dx, dy) {
    this.panX += dx;
    this.panY += dy;
    this.fitMode = null;
    this.changed();
  }

  fit(capAtActual = false) {
    if (!this.docCanvas || !this.cw) return;
    const pad = 40;
    let z = Math.min((this.cw - pad) / this.engine.width, (this.ch - pad) / this.engine.height);
    if (capAtActual) z = Math.min(z, 1);
    this.zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));
    this.center();
    this.fitMode = capAtActual ? 'fit-cap' : 'fit';
  }

  actualSize() {
    this.zoom = 1;
    this.center();
    this.fitMode = null;
  }

  center() {
    this.panX = Math.round((this.cw - this.engine.width * this.zoom) / 2);
    this.panY = Math.round((this.ch - this.engine.height * this.zoom) / 2);
    this.changed();
  }

  changed() {
    this.needsDraw = true;
    this.onViewChange?.(this);
  }
}
