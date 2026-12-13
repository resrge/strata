// Thin JavaScript wrapper around the Strata WebAssembly engine.
// Works both in the Electron renderer and in Node (for tests).

export const BLEND_MODES = [
  ['normal', 'Normal'],
  ['multiply', 'Multiply'],
  ['screen', 'Screen'],
  ['overlay', 'Overlay'],
  ['darken', 'Darken'],
  ['lighten', 'Lighten'],
  ['color-dodge', 'Color Dodge'],
  ['color-burn', 'Color Burn'],
  ['hard-light', 'Hard Light'],
  ['soft-light', 'Soft Light'],
  ['difference', 'Difference'],
  ['exclusion', 'Exclusion'],
  ['linear-dodge', 'Linear Dodge (Add)'],
  ['subtract', 'Subtract'],
  ['hue', 'Hue'],
  ['saturation', 'Saturation'],
  ['color', 'Color'],
  ['luminosity', 'Luminosity'],
  ['pass-through', 'Pass Through'], // groups only
];
export const PASS_THROUGH = 18;

// Filter types (engine/strata.c FT_*) and their parameter order.
export const FILTER = {
  motion: 1,    // angle°, distance px
  radial: 2,    // amount, mode (0 spin, 1 zoom), center x 0..1, center y 0..1
  surface: 3,   // radius, threshold
  noise: 4,     // amount %, gaussian, monochromatic, seed
  median: 5,    // radius
  dust: 6,      // radius, threshold
  maximum: 7,   // radius
  minimum: 8,   // radius
  sharpen: 9,   // strength
  emboss: 10,   // angle°, height, amount %
  edges: 11,
  mosaic: 12,   // cell size
  crystal: 13,  // cell size, seed
  halftone: 14, // max radius, angle 1..3
  twirl: 15,    // angle°
  pinch: 16,    // amount -100..100
  spherize: 17, // amount -100..100, mode (0 normal, 1 horizontal, 2 vertical)
  wave: 18,     // amplitude px, wavelength px
  polar: 19,    // 0 rectangular to polar, 1 polar to rectangular
  offset: 20,   // dx, dy, undefined areas (0 transparent, 1 repeat edge, 2 wrap)
  clouds: 21,   // seed, difference, fg r g b, bg r g b
  vignette: 22, // amount -100..100 (+ darkens), midpoint 0..100, feather 0..100
  oil: 23,      // radius (brush size)
  rgbsplit: 24, // dx, dy, glitch 0..100, seed
};
const FILTER_PARAMS = 12;

// Layer kinds and the order codes that bracket a group's contents.
export const KIND = { pixels: 0, group: 1, adjust: 2 };
export const groupBegin = (id) => 0x10000 | id;
export const groupEnd = (id) => 0x20000 | id;

// Below this many dirty tiles a composite isn't worth waking the workers for.
const PARALLEL_TILES = 6;
const WORKER_STACK = 256 * 1024;

// A fixed set of engine threads sharing the main instance's memory.
class Pool {
  constructor(workers) {
    this.workers = workers;
    this.seq = 0;
    this.pending = new Map();
    for (const w of workers) {
      w.listen((m) => {
        const p = this.pending.get(m.seq);
        if (!p) return;
        this.pending.delete(m.seq);
        m.error ? p.reject(new Error(m.error)) : p.resolve();
      });
    }
  }
  send(w, msg) {
    const seq = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(seq, { resolve, reject });
      w.post({ ...msg, seq });
    });
  }
  all(msg) { return Promise.all(this.workers.map((w) => this.send(w, msg))); }
  get size() { return this.workers.length; }
  terminate() { for (const w of this.workers) w.terminate(); }
}

// Default worker factory: a browser module worker, or a Node worker_thread.
async function defaultSpawn() {
  const url = new URL('./engine-worker.js', import.meta.url);
  if (typeof Worker !== 'undefined' && typeof window !== 'undefined') {
    const w = new Worker(url, { type: 'module' });
    return { post: (m) => w.postMessage(m), listen: (fn) => { w.onmessage = (e) => fn(e.data); }, terminate: () => w.terminate() };
  }
  const { Worker: NodeWorker } = await import('node:worker_threads');
  const w = new NodeWorker(url);
  w.unref();
  return { post: (m) => w.postMessage(m), listen: (fn) => w.on('message', fn), terminate: () => w.terminate() };
}

function unionRect(a, b) {
  if (!a) return b;
  if (!b) return a;
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y, tiles: a.tiles + b.tiles };
}

export class Engine {
  static async load(bytes) {
    const { instance } = await WebAssembly.instantiate(bytes, {});
    return new Engine(instance.exports);
  }

  // The shared-memory build plus `threads` worker threads (the main thread works too).
  // Needs SharedArrayBuffer, i.e. a cross-origin isolated page in browsers.
  static async loadThreaded(bytes, { threads, spawn = defaultSpawn } = {}) {
    const module = await WebAssembly.compile(bytes);
    const memory = new WebAssembly.Memory({ initial: 256, maximum: 65535, shared: true });
    const instance = await WebAssembly.instantiate(module, { env: { memory } });
    const e = new Engine(instance.exports, memory);
    const workers = await Promise.all(Array.from({ length: Math.max(1, threads) }, () => spawn()));
    e.pool = new Pool(workers);
    await e.pool.all({ op: 'init', module, memory });
    return e;
  }

  get threads() { return this.pool ? this.pool.size + 1 : 1; }

  // Let go of the worker threads (closing a tab). The heap is freed with the object.
  dispose() {
    try { this.finishComposite?.(); } catch { /* ignore */ }
    this.pool?.terminate();
    this.pool = null;
  }

  constructor(exports, memory = exports.memory) {
    this.x = exports;
    this.memory = memory;
    this.pool = null;
    this._threadDoc = -1; // which document generation the workers' scratch belongs to
    this._docGen = 0;
    this.width = 0;
    this.height = 0;
    this._inflight = null; // a threaded composite that hasn't been awaited yet
    this._buf = null;
    this._imageData = null;
  }

  // Views onto wasm memory go stale whenever memory grows, so fetch them fresh.
  get u8() {
    if (this._buf !== this.memory.buffer) {
      this._buf = this.memory.buffer;
      this._imageData = null;
    }
    return new Uint8Array(this._buf);
  }

  newDocument(w, h) {
    this.finishComposite();
    if (!this.x.doc_create(w, h)) throw new Error(`Not enough memory for a ${w}×${h} document`);
    this.width = w;
    this.height = h;
    this._imageData = null;
    this._docGen++; // the heap was reset: worker scratch must be set up again
  }

  // ---- Threads ----
  // Per-worker stack + compositor context live on the engine heap, which a new document resets.
  _threadSetup() {
    const tileTotal = this.x.tile_total();
    if (this._threadDoc === this._docGen && this._listTiles >= tileTotal) return;
    if (this._threadDoc !== this._docGen) {
      this._ctxs = [];
      this.pool.workers.forEach((w) => {
        const stack = this.x.alloc(WORKER_STACK);
        const ctx = this.x.ctx_create();
        if (!stack || !ctx) throw new Error('Out of memory starting engine threads');
        this._ctxs.push(ctx);
        this.pool.send(w, { op: 'setup', stackTop: stack + WORKER_STACK - 16, ctx });
      });
      this._counter = this.x.alloc(16); // [composite next, composite done, blur next]
      this._list = 0;
      this._threadDoc = this._docGen;
    }
    if (!this._list || this._listTiles < tileTotal) { // derived documents can have more tiles
      if (this._list) this.x.free(this._list);
      this._list = this.x.alloc(tileTotal * 4);
      this._listTiles = tileTotal;
    }
  }
  _blurCounter() { const p = this._counter + 8; new Int32Array(this.memory.buffer, p, 1)[0] = 0; return p; }

  // Composite the dirty tiles on every thread. Same result as compositeDirty().
  // Small updates (a brush dab) are done right away and returned as a rect; big ones
  // return a Promise of the rect. Either way the pixels are identical.
  compositeDirtyParallel() {
    if (!this.width) return null; // no document yet (a tab that's still opening)
    if (!this.pool) return this.compositeDirty();
    const prev = this.finishComposite();
    this._threadSetup();
    const n = this.x.dirty_collect(this._list);
    if (!n) return prev;
    const r = new Int32Array(this.u8.buffer, this.x.rect_ptr(), 4);
    const rect = unionRect(prev, { x: r[0], y: r[1], w: r[2], h: r[3], tiles: n });
    if (n < PARALLEL_TILES) {
      this.x.composite_list(this._list, 0, n, 0);
      return rect;
    }
    let ok = true;
    for (const c of this._ctxs) ok = ok && this.x.ctx_reserve(c);
    if (!ok) { // not enough memory for worker scratch: do it here
      this.x.composite_list(this._list, 0, n, 0);
      return rect;
    }
    const counters = new Int32Array(this.memory.buffer, this._counter, 2);
    counters[0] = 0;
    counters[1] = 0;
    const job = { n, rect, done: null };
    job.done = this.pool.all({ op: 'composite', list: this._list, n, counter: this._counter, done: this._counter + 4 })
      .finally(() => { if (this._inflight === job) this._inflight = null; });
    this._inflight = job;
    this.x.composite_work(this._list, n, this._counter, this._counter + 4, 0);
    return job.done.then(() => rect);
  }

  async compositeDirtyAsync() { return this.compositeDirtyParallel(); }

  // Wait (by spinning, briefly) for a threaded composite still in flight; the main thread
  // helps with any tiles not yet taken. Returns its rect, or null if nothing was running.
  finishComposite() {
    const job = this._inflight;
    if (!job) return null;
    this._inflight = null;
    this.x.composite_work(this._list, job.n, this._counter, this._counter + 4, 0);
    const done = new Int32Array(this.memory.buffer, this._counter + 4, 1);
    while (Atomics.load(done, 0) < job.n) { /* the workers are finishing their last tiles */ }
    return job.rect;
  }

  async compositeAllAsync() {
    this.finishComposite();
    this.x.mark_dirty_all();
    await this.compositeDirtyParallel();
    return { x: 0, y: 0, w: this.width, h: this.height };
  }

  // Gaussian blur / unsharp mask with the box passes spread over every thread.
  // box: one box pass of `radius` (Box Blur). highPass: keep only the detail (High Pass).
  async blurAsync(id, radius, amount = 0, threshold = 0, { box = false, highPass = false } = {}) {
    this.finishComposite();
    const st = this.x.blur_prepare_ex(id, radius, box ? 1 : 0);
    if (st === 0) throw new Error('Not enough memory for this filter');
    if (st === 1) return;
    const finish = () => {
      if (!this.x.blur_finish_ex(id, amount, threshold, highPass ? 1 : 0)) throw new Error('Not enough memory for this filter');
    };
    if (!this.pool) {
      const tmp = this.x.alloc(this.x.blur_tmp_size() * 4);
      if (!tmp) { this.x.blur_cancel(); throw new Error('Not enough memory for this filter'); }
      for (let pass = 0; pass < 3; pass++) for (const v of [0, 1]) this.x.blur_pass(pass, v, 0, this.x.blur_lines(v), tmp);
      this.x.free(tmp);
      return finish();
    }
    this._threadSetup();
    const size = this.x.blur_tmp_size() * 4;
    const tmps = [];
    for (let i = 0; i <= this.pool.size; i++) tmps.push(this.x.alloc(size));
    try {
      if (tmps.some((p) => !p)) throw new Error('Not enough memory for this filter');
      for (let pass = 0; pass < 3; pass++) {
        for (const vertical of [false, true]) {
          const counter = this._blurCounter();
          const done = Promise.all(this.pool.workers.map((w, i) =>
            this.pool.send(w, { op: 'blur', pass, vertical, counter, tmp: tmps[i + 1] })));
          this.x.blur_work(pass, vertical ? 1 : 0, counter, tmps[0]);
          await done;
        }
      }
    } catch (err) {
      this.x.blur_cancel();
      throw err;
    } finally {
      tmps.forEach((p) => p && this.x.free(p));
    }
    finish();
  }

  // Run a filter (FILTER.*) on a layer, inside the selection, on every thread.
  async filterAsync(id, type, params = []) {
    this.finishComposite();
    const ptr = this.x.alloc(FILTER_PARAMS * 4);
    const P = new Float32Array(FILTER_PARAMS);
    params.forEach((v, i) => { P[i] = Number(v) || 0; });
    new Float32Array(this.u8.buffer, ptr, FILTER_PARAMS).set(P);
    const st = this.x.filter_begin(id, type, ptr);
    this.x.free(ptr);
    if (st === 0) throw new Error('Not enough memory for this filter');
    if (st === 1) return;
    const size = this.x.filter_tmp_size();
    const threads = this.pool ? this.pool.size + 1 : 1;
    const tmps = [];
    for (let i = 0; i < threads; i++) tmps.push(this.x.alloc(size));
    try {
      if (tmps.some((p) => !p)) throw new Error('Not enough memory for this filter');
      for (let phase = 0; phase < this.x.filter_phases(); phase++) {
        if (!this.pool) { this.x.filter_run(phase, 0, this.x.filter_items(phase), tmps[0]); continue; }
        this._threadSetup();
        const counter = this._blurCounter();
        const done = Promise.all(this.pool.workers.map((w, i) =>
          this.pool.send(w, { op: 'filter', phase, counter, tmp: tmps[i + 1] })));
        this.x.filter_work(phase, counter, tmps[0]);
        await done;
      }
    } catch (err) {
      this.x.filter_cancel();
      throw err;
    } finally {
      tmps.forEach((p) => p && this.x.free(p));
    }
    if (!this.x.filter_end()) throw new Error('Not enough memory for this filter');
  }

  // ---- Clone Stamp / healing ----
  // Call retouchBegin when a stroke starts (inside an edit), retouchEnd / healEnd / spotHealEnd when it ends.
  retouchBegin({ allLayers = false, heal = false } = {}) {
    this.finishComposite();
    if (!this.x.retouch_begin(allLayers ? 1 : 0, heal ? 1 : 0)) throw new Error('Not enough memory for this tool');
  }
  cloneDab(id, x, y, dx, dy, radius, hardness, alpha) {
    this.x.clone_dab(id, x, y, Math.round(dx), Math.round(dy), radius, hardness, alpha);
  }
  retouchEnd() { this.x.retouch_end(); }
  healEnd(id, dx, dy) {
    if (!this.x.heal_end(id, Math.round(dx), Math.round(dy))) throw new Error('Not enough memory to heal this area');
  }
  // Returns the offset it sampled from, or null.
  spotHealEnd(id) {
    const r = this.x.spot_heal_end(id);
    if (r === -1) return null;
    return { dx: (r & 0xFFFF) - 32768, dy: ((r >>> 16) & 0xFFFF) - 32768 };
  }
  patch(id, dx, dy, allLayers = false) {
    this.finishComposite();
    if (!this.x.patch_heal(id, Math.round(dx), Math.round(dy), allLayers ? 1 : 0)) throw new Error('Not enough memory to patch this area');
  }
  redEye(id, x, y, radius, darken) { this.x.red_eye(id, x, y, radius, darken); }

  // ---- Smart selections (layer id, or -1 for the composite: call compositeDirty first) ----
  quickSelect(id, x, y, radius, subtract = false) {
    if (!this.x.quick_select(id, x, y, radius, subtract ? 1 : 0)) throw new Error('Not enough memory for Quick Selection');
  }
  // mode: 0 replace, 1 add, 2 subtract, 3 intersect. Returns false if no subject was found.
  selectSubject(id = -1, mode = 0) {
    this.finishComposite();
    const r = this.x.select_subject(id, mode);
    if (r === 0) throw new Error('Not enough memory for Select Subject');
    return r === 2;
  }
  refineEdge(id, radius, contrast = 0, shift = 0) {
    this.finishComposite();
    if (!this.x.sel_refine(id, radius, contrast, shift)) throw new Error('Not enough memory for Refine Edge');
  }

  // The composited image as RGBA8 (straight alpha), w*h*4 bytes.
  outputPixels() {
    const ptr = this.x.out_ptr();
    return new Uint8ClampedArray(this.u8.buffer, ptr, this.width * this.height * 4);
  }

  get sharedMemory() {
    return typeof SharedArrayBuffer !== 'undefined' && this.memory.buffer instanceof SharedArrayBuffer;
  }

  // Draw rect r of the composite into a 2D context. ImageData can't wrap shared memory,
  // so the threaded engine copies just that rect.
  putOutput(ctx2d, r) {
    if (!this.sharedMemory) {
      ctx2d.putImageData(this.outputImageData(), 0, 0, r.x, r.y, r.w, r.h);
      return;
    }
    const x = Math.max(0, r.x), y = Math.max(0, r.y);
    const w = Math.min(this.width, r.x + r.w) - x, h = Math.min(this.height, r.y + r.h) - y;
    if (w <= 0 || h <= 0) return;
    const img = new ImageData(w, h);
    const src = this.outputPixels(), W = this.width;
    for (let row = 0; row < h; row++) {
      const o = ((y + row) * W + x) * 4;
      img.data.set(src.subarray(o, o + w * 4), row * w * 4);
    }
    ctx2d.putImageData(img, x, y);
  }

  // ImageData that shares memory with the output buffer (browser, single-threaded engine only).
  outputImageData() {
    this.u8; // refresh buffer identity
    if (!this._imageData) this._imageData = new ImageData(this.outputPixels(), this.width, this.height);
    return this._imageData;
  }

  // Synchronous: also completes a threaded composite that is still running.
  compositeDirty() {
    const prev = this.finishComposite();
    const n = this.x.composite_dirty();
    if (!n) return prev;
    const r = new Int32Array(this.u8.buffer, this.x.rect_ptr(), 4);
    return unionRect(prev, { x: r[0], y: r[1], w: r[2], h: r[3], tiles: n });
  }

  compositeAll() {
    this.finishComposite();
    this.x.composite_all();
    return { x: 0, y: 0, w: this.width, h: this.height };
  }

  createLayer() {
    const id = this.x.layer_create();
    if (id < 0) throw new Error('Layer limit reached or out of memory');
    return id;
  }
  duplicateLayer(id) {
    const n = this.x.layer_duplicate(id);
    if (n < 0) throw new Error('Layer limit reached or out of memory');
    return n;
  }
  // A temporary copy for building an effect: plain (100%, Normal, no mask/style) and never in the undo history.
  // Destroy it when done.
  scratchCopy(id) {
    const n = this.duplicateLayer(id);
    this.x.layer_make_scratch(n);
    return n;
  }
  destroyLayer(id) { this.finishComposite(); this.x.layer_destroy(id); }

  // ids: bottom-first list of layer ids and groupBegin()/groupEnd() codes.
  setOrder(ids) {
    ids.forEach((id, i) => this.x.order_set(i, id));
    this.x.order_set_count(ids.length);
  }
  setVisible(id, v) { this.x.layer_set_visible(id, v ? 1 : 0); }
  setOpacity(id, o) { this.x.layer_set_opacity(id, o); }
  setBlend(id, modeIndex) { this.x.layer_set_blend(id, modeIndex); }
  setKind(id, kind) { this.x.layer_set_kind(id, kind); }
  setAdjustLut(id, lut) {
    const ptr = this.x.alloc(768);
    this.u8.set(lut, ptr);
    this.x.layer_adjust_lut(id, ptr);
    this.x.free(ptr);
  }
  setAdjustHueSat(id, h, s, l) { this.x.layer_adjust_huesat(id, h, s, l); }
  // A color cube: n*n*n RGB bytes, red fastest (see colorcube.js).
  setAdjustLut3(id, lut, n) {
    const ptr = this.x.alloc(lut.length);
    this.u8.set(lut, ptr);
    this.x.layer_adjust_lut3(id, ptr, n);
    this.x.free(ptr);
  }

  dab(id, x, y, radius, hardness, [r, g, b], alpha, erase = false) {
    this.x.brush_dab(id, x, y, radius, hardness, r, g, b, alpha, erase ? 1 : 0);
  }
  // Sampled brush tip: tip = Uint8Array w*h (255 = full paint), set once per stroke.
  setBrushTip(tip, w, h) {
    if (!tip) return this.x.brush_tip_set(0, 0, 0);
    const ptr = this.x.alloc(tip.length);
    if (!ptr) throw new Error('Out of memory');
    this.u8.set(tip, ptr);
    const ok = this.x.brush_tip_set(ptr, w, h);
    this.x.free(ptr);
    if (!ok) throw new Error('Out of memory');
  }
  tipDab(id, x, y, size, angle, roundness, [r, g, b], alpha, erase = false) {
    this.x.tip_dab(id, x, y, size, angle, roundness, r, g, b, alpha, erase ? 1 : 0);
  }
  blurDab(id, x, y, radius, hardness, strength) {
    this.x.blur_dab(id, x, y, radius, hardness, strength);
  }
  fill(id, [r, g, b], a = 255) { this.x.layer_fill(id, r, g, b, a); }
  clear(id) { this.x.layer_clear(id); }

  writePixels(id, x, y, w, h, pixels) {
    const ptr = this.x.alloc(pixels.length);
    if (!ptr) throw new Error('Out of memory');
    this.u8.set(pixels, ptr);
    this.x.layer_write_rect(id, x, y, w, h, ptr);
    this.x.free(ptr);
  }

  thumbnail(id, tw, th) {
    const ptr = this.x.alloc(tw * th * 4);
    if (!ptr) return null;
    this.x.layer_thumb(id, ptr, tw, th);
    const copy = new Uint8ClampedArray(this.u8.slice(ptr, ptr + tw * th * 4));
    this.x.free(ptr);
    return copy;
  }

  // ---- Selection (mode: 0 replace, 1 add, 2 subtract, 3 intersect) ----
  get hasSelection() { return this.x.sel_exists() !== 0; }
  get selectionVersion() { return this.x.sel_version() >>> 0; }

  selectPolygon(points, mode = 0, feather = 0) {
    const n = points.length / 2;
    if (n < 3) return;
    const ptr = this.x.alloc(points.length * 4);
    new Float32Array(this.u8.buffer, ptr, points.length).set(points);
    this.x.sel_polygon(ptr, n, mode, feather);
    this.x.free(ptr);
  }
  selectRect(x, y, w, h, mode = 0, feather = 0) {
    this.selectPolygon([x, y, x + w, y, x + w, y + h, x, y + h], mode, feather);
  }
  selectEllipse(x, y, w, h, mode = 0, feather = 0) {
    const rx = w / 2, ry = h / 2, cx = x + rx, cy = y + ry;
    const n = Math.max(32, Math.min(4096, Math.ceil(Math.PI * (rx + ry) / 2)));
    const pts = [];
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      pts.push(cx + Math.cos(a) * rx, cy + Math.sin(a) * ry);
    }
    this.selectPolygon(pts, mode, feather);
  }
  // With allLayers, the caller must make sure the composite is current first.
  selectWand(x, y, { tolerance = 32, contiguous = true, allLayers = false, layer = -1, mode = 0 } = {}) {
    this.x.sel_wand(Math.floor(x), Math.floor(y), tolerance, contiguous ? 1 : 0, allLayers ? 1 : 0, layer, mode);
  }
  // polys: [{ pts: [x, y, …] }] (from paths.flatten). Even-odd fill.
  _contours(polys) {
    const list = polys.filter((p) => p.pts.length >= 6);
    const total = list.reduce((n, p) => n + p.pts.length, 0);
    if (!list.length) return null;
    const ptr = this.x.alloc(total * 4 + list.length * 4 + 8);
    if (!ptr) throw new Error('Out of memory');
    let o = 0;
    const f = new Float32Array(this.u8.buffer, ptr, total);
    for (const p of list) { f.set(p.pts, o); o += p.pts.length; }
    const cptr = ptr + total * 4;
    new Int32Array(this.u8.buffer, cptr, list.length).set(list.map((p) => p.pts.length / 2));
    return { ptr, cptr, n: list.length };
  }
  selectPaths(polys, mode = 0, feather = 0) {
    const c = this._contours(polys);
    if (!c) return false;
    this.x.sel_paths(c.ptr, c.cptr, c.n, mode, feather);
    this.x.free(c.ptr);
    return true;
  }
  fillPaths(id, polys, [r, g, b], alpha = 1) {
    const c = this._contours(polys);
    if (!c) return;
    this.x.fill_paths(id, c.ptr, c.cptr, c.n, r, g, b, alpha);
    this.x.free(c.ptr);
  }
  selectAll() { this.x.sel_all(); }
  deselect() { this.x.sel_clear(); }
  invertSelection() { this.x.sel_invert(); }
  featherSelection(r) { this.x.sel_feather(r); }
  modifySelection(px) { this.x.sel_modify(px); }
  offsetSelection(dx, dy) { this.x.sel_offset(dx, dy); }

  // Outline of the selection as an Int32Array of x0,y0,x1,y1 segments.
  selectionOutline() {
    const n = this.x.sel_outline();
    const segs = n ? new Int32Array(this.u8.buffer, this.x.sel_outline_ptr(), n * 4).slice() : new Int32Array(0);
    this.x.sel_outline_free();
    return segs;
  }

  // ---- Fill tools ----
  // antiAlias: blend the fill into the soft rim of outlines instead of leaving a seam.
  bucket(id, x, y, color, { tolerance = 32, contiguous = true, allLayers = false, opacity = 1, antiAlias = true } = {}) {
    this.x.bucket_fill(id, Math.floor(x), Math.floor(y), tolerance, contiguous ? 1 : 0, allLayers ? 1 : 0, color[0], color[1], color[2], opacity, antiAlias ? 1 : 0);
  }

  // ---- Moving ----
  setOffset(id, dx, dy) { this.x.layer_set_offset(id, dx, dy); }
  commitOffset(id) { this.x.layer_commit_offset(id); }
  floatCut(src, floatId) { this.x.float_cut(src, floatId); }
  floatDrop(floatId, dst) { this.x.float_drop(floatId, dst); }

  // ---- Adjustments & filters (respect the selection) ----
  applyLut(id, lut) { // lut: Uint8Array(768) = r, g, b tables
    const ptr = this.x.alloc(768);
    this.u8.set(lut, ptr);
    this.x.layer_apply_lut(id, ptr);
    this.x.free(ptr);
  }
  hueSaturation(id, hue, sat, light) { this.x.layer_hue_sat(id, hue, sat, light); }
  applyLut3(id, lut, n) {
    const ptr = this.x.alloc(lut.length);
    this.u8.set(lut, ptr);
    this.x.layer_apply_lut3(id, ptr, n);
    this.x.free(ptr);
  }
  // Blend layer src into dst by amount (0..1). shape: null (everywhere),
  // { band: [centerY, halfHeight, feather, angle°] } or { ellipse: [cx, cy, rx, ry, feather] } — src shows outside the shape.
  // Composite src onto dst inside the selection (Edit > Fill): blend = mode code, preserve keeps dst alpha.
  paintFrom(dst, src, opacity = 1, blend = 0, preserve = false, { selection = true } = {}) {
    this.x.layer_paint_from(dst, src, opacity, blend, preserve ? 1 : 0, selection ? 1 : 0);
  }
  // A band along the selection's edge into layer id. position: 'inside' | 'center' | 'outside'.
  strokeSelection(id, width, position, [r, g, b]) {
    return !!this.x.sel_stroke(id, width, { inside: 0, center: 1, outside: 2 }[position] ?? 1, r, g, b);
  }
  // An empty layer that never enters the undo history (destroy it when done).
  scratchLayer() {
    const n = this.createLayer();
    this.x.layer_make_scratch(n);
    return n;
  }
  // Content-Aware Fill of the selected area. Returns false when there's nothing to work with.
  contentAwareFill(id, { allLayers = false } = {}) { return !!this.x.content_aware_fill(id, allLayers ? 1 : 0); }
  blendFrom(dst, src, amount, shape = null) {
    const mode = shape?.band ? 1 : shape?.ellipse ? 2 : 0;
    const p = shape?.band ?? shape?.ellipse ?? [];
    this.x.layer_blend_from(dst, src, amount, mode, p[0] ?? 0, p[1] ?? 0, p[2] ?? 0, p[3] ?? 0, p[4] ?? 0);
  }
  gaussianBlur(id, radius) {
    if (!this.x.layer_blur(id, radius, 0, 0)) throw new Error('Not enough memory for this blur');
  }
  unsharpMask(id, amount, radius, threshold) {
    if (!this.x.layer_blur(id, radius, amount, threshold)) throw new Error('Not enough memory for this filter');
  }
  // Bake the layers named by `codes` (order format: ids + groupBegin/groupEnd) into dst,
  // optionally over a solid background [r, g, b, a]. dst may be one of them.
  mergeInto(dst, codes, background = null) {
    const ptr = this.x.alloc(codes.length * 4 + 4);
    new Int32Array(this.u8.buffer, ptr, codes.length).set(codes);
    this.x.layer_merge(dst, ptr, codes.length, ...(background ?? [0, 0, 0, 0]));
    this.x.free(ptr);
  }
  histogram(id) {
    const ptr = this.x.alloc(4 * 256 * 4);
    this.x.layer_histogram(id, ptr);
    const h = new Uint32Array(this.u8.buffer, ptr, 1024).slice();
    this.x.free(ptr);
    return { r: h.subarray(0, 256), g: h.subarray(256, 512), b: h.subarray(512, 768), l: h.subarray(768) };
  }

  // ---- Bounds, pixel reads, copying ----
  _bounds(ok) {
    if (!ok) return null;
    const b = new Int32Array(this.u8.buffer, this.x.bounds_ptr(), 4);
    return { x: b[0], y: b[1], w: b[2], h: b[3] };
  }
  layerBounds(id) { return this._bounds(this.x.layer_bounds(id)); }
  selectionBounds() { return this._bounds(this.x.sel_bounds()); }

  // Straight RGBA of a rectangle from a layer, or the composite when id < 0.
  readRect(id, x, y, w, h, masked = false) {
    const n = w * h * 4;
    const ptr = this.x.alloc(n);
    if (!ptr) throw new Error('Out of memory');
    this.x.read_rect(id, x, y, w, h, ptr, masked ? 1 : 0);
    const data = new Uint8ClampedArray(this.u8.slice(ptr, ptr + n).buffer);
    this.x.free(ptr);
    return data;
  }

  // Copy (or cut) the selected pixels of src into the empty layer dst.
  extractSelection(src, dst, cut = false) { this.x.sel_extract(src, dst, cut ? 1 : 0); }

  // ---- Transform ----
  // map: the inverse mapping (document -> source), one of
  //   [m0..m5]            affine: srcX = m0·x + m1·y + m2, srcY = m3·x + m4·y + m5
  //   [m0..m8]            projective (3×3, row-major; divide by m6·x + m7·y + m8)
  //   { mesh, n, box }    warp: (n+1)² destination points (x, y pairs) over an n×n grid laid
  //                       evenly across the source box {x, y, w, h}
  // box: destination {x0, y0, x1, y1}. srcBox: {x, y, w, h} of the source content.
  _setMap(map) {
    if (Array.isArray(map) || ArrayBuffer.isView(map)) {
      const m = map.length === 6 ? [...map, 0, 0, 1] : [...map];
      const ptr = this.x.alloc(36);
      new Float32Array(this.u8.buffer, ptr, 9).set(m);
      this.x.xf_matrix(ptr);
      this.x.free(ptr);
      return;
    }
    const { mesh, n, box } = map;
    const bytes = mesh.length * 4;
    const ptr = this.x.alloc(bytes + 16);
    new Float32Array(this.u8.buffer, ptr, mesh.length).set(mesh);
    new Int32Array(this.u8.buffer, ptr + bytes, 4).set([box.x, box.y, box.w, box.h].map(Math.round));
    const ok = this.x.xf_mesh(ptr, n, ptr + bytes);
    this.x.free(ptr);
    if (!ok) throw new Error('Not enough memory for the warp');
  }
  _box(b) {
    const ptr = this.x.alloc(16);
    new Int32Array(this.u8.buffer, ptr, 4).set([b.x, b.y, b.w, b.h]);
    return ptr;
  }
  transformLayer(src, dst, map, srcBox, box, { over = false, supersample = 1 } = {}) {
    this._setMap(map);
    const ptr = this._box(srcBox);
    this.x.layer_transform(src, dst, ptr, box.x0, box.y0, box.x1, box.y1, over ? 1 : 0, supersample);
    this.x.free(ptr);
  }
  transformSelection(map, srcBox) {
    this._setMap(map);
    const ptr = this._box(srcBox);
    this.x.sel_transform(ptr);
    this.x.free(ptr);
  }
  takeTiles(dst, src) { this.x.layer_take(dst, src); }

  // ---- Background removal ----
  magicErase(id, x, y, { tolerance = 32, contiguous = true, allLayers = false, antiAlias = true } = {}) {
    this.x.magic_erase(id, Math.floor(x), Math.floor(y), tolerance, contiguous ? 1 : 0, allLayers ? 1 : 0, antiAlias ? 1 : 0);
  }
  removeBlackMatte(id) { this.x.layer_matte(id, 0, 0); }
  removeWhiteMatte(id) { this.x.layer_matte(id, 1, 0); }
  defringe(id, radius) { this.x.layer_matte(id, 2, radius); }

  // ---- Layer masks ----
  // mask = { has, on, fill } (fill 255 = reveal all, 0 = hide all) — the UI owns this state.
  setMaskState(id, mask) {
    this.x.layer_mask_set(id, mask?.has ? 1 : 0, mask?.on ? 1 : 0, mask?.fill ?? 255);
  }
  viewMask(id) { this.x.layer_view_mask(id ?? -1); }
  maskReset(id) { this.x.mask_reset(id); }
  maskFromSelection(id, hide) { this.x.mask_from_selection(id, hide ? 1 : 0); }
  maskDab(id, x, y, radius, hardness, value, alpha) { this.x.mask_dab(id, x, y, radius, hardness, value, alpha); }
  maskBlurDab(id, x, y, radius, hardness, strength) { this.x.mask_blur_dab(id, x, y, radius, hardness, strength); }
  maskFill(id, value) { this.x.mask_fill(id, value); }
  maskInvert(id) { this.x.mask_invert(id); }
  maskGaussian(id, radius) { this.x.mask_gaussian(id, radius); }
  maskApply(id) { this.x.mask_apply(id); }
  selectionFromMask(id) { this.x.sel_from_mask(id); }
  // mode: 0 replace, 1 add, 2 subtract, 3 intersect
  selectionFromAlpha(id, mode = 0) { this.x.sel_from_alpha(id, mode); }
  transformMask(id, map) {
    this._setMap(map);
    this.x.mask_transform(id);
  }
  maskThumbnail(id, tw, th) {
    const ptr = this.x.alloc(tw * th * 4);
    if (!ptr) return null;
    this.x.mask_thumb(id, ptr, tw, th);
    const copy = new Uint8ClampedArray(this.u8.slice(ptr, ptr + tw * th * 4));
    this.x.free(ptr);
    return copy;
  }
  readMaskTile(id, t) {
    const ptr = this.x.mask_tile_ptr(id, t);
    if (!ptr) return null;
    const n = this.tileSize * this.tileSize;
    return this.u8.slice(ptr, ptr + n);
  }
  writeMaskTile(id, t, data) {
    const ptr = this.x.alloc(data.length);
    this.u8.set(data, ptr);
    const ok = this.x.mask_set_tile(id, t, ptr);
    this.x.free(ptr);
    if (!ok) throw new Error('Out of memory while loading');
  }

  // ---- Gradients ----
  // type: 0 linear, 1 radial, 2 angle, 3 reflected, 4 diamond. c0/c1 = [r, g, b, a].
  gradient(id, { x0, y0, x1, y1, type = 0, c0, c1, opacity = 1, dither = true, mask = false }) {
    this.x.gradient_fill(id, mask ? 1 : 0, x0, y0, x1, y1, type, ...c0, ...c1, opacity, dither ? 1 : 0);
  }
  clearAll(id) { this.x.layer_clear_all(id); }

  // ---- Layer effects ----
  // fx = { shadow, glow, stroke, overlay } — see DEFAULT_FX in app.js. Colors [r,g,b], opacities 0..100.
  layerVersion(id) { return this.x.layer_version(id) >>> 0; }
  clearFx(id) { this.x.layer_fx_clear(id); }
  renderFx(id, fx) {
    const sh = fx?.shadow, gl = fx?.glow, st = fx?.stroke, ov = fx?.overlay;
    const ang = ((sh?.angle ?? 120) * Math.PI) / 180, dist = sh?.distance ?? 0;
    const pos = { outside: 0, center: 1, inside: 2 }[st?.position ?? 'outside'];
    const P = [
      sh?.on ? 1 : 0, ...(sh?.color ?? [0, 0, 0]), (sh?.opacity ?? 0) / 100, -Math.cos(ang) * dist, Math.sin(ang) * dist, sh?.size ?? 0, (sh?.spread ?? 0) / 100,
      gl?.on ? 1 : 0, ...(gl?.color ?? [0, 0, 0]), (gl?.opacity ?? 0) / 100, gl?.size ?? 0, (gl?.spread ?? 0) / 100,
      st?.on ? 1 : 0, ...(st?.color ?? [0, 0, 0]), (st?.opacity ?? 0) / 100, st?.size ?? 0, pos,
      ov?.on ? 1 : 0, ...(ov?.color ?? [0, 0, 0]), (ov?.opacity ?? 0) / 100,
    ];
    const ptr = this.x.alloc(P.length * 4);
    new Float32Array(this.u8.buffer, ptr, P.length).set(P);
    const ok = this.x.layer_fx_render(id, ptr);
    this.x.free(ptr);
    if (!ok) throw new Error('Not enough memory for the layer style');
  }

  // ---- Whole-document changes (crop, canvas size, image size, rotate, flip) ----
  // inv: [m0..m5] new -> old pixel map. Returns a handle to the previous document (0 on failure).
  deriveDocument(w, h, inv, { resample = 0, extLayer = -1, extColor = [0, 0, 0, 0] } = {}) {
    const ptr = this.x.alloc(24);
    new Float32Array(this.u8.buffer, ptr, 6).set(inv);
    this.finishComposite();
    const handle = this.x.doc_derive(w, h, ptr, resample, extLayer, ...extColor);
    this.x.free(ptr);
    this._syncSize();
    return handle;
  }
  swapDocument(handle) { this.finishComposite(); this.x.doc_swap(handle); this._syncSize(); }
  freeDocument(handle) { this.finishComposite(); this.x.doc_free(handle); }
  _syncSize() {
    this.width = this.x.doc_width();
    this.height = this.x.doc_height();
    this._imageData = null;
  }
  writeMaskRect(id, x, y, w, h, data8) {
    const ptr = this.x.alloc(data8.length);
    this.u8.set(data8, ptr);
    this.x.mask_write_rect(id, x, y, w, h, ptr);
    this.x.free(ptr);
  }
  readMaskPlane(id) {
    const n = this.width * this.height;
    const ptr = this.x.alloc(n);
    this.x.mask_read_plane(id, ptr);
    const out = this.u8.slice(ptr, ptr + n);
    this.x.free(ptr);
    return out;
  }

  // ---- Retouching ----
  sharpenDab(id, x, y, r, hardness, strength) { this.x.sharpen_dab(id, x, y, r, hardness, strength); }
  toneDab(id, x, y, r, hardness, burn, range, exposure) { this.x.tone_dab(id, x, y, r, hardness, burn ? 1 : 0, range, exposure); }
  smudgeBegin(id, x, y, r) { this.x.smudge_begin(id, x, y, r); }
  smudgeDab(id, x, y, r, hardness, strength) { this.x.smudge_dab(id, x, y, r, hardness, strength); }
  smudgeEnd() { this.x.smudge_end(); }

  // ---- Raw tiles (project files) ----
  get tileSize() { return this.x.tile_size(); }
  get tileCount() { return this.x.tile_total(); }
  readTile(id, t) {
    const ptr = this.x.layer_tile_ptr(id, t);
    if (!ptr) return null;
    const bytes = this.tileSize * this.tileSize * 4;
    return this.u8.slice(ptr, ptr + bytes);
  }
  writeTile(id, t, data) {
    const ptr = this.x.alloc(data.length);
    this.u8.set(data, ptr);
    const ok = this.x.layer_set_tile(id, t, ptr);
    this.x.free(ptr);
    if (!ok) throw new Error('Out of memory while loading');
  }

  // Undo: begin/end wrap an edit and return a patch handle (0 = no change).
  beginEdit() { this.x.history_begin(); }
  endEdit() { return this.x.history_end(); }
  applyPatch(p) { this.x.patch_apply(p); }
  freePatch(p) { this.x.patch_free(p); }

  stats() {
    return {
      memoryBytes: this.memory.buffer.byteLength,
      tiles: this.x.tiles_used(),
      maskTiles: this.x.mask_tiles_used(),
      heapTop: this.x.memory_used() >>> 0,
    };
  }
}
