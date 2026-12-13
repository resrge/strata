// Strata — renderer: tools, layers panel, history panel and commands.
import { Engine, BLEND_MODES, KIND, PASS_THROUGH, groupBegin, groupEnd } from './engine.js';
import { History } from './history.js';
import { Viewport } from './viewport.js';
import { openAdjustment, askNumber, invertLut } from './adjustments.js';
import { encodeProject, decodeProject, isProjectFile } from './project.js';
import { FreeTransform, TRANSFORM_MODES, WARP_STYLES } from './transform.js';
import { showMenu, closeMenus, sliderRow } from './contextmenu.js';
import { trimOff, clipToCanvas, mergeImages, shiftImage, renderAffine, renderTransform, offDrawable } from './offcanvas.js';
import { encodeGif, encodeGifToFit } from './gif.js';
import { TARGETS, PLATFORMS, targetsFor, defaultTarget, minDelay, limitFps, resizeImage, padSquare, reduceFrames, flashesPerSecond, checkExport, opaqueCorners, fileNameFor, formatBytes, trimRect } from './emotes.js';
import { encodeApng, encodeApngToFit } from './apng.js';
import { subjectMask, preloadSubjectModel } from './bgremove.js';
import { TEMPLATES, TEMPLATE_GROUPS, QUICK_SIZES, geoPath, textProps, fxFrom, rgb as rgbHex, drawTemplatePreview } from './templates.js';
import { DEFAULT_FX } from './effects.js';
import { PRESETS as MOTIONS, planMotion } from './animate.js';
import { Rulers, Snapper, drawGrid, drawGuides, drawSmartGuides, boxLines, UNITS, toUnit, fromUnit, formatUnit, pxPerUnit, niceStep } from './guides.js';
import { FONTS, renderText, textBounds, layerNameFor, TextEditor } from './text.js';
import { openLayerStyle, hasEffects } from './effects.js';
import { ICONS } from './icons.js';
import { askForm, ADJUSTMENTS, defaultValues, adjustmentParams, QUICK_FILTERS, lastFilterValues } from './adjustments.js';
import { importPsd, exportPsd, isPsdFile } from './psd.js';
import { loadActions, storeActions, exportActions, importActions, newAction, describeStep, RECORDABLE } from './actions.js';
import { LOOKS, lookCube, makeCube, vibrance as vibranceFn, exposure as exposureFn, parseCube, cubeToBase64, applyCubeToPixels, autoLevels } from './colorcube.js';
import { EFFECTS, EFFECT, applyEffect } from './creative.js';
import {
  anchor, emptyPath, clonePath, hasHandles, flatten, toPath2D, translatePath, mapPath, pathBounds, renderShape,
  rectPath, roundRectPath, ellipsePath, polygonPath, linePath, hitPoint, hitSegment, insertAnchor, pathFromOutline,
} from './paths.js';

// Outside Electron (e.g. a plain browser for testing) fall back to fetch/downloads.
const api = window.strata ?? {
  loadEngine: (variant) => fetch(variant === 'mt' ? 'strata-mt.wasm' : 'strata.wasm').then((r) => r.arrayBuffer()),
  openFile: async () => null,
  saveAs: async (bytes, name) => {
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([bytes])), download: name });
    a.click();
    return { name, path: null };
  },
  saveFile: async () => null,
  confirmUnsaved: async () => 1,
  setDirty: () => {},
  setTitle: (t) => { document.title = t; },
  closeWindow: () => {},
  onMenu: () => {},
};

const $ = (s) => document.querySelector(s);
const ICON_EYE = '<svg viewBox="0 0 24 24"><path d="M12 5c5 0 9 4.5 10 7-1 2.5-5 7-10 7S3 14.5 2 12c1-2.5 5-7 10-7zm0 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8zm0 2a2 2 0 1 1 0 4 2 2 0 0 1 0-4z"/></svg>';
const ICON_EYE_OFF = '<svg viewBox="0 0 24 24"><path d="M3.3 2.3l18.4 18.4-1.4 1.4-3.3-3.3A10.8 10.8 0 0 1 12 19c-5 0-9-4.5-10-7 .6-1.5 2.2-3.8 4.6-5.4L1.9 3.7zM12 5c5 0 9 4.5 10 7-.4 1-1.2 2.4-2.4 3.7L15.9 12A4 4 0 0 0 12 8l-2.6-2.6C10.2 5.1 11.1 5 12 5z"/></svg>';

const SEL_MODES = [
  ['New selection', '<svg viewBox="0 0 16 16"><rect x="3" y="3" width="10" height="10" fill="currentColor"/></svg>'],
  ['Add to selection (Shift)', '<svg viewBox="0 0 16 16"><path d="M1 1h9v4h5v10H6v-4H1z" fill="currentColor"/></svg>'],
  ['Subtract from selection (Alt)', '<svg viewBox="0 0 16 16"><path fill-rule="evenodd" d="M1 1h10v10H1zM6 6v5h5V6z" fill="currentColor"/><rect x="6.5" y="6.5" width="8" height="8" fill="none" stroke="currentColor"/></svg>'],
  ['Intersect with selection (Shift+Alt)', '<svg viewBox="0 0 16 16"><rect x="1.5" y="1.5" width="9" height="9" fill="none" stroke="currentColor"/><rect x="5.5" y="5.5" width="9" height="9" fill="none" stroke="currentColor"/><rect x="6" y="6" width="4" height="4" fill="currentColor"/></svg>'],
];

const state = {
  docName: 'Untitled',
  guides: [],   // [{ o: 'v' | 'h', p }] in document pixels
  ppi: 72,      // document resolution (rulers in inches / cm)
  filePath: null,
  firstLabel: 'New Document',
  layers: [], // bottom -> top: { id, name, visible, opacity, blend }
  active: -1,
  tool: 'brush',
  selMode: 0,
  fg: [0, 0, 0],
  bg: [255, 255, 255],
  tools: {
    brush: { size: 24, hardness: 80, flow: 100 },
    eraser: { size: 48, hardness: 80, flow: 100 },
    blur: { size: 30, hardness: 50, strength: 50 },
    sharpen: { size: 30, hardness: 50, strength: 50 },
    smudge: { size: 30, hardness: 50, strength: 60 },
    dodge: { size: 50, hardness: 30, range: '1', exposure: 50 },
    burn: { size: 50, hardness: 30, range: '1', exposure: 50 },
    magiceraser: { tolerance: 32, contiguous: true, allLayers: false, antiAlias: true },
    gradient: { type: '0', preset: 'fg-bg', opacity: 100, reverse: false, dither: true },
    text: { font: 'Arial', size: 48, bold: false, italic: false, align: 'left' },
    marquee: { feather: 0 },
    ellipse: { feather: 0 },
    lasso: { feather: 0 },
    polylasso: { feather: 0 },
    wand: { tolerance: 32, contiguous: true, allLayers: false },
    bucket: { tolerance: 32, opacity: 100, antiAlias: true, contiguous: true, allLayers: false },
    clone: { size: 40, hardness: 70, flow: 100, aligned: true, allLayers: false },
    quicksel: { size: 30, allLayers: true },
    pen: { mode: 'path' },
    crop: { deletePixels: true, ratio: 'free' },
    direct: {},
    shaperect: { mode: 'shape', fillOn: true, fill: '#4a8dff', strokeOn: false, stroke: '#000000', strokeWidth: 3 },
    shaperound: { mode: 'shape', fillOn: true, fill: '#4a8dff', strokeOn: false, stroke: '#000000', strokeWidth: 3, radius: 20 },
    shapeellipse: { mode: 'shape', fillOn: true, fill: '#4a8dff', strokeOn: false, stroke: '#000000', strokeWidth: 3 },
    shapepolygon: { mode: 'shape', fillOn: true, fill: '#4a8dff', strokeOn: false, stroke: '#000000', strokeWidth: 3, sides: 5, inset: 0 },
    shapeline: { mode: 'shape', fillOn: true, fill: '#4a8dff', strokeOn: false, stroke: '#000000', strokeWidth: 3, weight: 6 },
    heal: { size: 30, hardness: 70, aligned: true, allLayers: false },
    spotheal: { size: 30, hardness: 60, allLayers: false },
    patch: { allLayers: false },
    redeye: { size: 40, darken: 50 },
  },
  paths: [],         // the Paths panel: [{ id, name, path, work }]
  activePath: null,  // id of the path shown and edited, or null
  cloneSource: null, // { x, y } set by Alt-clicking with the Clone Stamp or Healing Brush
  cloneOffset: null, // source - destination once an aligned stroke has started
  layerCounter: 0,
  maskEdit: false,  // painting goes to the active layer's mask
  viewMask: null,   // layer id whose mask is shown instead of the image
};

let engine, viewport, history;
let launchOpen = null; // opening the file Strata was started with
let savedEntry = null;   // history entry that matches the file on disk
let lastSelVersion = -1;

/* ---------------------------------------------------------------- */
/* Startup                                                           */
/* ---------------------------------------------------------------- */

// Multi-threaded engine when the page is cross-origin isolated (Electron always is),
// otherwise the single-threaded one. Both produce identical pixels.
const engineBytes = {};
const getEngineBytes = (variant) => (engineBytes[variant ?? 'st'] ??= api.loadEngine(variant));

async function loadEngine() {
  const cores = navigator.hardwareConcurrency || 1;
  if (globalThis.crossOriginIsolated && cores > 1 && !/[?&]threads=1\b/.test(location.search)) {
    try {
      // each open document has its own engine; later tabs use fewer threads to keep memory sane
      const threads = Math.min(cores - 1, docs.length > 1 ? 4 : 7);
      return await Engine.loadThreaded(await getEngineBytes('mt'), { threads });
    } catch (err) {
      console.warn('Multi-threaded engine unavailable, using one thread:', err);
    }
  }
  return Engine.load(await getEngineBytes());
}

// Home at startup: when there's something to recover, or the preference says so and no file was opened.
async function startupHome() {
  const opened = await launchOpen;
  const recovered = (await api.recoveryList?.()) ?? [];
  if (recovered.length || (!opened && homePrefs.onStart)) showHome();
}

async function init() {
  docs.push({ id: ++docSeq, pristine: true });
  engine = await loadEngine();
  history = newHistory();
  activeDoc = docs[0];
  viewport = new Viewport($('#view'), engine, onViewChange);
  viewport.onFrame = () => { refreshSelectionOutline(); refreshEffects(); };
  viewport.overlay = drawOverlay;

  $('#blend-mode').innerHTML = BLEND_MODES.map(([, label], i) =>
    `${[1, 6, 10, 14].includes(i) ? '<option disabled>──────────</option>' : ''}<option value="${i}">${label}</option>`).join('');

  bindToolbar();
  bindCanvas();
  bindLayersPanel();
  bindKeyboard();
  bindDialogs();
  bindDragDrop();
  bindContextMenus();
  bindRulers();
  bindTimeline();
  bindTwitchDialog();
  bindDock();
  bindGallery();
  api.onMenu(runCommand);
  api.onOpenFile?.((file) => openInTab(file));
  launchOpen = api.takeLaunchFile?.().then((f) => f && openInTab(f));
  bindTabs();
  bindPalette();
  try { if (localStorage.getItem('strata.onion.v1') === '1') toggleOnion(true); } catch { /* storage off */ }
  bindUpdates();

  newDocument(1920, 1080);
  bindHome();
  selectTool('brush');
  startupHome();
  setTimeout(() => { if (globalThis.crossOriginIsolated) preloadSubjectModel(); }, 15000);
  updateSwatches();
  window.app = { state, get engine() { return engine; }, viewport, get history() { return history; }, runCommand, get docs() { return docs; }, switchDoc, closeDoc, openInTab, newTab, showHome, hideHome, newFromTemplate, recoverySave, removeBackground, selectSubject, get actions() { return actions; }, playAction, runBatch, showTab, documentBytes, newDocument, selectTool, openBytes, get tf() { return tf; }, applyTransform, cancelTransform, renderFrames, frameCommand, applyFrame, refreshTwitch, get tw() { return tw; }, get animPlay() { return animPlay; }, get textEdit() { return textEdit; }, commitText }; // for debugging & tests
}

/* ---------------------------------------------------------------- */
/* Documents                                                         */
/* ---------------------------------------------------------------- */

const baseName = (n) => n.replace(/\.[^.]+$/, '');

/**
 * Start a new document. `build` (optional) creates the layers and returns them
 * bottom-first; otherwise a single Background layer is made.
 */
function newDocument(w, h, { background = 'white', name = 'Untitled', filePath = null, firstLabel = 'New Document', build, paths = [], guides = [], ppi = 72, anim = null } = {}) {
  stopPlayback(false);
  cancelInteractions();
  state.anim = anim;
  state.docTarget = null;
  state.links = [];
  if (activeDoc) activeDoc.linksChanged = false;
  engine.newDocument(w, h);
  state.paths = structuredClone(paths);
  state.guides = guides.map((g) => ({ o: g.o === 'h' ? 'h' : 'v', p: Number(g.p) || 0 }));
  state.ppi = ppi > 0 ? ppi : 72;
  state.activePath = null;
  pathSel = null;
  penOpen = null;
  pathIdSeq = state.paths.reduce((m, p) => Math.max(m, p.id), 0) + 1;
  history.reset({ dispose: false }); // the old patches died with the old heap
  state.docName = name;
  state.filePath = filePath;
  state.firstLabel = firstLabel;
  if (build) {
    state.layers = build();
  } else {
    const id = engine.createLayer();
    state.layers = [{ id, name: 'Background', visible: true, opacity: 1, blend: 0 }];
    if (background !== 'transparent') {
      const color = background === 'fg' ? state.fg : background === 'bg' ? state.bg : [255, 255, 255];
      engine.fill(id, color);
    }
  }
  state.layerCounter = allLayers().filter(isPixels).length - 1;
  groupCounter = allLayers().filter(isGroup).length;
  state.active = state.layers[state.layers.length - 1].id;
  adjustSent.clear();
  state.maskEdit = false;
  state.viewMask = null;
  lastSelVersion = -1;
  fxRendered.clear();
  syncEngineLayers();
  viewport.attachDocument();
  renderLayers();
  renderPaths();
  renderTimeline();
  savedEntry = null;
  renderHistory();
  updateDirty();
  $('#status-size').textContent = `${w} × ${h} px`;
}

async function decodeImage(bytes) {
  const bmp = await createImageBitmap(new Blob([bytes]));
  const { width: w, height: h } = bmp;
  const c = new OffscreenCanvas(w, h);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0);
  bmp.close();
  return { w, h, data: ctx.getImageData(0, 0, w, h).data };
}

async function openDocument() {
  const file = await api.openFile('any');
  if (file) await openInTab(file);
}

// file = { name, path, bytes }
async function openBytes(file) {
  try {
    if (isPsdFile(file.name, file.bytes)) {
      const doc = await importPsd(file.bytes);
      newDocument(doc.width, doc.height, {
        name: baseName(file.name),
        firstLabel: 'Open',
        build: () => {
          const make = (l) => {
            const id = engine.createLayer();
            if (l.data) engine.writePixels(id, l.left, l.top, l.w, l.h, l.data);
            let mask = null;
            if (l.mask) {
              mask = { has: true, on: l.mask.on, fill: l.mask.fill };
              engine.setMaskState(id, mask);
              engine.writeMaskRect(id, l.mask.left, l.mask.top, l.mask.w, l.mask.h, l.mask.data);
            }
            const node = { id, name: l.name, visible: l.visible, opacity: l.opacity, blend: l.blend, mask, text: l.text, fx: l.fx };
            if (l.kind === 'group') Object.assign(node, { kind: 'group', collapsed: !!l.collapsed, children: l.children.map(make) });
            if (l.kind === 'adjust') Object.assign(node, { kind: 'adjust', adj: l.adj, mask: mask ?? { has: true, on: true, fill: 255 } });
            return node;
          };
          return doc.layers.map(make);
        },
      });
      if (doc.notes.length) flash(`Opened ${file.name} — ${doc.notes.join('; ')}`);
      else flash(`Opened ${file.name}`);
      return true;
    }
    if (isProjectFile(file.name, file.bytes)) {
      const proj = await decodeProject(file.bytes);
      const { header } = proj;
      if (header.tileSize !== engine.tileSize) throw new Error('Unsupported tile size in this file.');
      newDocument(header.width, header.height, {
        name: baseName(file.name),
        filePath: file.path ?? null,
        firstLabel: 'Open',
        paths: header.paths ?? [],
        guides: header.guides ?? [],
        ppi: header.ppi ?? 72,
        build: () => {
          const make = (l) => {
            const i = l._i, id = engine.createLayer();
            l.tiles.forEach((t, k) => engine.writeTile(id, t, proj.readTile(i, k)));
            let mask = null;
            if (l.mask) {
              mask = { has: true, on: l.mask.on, fill: l.mask.fill };
              l.mask.tiles.forEach((t, k) => engine.writeMaskTile(id, t, proj.readMaskTile(i, k)));
            }
            const node = { id, name: l.name, visible: l.visible, opacity: l.opacity, blend: l.blend, mask, text: l.text ?? null, fx: l.fx ?? null, shape: l.shape ?? null };
            if (l.off) node.off = proj.readOff(i, l.off);
            if (l.kind === 'group') Object.assign(node, { kind: 'group', collapsed: !!l.collapsed, children: (l.children ?? []).map(make) });
            if (l.kind === 'adjust') Object.assign(node, { kind: 'adjust', adj: l.adj });
            return node;
          };
          return header.layers.map(make);
        },
      });
      state.links = Array.isArray(header.links) ? header.links.filter((l) => l && typeof l.id === 'string' && LINK_TARGETS[l.target]) : [];
      if (header.anim?.frames?.length) {
        state.anim = animFromSave(header.anim);
        applyFrame(state.anim.current);
        showTimeline(true);
      }
    } else {
      if (await openAnimated(file).catch(() => false)) return true;
      const img = await decodeImage(file.bytes);
      newDocument(img.w, img.h, {
        name: baseName(file.name),
        firstLabel: 'Open',
        build: () => {
          const id = engine.createLayer();
          engine.writePixels(id, 0, 0, img.w, img.h, img.data);
          return [{ id, name: 'Background', visible: true, opacity: 1, blend: 0 }];
        },
      });
    }
    flash(`Opened ${file.name}`);
    return true;
  } catch (err) {
    flash(`Couldn't open ${file.name}: ${err.message}`);
    return false;
  }
}

// Scale an image down (high quality) so it fits inside maxW × maxH. Returns it unchanged if it fits.
async function fitImage(img, maxW, maxH) {
  if (img.w <= maxW && img.h <= maxH) return { ...img, scaled: false };
  const s = Math.min(maxW / img.w, maxH / img.h);
  const w = Math.max(1, Math.round(img.w * s)), h = Math.max(1, Math.round(img.h * s));
  const bmp = await createImageBitmap(new ImageData(img.data, img.w, img.h), { resizeWidth: w, resizeHeight: h, resizeQuality: 'high' });
  const c = new OffscreenCanvas(w, h);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0);
  bmp.close();
  return { w, h, data: ctx.getImageData(0, 0, w, h).data, scaled: true };
}

// Put pixels on a new layer above the active one, centered in the view (or at x, y).
async function addImageLayer(img, name, label, at = null) {
  const fit = await fitImage(img, engine.width, engine.height);
  let x, y;
  if (at && !fit.scaled) {
    ({ x, y } = at);
  } else {
    const c = viewport.centerDoc();
    x = Math.round(Math.min(Math.max(c.x - fit.w / 2, 0), engine.width - fit.w));
    y = Math.round(Math.min(Math.max(c.y - fit.h / 2, 0), engine.height - fit.h));
  }
  compoundEdit(label, () => {
    const id = engine.createLayer();
    engine.writePixels(id, x, y, fit.w, fit.h, fit.data);
    insertLayerAboveActive({ id, name, visible: true, opacity: 1, blend: 0 });
    engine.deselect();
  });
  if (fit.scaled) flash(`The image was larger than the canvas, so it was scaled to ${fit.w} × ${fit.h} to fit`);
}

async function placeImage(file) {
  if (!file) return;
  cancelInteractions();
  try {
    await addImageLayer(await decodeImage(file.bytes), baseName(file.name), 'Place Image');
  } catch (err) {
    flash(`Couldn't place ${file.name}: ${err.message}`);
  }
}

/* ---- Clipboard ---- */

let clip = null; // { x, y, w, h, data, docW, docH } — our own copy keeps exact alpha and position

function trimToContent(data, w, h) {
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      if (data[(y * w + x) * 4 + 3]) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
  if (x1 < 0) return null;
  const tw = x1 - x0 + 1, th = y1 - y0 + 1;
  const out = new Uint8ClampedArray(tw * th * 4);
  for (let y = 0; y < th; y++) out.set(data.subarray(((y0 + y) * w + x0) * 4, ((y0 + y) * w + x0 + tw) * 4), y * tw * 4);
  return { x: x0, y: y0, w: tw, h: th, data: out };
}

async function writeSystemClipboard(c) {
  if (!api.writeClipboardImage) return;
  try {
    const cv = new OffscreenCanvas(c.w, c.h);
    cv.getContext('2d').putImageData(new ImageData(c.data, c.w, c.h), 0, 0);
    const blob = await cv.convertToBlob({ type: 'image/png' });
    await api.writeClipboardImage(new Uint8Array(await blob.arrayBuffer()));
  } catch {
    /* the internal clipboard still works */
  }
}

function copyPixels({ merged = false, cut = false } = {}) {
  if (cut && !requireVisibleLayer()) return;
  if (merged) viewport.flush();
  const sel = engine.hasSelection;
  const area = sel ? engine.selectionBounds() : { x: 0, y: 0, w: engine.width, h: engine.height };
  if (!area) return flash('Nothing is selected');
  const raw = engine.readRect(merged ? -1 : state.active, area.x, area.y, area.w, area.h, sel);
  const t = trimToContent(raw, area.w, area.h);
  if (!t) return flash('The selected area is empty');
  clip = { x: area.x + t.x, y: area.y + t.y, w: t.w, h: t.h, data: t.data, docW: engine.width, docH: engine.height };
  writeSystemClipboard(clip);
  if (cut) pixelEdit('Cut', () => engine.clear(state.active));
  flash(`${cut ? 'Cut' : 'Copied'} ${t.w} × ${t.h} px`);
}

// The image another app put on the system clipboard: { w, h, data, name } or { error } or null.
async function readSystemImage() {
  if (!api.readClipboardImage) return null;
  try {
    const r = await api.readClipboardImage();
    if (!r) return null;
    const img = await decodeImage(r.bytes ?? r);
    // Some Windows apps hand over 32-bit bitmaps whose alpha is all zero: treat those as opaque.
    let anyAlpha = false;
    for (let i = 3; i < img.data.length; i += 4) if (img.data[i]) { anyAlpha = true; break; }
    if (!anyAlpha) for (let i = 3; i < img.data.length; i += 4) img.data[i] = 255;
    return { ...img, name: r.name ?? 'Pasted Image' };
  } catch (err) {
    return { error: err?.message ?? String(err) };
  }
}

// Is the system clipboard image the one Strata itself copied? (Same size and the same pixels,
// allowing for the clipboard dropping transparency on the way through Windows.)
function isOwnCopy(img, c) {
  if (!c || img.w !== c.w || img.h !== c.h) return false;
  const n = c.w * c.h, step = Math.max(1, Math.floor(n / 600));
  for (let p = 0; p < n; p += step) {
    const i = p * 4;
    if (c.data[i + 3] < 250) continue;
    if (img.data[i + 3] < 250) return false;
    for (let k = 0; k < 3; k++) if (Math.abs(img.data[i + k] - c.data[i + k]) > 4) return false;
  }
  return true; // nothing opaque to compare: the size match has to do
}

async function paste(inPlace = false) {
  cancelInteractions();
  let c = clip;
  const sys = await readSystemImage();
  if (sys?.w && !isOwnCopy(sys, c)) c = { x: null, y: null, w: sys.w, h: sys.h, data: sys.data };
  if (!c) {
    if (sys?.error) return flash(`Couldn't read the image on the clipboard: ${sys.error}`);
    return flash('There is no image on the clipboard to paste');
  }
  const sameDoc = c.x !== null && c.docW === engine.width && c.docH === engine.height;
  const at = c.x !== null && (inPlace || sameDoc) ? { x: c.x, y: c.y } : null;
  try {
    await addImageLayer({ w: c.w, h: c.h, data: c.data }, `Layer ${++state.layerCounter}`, 'Paste', at);
  } catch (err) {
    flash(`Couldn't paste: ${err.message}`);
  }
}

// File > New from Clipboard: a document the size of the clipboard image.
async function newFromClipboard() {
  cancelInteractions();
  const sys = await readSystemImage();
  const c = sys?.w ? sys : clip;
  if (!c) return flash(sys?.error ? `Couldn't read the image on the clipboard: ${sys.error}` : 'There is no image on the clipboard');
  const cv = new OffscreenCanvas(c.w, c.h);
  cv.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(c.data), c.w, c.h), 0, 0);
  const bytes = new Uint8Array(await (await cv.convertToBlob({ type: 'image/png' })).arrayBuffer());
  await openInTab({ name: 'Pasted Image.png', path: null, bytes });
}

function layerVia(cut) {
  if (!engine.hasSelection) {
    if (cut) return flash('Layer via Cut needs a selection');
    return duplicateLayer();
  }
  const src = activeLayer();
  if (cut && !requireVisibleLayer()) return;
  compoundEdit(cut ? 'Layer via Cut' : 'Layer via Copy', () => {
    const id = engine.createLayer();
    engine.extractSelection(src.id, id, cut);
    insertLayerAboveActive({ id, name: `Layer ${++state.layerCounter}`, visible: true, opacity: src.opacity, blend: src.blend });
  });
}

async function saveDocument(saveAs = false) {
  cancelInteractions();
  let bytes;
  try {
    flash('Saving…');
    syncFrameFromLayers();
    bytes = await encodeProject(engine, state.layers, { paths: state.paths, guides: state.guides, ppi: state.ppi, anim: animForSave(), links: state.links });
  } catch (err) {
    flash(`Couldn't save: ${err.message}`);
    return false;
  }
  const res = !saveAs && state.filePath
    ? await api.saveFile(state.filePath, bytes)
    : await api.saveAs(bytes, `${state.docName}.strata`, 'project');
  if (!res) {
    flash('');
    return false;
  }
  state.filePath = res.path;
  state.docName = baseName(res.name);
  savedEntry = history.entries[history.index - 1] ?? null;
  updateDirty();
  activeDoc.linksChanged = false;
  updateDirty();
  recoveryForget(activeDoc);
  rememberThumb();
  if (state.links?.length) updateLinks({ reason: 'save' });
  flash(`Saved ${res.name} (${(bytes.length / 1048576).toFixed(1)} MB)`);
  return true;
}

async function exportPsdFile() {
  cancelInteractions();
  try {
    viewport.upload(engine.compositeAll());
    const bytes = exportPsd(engine, state.layers);
    const saved = await api.saveAs(bytes, `${state.docName}.psd`, 'psd');
    const skipped = exportPsd.skipped ?? [];
    if (saved) flash(skipped.length ? `Exported ${saved.name} — Photoshop has no equivalent for ${skipped.join(', ')}, so ${skipped.length === 1 ? 'it was' : 'they were'} left out (the flattened preview in the PSD still shows ${skipped.length === 1 ? 'it' : 'them'})` : `Exported ${saved.name}`);
  } catch (err) {
    flash(`Couldn't export the PSD: ${err.message}`);
  }
}

async function exportPng() {
  cancelInteractions();
  const saved = await api.saveAs(await documentBytes('png'), `${state.docName}.png`, 'png');
  if (saved) flash(`Exported ${saved.name}`);
}

// The current document as a file: 'png' | 'jpeg' | 'psd' | 'strata'.
async function documentBytes(format, quality = 90) {
  viewport.upload(engine.compositeAll());
  if (format === 'psd') return exportPsd(engine, state.layers);
  if (format === 'strata') { syncFrameFromLayers(); return encodeProject(engine, state.layers, { paths: state.paths, guides: state.guides, ppi: state.ppi, anim: animForSave(), links: state.links }); }
  let canvas = viewport.docCanvas;
  if (format === 'jpeg') { // JPEG has no transparency: put it on white
    canvas = document.createElement('canvas');
    canvas.width = engine.width;
    canvas.height = engine.height;
    const c = canvas.getContext('2d');
    c.fillStyle = '#fff';
    c.fillRect(0, 0, canvas.width, canvas.height);
    c.drawImage(viewport.docCanvas, 0, 0);
  }
  const blob = await new Promise((res) => canvas.toBlob(res, format === 'jpeg' ? 'image/jpeg' : 'image/png', quality / 100));
  return new Uint8Array(await blob.arrayBuffer());
}

const isDirty = () => (history.entries[history.index - 1] ?? null) !== savedEntry || !!activeDoc?.linksChanged;

// Resolves true when it's OK to throw the current document away.
async function confirmDiscard() {
  if (!isDirty()) return true;
  const choice = await api.confirmUnsaved(state.docName); // 0 save, 1 don't save, 2 cancel
  if (choice === 0) return saveDocument();
  return choice === 1;
}

function updateDirty() {
  if (!viewport) return;
  api.setDirty(isDirty(), state.docName);
  updateTitle();
}

function updateTitle() {
  api.setTitle(`${state.docName}${isDirty() ? ' *' : ''} @ ${Math.round(viewport.zoom * 100)}% — Strata`);
  renderTabs();
}

/* ---------------------------------------------------------------- */
/* Document tabs                                                     */
/* ---------------------------------------------------------------- */

// Every open document has its own engine (its own wasm heap), history and document state.
// Only the active one is wired to the globals `engine`, `history`, `savedEntry` and the
// document fields of `state`; switching tabs parks one and wires up the other.

const escapeHtml = (t) => String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const DOC_KEYS = ['docName', 'guides', 'ppi', 'filePath', 'firstLabel', 'layers', 'active', 'paths', 'activePath',
  'cloneSource', 'cloneOffset', 'layerCounter', 'maskEdit', 'viewMask', 'anim', 'docTarget', 'links'];
const docs = [];        // [{ id, engine, history, savedEntry, state, view, pathIdSeq, groupCounter, recovery }]
let activeDoc = null;
let docSeq = 0;
let tabBusy = false;

const newHistory = () => new History(() => { renderHistory(); updateDirty(); if (animOn() && timelineOpen) scheduleThumbs(); recoveryTouched(); onion.version++; if (onion.on) scheduleOnion(); linkTouched(); });
const docDirty = (d) => d === activeDoc ? isDirty() : (d.history.entries[d.history.index - 1] ?? null) !== d.savedEntry || !!d.linksChanged;
const docName = (d) => d === activeDoc ? state.docName : d.state.docName;
const docFile = (d) => d === activeDoc ? state.filePath : d.state.filePath;
const anyDirty = () => docs.some(docDirty);

// A blank, untouched Untitled document: opening something replaces it instead of adding a tab.
const isPristine = (d) => !!d.pristine && (d === activeDoc ? history : d.history).entries.length === 0;

function parkDoc() {
  const d = activeDoc;
  if (!d) return;
  stopPlayback(false);
  cancelInteractions();
  cropBox = null;
  d.engine = engine;
  d.history = history;
  d.savedEntry = savedEntry;
  d.state = Object.fromEntries(DOC_KEYS.map((k) => [k, state[k]]));
  d.view = viewport.getView();
  d.animSave = animForSave();
  d.timelineOpen = timelineOpen;
  d.pathIdSeq = pathIdSeq;
  d.groupCounter = groupCounter;
}

function wireDoc(d) {
  activeDoc = d;
  engine = d.engine;
  history = d.history;
  savedEntry = d.savedEntry;
  Object.assign(state, d.state);
  pathIdSeq = d.pathIdSeq;
  groupCounter = d.groupCounter;
  viewport.engine = engine;
}

// Show the parked document: everything on screen is rebuilt from its state.
function showDoc(d, view = d.view) {
  wireDoc(d);
  pathSel = null;
  penOpen = null;
  adjustSent.clear();
  fxRendered.clear();
  frameThumbs.length = 0;
  lastSelVersion = -1;
  viewport.onion = null;
  onion.key = '';
  syncEngineLayers();
  viewport.attachDocument(view);
  renderLayers();
  renderPaths();
  renderTimeline();
  const tl = d.timelineOpen ?? animOn(); // each tab remembers whether its timeline was showing
  if (tl !== timelineOpen) showTimeline(tl);
  renderHistory();
  updateDirty();
  rulers?.draw();
  $('#status-size').textContent = `${engine.width} × ${engine.height} px`;
}

function switchDoc(i) {
  const d = typeof i === 'object' ? i : docs[(i + docs.length) % docs.length];
  if (!d || d === activeDoc || tabBusy) return;
  parkDoc();
  showDoc(d);
}

// Make a new, empty tab with its own engine and make it current. The caller then fills it
// (newDocument / openBytes). Returns the tab.
async function newTab() {
  tabBusy = true;
  try {
    // Start the new engine (and give it a document) before touching the current tab: nothing on
    // screen may draw from an engine that has no document yet.
    const e = await loadEngine();
    e.newDocument(1, 1);
    parkDoc();
    const d = { id: ++docSeq };
    docs.splice(docs.indexOf(activeDoc) + 1, 0, d);
    d.engine = e;
    d.history = newHistory();
    d.savedEntry = null;
    d.state = {
      ...activeDoc.state, layers: [], active: null, paths: [], activePath: null, guides: [], cloneSource: null, cloneOffset: null,
      anim: null, docTarget: null, links: [], maskEdit: false, viewMask: false,
    };
    d.pathIdSeq = 1;
    d.groupCounter = 0;
    wireDoc(d);
    if (timelineOpen) showTimeline(false);
    return d;
  } finally {
    tabBusy = false;
  }
}

// Where a new or opened document goes: the current tab if it's a blank Untitled, else a new one.
async function targetTab() {
  if (isPristine(activeDoc)) { activeDoc.pristine = false; return activeDoc; }
  return newTab();
}

// Open a file in its own tab (or switch to it if it's already open).
async function openInTab(file) {
  const open = file.path && docs.find((d) => docFile(d) === file.path);
  if (open) { switchDoc(open); return true; }
  const before = activeDoc, reuse = isPristine(activeDoc);
  const d = await targetTab();
  let ok = false;
  try {
    ok = await openBytes(file);
  } catch (err) {
    flash(`Couldn't open ${file.name}: ${err.message}`);
  }
  if (!ok && !reuse) await closeDoc(d, { force: true, back: before });
  if (!ok && reuse) d.pristine = true;
  if (ok) { hideHome(); if (file.path) setTimeout(rememberThumb, 300); }
  return ok;
}

async function closeDoc(d = activeDoc, { force = false, back = null } = {}) {
  if (tabBusy) return false;
  if (d !== activeDoc) switchDoc(d);
  if (!force && !(await confirmDiscard())) return false;
  recoveryForget(d);
  const i = docs.indexOf(d);
  if (docs.length === 1) {
    // the last tab: start over with a blank document (and the Home screen)
    newDocument(1920, 1080);
    activeDoc.pristine = true;
    showHome();
    return true;
  }
  stopPlayback(false);
  cancelInteractions();
  docs.splice(i, 1);
  history.reset();
  engine.dispose?.();
  activeDoc = null;
  showDoc(back && docs.includes(back) ? back : docs[Math.min(i, docs.length - 1)]);
  return true;
}

// Closing the window: ask about each unsaved tab in turn.
async function closeAll({ quitting = false } = {}) {
  for (const d of [...docs]) {
    if (!docDirty(d)) continue;
    switchDoc(d);
    if (!(await confirmDiscard())) return false;
  }
  if (quitting) {
    clearTimeout(recoveryTimer);
    recoveryTimer = null;
    try { await recoveryClearAll(); } catch { /* still close */ }
    api.closeWindow();
    return true;
  }
  for (const d of [...docs].reverse()) await closeDoc(d, { force: true });
  return true;
}

function renderTabs() {
  const bar = $('#doc-tabs');
  if (!bar || !activeDoc) return;
  bar.innerHTML = docs.map((d) => {
    const name = docName(d), dirty = docDirty(d);
    const size = d === activeDoc ? `${engine.width} × ${engine.height}` : d.engine ? `${d.engine.width} × ${d.engine.height}` : '';
    return `<div class="doc-tab${d === activeDoc ? ' active' : ''}" data-doc="${d.id}" draggable="true" title="${escapeHtml(docFile(d) ?? name)}${size ? ` — ${size} px` : ''}">
      <span class="doc-tab-name">${escapeHtml(name)}</span>${dirty ? '<span class="doc-tab-dirty" title="Unsaved changes">●</span>' : ''}
      <button class="doc-tab-close" data-close="${d.id}" title="Close (Ctrl+W)" aria-label="Close ${escapeHtml(name)}">×</button></div>`;
  }).join('') + '<button class="doc-tab-new" title="New document (Ctrl+N)" aria-label="New document">+</button>';
}

function bindTabs() {
  const bar = $('#doc-tabs');
  const byId = (id) => docs.find((d) => d.id === Number(id));
  bar.addEventListener('mousedown', (e) => {
    const tab = e.target.closest('.doc-tab');
    if (!tab) return;
    if (e.button === 1) { e.preventDefault(); closeDoc(byId(tab.dataset.doc)); return; } // middle-click closes
    if (e.button === 0 && !e.target.closest('.doc-tab-close')) switchDoc(byId(tab.dataset.doc));
  });
  bar.addEventListener('click', (e) => {
    const close = e.target.closest('[data-close]');
    if (close) { e.stopPropagation(); closeDoc(byId(close.dataset.close)); return; }
    if (e.target.closest('.doc-tab-new')) runCommand('new');
  });
  bar.addEventListener('auxclick', (e) => { if (e.button === 1) e.preventDefault(); });
  bar.addEventListener('contextmenu', (e) => {
    const tab = e.target.closest('.doc-tab');
    if (!tab) return;
    e.preventDefault();
    const d = byId(tab.dataset.doc);
    showMenu(e.clientX, e.clientY, [
      { label: 'Close', run: () => closeDoc(d) },
      { label: 'Close Others', disabled: docs.length < 2, run: async () => { switchDoc(d); for (const o of docs.filter((x) => x !== d)) if (!(await closeDoc(o))) return; } },
      { label: 'Close All', run: () => closeAll() },
      { sep: true },
      { label: 'Duplicate', run: async () => { switchDoc(d); await duplicateDocument(); } },
      ...(docFile(d) ? [{ label: 'Show File Path', run: () => flash(docFile(d)) }] : []),
    ]);
  });
  // drag to reorder
  let dragging = null;
  bar.addEventListener('dragstart', (e) => {
    const tab = e.target.closest('.doc-tab');
    if (!tab) return;
    dragging = byId(tab.dataset.doc);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/x-strata-tab', String(dragging.id));
  });
  bar.addEventListener('dragover', (e) => {
    if (!dragging) return;
    e.preventDefault();
    const tab = e.target.closest('.doc-tab');
    if (!tab) return;
    const over = byId(tab.dataset.doc);
    if (!over || over === dragging) return;
    const r = tab.getBoundingClientRect();
    docs.splice(docs.indexOf(dragging), 1);
    docs.splice(docs.indexOf(over) + (e.clientX > r.left + r.width / 2 ? 1 : 0), 0, dragging);
    renderTabs();
  });
  bar.addEventListener('dragend', () => { dragging = null; renderTabs(); });
  bar.addEventListener('wheel', (e) => { bar.scrollLeft += e.deltaY; }, { passive: true });
}

// Image > Duplicate: a copy of the whole document in a new tab.
async function duplicateDocument() {
  cancelInteractions();
  syncFrameFromLayers();
  const bytes = await encodeProject(engine, state.layers, { paths: state.paths, guides: state.guides, ppi: state.ppi, anim: animForSave() });
  const name = `${state.docName} copy`;
  await newTab();
  if (await openBytes({ name: `${name}.strata`, path: null, bytes })) { state.docName = name; history.entries.length || renderHistory(); updateDirty(); }
}

/* ---------------------------------------------------------------- */
/* Command search (Ctrl+K) and keyboard shortcuts (Ctrl+/)           */
/* ---------------------------------------------------------------- */

const prettyAccel = (a) => (a ? a.replace(/CmdOrCtrl|CommandOrControl/g, 'Ctrl').replace(/\+/g, ' + ').replace(/Plus/g, '+') : '');

// Everything searchable: menu commands (from the app menu), tools, motions and templates.
async function commandEntries() {
  const menu = (await api.menuCommands?.()) ?? [];
  const out = menu.filter((m) => m.enabled !== false && !['command-search', 'close-request'].includes(m.id)).map((m) => ({
    kind: 'menu', label: m.label.replace(/…$/, ''), where: m.path.join(' › '), accel: prettyAccel(m.accel), run: () => runCommand(m.id),
  }));
  for (const [id, t] of Object.entries(TOOLS)) {
    out.push({ kind: 'tool', label: `${t.name} tool`, where: 'Tools', accel: TOOL_KEYS[id] ?? '', run: () => { hideHome(); selectTool(id); } });
  }
  for (const [id, m] of Object.entries(MOTIONS)) out.push({ kind: 'motion', label: `Animate: ${m.name}`, where: 'Layer › Animate', accel: '', run: () => animateLayerDialog(id) });
  for (const t of TEMPLATES) out.push({ kind: 'template', label: `New from Template: ${t.name}`, where: `Home · ${t.w} × ${t.h}`, accel: '', run: () => newFromTemplate(t.id) });
  return out;
}

// Simple ranking: every word must appear; earlier and word-start matches in the label win.
function rankCommands(list, q) {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return list.slice(0, 60);
  const scored = [];
  for (const e of list) {
    const label = e.label.toLowerCase(), hay = `${label} ${e.where.toLowerCase()}`;
    let score = 0, ok = true;
    for (const w of words) {
      const i = hay.indexOf(w);
      if (i < 0) { ok = false; break; }
      score += i < label.length ? (i === 0 ? 0 : /\W/.test(label[i - 1]) ? 2 : 5) : 10;
    }
    if (ok) scored.push([score + label.length / 100, e]);
  }
  return scored.sort((a, b) => a[0] - b[0]).slice(0, 60).map((x) => x[1]);
}

const palette = { entries: [], shown: [], sel: 0 };

async function openPalette() {
  const dlg = $('#palette');
  if (dlg.open) return;
  palette.entries = await commandEntries();
  $('#palette-input').value = '';
  renderPalette();
  dlg.showModal();
  $('#palette-input').focus();
}

function renderPalette() {
  palette.shown = rankCommands(palette.entries, $('#palette-input').value);
  palette.sel = Math.min(palette.sel, Math.max(0, palette.shown.length - 1));
  $('#palette-list').innerHTML = palette.shown.length
    ? palette.shown.map((e, i) => `<li role="option" data-i="${i}" class="${i === palette.sel ? 'sel' : ''}"><span class="pl-label">${escapeHtml(e.label)}</span>
        <span class="pl-where">${escapeHtml(e.where)}</span>${e.accel ? `<kbd>${escapeHtml(e.accel)}</kbd>` : ''}</li>`).join('')
    : '<li class="pl-none">No matching commands</li>';
  $('#palette-list').querySelector('.sel')?.scrollIntoView({ block: 'nearest' });
}

function runPalette(i = palette.sel) {
  const e = palette.shown[i];
  if (!e) return;
  $('#palette').close();
  setTimeout(() => e.run(), 0); // after the dialog has closed (commands check for open dialogs)
}

async function openShortcuts() {
  const dlg = $('#shortcuts');
  if (dlg.open) return;
  const menu = (await api.menuCommands?.()) ?? [];
  const groups = new Map();
  groups.set('Tools', Object.entries(TOOLS).map(([id, t]) => [t.name, TOOL_KEYS[id] ?? '']).filter((x) => x[1])
    .concat([['Switch grouped tools', 'Shift + tool key'], ['Pan', 'Space + drag'], ['Brush size', '[ and ]'], ['Swap colors', 'X'], ['Default colors', 'D']]));
  for (const m of menu) {
    if (!m.accel) continue;
    const g = m.path[0] ?? 'Other';
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push([[...m.path.slice(1), m.label.replace(/…$/, '')].join(' › '), prettyAccel(m.accel)]);
  }
  groups.set('Timeline and tabs', [['Play / stop (timeline focused)', 'Space'], ['Next / previous document', 'Ctrl + Tab / Ctrl + Shift + Tab'], ['Close a tab', 'Middle-click the tab']]);
  $('#shortcuts-body').innerHTML = [...groups].map(([g, rows]) => `<section><h4>${escapeHtml(g)}</h4><dl>${rows.map(([a, k]) =>
    `<div><dt>${escapeHtml(a)}</dt><dd><kbd>${escapeHtml(k)}</kbd></dd></div>`).join('')}</dl></section>`).join('');
  $('#shortcuts-filter').value = '';
  dlg.showModal();
  $('#shortcuts-filter').focus();
}

function bindPalette() {
  const input = $('#palette-input');
  input.addEventListener('input', () => { palette.sel = 0; renderPalette(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); palette.sel = Math.min(palette.shown.length - 1, palette.sel + 1); renderPalette(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); palette.sel = Math.max(0, palette.sel - 1); renderPalette(); }
    else if (e.key === 'Enter') { e.preventDefault(); runPalette(); }
  });
  $('#palette-list').addEventListener('mousemove', (e) => {
    const li = e.target.closest('[data-i]');
    if (li && Number(li.dataset.i) !== palette.sel) { palette.sel = Number(li.dataset.i); renderPalette(); }
  });
  $('#palette-list').addEventListener('click', (e) => { const li = e.target.closest('[data-i]'); if (li) runPalette(Number(li.dataset.i)); });
  $('#palette').addEventListener('click', (e) => {
    if (e.target === $('#palette')) $('#palette').close(); // click outside
    if (e.target.closest('[data-palette-shortcuts]')) { $('#palette').close(); openShortcuts(); }
  });
  $('#shortcuts').addEventListener('click', (e) => { if (e.target === $('#shortcuts') || e.target.closest('[data-close-shortcuts]')) $('#shortcuts').close(); });
  $('#shortcuts-filter').addEventListener('input', (e) => {
    const q = e.target.value.toLowerCase();
    $('#shortcuts-body').querySelectorAll('section').forEach((sec) => {
      let any = false;
      sec.querySelectorAll('dl > div').forEach((row) => { const hit = !q || row.textContent.toLowerCase().includes(q); row.hidden = !hit; any ||= hit; });
      sec.hidden = !any;
    });
  });
}

/* ---------------------------------------------------------------- */
/* Strata Link: Send to Metrr Studio / Cutline                       */
/* ---------------------------------------------------------------- */

// A linked graphic is a PNG (or an animated PNG for animations) plus a small JSON manifest in a
// shared folder that Metrr Studio and Cutline watch (%APPDATA%\resrge-link). Strata rewrites the
// file when you save — or a moment after each change, in "live" mode — and the other app reloads
// it. The links live in the .strata file, so reopening the document keeps them updating.

const LINK_TARGETS = { metrr: 'Metrr Studio', cutline: 'Cutline' };
const linkState = { timer: 0, busy: false, again: false };

function linkTouched() {
  if (!state.links?.some((l) => l.mode === 'live')) return;
  clearTimeout(linkState.timer);
  linkState.timer = setTimeout(() => updateLinks({ reason: 'live', only: 'live' }), 1200);
}

// The picture a link carries: the document as it looks (every frame for an animation).
async function linkPayload() {
  if (animOn() && state.anim.frames.length > 1) {
    const frames = renderFrames();
    const bytes = await encodeApng(frames, engine.width, engine.height, { loop: 0 });
    return { bytes, animated: true, frames: frames.length, durationMs: frames.reduce((t, f) => t + f.delay, 0) };
  }
  viewport.flush();
  const bytes = await pngBytes({ data: engine.outputPixels().slice(), w: engine.width, h: engine.height });
  return { bytes, animated: false, frames: 1, durationMs: 0 };
}

async function writeLink(link, payload) {
  link.rev = (link.rev ?? 0) + 1;
  const manifest = {
    version: 1, id: link.id, name: link.name, source: 'strata', target: link.target,
    width: engine.width, height: engine.height, animated: payload.animated, frames: payload.frames, durationMs: payload.durationMs, loop: true,
    strataFile: state.filePath ?? null, rev: link.rev, updated: new Date().toISOString(),
  };
  return api.linkWrite(link.id, manifest, payload.bytes);
}

async function updateLinks({ only = null, reason = 'manual' } = {}) {
  if (!api.linkWrite) return;
  const links = (state.links ?? []).filter((l) => !only || l.mode === only);
  if (!links.length) return;
  if (linkState.busy) { linkState.again = true; return; }
  if (drag || tf || textEdit) { linkTouched(); return; } // mid-edit: try again in a moment
  linkState.busy = true;
  const e = engine;
  try {
    const payload = await linkPayload();
    if (engine !== e) return; // switched tabs while rendering
    for (const l of links) await writeLink(l, payload);
    if (reason === 'manual') flash(`Updated ${links.length} linked graphic${links.length === 1 ? '' : 's'}`);
  } catch (err) {
    flash(`Couldn't update the linked graphic: ${err.message}`);
  } finally {
    linkState.busy = false;
    if (linkState.again) { linkState.again = false; linkTouched(); }
  }
}

async function sendToApp(target) {
  cancelInteractions();
  stopPlayback(false);
  if (!api.linkWrite) return flash('Sending to other apps works in the Strata desktop app');
  const app = LINK_TARGETS[target];
  const existing = (state.links ?? []).find((l) => l.target === target);
  const v = await askForm({
    title: `Send to ${app}`,
    values: { name: existing?.name ?? state.docName, mode: existing?.mode ?? 'save' },
    build: (box, values) => {
      const moving = animOn() && state.anim.frames.length > 1;
      box.innerHTML = `<div class="form-grid">
          <span>Name in ${app}</span><input type="text" data-k="name" maxlength="80">
          <span>Keep it updated</span><select data-k="mode">
            <option value="save">When I save in Strata</option>
            <option value="live">Live — a moment after every change</option>
            <option value="once">No — send a copy once</option></select>
        </div>
        <div class="form-note">${engine.width} × ${engine.height}, ${moving ? `animated (${state.anim.frames.length} frames, sent as an animated PNG)` : 'transparent PNG'}.
          ${target === 'metrr' ? 'In Metrr Studio it shows up under Sources › Strata graphics: add it to any scene.' : 'In Cutline it shows up in the Media bin under Strata: drag it onto the timeline.'}
          Edits you make here then appear there by themselves.</div>
        ${existing ? '<div class="form-note">This document is already linked — sending again updates that link.</div>' : ''}`;
      bindValues(box, values);
    },
  });
  if (!v) return;
  const name = (v.name || state.docName).trim().slice(0, 80) || state.docName;
  let link = existing;
  if (v.mode === 'once') link = { id: crypto.randomUUID(), target, name, mode: 'once' };
  else if (link) Object.assign(link, { name, mode: v.mode });
  else {
    link = { id: crypto.randomUUID(), target, name, mode: v.mode };
    state.links = [...(state.links ?? []), link];
  }
  try {
    await writeLink(link, await linkPayload());
    updateDirty();
    if (link.mode !== 'once') { activeDoc.linksChanged = true; }
    flash(link.mode === 'once' ? `Sent a copy of “${name}” to ${app}`
      : `Sent “${name}” to ${app} — it updates ${link.mode === 'live' ? 'as you edit' : 'every time you save'}${state.filePath ? '' : ' (save this document so the link survives closing it)'}`);
  } catch (err) {
    flash(`Couldn't send it: ${err.message}`);
  }
}

async function linksDialog() {
  const links = state.links ?? [];
  if (!links.length) return flash('This document isn’t linked to anything yet — use File › Send to Metrr Studio or Send to Cutline');
  await askForm({
    title: 'Linked Graphics',
    values: {},
    build: (box) => {
      const render = () => {
        box.innerHTML = `<div class="link-list">${(state.links ?? []).map((l) => `<div class="link-row" data-id="${l.id}">
            <div><b>${escapeHtml(l.name)}</b><span class="home-card-meta">${LINK_TARGETS[l.target]} · ${l.mode === 'live' ? 'live' : 'updates when you save'}</span></div>
            <button type="button" data-act="update">Update now</button><button type="button" data-act="mode">${l.mode === 'live' ? 'Only on save' : 'Make live'}</button>
            <button type="button" data-act="unlink" class="ghost">Stop linking</button></div>`).join('') || '<div class="form-note">No links left.</div>'}</div>
          <div class="form-note">Stopping a link leaves the last version in the other app; it just won't change any more.
            <button type="button" data-act="folder" class="ghost">Show the link folder</button></div>`;
      };
      box.addEventListener('click', async (e) => {
        const b = e.target.closest('[data-act]');
        if (!b) return;
        const id = b.closest('[data-id]')?.dataset.id, link = state.links.find((l) => l.id === id);
        if (b.dataset.act === 'folder') return api.linkReveal?.();
        if (!link) return;
        if (b.dataset.act === 'update') await writeLink(link, await linkPayload());
        if (b.dataset.act === 'mode') link.mode = link.mode === 'live' ? 'save' : 'live';
        if (b.dataset.act === 'unlink') { state.links = state.links.filter((l) => l !== link); await api.linkForget?.(link.id); }
        activeDoc.linksChanged = true;
        updateDirty();
        render();
      });
      render();
    },
  });
}

/* ---------------------------------------------------------------- */
/* Crash recovery                                                    */
/* ---------------------------------------------------------------- */

// Unsaved documents are written to the app's recovery folder about half a minute after they
// change (and again after later changes). A clean exit or closing the document deletes the copy;
// copies left over at startup came from a session that ended badly, and Home offers them back.

const RECOVERY_DELAY = 30000;
let recoveryTimer = null;
let recoveryBusy = false;

function recoveryTouched() {
  if (!activeDoc || !api.recoveryWrite) return;
  activeDoc.recoveryDirty = true;
  recoveryTimer ??= setTimeout(recoverySave, RECOVERY_DELAY);
}

async function recoverySave() {
  recoveryTimer = null;
  if (recoveryBusy) return;
  if (drag || tfPending || textEdit) { recoveryTimer = setTimeout(recoverySave, 5000); return; } // mid-edit: soon
  recoveryBusy = true;
  try {
    for (const d of [...docs]) {
      if (!d.recoveryDirty) continue;
      d.recoveryDirty = false;
      if (!docDirty(d)) { await api.recoveryDelete(d.id); continue; }
      const active = d === activeDoc;
      const st = active ? state : d.state;
      const e = active ? engine : d.engine;
      const anim = active ? animForSave() : d.animSave ?? null;
      const bytes = await encodeProject(e, st.layers, { paths: st.paths, guides: st.guides, ppi: st.ppi, anim, links: st.links });
      if (!docs.includes(d)) continue; // closed while encoding
      await api.recoveryWrite(d.id, { name: st.docName, filePath: st.filePath, width: e.width, height: e.height }, bytes);
    }
  } catch (err) {
    console.warn('Autosave failed:', err);
  } finally {
    recoveryBusy = false;
  }
}

function recoveryForget(d) {
  d.recoveryDirty = false;
  api.recoveryDelete?.(d.id);
}

const recoveryClearAll = () => api.recoveryClear?.();

async function restoreRecovered(item) {
  const bytes = await api.recoveryRead(item.base);
  if (!bytes) return false;
  const name = item.meta.name || 'Recovered';
  const ok = await openInTab({ name: `${name}.strata`, path: null, bytes: new Uint8Array(bytes) });
  if (!ok) return false;
  state.docName = `${name} (recovered)`;
  savedEntry = { recovered: true }; // never matches: it shows as unsaved until you save it
  updateDirty();
  recoveryTouched();
  await api.recoveryDiscard(item.base);
  flash(item.meta.filePath ? `Recovered — it was ${item.meta.filePath}. Save it to keep it.` : 'Recovered — save it to keep it');
  return true;
}

/* ---------------------------------------------------------------- */
/* Home screen                                                       */
/* ---------------------------------------------------------------- */

const HOME_COMMANDS = new Set(['home', 'new', 'open', 'new-from-clipboard', 'close-request', 'check-updates', 'about', 'release-notes', 'command-search', 'shortcuts']);
const HOME_PREF = 'strata.home.v1';
const homePrefs = (() => { try { return { onStart: true, group: 'stream', ...JSON.parse(localStorage.getItem(HOME_PREF) ?? '{}') }; } catch { return { onStart: true, group: 'stream' }; } })();
const saveHomePrefs = () => { try { localStorage.setItem(HOME_PREF, JSON.stringify(homePrefs)); } catch { /* storage off */ } };
const homeOpen = () => !$('#home').hidden;

async function showHome() {
  const home = $('#home');
  stopPlayback(false);
  cancelInteractions();
  home.hidden = false;
  document.body.classList.add('home');
  $('#home-on-start').checked = homePrefs.onStart;
  renderHomeTemplates();
  await renderHomeRecent();
  await renderHomeRecovered();
  home.querySelector('.home-main').scrollTop = 0;
}

function hideHome() {
  $('#home').hidden = true;
  document.body.classList.remove('home');
}

function renderHomeTemplates() {
  $('#home-groups').innerHTML = TEMPLATE_GROUPS.map(([id, label]) =>
    `<button data-group="${id}" class="${homePrefs.group === id ? 'on' : ''}">${label}</button>`).join('');
  const list = TEMPLATES.filter((t) => t.group === homePrefs.group);
  $('#home-templates').innerHTML = list.map((t) => `<button class="home-card" data-template="${t.id}" title="${t.w} × ${t.h} px">
      <canvas width="320" height="180"></canvas><span class="home-card-name">${escapeHtml(t.name)}</span><span class="home-card-meta">${t.w} × ${t.h}</span></button>`).join('');
  $('#home-templates').querySelectorAll('[data-template]').forEach((b) => drawTemplatePreview(TEMPLATES.find((t) => t.id === b.dataset.template), b.querySelector('canvas')));
}

async function renderHomeRecent() {
  const box = $('#home-recent');
  const list = (await api.recentList?.()) ?? [];
  $('#home-recent-wrap').hidden = !list.length;
  box.innerHTML = list.slice(0, 12).map((r) => `<button class="home-card recent${r.missing ? ' missing' : ''}" data-recent="${escapeHtml(r.path)}" title="${escapeHtml(r.path)}${r.missing ? ' (not found)' : ''}">
      <span class="home-thumb">${r.thumb ? `<img src="${r.thumb}" alt="">` : '<span class="home-thumb-none">No preview</span>'}</span>
      <span class="home-card-name">${escapeHtml(r.name)}</span><span class="home-card-meta">${r.missing ? 'Not found' : timeAgo(r.time)}</span></button>`).join('');
}

async function renderHomeRecovered() {
  const box = $('#home-recovered');
  const list = (await api.recoveryList?.()) ?? [];
  box.hidden = !list.length;
  if (!list.length) return;
  box.innerHTML = `<div class="home-rec-title"><b>Recovered documents</b> — Strata closed before these were saved.
      <button data-rec-all>Restore all</button></div>` + list.map((r, i) => `<div class="home-rec-row" data-rec="${i}">
      <span class="home-rec-name">${escapeHtml(r.meta.name ?? 'Untitled')}</span>
      <span class="home-card-meta">${r.meta.width ?? '?'} × ${r.meta.height ?? '?'} · autosaved ${timeAgo(r.meta.time)}</span>
      <button data-rec-open="${i}">Restore</button><button data-rec-drop="${i}" class="ghost">Discard</button></div>`).join('');
  box.recovered = list;
}

function timeAgo(t) {
  if (!t) return '';
  const s = (Date.now() - t) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  if (s < 86400 * 7) return `${Math.round(s / 86400)} d ago`;
  return new Date(t).toLocaleDateString();
}

// Build a template into the current (or a new) tab, as real, editable layers.
async function newFromTemplate(id) {
  const t = TEMPLATES.find((x) => x.id === id);
  if (!t) return;
  await targetTab();
  hideHome();
  const shapes = [], texts = [];
  newDocument(t.w, t.h, {
    name: t.name, firstLabel: 'New from Template', background: 'transparent',
    build: () => t.layers.map((L) => {
      const id = engine.createLayer();
      const node = pixelNode(id, L.name ?? (L.k === 'text' ? layerNameFor(L.content) : 'Layer'), {
        opacity: L.opacity ?? 1, fx: fxFrom(L.fx, DEFAULT_FX),
      });
      if (L.k === 'grad') engine.gradient(id, { x0: L.from[0], y0: L.from[1], x1: L.to[0], y1: L.to[1], type: 0, c0: [...rgbHex(L.c0), 255], c1: [...rgbHex(L.c1), 255], dither: true });
      else if (L.k === 'fill') engine.fill(id, rgbHex(L.color));
      else if (L.k === 'shape') {
        node.shape = { path: geoPath(L.geo), fill: L.fill ? rgbHex(L.fill) : null, stroke: L.stroke ? { color: rgbHex(L.stroke.color), width: L.stroke.width } : null };
        shapes.push(node);
      } else if (L.k === 'text') {
        node.text = textProps(L);
        texts.push(node);
      }
      return node;
    }),
  });
  for (const n of shapes) drawShapeLayer(n.id, n.shape);
  for (const n of texts) drawTextLayer(n.id, n.text);
  state.docTarget = t.target ?? null;
  if (t.target && TARGETS[t.target]?.animated) createAnimation();
  // pick the first text layer, so double-clicking the title (or the Type tool) edits it
  const first = texts[0] ?? state.layers[state.layers.length - 1];
  state.active = first.id;
  syncEngineLayers();
  viewport.flush();
  renderLayers();
  flash(texts.length ? `${t.name}: click any text with the Type tool (T) to change it` : `${t.name}: ${t.w} × ${t.h}, ready to draw`);
}

function bindHome() {
  const home = $('#home');
  $('#home-sizes').innerHTML = QUICK_SIZES.map(([label, w, h]) => `<button data-size="${w}x${h}">${label}</button>`).join('');
  home.addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.home === 'new') return runCommand('new');
    if (b.dataset.home === 'open') return runCommand('open');
    if (b.dataset.home === 'clipboard') return runCommand('new-from-clipboard');
    if (b.dataset.home === 'close') return hideHome();
    if (b.dataset.home === 'clear-recent') { await api.recentRemove?.(null); return renderHomeRecent(); }
    if (b.dataset.group) { homePrefs.group = b.dataset.group; saveHomePrefs(); return renderHomeTemplates(); }
    if (b.dataset.template) return newFromTemplate(b.dataset.template);
    if (b.dataset.size) {
      const [w, h] = b.dataset.size.split('x').map(Number);
      await targetTab();
      hideHome();
      newDocument(w, h, { ppi: w === 2550 ? 300 : 72 });
      return;
    }
    if (b.dataset.recent) {
      if (b.classList.contains('missing')) { await api.recentRemove?.(b.dataset.recent); flash('That file is gone — removed it from the list'); return renderHomeRecent(); }
      const f = await api.recentOpen?.(b.dataset.recent);
      if (!f) return flash('Couldn’t open that file');
      return openInTab(f);
    }
    const rec = $('#home-recovered').recovered ?? [];
    if (b.dataset.recOpen !== undefined) { await restoreRecovered(rec[Number(b.dataset.recOpen)]); return; }
    if (b.dataset.recDrop !== undefined) { await api.recoveryDiscard(rec[Number(b.dataset.recDrop)].base); return renderHomeRecovered(); }
    if (b.hasAttribute('data-rec-all')) { for (const r of rec) await restoreRecovered(r); }
  });
  home.addEventListener('contextmenu', (e) => {
    const card = e.target.closest('[data-recent]');
    if (!card) return;
    e.preventDefault();
    showMenu(e.clientX, e.clientY, [
      { label: 'Open', run: () => card.click() },
      { label: 'Remove from Recent', run: async () => { await api.recentRemove?.(card.dataset.recent); renderHomeRecent(); } },
      { label: 'Clear Recent', run: async () => { await api.recentRemove?.(null); renderHomeRecent(); } },
    ]);
  });
  $('#home-on-start').addEventListener('change', (e) => { homePrefs.onStart = e.target.checked; saveHomePrefs(); });
}

// A small picture of the document for the Home screen's Recent list.
function rememberThumb() {
  if (!state.filePath || !api.recentThumb || !viewport.docCanvas) return;
  const W = engine.width, H = engine.height, k = Math.min(1, 320 / W, 180 / H);
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(W * k));
  c.height = Math.max(1, Math.round(H * k));
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#2b2b30';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(viewport.docCanvas, 0, 0, c.width, c.height);
  api.recentThumb(state.filePath, c.toDataURL('image/jpeg', 0.8));
}

/* ---------------------------------------------------------------- */
/* Layers & history                                                  */
/* ---------------------------------------------------------------- */

/*
 * The layer tree: state.layers is the root list, bottom → top. Groups have
 * kind 'group' and their own `children` list (bottom → top); adjustment layers
 * have kind 'adjust' and `adj: { type, values }`. Everything else is pixels.
 */
const isGroup = (l) => l?.kind === 'group';
const isAdjust = (l) => l?.kind === 'adjust';
const isPixels = (l) => !!l && !isGroup(l) && !isAdjust(l);

// Every node, bottom-first, with a group's contents before the group itself.
function allLayers(list = state.layers, out = []) {
  for (const l of list) {
    if (isGroup(l)) allLayers(l.children, out);
    out.push(l);
  }
  return out;
}
const findLayer = (id) => allLayers().find((l) => l.id === id);
const pixelLayers = () => allLayers().filter(isPixels);

// Where a node lives: { list, index, parent }.
function locate(id, list = state.layers, parent = null) {
  for (let i = 0; i < list.length; i++) {
    if (list[i].id === id) return { list, index: i, parent };
    if (isGroup(list[i])) {
      const r = locate(id, list[i].children, list[i]);
      if (r) return r;
    }
  }
  return null;
}
const contains = (group, id) => isGroup(group) && group.children.some((c) => c.id === id || contains(c, id));

const activeLayer = () => findLayer(state.active);

function orderCodes(list = state.layers, out = []) {
  for (const l of list) {
    if (isGroup(l)) {
      out.push(groupBegin(l.id));
      orderCodes(l.children, out);
      out.push(groupEnd(l.id));
    } else out.push(l.id);
  }
  return out;
}

const adjustSent = new Map(); // layer id -> settings last sent to the engine
function syncEngineLayers() {
  for (const l of allLayers()) {
    engine.setKind(l.id, isGroup(l) ? KIND.group : isAdjust(l) ? KIND.adjust : KIND.pixels);
    engine.setVisible(l.id, l.visible);
    engine.setOpacity(l.id, l.opacity);
    engine.setBlend(l.id, l.blend);
    engine.setMaskState(l.id, l.mask);
    if (isAdjust(l)) {
      const key = JSON.stringify(l.adj);
      if (adjustSent.get(l.id) !== key) {
        const p = adjustmentParams(l.adj.type, l.adj.values);
        if (p?.lut) engine.setAdjustLut(l.id, p.lut);
        else if (p?.lut3) engine.setAdjustLut3(l.id, p.lut3.lut, p.lut3.n);
        else if (p?.huesat) engine.setAdjustHueSat(l.id, ...p.huesat);
        else engine.setAdjustHueSat(l.id, 0, 0, 0); // preview off: no change
        adjustSent.set(l.id, key);
      }
    }
  }
  engine.setOrder(orderCodes());
  if (state.viewMask !== null && !allLayers().some((l) => l.id === state.viewMask && l.mask)) state.viewMask = null;
  engine.viewMask(state.viewMask ?? -1);
  viewport.requestDraw();
}

const copyLayer = (l) => ({
  ...l,
  mask: l.mask ? { ...l.mask } : null,
  text: l.text ? { ...l.text, color: [...l.text.color] } : null,
  shape: l.shape ? structuredClone(l.shape) : null,
  fx: l.fx ? structuredClone(l.fx) : null,
  ...(l.adj ? { adj: structuredClone(l.adj) } : {}),
  ...(l.children ? { children: l.children.map(copyLayer) } : {}),
});
const snapshot = () => (syncFrameFromLayers(), { anim: state.anim ? structuredClone(state.anim) : null, layers: state.layers.map(copyLayer), active: state.active, maskEdit: state.maskEdit, paths: structuredClone(state.paths), activePath: state.activePath, guides: state.guides.map((g) => ({ ...g })), ppi: state.ppi });
function restore(snap) {
  state.layers = snap.layers.map(copyLayer);
  state.active = snap.active;
  state.maskEdit = snap.maskEdit && !!activeLayer()?.mask;
  state.paths = structuredClone(snap.paths ?? []);
  state.activePath = snap.activePath ?? null;
  if (snap.guides) state.guides = snap.guides.map((g) => ({ ...g }));
  if (snap.ppi) state.ppi = snap.ppi;
  state.anim = snap.anim ? structuredClone(snap.anim) : null;
  pathSel = null;
  penOpen = null;
  syncEngineLayers();
  renderPaths();
  renderTimeline();
}

// A change to the layer stack or layer properties, recorded as before/after snapshots.
function layerEdit(label, mutate, before = snapshot()) {
  mutate();
  const after = snapshot();
  syncEngineLayers();
  history.push({ label, undo: () => restore(before), redo: () => restore(after) });
  renderLayers();
}

// A change to pixels or the selection, recorded as a tile patch by the engine.
function pixelEdit(label, paint) {
  engine.beginEdit();
  try {
    paint();
  } catch (err) {
    flash(err.message);
  }
  commitPixels(label);
}

function commitPixels(label) {
  pushPatch(label, engine.endEdit());
}

function pushPatch(label, patch) {
  if (!patch) return;
  history.push({
    label,
    undo: () => engine.applyPatch(patch),
    redo: () => engine.applyPatch(patch),
    dispose: () => engine.freePatch(patch),
  });
  refreshThumb(state.active);
}

// A change to both the layer stack and pixels, undone/redone as one step.
function compoundEdit(label, fn) {
  const before = snapshot();
  engine.beginEdit();
  try {
    fn();
  } catch (err) {
    flash(err.message);
  }
  pushCompound(label, engine.endEdit(), before, snapshot());
}

function pushCompound(label, patch, before, after) {
  syncEngineLayers();
  history.push({
    label,
    undo: () => { if (patch) engine.applyPatch(patch); restore(before); },
    redo: () => { if (patch) engine.applyPatch(patch); restore(after); },
    dispose: () => { if (patch) engine.freePatch(patch); },
  });
  renderLayers();
}

// New layers go above the active one; with an open group active, they go to the top inside it.
function insertLayerAboveActive(layer) {
  const a = activeLayer();
  if (isGroup(a) && !a.collapsed) a.children.push(layer);
  else {
    const loc = locate(state.active);
    loc.list.splice(loc.index + 1, 0, layer);
  }
  state.active = layer.id;
  state.maskEdit = isAdjust(layer);
}

function newLayer() {
  layerEdit('New Layer', () => {
    const id = engine.createLayer();
    insertLayerAboveActive({ id, name: `Layer ${++state.layerCounter}`, visible: true, opacity: 1, blend: 0 });
  });
}

function duplicateNode(node, rename = true) {
  const id = engine.duplicateLayer(node.id);
  const copy = { ...copyLayer(node), id, name: rename ? `${node.name} copy` : node.name };
  if (isGroup(node)) copy.children = node.children.map((c) => duplicateNode(c, false));
  return copy;
}

function duplicateLayer() {
  const src = activeLayer();
  layerEdit(isGroup(src) ? 'Duplicate Group' : 'Duplicate Layer', () => {
    const copy = duplicateNode(src);
    const loc = locate(src.id);
    loc.list.splice(loc.index + 1, 0, copy); // right above the original, even for groups
    state.active = copy.id;
  });
}

// Remove a node from the tree and pick a sensible new active layer.
function removeNode(id) {
  const { list, index, parent } = locate(id);
  list.splice(index, 1);
  const next = list[Math.max(0, index - 1)] ?? list[0] ?? parent ?? state.layers.at(-1);
  state.active = next.id;
  state.maskEdit = isAdjust(next);
}

function deleteLayer() {
  const a = activeLayer();
  const removing = isGroup(a) ? allLayers(a.children).length + 1 : 1;
  if (allLayers().length - removing < 1) return flash('A document needs at least one layer');
  layerEdit(isGroup(a) ? 'Delete Group' : 'Delete Layer', () => removeNode(a.id));
}

// Can the active layer move up (+1) / down (-1)? It can leave or enter groups.
function canMove(dir) {
  const loc = locate(state.active);
  if (!loc) return false;
  const edge = dir > 0 ? loc.index === loc.list.length - 1 : loc.index === 0;
  return !edge || !!loc.parent;
}

function moveLayer(dir) {
  if (!canMove(dir)) return;
  layerEdit('Move Layer', () => {
    const { list, index, parent } = locate(state.active);
    const [node] = list.splice(index, 1);
    const nb = list[dir > 0 ? index : index - 1]; // the neighbour we're passing
    if (nb && isGroup(nb) && !nb.collapsed) { // step into an open group
      if (dir > 0) nb.children.unshift(node);
      else nb.children.push(node);
    } else if (nb) {
      list.splice(dir > 0 ? index + 1 : index - 1, 0, node);
    } else { // step out of the group
      const p = locate(parent.id);
      p.list.splice(dir > 0 ? p.index + 1 : p.index, 0, node);
    }
  });
}

/* ---- groups ---- */

let groupCounter = 0;
const newGroupNode = (children = []) => ({
  id: engine.createLayer(), kind: 'group', name: `Group ${++groupCounter}`, visible: true, opacity: 1,
  blend: PASS_THROUGH, mask: null, text: null, fx: null, children, collapsed: false,
});

function groupLayer() {
  layerEdit('Group Layers', () => {
    const { list, index } = locate(state.active);
    const g = newGroupNode([list[index]]);
    list.splice(index, 1, g);
    state.active = g.id;
    state.maskEdit = false;
  });
}

function newGroup() {
  layerEdit('New Group', () => {
    const g = newGroupNode();
    insertLayerAboveActive(g);
  });
}

function ungroup() {
  const a = activeLayer();
  if (!isGroup(a)) return flash('Select a group to ungroup');
  layerEdit('Ungroup Layers', () => {
    const { list, index } = locate(a.id);
    list.splice(index, 1, ...a.children);
    state.active = (a.children.at(-1) ?? list[Math.max(0, index - 1)]).id;
    state.maskEdit = isAdjust(findLayer(state.active));
  });
}

/* ---- merging ---- */
// Merges bake everything the compositor does (blend modes, opacity, masks, styles,
// adjustments, groups) into pixels. Layers removed from the tree stay in the engine
// so undo can bring them back.

const pixelNode = (id, name, props = {}) => ({ id, name, visible: true, opacity: 1, blend: 0, mask: null, text: null, fx: null, ...props });

function prepareMerge() {
  cancelInteractions();
  refreshEffects(); // styles must be rendered before they're baked
  state.viewMask = null;
}

// Ctrl+E: the active layer into the one below it. On a group: merge the group.
function mergeDown() {
  const a = activeLayer();
  if (isGroup(a)) return mergeGroup(a);
  const { list, index } = locate(a.id);
  const b = list[index - 1];
  if (!b) return flash('There is no layer below to merge into');
  if (!isPixels(b)) return flash(`Can't merge down onto ${isGroup(b) ? 'a group' : 'an adjustment layer'} — merge it first or move the layer`);
  if (!b.visible) return flash('The layer below is hidden');
  prepareMerge();
  compoundEdit('Merge Down', () => {
    const maskBaked = !!(b.mask && b.mask.on);
    // b keeps its own opacity and blend mode, so bake it as if it were at 100% / Normal
    engine.setOpacity(b.id, 1);
    engine.setBlend(b.id, 0);
    engine.commitOffset(b.id);
    engine.mergeInto(b.id, [b.id, ...orderCodes([a])]);
    Object.assign(b, { text: null, shape: null, fx: null, ...(maskBaked ? { mask: null } : {}) });
    list.splice(index, 1);
    state.active = b.id;
    state.maskEdit = false;
  });
}

// A whole group becomes one pixel layer with the group's opacity and blend mode.
function mergeGroup(g) {
  if (!allLayers(g.children).length) return flash('The group is empty');
  prepareMerge();
  compoundEdit('Merge Group', () => {
    const id = engine.createLayer();
    engine.setVisible(g.id, true);
    engine.setOpacity(g.id, 1);
    engine.setBlend(g.id, 0); // isolated, so pass-through contents land in the layer
    engine.mergeInto(id, orderCodes([g]));
    const { list, index } = locate(g.id);
    list.splice(index, 1, pixelNode(id, g.name, { visible: g.visible, opacity: g.opacity, blend: g.blend === PASS_THROUGH ? 0 : g.blend }));
    state.active = id;
    state.maskEdit = false;
  });
  if (g.blend === PASS_THROUGH && allLayers(g.children).some((l) => isAdjust(l) || (l.blend !== 0 && l.blend !== PASS_THROUGH))) {
    flash('Merged — blend modes and adjustments in a Pass Through group now only affect the group’s own pixels');
  }
}

// Ctrl+Shift+E: every visible top-level layer into one; hidden ones stay as they are.
function mergeVisible() {
  const vis = state.layers.filter((l) => l.visible);
  if (vis.length < 2 && !(vis.length === 1 && !isPixels(vis[0]))) return flash('There is nothing to merge');
  prepareMerge();
  compoundEdit('Merge Visible', () => {
    const id = engine.createLayer();
    engine.mergeInto(id, orderCodes(vis));
    const at = state.layers.indexOf(vis[0]);
    const bottom = allLayers(vis).find((l) => isPixels(l)) ?? vis[0];
    state.layers = state.layers.filter((l) => !l.visible);
    state.layers.splice(Math.min(at, state.layers.length), 0, pixelNode(id, bottom.name));
    state.active = id;
    state.maskEdit = false;
  });
}

// Everything visible onto white, as a single Background layer. Hidden layers are discarded.
function flattenImage() {
  prepareMerge();
  compoundEdit('Flatten Image', () => {
    const id = engine.createLayer();
    engine.mergeInto(id, orderCodes(), [255, 255, 255, 255]);
    state.layers = [pixelNode(id, 'Background')];
    state.active = id;
    state.maskEdit = false;
  });
}

/* ---- adjustment layers ---- */

const ADJ_NAMES = {
  brightness: 'Brightness/Contrast', levels: 'Levels', curves: 'Curves', huesat: 'Hue/Saturation', vibrance: 'Vibrance', exposure: 'Exposure',
  colorbalance: 'Color Balance', blackwhite: 'Black & White', photofilter: 'Photo Filter', gradientmap: 'Gradient Map', invert: 'Invert',
  posterize: 'Posterize', threshold: 'Threshold', look: 'Look', cube: 'Color Lookup',
};
const MENU_ADJ = Object.keys(ADJ_NAMES).filter((t) => t !== 'look' && t !== 'cube'); // those two come from the gallery / a .cube file
const adjCounters = {};

// Open the settings dialog of an adjustment layer; `isNew` removes it again on Cancel.
function editAdjustment(layer, before, isNew) {
  const type = layer.adj.type;
  const restoreLayer = () => { findLayer(layer.id).adj = structuredClone(before.adj); syncEngineLayers(); };
  openAdjustment(type, {
    engine, layerId: layer.id, histogramId: -1, values: layer.adj.values,
    live: (values) => {
      const l = findLayer(layer.id);
      if (!l) return;
      l.adj = values ? { type, values } : { type: 'none', values: {} };
      syncEngineLayers();
    },
    onDone: (values) => {
      if (isNew) {
        record({ newAdj: type, values });
        findLayer(layer.id).adj = { type, values };
        const after = snapshot();
        history.push({ label: `New ${ADJ_NAMES[type]} Layer`, undo: () => restore(before.snap), redo: () => restore(after) });
        syncEngineLayers();
        renderLayers();
      } else {
        layerEdit(`Edit ${ADJ_NAMES[type]}`, () => { findLayer(layer.id).adj = { type, values }; }, before.snap);
      }
    },
    onCancel: () => {
      if (isNew) {
        restore(before.snap);
        engine.destroyLayer(layer.id);
        renderLayers();
      } else restoreLayer();
    },
  });
}

function newAdjustmentLayer(type) {
  cancelInteractions();
  const before = snapshot();
  const id = engine.createLayer();
  adjCounters[type] = (adjCounters[type] ?? 0) + 1;
  const layer = {
    id, kind: 'adjust', name: `${ADJ_NAMES[type]} ${adjCounters[type]}`, visible: true, opacity: 1, blend: 0,
    mask: { has: true, on: true, fill: 255 }, text: null, fx: null, adj: { type, values: type === 'invert' ? {} : defaultValues(type) },
  };
  insertLayerAboveActive(layer);
  syncEngineLayers();
  renderLayers();
  if (type === 'invert') {
    const after = snapshot();
    history.push({ label: 'New Invert Layer', undo: () => restore(before), redo: () => restore(after) });
    renderLayers();
    return;
  }
  editAdjustment(layer, { snap: before, adj: layer.adj }, true);
}

function setActive(id, maskEdit = false) {
  const changed = state.active !== id || state.maskEdit !== maskEdit;
  state.active = id;
  state.maskEdit = (maskEdit || isAdjust(activeLayer())) && !!activeLayer()?.mask;
  if (changed && state.maskEdit && !isAdjust(activeLayer())) flash('Editing the layer mask — paint black to hide, white to reveal');
  renderLayers();
}

function afterHistoryJump() {
  if (state.maskEdit && !activeLayer()?.mask) state.maskEdit = false;
  renderLayers();
  viewport.requestDraw();
}

// Re-render layer effects whose layer content or style changed (not mid-drag: once the stroke ends).
const fxRendered = new Map(); // layer id -> key it was rendered with
function refreshEffects() {
  if (drag || tf) return;
  for (const l of allLayers()) {
    if (!isPixels(l)) continue;
    const on = hasEffects(l.fx);
    if (!on) {
      if (fxRendered.has(l.id)) { engine.clearFx(l.id); fxRendered.delete(l.id); }
      continue;
    }
    const key = `${engine.layerVersion(l.id)}|${JSON.stringify(l.fx)}`;
    if (fxRendered.get(l.id) === key) continue;
    try {
      engine.renderFx(l.id, l.fx);
    } catch (err) {
      flash(err.message);
    }
    fxRendered.set(l.id, key);
  }
}

function openStyle() {
  const layer = activeLayer();
  if (!isPixels(layer)) return flash('Layer styles work on pixel and text layers');
  const before = snapshot();
  openLayerStyle({
    fx: layer.fx,
    onPreview: (fx) => { activeLayer().fx = fx; },
    onDone: (ok, fx) => {
      if (!ok) return restore(before);
      activeLayer().fx = hasEffects(fx) ? fx : null;
      if (JSON.stringify(before.layers.find((l) => l.id === layer.id).fx) === JSON.stringify(activeLayer().fx)) return;
      layerEdit('Layer Style', () => {}, before);
    },
  });
}

function refreshSelectionOutline() {
  const v = engine.selectionVersion;
  if (v === lastSelVersion) return;
  lastSelVersion = v;
  viewport.setSelectionOutline(engine.selectionOutline());
}

/* ---------------------------------------------------------------- */
/* Layer masks                                                       */
/* ---------------------------------------------------------------- */

const lum = ([r, g, b]) => Math.round(0.299 * r + 0.587 * g + 0.114 * b);
const editingMask = () => state.maskEdit && !!activeLayer()?.mask;

// kind: 'reveal-all' | 'hide-all' | 'reveal-sel' | 'hide-sel'
function addMask(kind) {
  const layer = activeLayer();
  if (layer.mask) return flash('This layer already has a mask');
  const fromSel = kind.endsWith('sel');
  if (fromSel && !requireSelection()) return;
  const labels = { 'reveal-all': 'Reveal All', 'hide-all': 'Hide All', 'reveal-sel': 'Reveal Selection', 'hide-sel': 'Hide Selection' };
  compoundEdit(`Layer Mask: ${labels[kind]}`, () => {
    const l = activeLayer();
    l.mask = { has: true, on: true, fill: kind === 'reveal-all' || kind === 'hide-sel' ? 255 : 0 };
    engine.setMaskState(l.id, l.mask);
    engine.maskReset(l.id);
    if (fromSel) {
      engine.maskFromSelection(l.id, kind === 'hide-sel');
      engine.deselect();
    }
    state.maskEdit = true;
  });
  flash('Layer mask added — paint black to hide, white to reveal');
}

function requireMask() {
  if (activeLayer().mask) return true;
  flash('This layer has no mask');
  return false;
}

function deleteMask() {
  if (!requireMask()) return;
  compoundEdit('Delete Layer Mask', () => {
    const l = activeLayer();
    engine.maskReset(l.id);
    l.mask = null;
    state.maskEdit = false;
  });
}

function applyMask() {
  if (!requireMask()) return;
  compoundEdit('Apply Layer Mask', () => {
    const l = activeLayer();
    engine.maskApply(l.id);
    l.mask = null;
    state.maskEdit = false;
  });
}

function toggleMask(id = state.active) {
  const l = findLayer(id);
  if (!l?.mask) return flash('This layer has no mask');
  layerEdit(l.mask.on ? 'Disable Layer Mask' : 'Enable Layer Mask', () => {
    l.mask = { ...l.mask, on: !l.mask.on };
  });
}

function toggleViewMask(id) {
  state.viewMask = state.viewMask === id ? null : id;
  engine.viewMask(state.viewMask ?? -1);
  flash(state.viewMask !== null ? 'Showing the mask — Alt-click its thumbnail again to go back' : '');
  renderLayers();
}

function loadSelectionFromMask(id = state.active) {
  const l = findLayer(id);
  if (!l?.mask) return flash('This layer has no mask');
  pixelEdit('Load Selection', () => engine.selectionFromMask(id));
}

/* ---------------------------------------------------------------- */
/* Commands (menus + shortcuts)                                      */
/* ---------------------------------------------------------------- */

const isTyping = () => {
  const el = document.activeElement;
  return el && ((el.tagName === 'INPUT' && !['range', 'color', 'checkbox'].includes(el.type)) || el.tagName === 'TEXTAREA');
};
const dialogOpen = () => !!document.querySelector('dialog[open]');

function requireVisibleLayer() {
  const a = activeLayer();
  if (isGroup(a)) {
    flash('A group has no pixels of its own — select a layer inside it');
    return false;
  }
  if (a.visible) return true;
  flash('The active layer is hidden — show it first');
  return false;
}

function requireSelection() {
  if (engine.hasSelection) return true;
  flash('There is no selection');
  return false;
}

// Pixel edits turn a text layer into ordinary pixels first (its own undo step).
function ensureRaster() {
  if (editingMask()) return true;
  const l = activeLayer();
  if (!l.text && !l.shape) return true;
  const what = l.text ? 'text' : 'shape';
  layerEdit(l.text ? 'Rasterize Type' : 'Rasterize Shape', () => { activeLayer().text = null; activeLayer().shape = null; });
  flash(`The ${what} layer was converted to pixels so it can be edited this way`);
  renderPaths();
  return true;
}

function adjust(kind) {
  if (!requireVisibleLayer()) return;
  const mask = editingMask();
  if (mask && kind !== 'blur') return flash('That works on pixels — click the layer thumbnail to edit pixels');
  if (!mask && !isPixels(activeLayer())) return flash('Select a pixel layer first');
  ensureRaster();
  const isFilter = !!ADJUSTMENTS[kind].filter || kind === 'blur' || kind === 'unsharp';
  openAdjustment(kind, {
    engine, layerId: state.active, mask, onError: flash,
    onCommit: (label, patch, values) => {
      pushPatch(label, patch);
      if (isFilter && !mask) lastFilter = { kind };
      if (!mask) record({ adjust: kind, values });
    },
  });
}

/* ---- Filters ---- */

let lastFilter = null; // { kind } (a dialog filter) or { quick } — for Filter > Last Filter (Ctrl+F)

// An edit whose work runs on the engine threads.
async function asyncPixelEdit(label, fn) {
  engine.beginEdit();
  document.body.classList.add('busy');
  try {
    await fn();
  } catch (err) {
    flash(err.message);
  } finally {
    document.body.classList.remove('busy');
  }
  commitPixels(label);
}

function filterReady() {
  if (!requireVisibleLayer()) return false;
  if (editingMask()) { flash('Filters work on pixels — click the layer thumbnail (Gaussian Blur also works on masks)'); return false; }
  if (!isPixels(activeLayer())) { flash('Select a pixel layer first'); return false; }
  ensureRaster();
  return true;
}

function filterCommand(name) {
  if (name === 'last') return runLastFilter(false);
  if (name === 'last-dialog') return runLastFilter(true);
  if (QUICK_FILTERS[name]) {
    if (!filterReady()) return;
    lastFilter = { quick: name };
    record({ cmd: `filter-${name}` });
    const f = QUICK_FILTERS[name];
    return asyncPixelEdit(f.title, () => f.run(engine, state.active, { fg: state.fg, bg: state.bg }));
  }
  if (ADJUSTMENTS[name]) return adjust(name);
}

function runLastFilter(withDialog) {
  if (!lastFilter) return flash('No filter has been applied yet');
  if (lastFilter.quick) return filterCommand(lastFilter.quick);
  if (withDialog) return adjust(lastFilter.kind);
  if (!filterReady()) return;
  const def = ADJUSTMENTS[lastFilter.kind], values = lastFilterValues(lastFilter.kind);
  record({ adjust: lastFilter.kind, values });
  return asyncPixelEdit(def.title, () => def.run(engine, state.active, values));
}

const notOnMask = () => {
  if (!editingMask()) return false;
  flash('Not available while editing a mask — click the layer thumbnail to edit pixels');
  return true;
};

const VIEW_COMMANDS = ['zoom-in', 'zoom-out', 'fit', 'actual'];

async function runCommand(cmd) {
  if (cmd === 'close-request') { // the window's close button: answer right away so it isn't forced
    api.closeAck?.();
    if (dialogOpen()) return flash('Close the open dialog first');
    cancelInteractions();
    return closeAll({ quitting: true });
  }
  if (animPlay && cmd !== 'view-timeline') stopPlayback();
  if (dialogOpen()) return;
  if (homeOpen() && !HOME_COMMANDS.has(cmd)) hideHome();
  if (drag || tfPending) return; // never change things mid-drag
  if (poly) cancelPoly();
  if (textEdit && !VIEW_COMMANDS.includes(cmd)) commitText();
  if (cmd.startsWith('filter-') && cmd !== 'filter-blur' && !tf) return filterCommand(cmd.slice(7));
  if (cmd.startsWith('path-') && !tf) return pathCommand(cmd);
  if (cmd.startsWith('action-') || cmd === 'batch' || cmd.startsWith('actions-')) return actionCommand(cmd);
  if (cmd.startsWith('tf-')) return transformCommand(cmd);
  if (cmd.startsWith('animate-')) return animateLayerDialog(cmd.slice(8));
  if (VIEW_COMMAND_SET.has(cmd) || cmd.startsWith('snap-to-')) return viewCommand(cmd);
  if (RECORDABLE.has(cmd) && !tf) record({ cmd });
  if ((cmd === 'fill-fg' || cmd === 'fill-bg') && !editingMask()) record({ fill: [...(cmd === 'fill-fg' ? state.fg : state.bg)] });
  if (['cut', 'fill-fg', 'fill-bg', 'clear', 'adj-invert', 'adj-desaturate', 'defringe', 'matte-black', 'matte-white', 'free-transform', 'layer-via-cut'].includes(cmd) && !tf) ensureRaster();
  if (tf && !VIEW_COMMANDS.includes(cmd)) {
    if (cmd === 'undo') return cancelTransform();
    if (cmd === 'free-transform') return;
    return flash('Press Enter to apply the transform, or Esc to cancel it');
  }
  const center = [viewport.cw / 2, viewport.ch / 2];
  switch (cmd) {
    case 'new': showNewDialog(); return;
    case 'close-doc': return closeDoc();
    case 'close-all': return closeAll();
    case 'next-doc': return switchDoc(docs.indexOf(activeDoc) + 1);
    case 'prev-doc': return switchDoc(docs.indexOf(activeDoc) - 1);
    case 'duplicate-doc': return duplicateDocument();
    case 'home': return showHome();
    case 'open': return openDocument();
    case 'place': return placeImage(await api.openFile('image'));
    case 'save': return saveDocument(false);
    case 'save-as': return saveDocument(true);
    case 'save-and-close': if (await saveDocument(false)) api.closeWindow(); return;
    case 'export': return exportPng();
    case 'export-gif': return exportGif();
    case 'export-twitch': case 'export-stream': return exportTwitch();
    case 'export-apng': return exportApng();
    case 'view-timeline': return showTimeline();
    case 'frame-create': return frameCommand('create');
    case 'frames-from-layers': return frameCommand('from-layers');
    case 'undo': history.undo(); return afterHistoryJump();
    case 'redo': history.redo(); return afterHistoryJump();
    case 'cut': return notOnMask() || copyPixels({ cut: true });
    case 'copy': return notOnMask() || copyPixels();
    case 'copy-merged': return copyPixels({ merged: true });
    case 'paste': return paste(false);
    case 'new-from-clipboard': return newFromClipboard();
    case 'paste-in-place': return paste(true);
    case 'free-transform': return startTransform();
    case 'reveal-all': return revealAll();
    case 'fill-dialog': return fillCommand();
    case 'stroke-dialog': return strokeCommand();
    case 'layer-via-copy': return layerVia(false);
    case 'layer-via-cut': return layerVia(true);
    case 'layer-style': return openStyle();
    case 'layer-group': return groupLayer();
    case 'merge-down': return mergeDown();
    case 'merge-visible': return mergeVisible();
    case 'flatten': return flattenImage();
    case 'layer-ungroup': return ungroup();
    case 'new-group': return newGroup();
    case 'new-adj-brightness': return newAdjustmentLayer('brightness');
    case 'new-adj-levels': return newAdjustmentLayer('levels');
    case 'new-adj-curves': return newAdjustmentLayer('curves');
    case 'new-adj-huesat': return newAdjustmentLayer('huesat');
    case 'new-adj-invert': return newAdjustmentLayer('invert');
    case 'new-adj-menu': return openAdjustmentMenu();
    case 'canvas-size': return canvasSizeDialog();
    case 'trim-content': return trimDocumentToContent();
    case 'image-size': return imageSizeDialog();
    case 'crop-selection': {
      const b = engine.selectionBounds();
      if (!b) return flash('Make a selection first, or use the Crop tool (C)');
      return deriveDocument('Crop', b.w, b.h, [1, 0, b.x, 0, 1, b.y], {}, (l) => shiftText(l, -b.x, -b.y));
    }
    case 'rotate-cw': case 'rotate-ccw': case 'rotate-180': case 'flip-h': case 'flip-v':
      return rotateCanvas(cmd);
    case 'export-psd': return exportPsdFile();
    case 'clear-style': return activeLayer().fx && layerEdit('Clear Layer Style', () => { activeLayer().fx = null; });
    case 'rasterize-type': return activeLayer().text || activeLayer().shape ? ensureRaster() : flash('This is not a text or shape layer');
    case 'defringe': {
      if (notOnMask() || !requireVisibleLayer()) return;
      const r = await askNumberOrPreset(cmd, { title: 'Defringe', label: 'Width', min: 1, max: 32, value: 2, unit: 'px' });
      if (r) pixelEdit('Defringe', () => engine.defringe(state.active, r));
      return;
    }
    case 'matte-black': return notOnMask() || requireVisibleLayer() && pixelEdit('Remove Black Matte', () => engine.removeBlackMatte(state.active));
    case 'matte-white': return notOnMask() || requireVisibleLayer() && pixelEdit('Remove White Matte', () => engine.removeWhiteMatte(state.active));
    case 'fill-fg':
      if (editingMask()) return pixelEdit('Fill Mask', () => engine.maskFill(state.active, lum(state.fg)));
      return requireVisibleLayer() && pixelEdit('Fill', () => engine.fill(state.active, state.fg));
    case 'fill-bg':
      if (editingMask()) return pixelEdit('Fill Mask', () => engine.maskFill(state.active, lum(state.bg)));
      return requireVisibleLayer() && pixelEdit('Fill', () => engine.fill(state.active, state.bg));
    case 'clear':
      // On a mask, Delete hides (fills black) — the natural "remove" for background work.
      if (editingMask()) return pixelEdit('Hide (Mask)', () => engine.maskFill(state.active, 0));
      return requireVisibleLayer() && pixelEdit('Clear', () => engine.clear(state.active));
    case 'mask-add': return addMask(engine.hasSelection ? 'reveal-sel' : 'reveal-all');
    case 'mask-add-hide': return addMask(engine.hasSelection ? 'hide-sel' : 'hide-all');
    case 'mask-reveal-all': return addMask('reveal-all');
    case 'mask-hide-all': return addMask('hide-all');
    case 'mask-reveal-sel': return addMask('reveal-sel');
    case 'mask-hide-sel': return addMask('hide-sel');
    case 'mask-delete': return deleteMask();
    case 'mask-apply': return applyMask();
    case 'mask-toggle': return toggleMask();
    case 'mask-load-sel': return loadSelectionFromMask();
    case 'select-all': return pixelEdit('Select All', () => engine.selectAll());
    case 'select-subject': return selectSubject();
    case 'remove-bg': return removeBackground();
    case 'animate': return animateLayerDialog();
    case 'command-search': return openPalette();
    case 'send-metrr': return sendToApp('metrr');
    case 'send-cutline': return sendToApp('cutline');
    case 'links': return linksDialog();
    case 'shortcuts': return openShortcuts();
    case 'onion-skin': return toggleOnion();
    case 'refine-edge': return refineEdge();
    case 'deselect': return engine.hasSelection && pixelEdit('Deselect', () => engine.deselect());
    case 'select-inverse': return engine.hasSelection && pixelEdit('Select Inverse', () => engine.invertSelection());
    case 'feather': {
      if (!requireSelection()) return;
      const r = await askNumberOrPreset(cmd, { title: 'Feather Selection', label: 'Feather radius', min: 0.1, max: 250, step: 0.1, value: 5, unit: 'px' });
      if (r) pixelEdit('Feather', () => engine.featherSelection(r));
      return;
    }
    case 'expand':
    case 'contract': {
      if (!requireSelection()) return;
      const r = await askNumberOrPreset(cmd, { title: cmd === 'expand' ? 'Expand Selection' : 'Contract Selection', label: `${cmd === 'expand' ? 'Expand' : 'Contract'} by`, min: 1, max: 100, value: 4, unit: 'px' });
      if (r) pixelEdit(cmd === 'expand' ? 'Expand' : 'Contract', () => engine.modifySelection(cmd === 'expand' ? r : -r));
      return;
    }
    case 'gallery': return openGallery();
    case 'check-updates': return checkForUpdates();
    case 'load-cube': return loadCube();
    case 'auto-tone': case 'auto-contrast': case 'auto-color': return autoFix(cmd);
    case 'quick-enhance': case 'quick-remove-bg': case 'quick-blur-bg': case 'quick-splash': case 'quick-brighten': case 'quick-vignette': case 'quick-square':
      return runQuickAction(cmd.slice(6));
    case 'adj-vibrance': case 'adj-exposure': case 'adj-colorbalance': case 'adj-blackwhite': case 'adj-photofilter':
    case 'adj-gradientmap': case 'adj-posterize': case 'adj-threshold':
      return adjust(cmd.slice(4));
    case 'adj-brightness': return adjust('brightness');
    case 'adj-levels': return adjust('levels');
    case 'adj-curves': return adjust('curves');
    case 'adj-huesat': return adjust('huesat');
    case 'adj-invert':
      if (editingMask()) return pixelEdit('Invert Mask', () => engine.maskInvert(state.active));
      return requireVisibleLayer() && pixelEdit('Invert', () => engine.applyLut(state.active, invertLut()));
    case 'adj-desaturate': return notOnMask() || (requireVisibleLayer() && pixelEdit('Desaturate', () => engine.hueSaturation(state.active, 0, -100, 0)));
    case 'filter-blur': return adjust('blur');
    case 'filter-unsharp': return adjust('unsharp');
    case 'layer-new': return newLayer();
    case 'layer-dup': return duplicateLayer();
    case 'layer-del': return deleteLayer();
    case 'layer-up': return moveLayer(1);
    case 'layer-down': return moveLayer(-1);
    case 'zoom-in': return viewport.zoomStep(1, ...center);
    case 'zoom-out': return viewport.zoomStep(-1, ...center);
    case 'fit': return viewport.fit();
    case 'actual': return viewport.actualSize();
  }
}

/* ---------------------------------------------------------------- */
/* Tool definitions & options bar                                    */
/* ---------------------------------------------------------------- */

const slider = (key, label, min, max, unit = '', maxInput = max) => ({ type: 'slider', key, label, min, max, unit, maxInput });
const check = (key, label) => ({ type: 'check', key, label });
const MODES = { type: 'modes' };
const SHAPE_HINT = 'Drag to draw · Shift for a square / circle · Alt draws from the center · with a shape layer selected, the colors here change it';
function shapeOpts(...extra) {
  return [
    { type: 'select', key: 'mode', label: '', options: [['shape', 'Shape layer'], ['path', 'Path']] },
    check('fillOn', 'Fill'), { type: 'color', key: 'fill', label: 'Fill color' },
    check('strokeOn', 'Stroke'), { type: 'color', key: 'stroke', label: 'Stroke color' }, slider('strokeWidth', 'Width', 1, 100, 'px', 500),
    ...extra,
  ];
}
const SHAPE_TOOLS = ['shaperect', 'shaperound', 'shapeellipse', 'shapepolygon', 'shapeline'];
const PATH_TOOLS = ['pen', 'direct', ...SHAPE_TOOLS];
const SUBJECT_BUTTON = { type: 'button', cmd: 'select-subject', label: 'Select Subject', title: 'Select the main subject of the image automatically' };
const PAINT_TOOLS = ['brush', 'eraser', 'blur', 'sharpen', 'smudge', 'dodge', 'burn', 'clone', 'heal', 'spotheal', 'redeye', 'quicksel'];
const RETOUCH = ['sharpen', 'smudge', 'dodge', 'burn', 'clone', 'heal', 'spotheal'];
const SOURCE_TOOLS = ['clone', 'heal']; // Alt-click sets where they copy from

// Toolbar layout: one button per group; right-click or press-and-hold a button for the others.
const TOOLBAR = [
  ['move'], ['marquee', 'ellipse'], ['lasso', 'polylasso'], ['quicksel', 'wand'], ['crop'], '-',
  ['spotheal', 'heal', 'patch', 'redeye'], ['brush'], ['clone'], ['eraser', 'magiceraser'], ['blur', 'sharpen', 'smudge'], ['dodge', 'burn'], ['bucket', 'gradient'], ['text'], ['pen'], ['direct'], ['shaperect', 'shaperound', 'shapeellipse', 'shapepolygon', 'shapeline'], ['eyedropper'], '-',
  ['hand'], ['zoom'],
];
const TOOL_KEYS = {
  move: 'V', marquee: 'M', ellipse: 'M', lasso: 'L', polylasso: 'L', wand: 'W', quicksel: 'W', crop: 'C', brush: 'B', eraser: 'E', magiceraser: 'E',
  spotheal: 'J', heal: 'J', patch: 'J', redeye: 'J', clone: 'S', blur: 'R', sharpen: 'R', smudge: 'R', dodge: 'O', burn: 'O', bucket: 'G', gradient: 'G', text: 'T', pen: 'P', direct: 'A', shaperect: 'U', shaperound: 'U', shapeellipse: 'U', shapepolygon: 'U', shapeline: 'U', eyedropper: 'I', hand: 'H', zoom: 'Z',
};
const groupOf = (tool) => TOOLBAR.find((g) => Array.isArray(g) && g.includes(tool));
const CROP_RATIOS = [['free', 'Free ratio'], ['orig', 'Original'], ['1:1', '1:1 (Square)'], ['4:3', '4:3'], ['3:4', '3:4'], ['3:2', '3:2'], ['2:3', '2:3'],
  ['16:9', '16:9'], ['9:16', '9:16'], ['4:5', '4:5'], ['5:4', '5:4'], ['2:1', '2:1']];
const CROP_RATIO = { type: 'select', key: 'ratio', label: '', options: CROP_RATIOS };
const groupCurrent = new Map(); // group's first tool -> the member shown on its button
const SELECT_TOOLS = ['marquee', 'ellipse', 'lasso', 'polylasso', 'wand', 'quicksel'];

const TOOLS = {
  move: { name: 'Move', hint: 'Drag to move the layer, or only the selected pixels if there is a selection · Arrow keys nudge (Shift ×10) · Shift-drag locks direction' },
  marquee: { name: 'Rectangular Marquee', opts: [MODES, slider('feather', 'Feather', 0, 100, 'px', 250)], hint: 'Shift add · Alt subtract · Shift+Alt intersect · hold Shift while dragging for a square, Alt to draw from the center' },
  ellipse: { name: 'Elliptical Marquee', opts: [MODES, slider('feather', 'Feather', 0, 100, 'px', 250)], hint: 'Shift add · Alt subtract · Shift+Alt intersect · hold Shift while dragging for a circle, Alt to draw from the center' },
  lasso: { name: 'Lasso', opts: [MODES, slider('feather', 'Feather', 0, 100, 'px', 250)], hint: 'Drag around an area · Shift add · Alt subtract' },
  polylasso: { name: 'Polygonal Lasso', opts: [MODES, slider('feather', 'Feather', 0, 100, 'px', 250)], hint: 'Click to add points · double-click, Enter or click the start point to close · Backspace removes a point · Esc cancels' },
  wand: { name: 'Magic Wand', opts: [MODES, slider('tolerance', 'Tolerance', 0, 255), check('contiguous', 'Contiguous'), check('allLayers', 'Sample all layers'), SUBJECT_BUTTON], hint: 'Click to select similar colors' },
  quicksel: { name: 'Quick Selection', opts: [MODES, slider('size', 'Size', 1, 500, 'px', 2500), check('allLayers', 'Sample all layers'), SUBJECT_BUTTON],
    hint: 'Paint over what you want — the selection grows to its edges · keep painting to add · Alt-paint removes · [ ] size' },
  brush: { name: 'Brush', opts: [slider('size', 'Size', 1, 500, 'px', 2500), slider('hardness', 'Hardness', 0, 100, '%'), slider('flow', 'Flow', 1, 100, '%')], hint: '[ ] size · Shift+[ ] hardness · Shift-click: straight line · Alt-click picks color' },
  eraser: { name: 'Eraser', opts: [slider('size', 'Size', 1, 500, 'px', 2500), slider('hardness', 'Hardness', 0, 100, '%'), slider('flow', 'Flow', 1, 100, '%')], hint: '[ ] size · Shift+[ ] hardness · Shift-click: straight line' },
  magiceraser: { name: 'Magic Eraser', opts: [slider('tolerance', 'Tolerance', 0, 255), check('antiAlias', 'Anti-alias'), check('contiguous', 'Contiguous'), check('allLayers', 'Sample all layers')], hint: 'Click a color to erase it and everything similar connected to it — e.g. a flat background · Shift+E toggles with the Eraser' },
  gradient: { name: 'Gradient', opts: [
    { type: 'select', key: 'type', label: '', options: [['0', 'Linear'], ['1', 'Radial'], ['2', 'Angle'], ['3', 'Reflected'], ['4', 'Diamond']] },
    { type: 'select', key: 'preset', label: '', options: [['fg-bg', 'Foreground to Background'], ['fg-clear', 'Foreground to Transparent'], ['bw', 'Black to White']] },
    slider('opacity', 'Opacity', 1, 100, '%'), check('reverse', 'Reverse'), check('dither', 'Dither')],
    hint: 'Drag to draw the gradient · Shift snaps to 45° · on a layer mask it makes a smooth fade · Shift+G toggles with the Bucket' },
  text: { name: 'Type', hint: 'Click to add text · click existing text to edit it · Ctrl+Enter or click elsewhere to finish · Esc cancels' },
  crop: { name: 'Crop', opts: [CROP_RATIO, check('deletePixels', 'Delete cropped pixels')], hint: 'Drag to draw the crop area — it can extend past the canvas to add space · hold Shift for a square · drag the handles to adjust · Enter or double-click to crop · Esc cancels' },
  sharpen: { name: 'Sharpen', opts: [slider('size', 'Size', 1, 500, 'px', 2500), slider('hardness', 'Hardness', 0, 100, '%'), slider('strength', 'Strength', 1, 100, '%')], hint: 'Paint to crisp up details · go over an area again for more' },
  smudge: { name: 'Smudge', opts: [slider('size', 'Size', 1, 500, 'px', 2500), slider('hardness', 'Hardness', 0, 100, '%'), slider('strength', 'Strength', 1, 100, '%')], hint: 'Drag to push and smear paint like a finger' },
  dodge: { name: 'Dodge', opts: [slider('size', 'Size', 1, 500, 'px', 2500), slider('hardness', 'Hardness', 0, 100, '%'),
    { type: 'select', key: 'range', label: '', options: [['0', 'Shadows'], ['1', 'Midtones'], ['2', 'Highlights']] }, slider('exposure', 'Exposure', 1, 100, '%')], hint: 'Paint to lighten · Shift+O toggles with Burn' },
  burn: { name: 'Burn', opts: [slider('size', 'Size', 1, 500, 'px', 2500), slider('hardness', 'Hardness', 0, 100, '%'),
    { type: 'select', key: 'range', label: '', options: [['0', 'Shadows'], ['1', 'Midtones'], ['2', 'Highlights']] }, slider('exposure', 'Exposure', 1, 100, '%')], hint: 'Paint to darken · Shift+O toggles with Dodge' },
  blur: { name: 'Blur', opts: [slider('size', 'Size', 1, 500, 'px', 2500), slider('hardness', 'Hardness', 0, 100, '%'), slider('strength', 'Strength', 1, 100, '%')], hint: 'Paint over pixels to soften them · go over an area again to blur more · [ ] size · 1–0 strength' },
  bucket: { name: 'Paint Bucket', opts: [slider('tolerance', 'Tolerance', 0, 255), slider('opacity', 'Opacity', 1, 100, '%'), check('antiAlias', 'Anti-alias'), check('contiguous', 'Contiguous'), check('allLayers', 'Sample all layers')], hint: 'Click to fill similar colors with the foreground color · Anti-alias blends the fill into soft outlines so no light seam is left' },
  eyedropper: { name: 'Eyedropper', hint: 'Click or drag to pick a color from the image' },
  pen: { name: 'Pen', opts: [{ type: 'select', key: 'mode', label: '', options: [['path', 'Path'], ['shape', 'Shape layer']] }],
    hint: 'Click for corners, drag for curves · click the first point to close · Enter or Esc ends an open path · click a segment to add a point, a point to delete it · Alt-click a point to convert it · Ctrl-drag edits' },
  direct: { name: 'Direct Selection', hint: 'Drag points and handles of the path (or a shape layer) · Alt-drag a handle to break the curve · drag a segment to move that part · Delete removes the selected point' },
  shaperect: { name: 'Rectangle', opts: shapeOpts(), hint: SHAPE_HINT },
  shaperound: { name: 'Rounded Rectangle', opts: shapeOpts(slider('radius', 'Radius', 0, 500, 'px', 5000)), hint: SHAPE_HINT },
  shapeellipse: { name: 'Ellipse', opts: shapeOpts(), hint: SHAPE_HINT },
  shapepolygon: { name: 'Polygon', opts: shapeOpts(slider('sides', 'Sides', 3, 100), slider('inset', 'Star', 0, 99, '%')), hint: 'Drag out from the center · Shift snaps the angle · Star > 0 makes a star' },
  shapeline: { name: 'Line', opts: shapeOpts(slider('weight', 'Weight', 1, 500, 'px', 2000)), hint: 'Drag to draw · Shift snaps to 45°' },
  clone: { name: 'Clone Stamp', opts: [slider('size', 'Size', 1, 500, 'px', 2500), slider('hardness', 'Hardness', 0, 100, '%'), slider('flow', 'Opacity', 1, 100, '%'),
    check('aligned', 'Aligned'), check('allLayers', 'Sample all layers')], hint: 'Alt-click to pick the source, then paint to copy it · Aligned keeps the same offset between strokes' },
  heal: { name: 'Healing Brush', opts: [slider('size', 'Size', 1, 500, 'px', 2500), slider('hardness', 'Hardness', 0, 100, '%'),
    check('aligned', 'Aligned'), check('allLayers', 'Sample all layers')], hint: 'Alt-click a clean area, then paint over the flaw — the texture comes from the source, the color and light from around the flaw' },
  spotheal: { name: 'Spot Healing Brush', opts: [slider('size', 'Size', 1, 500, 'px', 2500), slider('hardness', 'Hardness', 0, 100, '%'),
    check('allLayers', 'Sample all layers')], hint: 'Paint over a blemish or speck — Strata finds a matching patch nearby and blends it in · make the brush a little bigger than the spot' },
  patch: { name: 'Patch', opts: [check('allLayers', 'Sample all layers')], hint: 'Draw around the area to fix (or use any selection), then drag it onto a clean area — the selection is healed from where you drop it' },
  redeye: { name: 'Red Eye', opts: [slider('size', 'Pupil size', 4, 400, 'px', 1000), slider('darken', 'Darken amount', 1, 100, '%')], hint: 'Click on a red pupil (set the pupil size a bit bigger than the pupil)' },
  hand: { name: 'Hand', hint: 'Drag to pan · Wheel zooms · Ctrl+0 fit · Ctrl+1 100%' },
  zoom: { name: 'Zoom', hint: 'Click to zoom in · Alt-click to zoom out' },
};

function selectTool(tool) {
  if (tf) applyTransform();
  if (textEdit) commitText();
  if (poly && tool !== 'polylasso') cancelPoly();
  if (tool !== 'crop') cropBox = null;
  if (tool !== 'pen') penOpen = null;
  state.tool = tool;
  const g = groupOf(tool);
  if (g) groupCurrent.set(g[0], tool);
  renderToolbar();
  renderToolOptions();
  updateCursor();
  viewport?.requestDraw();
}

function renderToolbar() {
  const box = $('#tools');
  box.innerHTML = '';
  for (const g of TOOLBAR) {
    if (g === '-') {
      box.insertAdjacentHTML('beforeend', '<span class="tool-sep"></span>');
      continue;
    }
    const cur = groupCurrent.get(g[0]) ?? g[0];
    const b = document.createElement('button');
    b.className = 'tool' + (g.includes(state.tool) ? ' active' : '') + (g.length > 1 ? ' grouped' : '');
    b.dataset.tool = cur;
    b.title = `${TOOLS[cur].name} (${TOOL_KEYS[cur]})${g.length > 1 ? ' — right-click or hold for more' : ''}`;
    b.innerHTML = ICONS[cur];
    b.addEventListener('click', () => { if (!b.dataset.held) selectTool(cur); delete b.dataset.held; });
    if (g.length > 1) {
      b.addEventListener('contextmenu', (e) => { e.preventDefault(); openFlyout(b, g); });
      let timer = null;
      b.addEventListener('pointerdown', () => { timer = setTimeout(() => { b.dataset.held = '1'; openFlyout(b, g); }, 450); });
      ['pointerup', 'pointerleave'].forEach((ev) => b.addEventListener(ev, () => clearTimeout(timer)));
    }
    box.append(b);
  }
}

function openAdjustmentMenu() {
  document.querySelector('.flyout')?.remove();
  const btn = document.querySelector('[data-cmd="new-adj-menu"]');
  const menu = document.createElement('div');
  menu.className = 'flyout';
  const r = btn.getBoundingClientRect();
  menu.style.left = `${r.left}px`;
  menu.style.top = `${r.top - 4}px`;
  menu.style.transform = 'translateY(-100%)';
  for (const type of MENU_ADJ) {
    const name = ADJ_NAMES[type];
    const item = document.createElement('button');
    item.innerHTML = `${ICON_ADJUST}<span>${name}</span>`;
    item.addEventListener('click', () => { menu.remove(); newAdjustmentLayer(type); });
    menu.append(item);
  }
  document.body.append(menu);
  setTimeout(() => document.addEventListener('pointerdown', function close(e) {
    if (menu.contains(e.target)) return;
    menu.remove();
    document.removeEventListener('pointerdown', close, true);
  }, true));
}

function openFlyout(button, group) {
  document.querySelector('.flyout')?.remove();
  const menu = document.createElement('div');
  menu.className = 'flyout';
  const r = button.getBoundingClientRect();
  menu.style.left = `${r.right + 4}px`;
  menu.style.top = `${r.top}px`;
  for (const t of group) {
    const item = document.createElement('button');
    item.className = t === state.tool ? 'on' : '';
    item.innerHTML = `${ICONS[t]}<span>${TOOLS[t].name}</span><kbd>${group.indexOf(t) ? 'Shift+' : ''}${TOOL_KEYS[t]}</kbd>`;
    item.addEventListener('click', () => { menu.remove(); selectTool(t); });
    menu.append(item);
  }
  document.body.append(menu);
  setTimeout(() => document.addEventListener('pointerdown', function close(e) {
    if (menu.contains(e.target)) return;
    menu.remove();
    document.removeEventListener('pointerdown', close, true);
  }, true));
}

function renderTransformOptions(el) {
  const ft = tf.ft, n = ft.numbers;
  const modes = TRANSFORM_MODES.filter(([id]) => ft.mode !== 'warp' || id === 'warp')
    .map(([id, name]) => `<option value="${id}" ${ft.sub === id ? 'selected' : ''}>${name}</option>`).join('');
  let fields = '', hint = '';
  if (ft.mode === 'free') {
    fields = `<label class="opt">W <input type="number" data-tf="w" step="0.1" value="${n.w.toFixed(1)}">%</label>
    <label class="opt">H <input type="number" data-tf="h" step="0.1" value="${n.h.toFixed(1)}">%</label>
    <label class="opt">Angle <input type="number" data-tf="angle" step="0.1" value="${n.angle.toFixed(1)}">°</label>`;
    hint = 'Drag a handle to scale (Shift: free aspect · Alt: from center · Ctrl: distort) · drag outside to rotate · right-click for more';
  } else if (ft.mode === 'warp') {
    fields = `<label class="opt">Style <select data-tf-style>${WARP_STYLES.map(([id, name]) => `<option value="${id}" ${ft.warpStyle === id ? 'selected' : ''}>${name}</option>`).join('')}</select></label>
    <label class="opt">Bend <input type="number" data-tf-bend step="1" min="-100" max="100" value="${Math.round(ft.bend)}" ${ft.warpStyle === 'custom' ? 'disabled' : ''}>%</label>`;
    hint = 'Drag the points, the handles or the image itself to bend it · right-click for more';
  } else {
    hint = { skew: 'Drag a side to slant it, or a corner along one side', distort: 'Drag any corner or side freely', perspective: 'Drag a corner: the opposite corner moves to match' }[ft.sub]
      ?? 'Drag a handle to scale · drag inside to move · right-click for more';
  }
  el.innerHTML = `<span class="opt"><span class="tool-name">Transform</span></span>
    <label class="opt"><select data-tf-mode title="What the handles do">${modes}</select></label>
    ${fields}
    <button class="btn" data-tf-act="cancel" title="Cancel (Esc)">Cancel</button>
    <button class="btn primary" data-tf-act="apply" title="Apply (Enter)">Apply</button>
    <span class="hint">${hint}</span>`;
  el.querySelectorAll('[data-tf]').forEach((inp) => inp.addEventListener('input', () => {
    tf.ft.setNumeric({ [inp.dataset.tf]: Number(inp.value) });
    viewport.requestDraw();
  }));
  el.querySelectorAll('input[data-tf], input[data-tf-bend]').forEach((inp) => inp.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); inp.blur(); applyTransform(); }
    if (e.key === 'Escape') { e.preventDefault(); inp.blur(); cancelTransform(); }
  }));
  el.querySelector('[data-tf-mode]').addEventListener('change', (e) => { e.target.blur(); setTransformMode(e.target.value); });
  el.querySelector('[data-tf-style]')?.addEventListener('change', (e) => {
    e.target.blur();
    tf.ft.setWarpStyle(e.target.value);
    renderToolOptions();
    viewport.requestDraw();
  });
  el.querySelector('[data-tf-bend]')?.addEventListener('input', (e) => {
    const b = Math.max(-100, Math.min(100, Number(e.target.value) || 0));
    tf.ft.setWarpStyle(tf.ft.warpStyle, b);
    viewport.requestDraw();
  });
  el.querySelector('[data-tf-act="cancel"]').addEventListener('click', () => cancelTransform());
  el.querySelector('[data-tf-act="apply"]').addEventListener('click', () => applyTransform());
}

function setTransformMode(sub) {
  if (!tf) return;
  if (!tf.ft.setSub(sub)) flash("A warp can't turn back into a box — apply it first, then transform again");
  renderToolOptions();
  updateCursor();
  viewport.requestDraw();
}

// Edit > Transform and the transform right-click menu.
const TF_OPS = {
  'tf-rot180': ['Rotate 180°', (ft) => ft.rotateBy(180)],
  'tf-rot-cw': ['Rotate 90° Clockwise', (ft) => ft.rotateBy(90)],
  'tf-rot-ccw': ['Rotate 90° Counter Clockwise', (ft) => ft.rotateBy(-90)],
  'tf-flip-h': ['Flip Horizontal', (ft) => ft.flip(true)],
  'tf-flip-v': ['Flip Vertical', (ft) => ft.flip(false)],
};
async function transformCommand(cmd) {
  if (cmd === 'tf-apply') return applyTransform();
  if (cmd === 'tf-cancel') return cancelTransform();
  const op = TF_OPS[cmd];
  if (!tf) {
    if (op) record({ cmd });
    ensureRaster();
    await startTransform();
    if (!tf) return;
    if (op) { // from the menu with no transform open: do it straight away, like Photoshop
      op[1](tf.ft);
      tf.label = op[0];
      return applyTransform();
    }
  }
  if (op) {
    op[1](tf.ft);
    updateTransformFields();
    return viewport.requestDraw();
  }
  setTransformMode(cmd.slice(3));
}

function updateTransformFields() {
  if (!tf) return;
  const n = tf.ft.numbers;
  for (const k of ['w', 'h', 'angle']) {
    const inp = document.querySelector(`#tool-options [data-tf="${k}"]`);
    if (inp && document.activeElement !== inp) inp.value = n[k].toFixed(1);
  }
}

// The text properties the options bar shows/edits: the open editor, else the active text layer, else defaults.
function currentTextProps() {
  if (textEdit) return textEdit.props;
  const l = activeLayer();
  if (l?.text) return l.text;
  return { ...state.tools.text, color: state.fg };
}

function renderTextOptions(el) {
  const t = currentTextProps();
  const fonts = FONTS.includes(t.font) ? FONTS : [t.font, ...FONTS];
  const align = ['left', 'center', 'right'].map((a) => `<button class="tbtn ${t.align === a ? 'on' : ''}" data-align="${a}" title="Align ${a}">
      <svg viewBox="0 0 16 16"><path d="M2 3h12v1.5H2zm${a === 'left' ? '0' : a === 'center' ? '2' : '4'} 3h8v1.5H${a === 'left' ? '2' : a === 'center' ? '4' : '6'}zM2 9h12v1.5H2zm${a === 'left' ? '0' : a === 'center' ? '2' : '4'} 3h8v1.5H${a === 'left' ? '2' : a === 'center' ? '4' : '6'}z"/></svg></button>`).join('');
  el.innerHTML = `<span class="opt"><span class="tool-name">Type</span></span>
    <select class="opt-select" data-t="font">${fonts.map((f) => `<option ${f === t.font ? 'selected' : ''}>${f}</option>`).join('')}</select>
    <label class="opt"><input type="number" data-t="size" min="1" max="2000" value="${t.size}">px</label>
    <span class="tgroup"><button class="tbtn ${t.bold ? 'on' : ''}" data-toggle="bold" title="Bold"><b>B</b></button><button class="tbtn ${t.italic ? 'on' : ''}" data-toggle="italic" title="Italic"><i>I</i></button></span>
    <span class="tgroup">${align}</span>
    <label class="opt" title="Text color">Color <input type="color" data-t="color" value="${hex(t.color)}"></label>
    <span class="hint">${TOOLS.text.hint}</span>`;
  const set = (k, v) => setTextProp(k, v);
  el.querySelector('[data-t="font"]').addEventListener('change', (e) => { set('font', e.target.value); e.target.blur(); });
  el.querySelector('[data-t="size"]').addEventListener('change', (e) => { const v = Math.round(Number(e.target.value)); if (v >= 1) set('size', Math.min(2000, v)); });
  el.querySelector('[data-t="color"]').addEventListener('input', (e) => set('color', fromHex(e.target.value)));
  el.querySelectorAll('[data-toggle]').forEach((b) => b.addEventListener('click', () => set(b.dataset.toggle, !currentTextProps()[b.dataset.toggle])));
  el.querySelectorAll('[data-align]').forEach((b) => b.addEventListener('click', () => set('align', b.dataset.align)));
}

// Apply a text property: to the open editor (live), the active text layer (with undo), or the defaults.
function setTextProp(key, value) {
  if (textEdit) {
    textEdit.props[key] = value;
    textEdit.editor.position();
    textEdit.editor.el.focus();
  } else if (activeLayer()?.text && state.tool === 'text') {
    compoundEdit('Change Type', () => {
      const l = activeLayer();
      l.text = { ...l.text, [key]: value };
      drawTextLayer(l.id, l.text);
    });
  } else if (key === 'color') {
    state.fg = value;
    updateSwatches();
  }
  if (key !== 'color') state.tools.text[key] = value;
  renderToolOptions();
}

function renderToolOptions() {
  const el = $('#tool-options');
  if (tf) return renderTransformOptions(el);
  if (state.tool === 'text') return renderTextOptions(el);
  if (state.tool === 'crop' && cropBox) {
    const r = cropRect();
    el.innerHTML = `<span class="opt"><span class="tool-name">Crop</span></span>
      <select class="opt-select" data-crop-ratio title="Aspect ratio (Shift while dragging: square)">${CROP_RATIOS.map(([v, label]) =>
        `<option value="${v}" ${state.tools.crop.ratio === v ? 'selected' : ''}>${label}</option>`).join('')}</select>
      <span class="opt" data-crop-size>${r.w} × ${r.h} px</span>
      <label class="opt" title="Off: what's cut away stays on the layers, outside the canvas (Image > Reveal All brings it back)"><input type="checkbox" data-crop-del ${state.tools.crop.deletePixels ? 'checked' : ''}> Delete cropped pixels</label>
      <button class="btn" data-crop="cancel" title="Cancel (Esc)">Cancel</button>
      <button class="btn primary" data-crop="apply" title="Crop (Enter)">Crop</button>
      <span class="hint">${TOOLS.crop.hint}</span>`;
    el.querySelector('[data-crop="cancel"]').addEventListener('click', () => { cropBox = null; renderToolOptions(); viewport.requestDraw(); });
    el.querySelector('[data-crop="apply"]').addEventListener('click', applyCrop);
    el.querySelector('[data-crop-del]').addEventListener('change', (e) => { state.tools.crop.deletePixels = e.target.checked; e.target.blur(); });
    el.querySelector('[data-crop-ratio]').addEventListener('change', (e) => { setCropRatio(e.target.value); e.target.blur(); });
    return;
  }
  const t = state.tool, def = TOOLS[t], s = state.tools[t] ?? {};
  let html = `<span class="opt"><span class="tool-name">${def.name}</span></span>`;
  for (const o of def.opts ?? []) {
    if (o === MODES) {
      html += `<span class="modes">${SEL_MODES.map(([title, svg], i) =>
        `<button data-mode="${i}" class="${state.selMode === i ? 'on' : ''}" title="${title}">${svg}</button>`).join('')}</span>`;
    } else if (o.type === 'select') {
      html += `<select class="opt-select" data-key="${o.key}">${o.options.map(([v, label]) =>
        `<option value="${v}" ${String(s[o.key]) === v ? 'selected' : ''}>${label}</option>`).join('')}</select>`;
    } else if (o.type === 'color') {
      html += `<label class="opt" title="${o.label}"><input type="color" data-key="${o.key}" value="${s[o.key]}"></label>`;
    } else if (o.type === 'button') {
      html += `<button class="btn" data-cmd-opt="${o.cmd}" title="${o.title}">${o.label}</button>`;
    } else if (o.type === 'slider') {
      html += `<label class="opt">${o.label}
        <input type="range" data-key="${o.key}" min="${o.min}" max="${o.max}" value="${s[o.key]}">
        <input type="number" data-key="${o.key}" min="${o.min}" max="${o.maxInput}" value="${s[o.key]}">${o.unit}</label>`;
    } else {
      html += `<label class="opt check"><input type="checkbox" data-key="${o.key}" ${s[o.key] ? 'checked' : ''}>${o.label}</label>`;
    }
  }
  if (def.hint) html += `<span class="hint">${def.hint}</span>`;
  el.innerHTML = html;
  el.querySelectorAll('input[type="range"], input[type="number"]').forEach((inp) =>
    inp.addEventListener('input', () => setToolSetting(inp.dataset.key, Number(inp.value), inp)));
  el.querySelectorAll('input[type="color"]').forEach((inp) =>
    inp.addEventListener('change', () => { s[inp.dataset.key] = inp.value; applyShapeStyle(); }));
  if (SHAPE_TOOLS.includes(t)) {
    el.querySelectorAll('input[data-key="fillOn"], input[data-key="strokeOn"]').forEach((inp) => inp.addEventListener('change', applyShapeStyle));
    el.querySelectorAll('input[data-key="strokeWidth"]').forEach((inp) => inp.addEventListener('change', applyShapeStyle));
  }
  el.querySelectorAll('select[data-key]').forEach((sel) =>
    sel.addEventListener('change', () => { s[sel.dataset.key] = sel.value; sel.blur(); if (t === 'crop') setCropRatio(sel.value); }));
  el.querySelectorAll('input[type="checkbox"]').forEach((inp) =>
    inp.addEventListener('change', () => { s[inp.dataset.key] = inp.checked; inp.blur(); }));
  el.querySelectorAll('[data-cmd-opt]').forEach((b) =>
    b.addEventListener('click', () => { b.blur(); runCommand(b.dataset.cmdOpt); }));
  el.querySelectorAll('[data-mode]').forEach((b) =>
    b.addEventListener('click', () => { state.selMode = Number(b.dataset.mode); renderToolOptions(); }));
}

function setToolSetting(key, value, source) {
  const s = state.tools[state.tool];
  const o = TOOLS[state.tool].opts?.find((d) => d.key === key);
  if (!s || !o || Number.isNaN(value)) return;
  s[key] = Math.round(Math.min(o.maxInput, Math.max(o.min, value)));
  document.querySelectorAll(`#tool-options input[data-key="${key}"]`).forEach((i) => { if (i !== source) i.value = s[key]; });
  updateBrushCursor();
}

function updateCursor() {
  const c = $('#view');
  const t = spaceDown ? 'hand' : state.tool;
  if (tf && !spaceDown && drag?.type !== 'pan') {
    c.style.cursor = lastPointer ? tf.ft.cursorAt(lastPointer, lastMods) : 'default';
    return viewport.setCursor(null);
  }
  c.style.cursor = drag?.type === 'pan' ? 'grabbing'
    : t === 'hand' ? 'grab'
    : t === 'zoom' ? 'zoom-in'
    : t === 'move' ? 'move'
    : t === 'text' ? 'text'
    : t === 'direct' ? 'default'
    : t === 'pen' ? 'crosshair'
    : t === 'crop' ? (lastPointer && cropBox ? cropCursor(lastPointer) : 'crosshair')
    : PAINT_TOOLS.includes(t) ? 'none'
    : 'crosshair';
  updateBrushCursor();
}

function updateBrushCursor() {
  const show = !tf && lastPointer && !spaceDown && drag?.type !== 'pan' && PAINT_TOOLS.includes(state.tool);
  viewport.setCursor(show ? { ...lastPointer, r: state.tools[state.tool].size / 2 } : null);
}

/* ---------------------------------------------------------------- */
/* Canvas interaction                                                */
/* ---------------------------------------------------------------- */

let drag = null;      // the current pointer drag: { type: 'stroke' | 'pick' | 'pan' | 'marquee' | 'lasso' | 'move', … }
let poly = null;      // polygonal lasso in progress (spans several clicks)
let spaceDown = false;
let lastStrokeEnd = null;
let lastPointer = null;
let lastMods = {};

const selModeFrom = (e) => (e.shiftKey && e.altKey ? 3 : e.shiftKey ? 1 : e.altKey ? 2 : state.selMode);

function pickColor(p) {
  const x = Math.floor(p.x), y = Math.floor(p.y);
  if (x < 0 || y < 0 || x >= engine.width || y >= engine.height) return;
  viewport.flush();
  const px = engine.outputPixels();
  const i = (y * engine.width + x) * 4;
  if (px[i + 3] === 0) return;
  state.fg = [px[i], px[i + 1], px[i + 2]];
  updateSwatches();
}

// ---- Brush / eraser strokes ----

function dabAt(p, pressure) {
  const s = state.tools[drag.tool];
  const r = (s.size / 2) * pressure;
  if (drag.mask) {
    if (drag.tool === 'blur') return engine.maskBlurDab(state.active, p.x, p.y, r, s.hardness / 100, (s.strength / 100) * pressure);
    const value = lum(drag.tool === 'eraser' ? state.bg : state.fg);
    return engine.maskDab(state.active, p.x, p.y, r, s.hardness / 100, value, s.flow / 100);
  }
  if (drag.tool === 'sharpen') return engine.sharpenDab(state.active, p.x, p.y, r, s.hardness / 100, (s.strength / 100) * pressure);
  if (drag.tool === 'smudge') return engine.smudgeDab(state.active, p.x, p.y, s.size / 2, s.hardness / 100, s.strength / 100);
  if (drag.tool === 'dodge' || drag.tool === 'burn') {
    return engine.toneDab(state.active, p.x, p.y, r, s.hardness / 100, drag.tool === 'burn', Number(s.range), (s.exposure / 100) * pressure);
  }
  if (drag.tool === 'blur') return engine.blurDab(state.active, p.x, p.y, r, s.hardness / 100, (s.strength / 100) * pressure);
  if (drag.tool === 'clone' || drag.tool === 'heal' || drag.tool === 'spotheal') {
    drag.path?.push(p.x, p.y, r);
    const alpha = drag.tool === 'clone' ? s.flow / 100 : 1;
    return engine.cloneDab(state.active, p.x, p.y, drag.dx, drag.dy, r, s.hardness / 100, alpha);
  }
  engine.dab(state.active, p.x, p.y, r, s.hardness / 100, state.fg, s.flow / 100, drag.tool === 'eraser');
}

// Place dabs along the segment with even spacing, carrying leftover distance.
function strokeTo(p, pressure) {
  const s = state.tools[drag.tool];
  const spacing = Math.max(0.5, s.size * pressure * (['blur', 'sharpen', 'dodge', 'burn'].includes(drag.tool) ? 0.25 : 0.1));
  const { last } = drag;
  const dx = p.x - last.x, dy = p.y - last.y;
  const dist = Math.hypot(dx, dy);
  if (dist === 0) return;
  let t = spacing - drag.carry;
  while (t <= dist) {
    dabAt({ x: last.x + (dx * t) / dist, y: last.y + (dy * t) / dist }, pressure);
    t += spacing;
  }
  drag.carry = dist - (t - spacing);
  drag.last = p;
}

const pressureOf = (e) => (e.pointerType === 'pen' ? Math.max(0.05, e.pressure || 0) : 1);

function startStroke(p, e) {
  if (!requireVisibleLayer()) return;
  if (RETOUCH.includes(state.tool) && notOnMask()) return;
  if (SOURCE_TOOLS.includes(state.tool) && !state.cloneSource) {
    return flash(`Alt-click to choose where the ${TOOLS[state.tool].name} copies from first`);
  }
  ensureRaster();
  engine.beginEdit();
  const pressure = pressureOf(e);
  const mask = editingMask();
  if (['clone', 'heal', 'spotheal'].includes(state.tool)) return startRetouch(p, e, pressure);
  if (state.tool === 'smudge') { // smudge only acts once the brush moves
    engine.smudgeBegin(state.active, p.x, p.y, state.tools.smudge.size / 2);
    drag = { type: 'stroke', tool: 'smudge', last: p, carry: 0, mask };
    return;
  }
  if (e.shiftKey && lastStrokeEnd) {
    drag = { type: 'stroke', tool: state.tool, last: lastStrokeEnd, carry: 0, mask };
    strokeTo(p, pressure);
  } else {
    drag = { type: 'stroke', tool: state.tool, last: p, carry: 0, mask };
    dabAt(p, pressure);
  }
}

function endStroke() {
  const d = drag;
  const { tool, last, mask } = drag;
  drag = null;
  lastStrokeEnd = last;
  if (tool === 'smudge') engine.smudgeEnd();
  if (tool === 'clone' || tool === 'heal' || tool === 'spotheal') return endRetouch(tool, d);
  commitPixels((TOOLS[tool]?.name ?? 'Brush') + (mask ? ' (Mask)' : ''));
}

// ---- Clone Stamp, Healing Brush, Spot Healing Brush ----

function setCloneSource(p) {
  state.cloneSource = { x: p.x, y: p.y };
  state.cloneOffset = null;
  flash('Source set — now paint where you want to copy it');
  viewport.requestDraw();
}

function startRetouch(p, e, pressure) {
  const tool = state.tool, s = state.tools[tool];
  let dx = 0, dy = 0;
  if (tool !== 'spotheal') {
    if (s.aligned && state.cloneOffset) ({ dx, dy } = state.cloneOffset);
    else { dx = state.cloneSource.x - p.x; dy = state.cloneSource.y - p.y; }
    state.cloneOffset = { dx, dy };
  }
  if (s.allLayers) viewport.flush(); // the composite is the source
  try {
    engine.retouchBegin({ allLayers: s.allLayers, heal: tool !== 'clone' });
  } catch (err) {
    engine.endEdit();
    return flash(err.message);
  }
  drag = { type: 'stroke', tool, last: p, carry: 0, mask: false, dx: Math.round(dx), dy: Math.round(dy), path: tool === 'spotheal' ? [] : null };
  if (e.shiftKey && lastStrokeEnd) { drag.last = lastStrokeEnd; strokeTo(p, pressure); } else dabAt(p, pressure);
}

function endRetouch(tool, d) {
  try {
    if (tool === 'clone') engine.retouchEnd();
    else if (tool === 'heal') engine.healEnd(state.active, d.dx, d.dy);
    else engine.spotHealEnd(state.active);
  } catch (err) {
    engine.retouchEnd();
    flash(err.message);
  }
  commitPixels(TOOLS[tool].name);
  viewport.requestDraw();
}

// ---- Quick Selection ----
// The first stroke starts a new selection; strokes right after it add to it (like Photoshop).

let quickSelVersion = -1;

function startQuickSelect(p, e) {
  const s = state.tools.quicksel;
  let mode = selModeFrom(e); // 0 new, 1 add, 2 subtract, 3 intersect (treated as add)
  if (mode === 0 && engine.hasSelection && engine.selectionVersion === quickSelVersion) mode = 1;
  const src = s.allLayers ? -1 : state.active;
  if (src >= 0 && !isPixels(activeLayer())) return flash('Select a pixel layer, or turn on Sample all layers');
  if (src < 0) viewport.flush();
  engine.beginEdit();
  if (mode === 0) engine.deselect();
  drag = { type: 'quicksel', src, subtract: mode === 2, last: p, carry: 0 };
  quickSelectDab(p);
}

function quickSelectDab(p) {
  try {
    engine.quickSelect(drag.src, p.x, p.y, state.tools.quicksel.size / 2, drag.subtract);
  } catch (err) {
    flash(err.message);
  }
}

function quickSelectTo(p) {
  const spacing = Math.max(2, state.tools.quicksel.size * 0.4);
  const { last } = drag;
  const dx = p.x - last.x, dy = p.y - last.y, dist = Math.hypot(dx, dy);
  if (dist < spacing) return;
  for (let t = spacing; t <= dist; t += spacing) quickSelectDab({ x: last.x + (dx * t) / dist, y: last.y + (dy * t) / dist });
  drag.last = { x: last.x + (dx * Math.floor(dist / spacing) * spacing) / dist, y: last.y + (dy * Math.floor(dist / spacing) * spacing) / dist };
}

function finishQuickSelect() {
  drag = null;
  commitPixels('Quick Selection');
  quickSelVersion = engine.selectionVersion;
}

// ---- AI subject (Remove Background, Select Subject) ----

// Where the model's soft answer meets the image: sharpen it against the real edges.
const refineRadiusFor = (w, h) => Math.max(3, Math.min(32, Math.round((Math.max(w, h) / 320) * 2)));

// A temporary layer whose alpha is `mask`, for turning a mask into a selection.
function maskLayer(mask, w, h) {
  const px = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < mask.length; i++) { px[i * 4] = px[i * 4 + 1] = px[i * 4 + 2] = 255; px[i * 4 + 3] = mask[i]; }
  const id = engine.createLayer();
  engine.writePixels(id, 0, 0, w, h, px);
  return id;
}

async function removeBackground() {
  cancelInteractions();
  const l = activeLayer();
  if (!l || !isPixels(l)) return flash('Pick a pixel layer to remove its background');
  if (l.text || l.shape) return flash('Rasterize this layer first (Layer › Rasterize)');
  if (l.mask) return flash('This layer already has a mask — apply or delete it first');
  const e = engine, W = e.width, H = e.height;
  document.body.classList.add('busy');
  flash('Removing the background…');
  let tmp = -1;
  try {
    const mask = await subjectMask(e.readRect(l.id, 0, 0, W, H), W, H);
    if (engine !== e || !allLayers().includes(l)) return; // switched documents meanwhile
    tmp = maskLayer(mask, W, H);
    compoundEdit('Remove Background', () => {
      engine.selectionFromAlpha(tmp, 0);
      engine.refineEdge(l.id, refineRadiusFor(W, H), 25, 0);
      l.mask = { has: true, on: true, fill: 0 };
      engine.setMaskState(l.id, l.mask);
      engine.maskReset(l.id);
      engine.maskFromSelection(l.id, false);
      engine.deselect();
      state.maskEdit = false;
    });
    record({ cmd: 'remove-bg' });
    renderLayers();
    flash('Background removed with a layer mask — paint the mask white to bring parts back, black to hide more');
  } catch (err) {
    flash(`Couldn't remove the background: ${err.message}`);
  } finally {
    if (tmp >= 0) e.destroyLayer(tmp);
    document.body.classList.remove('busy');
  }
}

async function selectSubjectAI() {
  const e = engine, W = e.width, H = e.height;
  viewport.flush();
  const mask = await subjectMask(e.outputPixels().slice(), W, H);
  if (engine !== e) return false;
  const tmp = maskLayer(mask, W, H);
  try {
    pixelEdit('Select Subject', () => {
      engine.selectionFromAlpha(tmp, 0);
      engine.refineEdge(-1, refineRadiusFor(W, H), 25, 0);
    });
  } finally {
    engine.destroyLayer(tmp);
  }
  return engine.hasSelection;
}

async function selectSubject() {
  cancelInteractions();
  viewport.flush();
  document.body.classList.add('busy');
  flash('Looking for the subject…');
  try {
    const found = await selectSubjectAI();
    flash(found ? 'Subject selected — refine it with Quick Selection or Select > Refine Edge' : 'Couldn’t find a subject that stands out from the background');
    return found;
  } catch (err) {
    console.warn('AI Select Subject unavailable, using the classic one:', err);
  } finally {
    document.body.classList.remove('busy');
  }
  return selectSubjectClassic();
}

function selectSubjectClassic() {
  cancelInteractions();
  viewport.flush();
  document.body.classList.add('busy');
  flash('Looking for the subject…');
  return new Promise((resolve) => setTimeout(() => { // let the message paint first
    let found = false;
    pixelEdit('Select Subject', () => { found = engine.selectSubject(-1, 0); });
    document.body.classList.remove('busy');
    flash(found ? 'Subject selected — refine it with Quick Selection or Select > Refine Edge' : 'Couldn’t find a subject that stands out from the background');
    resolve(found);
  }, 30));
}

function refineEdge() {
  if (!requireSelection()) return;
  cancelInteractions();
  viewport.flush();
  openAdjustment('refine', { engine, layerId: -1, onError: flash, onCommit: (label, patch, values) => { pushPatch(label, patch); record({ adjust: 'refine', values }); } });
}

// ---- Patch ----

function startPatch(p, e, local) {
  const inside = engine.hasSelection && engine.x.sel_at(Math.floor(p.x), Math.floor(p.y)) > 127 && !e.shiftKey && !e.altKey;
  if (!inside) { // draw the area to patch, like the Lasso
    drag = { type: 'lasso', points: [p.x, p.y], mode: selModeFrom(e), lastScreen: local };
    return;
  }
  if (!requireVisibleLayer() || notOnMask()) return;
  drag = { type: 'patch', start: p, dx: 0, dy: 0 };
}

function finishPatch() {
  const d = drag;
  drag = null;
  viewport.antsOffset = { x: 0, y: 0 };
  viewport.requestDraw();
  if (!d.dx && !d.dy) return;
  ensureRaster();
  if (state.tools.patch.allLayers) viewport.flush();
  pixelEdit('Patch', () => engine.patch(state.active, d.dx, d.dy, state.tools.patch.allLayers));
}

function redEyeAt(p) {
  if (!requireVisibleLayer() || notOnMask()) return;
  ensureRaster();
  const s = state.tools.redeye;
  pixelEdit('Red Eye', () => engine.redEye(state.active, p.x, p.y, s.size / 2, s.darken / 100));
}

// ---- Marquee & lasso ----

function marqueeRect(d) {
  let { x: x0, y: y0 } = d.start;
  let w = d.cur.x - x0, h = d.cur.y - y0;
  if (d.shift && !d.shiftAtStart) { // constrain to square / circle
    const s = Math.max(Math.abs(w), Math.abs(h));
    w = Math.sign(w || 1) * s;
    h = Math.sign(h || 1) * s;
  }
  if (d.alt && !d.altAtStart) { // draw from the center
    x0 -= w;
    y0 -= h;
    w *= 2;
    h *= 2;
  }
  const rx = Math.min(x0, x0 + w), ry = Math.min(y0, y0 + h);
  const ax = Math.round(rx), ay = Math.round(ry);
  return { x: ax, y: ay, w: Math.round(rx + Math.abs(w)) - ax, h: Math.round(ry + Math.abs(h)) - ay };
}

function deselectIfReplacing(mode) {
  if (mode === 0 && engine.hasSelection) pixelEdit('Deselect', () => engine.deselect());
}

function finishMarquee() {
  const d = drag;
  drag = null;
  const r = marqueeRect(d);
  const feather = state.tools[d.tool].feather;
  viewport.requestDraw();
  if (r.w < 1 || r.h < 1) return deselectIfReplacing(d.mode);
  if (d.tool === 'marquee') pixelEdit('Rectangular Marquee', () => engine.selectRect(r.x, r.y, r.w, r.h, d.mode, feather));
  else pixelEdit('Elliptical Marquee', () => engine.selectEllipse(r.x, r.y, r.w, r.h, d.mode, feather));
}

function finishLasso() {
  const d = drag;
  drag = null;
  viewport.requestDraw();
  if (d.points.length < 6) return deselectIfReplacing(d.mode);
  pixelEdit('Lasso', () => engine.selectPolygon(d.points, d.mode, state.tools.lasso.feather));
}

function polyClick(p, e) {
  if (!poly) {
    poly = { points: [p.x, p.y], mode: selModeFrom(e), cur: p };
    return;
  }
  const first = viewport.toScreen(poly.points[0], poly.points[1]);
  const here = viewport.toScreen(p.x, p.y);
  if (e.detail >= 2 || (poly.points.length >= 6 && Math.hypot(first.x - here.x, first.y - here.y) < 8)) return closePoly();
  poly.points.push(p.x, p.y);
  viewport.requestDraw();
}

function closePoly() {
  const { points, mode } = poly;
  poly = null;
  viewport.requestDraw();
  if (points.length < 6) return;
  pixelEdit('Polygonal Lasso', () => engine.selectPolygon(points, mode, state.tools.polylasso.feather));
}

function cancelPoly() {
  poly = null;
  viewport.requestDraw();
}

// ---- Wand & bucket ----

function wandAt(p, mode) {
  const o = state.tools.wand;
  if (o.allLayers) viewport.flush();
  pixelEdit('Magic Wand', () => engine.selectWand(p.x, p.y, { ...o, layer: state.active, mode }));
}

function bucketAt(p) {
  if (notOnMask() || !requireVisibleLayer()) return;
  ensureRaster();
  const o = state.tools.bucket;
  if (o.allLayers) viewport.flush();
  pixelEdit('Paint Bucket', () => engine.bucket(state.active, p.x, p.y, state.fg, { ...o, opacity: o.opacity / 100 }));
}

function magicEraseAt(p) {
  if (notOnMask() || !requireVisibleLayer()) return;
  ensureRaster();
  const o = state.tools.magiceraser;
  if (o.allLayers) viewport.flush();
  pixelEdit('Magic Eraser', () => engine.magicErase(state.active, p.x, p.y, o));
}

// ---- Gradient ----

function gradientColors() {
  const o = state.tools.gradient;
  let c0, c1;
  if (o.preset === 'fg-clear') { c0 = [...state.fg, 255]; c1 = [...state.fg, 0]; }
  else if (o.preset === 'bw') { c0 = [0, 0, 0, 255]; c1 = [255, 255, 255, 255]; }
  else { c0 = [...state.fg, 255]; c1 = [...state.bg, 255]; }
  return o.reverse ? [c1, c0] : [c0, c1];
}

function gradientEnd(d, p, shift) {
  if (!shift) return p;
  const dx = p.x - d.start.x, dy = p.y - d.start.y;
  const a = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4), r = Math.hypot(dx, dy);
  return { x: d.start.x + Math.cos(a) * r, y: d.start.y + Math.sin(a) * r };
}

function finishGradient() {
  const d = drag;
  drag = null;
  viewport.requestDraw();
  if (Math.hypot(d.cur.x - d.start.x, d.cur.y - d.start.y) < 1) return;
  const o = state.tools.gradient;
  const [c0, c1] = gradientColors();
  const mask = editingMask();
  if (!mask) ensureRaster();
  pixelEdit(mask ? 'Gradient (Mask)' : 'Gradient', () => engine.gradient(state.active, {
    x0: d.start.x, y0: d.start.y, x1: d.cur.x, y1: d.cur.y, type: Number(o.type), c0, c1,
    opacity: o.opacity / 100, dither: o.dither, mask,
  }));
}

// ---- Text ----

let textEdit = null; // { id, isNew, props, original, editor }

function drawTextLayer(id, props) {
  engine.clearAll(id);
  if (!props.content.trim()) return;
  const r = renderText(props);
  engine.writePixels(id, r.x, r.y, r.w, r.h, r.data);
}

function textLayerAt(p) {
  for (const l of allLayers().reverse()) {
    if (!l.text || !l.visible) continue;
    const b = textBounds(l.text);
    if (p.x >= b.x - 4 && p.x <= b.x + b.w + 4 && p.y >= b.y - 4 && p.y <= b.y + b.h + 4) return l;
  }
  return null;
}

function beginText(p, existing = textLayerAt(p)) {
  if (textEdit || tf || drag) return;
  let id, props, isNew = !existing;
  if (existing) {
    id = existing.id;
    props = { ...existing.text, color: [...existing.text.color] };
    state.active = id;
    state.maskEdit = false;
    engine.setVisible(id, false); // the editor shows the text while typing
    renderLayers();
  } else {
    id = engine.createLayer();
    props = { content: '', ...state.tools.text, color: [...state.fg], x: p.x, y: p.y };
  }
  textEdit = {
    id, isNew, props, original: JSON.stringify(props),
    editor: new TextEditor({
      viewport, container: $('#viewport'), props,
      onCommit: () => commitText(), onCancel: () => cancelText(),
    }),
  };
  renderToolOptions();
}

function commitText() {
  if (!textEdit) return;
  const te = textEdit;
  textEdit = null;
  te.editor.destroy();
  const props = { ...te.props, content: te.props.content.replace(/\s+$/, '') };
  if (!props.content.trim()) {
    if (te.isNew) engine.destroyLayer(te.id);
    else {
      if (allLayers().length > 1) layerEdit('Delete Type Layer', () => removeNode(te.id));
    }
    syncEngineLayers();
    return renderToolOptions();
  }
  if (te.isNew) {
    compoundEdit('Type Layer', () => {
      drawTextLayer(te.id, props);
      insertLayerAboveActive({ id: te.id, name: layerNameFor(props.content), visible: true, opacity: 1, blend: 0, mask: null, text: props });
    });
  } else if (JSON.stringify(props) !== te.original) {
    compoundEdit('Edit Type', () => {
      const l = findLayer(te.id);
      l.text = props;
      l.name = layerNameFor(props.content);
      drawTextLayer(te.id, props);
    });
  } else {
    syncEngineLayers();
  }
  renderToolOptions();
}

function cancelText() {
  if (!textEdit) return;
  const te = textEdit;
  textEdit = null;
  te.editor.destroy();
  if (te.isNew) engine.destroyLayer(te.id);
  syncEngineLayers();
  renderToolOptions();
}

// ---- Crop ----

let cropBox = null; // { x, y, w, h } in document pixels (w/h may be negative while drawing)

function cropRect() {
  const x0 = Math.round(Math.min(cropBox.x, cropBox.x + cropBox.w)), y0 = Math.round(Math.min(cropBox.y, cropBox.y + cropBox.h));
  const x1 = Math.round(Math.max(cropBox.x, cropBox.x + cropBox.w)), y1 = Math.round(Math.max(cropBox.y, cropBox.y + cropBox.h));
  return { x: x0, y: y0, w: Math.max(1, x1 - x0), h: Math.max(1, y1 - y0) };
}

function cropHandles() {
  const r = cropRect(), out = [];
  for (const v of [-1, 0, 1]) for (const u of [-1, 0, 1]) {
    if (u || v) out.push({ u, v, x: r.x + ((u + 1) / 2) * r.w, y: r.y + ((v + 1) / 2) * r.h });
  }
  return out;
}

function cropHit(p) {
  if (!cropBox) return { type: 'new' };
  const s = viewport.toScreen(p.x, p.y);
  for (const h of cropHandles()) {
    const hs = viewport.toScreen(h.x, h.y);
    if (Math.hypot(hs.x - s.x, hs.y - s.y) <= 8) return { type: 'handle', u: h.u, v: h.v };
  }
  const r = cropRect();
  return p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h ? { type: 'move' } : { type: 'new' };
}

function cropCursor(p) {
  const h = cropHit(p);
  if (h.type === 'move') return 'move';
  if (h.type === 'new') return 'crosshair';
  return h.u && h.v ? (h.u === h.v ? 'nwse-resize' : 'nesw-resize') : h.u ? 'ew-resize' : 'ns-resize';
}

// Width / height the crop box is locked to, or null. Shift locks a free crop to a square.
function cropAspect(shift) {
  const r = state.tools.crop.ratio;
  if (r === 'orig') return engine.width / engine.height;
  if (r && r !== 'free') { const [a, b] = r.split(':').map(Number); return a / b; }
  return shift ? 1 : null;
}

// Fit a box to the aspect: keep it centered, same area-ish (the longer side drives).
function fitBoxToAspect(box, a) {
  const cx = box.x + box.w / 2, cy = box.y + box.h / 2;
  let w = box.w, h = box.h;
  if (w / h > a) w = h * a; else h = w / a;
  w = Math.max(1, Math.round(w)); h = Math.max(1, Math.round(h));
  return { x: Math.round(cx - w / 2), y: Math.round(cy - h / 2), w, h };
}

function setCropRatio(value) {
  state.tools.crop.ratio = value;
  const a = cropAspect(false);
  if (cropBox && a) cropBox = fitBoxToAspect(cropRect(), a);
  renderToolOptions();
  viewport.requestDraw();
}

// Crop the whole document (every layer, so every frame) to a rectangle; may extend past the canvas.
function cropDocumentTo(label, r) {
  return deriveDocument(label, r.w, r.h, [1, 0, r.x, 0, 1, r.y], { keepHidden: !state.tools.crop.deletePixels }, (l) => shiftText(l, -r.x, -r.y));
}

function startCrop(p) {
  const hit = cropHit(p);
  if (hit.type === 'new') cropBox = { x: Math.round(p.x), y: Math.round(p.y), w: 0, h: 0 };
  drag = { type: 'crop', hit, start: p, box: cropBox && cropRect() };
}

function moveCrop(p, shift = false) {
  const { hit, start, box } = drag;
  const a = cropAspect(shift);
  if (hit.type === 'new') {
    let w = Math.round(p.x) - cropBox.x, h = Math.round(p.y) - cropBox.y;
    if (a) { // the longer drag direction drives the size
      const sw = Math.sign(w) || 1, sh = Math.sign(h) || 1;
      if (Math.abs(w) / a >= Math.abs(h)) h = sh * Math.round(Math.abs(w) / a);
      else w = sw * Math.round(Math.abs(h) * a);
    }
    cropBox.w = w;
    cropBox.h = h;
  } else if (hit.type === 'move') {
    const moved = { ...box, x: box.x + Math.round(p.x - start.x), y: box.y + Math.round(p.y - start.y) };
    const r = snapBox(moved);
    cropBox = { ...moved, x: moved.x + Math.round(r.dx), y: moved.y + Math.round(r.dy) };
  } else {
    let x0 = box.x, y0 = box.y, x1 = box.x + box.w, y1 = box.y + box.h;
    if (hit.u < 0) x0 = Math.round(p.x);
    if (hit.u > 0) x1 = Math.round(p.x);
    if (hit.v < 0) y0 = Math.round(p.y);
    if (hit.v > 0) y1 = Math.round(p.y);
    if (a) {
      if (hit.u && hit.v) { // corner: the opposite corner stays put
        const w = Math.abs(x1 - x0), h = Math.abs(y1 - y0);
        const W = w / a >= h ? w : h * a, H = W / a;
        if (hit.u < 0) x0 = Math.round(x1 - W); else x1 = Math.round(x0 + W);
        if (hit.v < 0) y0 = Math.round(y1 - H); else y1 = Math.round(y0 + H);
      } else if (hit.u) { // side: the height follows, centered
        const H = Math.abs(x1 - x0) / a, cy = (box.y + box.h / 2);
        y0 = Math.round(cy - H / 2); y1 = Math.round(cy + H / 2);
      } else {
        const W = Math.abs(y1 - y0) * a, cx = (box.x + box.w / 2);
        x0 = Math.round(cx - W / 2); x1 = Math.round(cx + W / 2);
      }
    }
    cropBox = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }
  const r = cropRect();
  $('#status-pos').textContent = `${r.w} × ${r.h}`;
  const size = $('#tool-options [data-crop-size]');
  if (size) size.textContent = `${r.w} × ${r.h} px`;
}

function applyCrop() {
  if (!cropBox) return;
  const r = cropRect();
  cropBox = null;
  cropDocumentTo('Crop', r);
  renderToolOptions();
}

function drawCropOverlay(ctx) {
  const r = cropRect();
  const a = viewport.toScreen(r.x, r.y), w = r.w * viewport.zoom, h = r.h * viewport.zoom;
  ctx.beginPath();
  ctx.rect(0, 0, viewport.cw, viewport.ch);
  ctx.rect(a.x, a.y, w, h);
  ctx.fillStyle = 'rgba(0,0,0,0.55)';
  ctx.fill('evenodd');
  ctx.strokeStyle = 'rgba(255,255,255,0.35)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let i = 1; i < 3; i++) {
    ctx.moveTo(a.x + (w * i) / 3, a.y); ctx.lineTo(a.x + (w * i) / 3, a.y + h);
    ctx.moveTo(a.x, a.y + (h * i) / 3); ctx.lineTo(a.x + w, a.y + (h * i) / 3);
  }
  ctx.stroke();
  ctx.strokeStyle = '#fff';
  ctx.strokeRect(Math.round(a.x) + 0.5, Math.round(a.y) + 0.5, Math.round(w), Math.round(h));
  for (const hd of cropHandles()) {
    const s = viewport.toScreen(hd.x, hd.y);
    ctx.fillStyle = '#fff';
    ctx.fillRect(Math.round(s.x) - 4, Math.round(s.y) - 4, 8, 8);
    ctx.strokeStyle = '#1b1b1d';
    ctx.strokeRect(Math.round(s.x) - 4.5, Math.round(s.y) - 4.5, 9, 9);
  }
}

// ---- Whole-document changes ----

function shiftText(l, dx, dy) {
  if (l.text) l.text = { ...l.text, x: l.text.x + dx, y: l.text.y + dy };
  if (l.shape) l.shape = { ...l.shape, path: translatePath(l.shape.path, dx, dy) };
}

function onDocumentResized() {
  viewport.attachDocument();
  fxRendered.clear();
  lastSelVersion = -1;
  $('#status-size').textContent = `${engine.width} × ${engine.height} px`;
}

/**
 * Replace the document with a w × h one built through the map `inv` (new -> old pixel).
 * The old document stays alive so undo can swap back.
 */
function deriveDocument(label, w, h, inv, opts = {}, updateLayer) {
  cancelInteractions();
  if (w === engine.width && h === engine.height && inv.join() === '1,0,0,0,1,0') return false;
  const before = snapshot();
  const plans = planHiddenPixels(w, h, inv, opts.keepHidden !== false);
  const handle = engine.deriveDocument(w, h, inv, opts);
  if (!handle) {
    flash('Not enough memory for that size');
    return false;
  }
  state.viewMask = null;
  if (updateLayer) allLayers().forEach(updateLayer);
  for (const l of allLayers()) if (l.off) l.off = null;
  for (const plan of plans) { // hidden pixels: what's still outside, and what came back in
    const l = findLayer(plan.id);
    if (!l) continue;
    l.off = plan.off;
    if (plan.inside) paintImageOver(plan.id, plan.inside);
  }
  const after = snapshot();
  const swapTo = (snap) => {
    engine.swapDocument(handle);
    restore(snap);
    onDocumentResized();
  };
  history.push({ label, undo: () => swapTo(before), redo: () => swapTo(after), dispose: () => engine.freeDocument(handle) });
  syncEngineLayers();
  onDocumentResized();
  renderLayers();
  return true;
}

const rasterizeText = (l) => { l.text = null; l.shape = null; };

function rotateCanvas(kind) {
  const W = engine.width, H = engine.height;
  const maps = {
    'rotate-cw': [H, W, [0, 1, 0, -1, 0, H], 'Rotate 90° Clockwise'],
    'rotate-ccw': [H, W, [0, -1, W, 1, 0, 0], 'Rotate 90° Counter Clockwise'],
    'rotate-180': [W, H, [-1, 0, W, 0, -1, H], 'Rotate 180°'],
    'flip-h': [W, H, [-1, 0, W, 0, 1, 0], 'Flip Canvas Horizontal'],
    'flip-v': [W, H, [1, 0, 0, 0, -1, H], 'Flip Canvas Vertical'],
  };
  const [w, h, inv, label] = maps[kind];
  deriveDocument(label, w, h, inv, {}, rasterizeText);
}

// ---- Trim to Content ----

// The area anything is drawn in: every layer that shows in at least one frame (or is visible, with no
// animation), clipped to the canvas. Null when it's all empty.
function contentBounds() {
  let shown;
  if (animOn()) {
    syncFrameFromLayers();
    const frames = state.anim.frames;
    shown = (l) => frames.some((f) => !f.hidden.includes(l.id));
  } else shown = (l) => l.visible;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const l of pixelLayers()) {
    if (!shown(l)) continue;
    const b = engine.layerBounds(l.id);
    if (!b) continue;
    x0 = Math.min(x0, b.x); y0 = Math.min(y0, b.y);
    x1 = Math.max(x1, b.x + b.w); y1 = Math.max(y1, b.y + b.h);
  }
  x0 = Math.max(0, x0); y0 = Math.max(0, y0);
  x1 = Math.min(engine.width, x1); y1 = Math.min(engine.height, y1);
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
}

const trimPrefs = { shape: 'square', pad: 2 };

async function trimDocumentToContent() {
  const b = contentBounds();
  if (!b) return flash('There is nothing on the canvas to trim to');
  if (b.w === engine.width && b.h === engine.height && pixelLayers().some((l) => {
    const lb = engine.layerBounds(l.id);
    return lb && lb.w >= engine.width && lb.h >= engine.height;
  })) flash('A layer fills the whole canvas (an opaque background?) — hide or delete it to trim to the artwork');
  const frames = animOn() ? state.anim.frames.length : 0;
  const v = await askOrPreset(() => askForm({
    title: 'Trim to Content',
    values: { ...trimPrefs },
    build: (box, values) => {
      const note = () => {
        const r = trimRect(b, values.shape, values.pad);
        box.querySelector('[data-trim-note]').textContent = `Artwork: ${b.w} × ${b.h} px → new canvas ${r.w} × ${r.h} px`;
      };
      box.innerHTML = `<div class="form-note">Crops away the empty space around the artwork${frames ? `, using what appears in any of the ${frames} frames — every frame is cropped the same way` : ''}.</div>
        <label>Shape <select data-k="shape"><option value="square">Square (emotes, badges, stickers)</option><option value="tight">Tight fit</option>
          <option value="16:9">16:9</option><option value="4:3">4:3</option><option value="9:16">9:16</option></select></label>
        <label>Padding around the artwork (px) <input type="number" data-k="pad" min="0" max="2000" value="${values.pad}"></label>
        <div class="form-note" data-trim-note></div>`;
      box.querySelector('[data-k="shape"]').value = values.shape;
      box.querySelectorAll('[data-k]').forEach((i) => i.addEventListener('input', () => {
        values[i.dataset.k] = i.tagName === 'SELECT' ? i.value : Math.max(0, Math.round(Number(i.value) || 0));
        note();
      }));
      note();
    },
  }));
  if (!v) return;
  Object.assign(trimPrefs, { shape: v.shape, pad: v.pad });
  record({ cmd: 'trim-content', values: v });
  const r = trimRect(b, v.shape, v.pad);
  if (!deriveDocument('Trim to Content', r.w, r.h, [1, 0, r.x, 0, 1, r.y], { keepHidden: true }, (l) => shiftText(l, -r.x, -r.y))) return flash('Already trimmed');
  flash(`Trimmed to ${r.w} × ${r.h} px${frames ? ` — all ${frames} frames` : ''}`);
}

async function canvasSizeDialog() {
  const W = engine.width, H = engine.height;
  const v = await askOrPreset(() => askForm({
    title: 'Canvas Size',
    values: { w: W, h: H, ax: 0.5, ay: 0.5, fill: 'transparent' },
    build: (box, values) => {
      box.innerHTML = `<div class="form-note">Current size: ${W} × ${H} px</div>
        <div class="row2"><label>Width <input type="number" data-k="w" min="1" max="30000" value="${values.w}"></label>
        <label>Height <input type="number" data-k="h" min="1" max="30000" value="${values.h}"></label></div>
        <div class="anchor-row"><span>Anchor</span><div class="anchor">${[0, 0.5, 1].map((ay) => [0, 0.5, 1].map((ax) =>
          `<button type="button" data-ax="${ax}" data-ay="${ay}" class="${ax === 0.5 && ay === 0.5 ? 'on' : ''}"></button>`).join('')).join('')}</div></div>
        <label>New area on the bottom layer
          <select data-k="fill"><option value="transparent">Transparent</option><option value="bg">Background color</option><option value="white">White</option><option value="black">Black</option></select></label>`;
      box.querySelectorAll('[data-k]').forEach((i) => i.addEventListener('input', () => {
        values[i.dataset.k] = i.tagName === 'SELECT' ? i.value : Math.round(Number(i.value));
      }));
      box.querySelectorAll('[data-ax]').forEach((b) => b.addEventListener('click', () => {
        box.querySelectorAll('[data-ax]').forEach((x) => x.classList.toggle('on', x === b));
        values.ax = Number(b.dataset.ax);
        values.ay = Number(b.dataset.ay);
      }));
    },
  }));
  if (!v || !(v.w >= 1 && v.h >= 1)) return;
  record({ cmd: 'canvas-size', values: v });
  const dx = Math.round((v.w - W) * v.ax), dy = Math.round((v.h - H) * v.ay);
  const colors = { transparent: null, bg: [...state.bg, 255], white: [255, 255, 255, 255], black: [0, 0, 0, 255] };
  const ext = colors[v.fill];
  deriveDocument('Canvas Size', v.w, v.h, [1, 0, -dx, 0, 1, -dy],
    ext && pixelLayers()[0] ? { extLayer: pixelLayers()[0].id, extColor: ext } : {}, (l) => shiftText(l, dx, dy));
}

async function imageSizeDialog() {
  const W = engine.width, H = engine.height;
  const v = await askOrPreset(() => askForm({
    title: 'Image Size',
    values: { w: W, h: H, keep: true },
    build: (box, values) => {
      box.innerHTML = `<div class="form-note">Current size: ${W} × ${H} px</div>
        <div class="row2"><label>Width <input type="number" data-k="w" min="1" max="30000" value="${W}"></label>
        <label>Height <input type="number" data-k="h" min="1" max="30000" value="${H}"></label></div>
        <label class="check"><input type="checkbox" data-k="keep" checked> Constrain proportions</label>
        <div class="form-note warn" data-stretch hidden>This changes the shape, so the image will look stretched or squished.
          To make it square without stretching, use <b>Image › Trim to Content</b> or <b>Canvas Size</b> first.</div>
        <div class="form-note">Layers, masks, text and layer styles are all resized.</div>`;
      const wi = box.querySelector('[data-k="w"]'), hi = box.querySelector('[data-k="h"]'), warn = box.querySelector('[data-stretch]');
      const check = () => { warn.hidden = !(values.w >= 1 && values.h >= 1) || Math.abs((values.w / values.h) / (W / H) - 1) < 0.02; };
      wi.addEventListener('input', () => {
        values.w = Math.round(Number(wi.value));
        if (values.keep) { values.h = Math.max(1, Math.round((values.w * H) / W)); hi.value = values.h; }
        check();
      });
      hi.addEventListener('input', () => {
        values.h = Math.round(Number(hi.value));
        if (values.keep) { values.w = Math.max(1, Math.round((values.h * W) / H)); wi.value = values.w; }
        check();
      });
      box.querySelector('[data-k="keep"]').addEventListener('change', (e) => {
        values.keep = e.target.checked;
        if (values.keep) { values.h = Math.max(1, Math.round((values.w * H) / W)); hi.value = values.h; }
        check();
      });
    },
  }));
  if (v?.keep) v.h = Math.max(1, Math.round((v.w * H) / W)); // played back on any image: keep its proportions
  if (!v || !(v.w >= 1 && v.h >= 1) || (v.w === W && v.h === H)) return;
  record({ cmd: 'image-size', values: { w: v.w, h: v.h, keep: !!v.keep } });
  const kx = v.w / W, ky = v.h / H, k = Math.sqrt(kx * ky);
  const ss = Math.min(4, Math.max(1, Math.ceil(Math.max(1 / kx, 1 / ky))));
  deriveDocument('Image Size', v.w, v.h, [1 / kx, 0, 0, 0, 1 / ky, 0], { resample: ss }, (l) => {
    if (l.text) l.text = { ...l.text, x: l.text.x * kx, y: l.text.y * ky, size: Math.max(1, Math.round(l.text.size * k * 10) / 10) };
    if (l.shape) l.shape = { ...l.shape, path: mapPath(l.shape.path, (x, y) => [x * kx, y * ky]), stroke: l.shape.stroke && { ...l.shape.stroke, width: l.shape.stroke.width * k } };
    if (l.fx) {
      const f = structuredClone(l.fx);
      for (const e of Object.values(f)) for (const key of ['size', 'distance']) if (typeof e[key] === 'number') e[key] = Math.round(e[key] * k * 10) / 10;
      l.fx = f;
    }
  });
}

// ---- Free Transform ----

let tf = null;          // { ft, layerId, floatId, selBox }
let tfPending = false;

async function startTransform() {
  if (tf || tfPending || drag) return;
  if (!requireVisibleLayer()) return;
  const layer = activeLayer();
  tfPending = true;
  try {
    engine.beginEdit();
    let floatId = null, srcId = layer.id, selBox = null;
    if (engine.hasSelection) {
      // Lift the selected pixels; they are dropped back (transformed) on apply.
      selBox = engine.selectionBounds();
      floatId = engine.createLayer();
      engine.extractSelection(layer.id, floatId, true);
      srcId = floatId;
    }
    let box = engine.layerBounds(srcId), full = null;
    if (floatId === null && layer.off && keepsHidden(layer)) { // include what's outside the canvas
      full = fullContent(layer);
      box = full && { x: full.x, y: full.y, w: full.w, h: full.h };
    }
    if (!box) {
      if (floatId !== null) engine.destroyLayer(floatId);
      const p = engine.endEdit();
      if (p) { engine.applyPatch(p); engine.freePatch(p); }
      return flash(engine.hasSelection ? 'The selected area is empty' : 'The layer is empty');
    }
    const before = snapshot();
    const data = full ? full.data : engine.readRect(srcId, box.x, box.y, box.w, box.h);
    const bitmap = await createImageBitmap(new ImageData(data, box.w, box.h));
    if (floatId === null) engine.setVisible(layer.id, false); // the preview stands in for it
    viewport.antsHidden = true;
    document.body.classList.add('transforming');
    tf = { ft: new FreeTransform({ viewport, bitmap, box, opacity: layer.opacity }), layerId: layer.id, floatId, selBox, before, hadOff: !!full };
    renderToolOptions();
    updateCursor();
    viewport.requestDraw();
  } finally {
    tfPending = false;
  }
}

function endTransformUI(t) {
  t.ft.bitmap.close();
  syncEngineLayers();
  viewport.antsHidden = false;
  document.body.classList.remove('transforming');
  renderToolOptions();
  updateCursor();
  viewport.requestDraw();
}

function applyTransform() {
  if (!tf) return;
  const t = tf;
  if (t.ft.isIdentity) return cancelTransform();
  tf = null;
  const ft = t.ft, inv = ft.engineMap(), box = ft.destBox(), ss = ft.supersample();
  if (!inv) { tf = t; return flash("This shape can't be applied — drag the corners back into a normal four-sided shape"); }
  if (t.floatId !== null) {
    engine.transformLayer(t.floatId, t.layerId, inv, ft.box, box, { over: true, supersample: ss });
    if (t.selBox) engine.transformSelection(inv, t.selBox);
    engine.destroyLayer(t.floatId);
  } else {
    const layer = findLayer(t.layerId), W = engine.width, H = engine.height;
    const leaves = box.x0 < 0 || box.y0 < 0 || box.x1 > W || box.y1 > H;
    let img = null;
    if (keepsHidden(layer) && (t.hadOff || leaves)) {
      img = renderTransform(ft, { x: box.x0, y: box.y0, w: box.x1 - box.x0, h: box.y1 - box.y0 });
      if (!img) flash('The result is too big to keep the parts outside the canvas — they were cut off');
    }
    const tmp = engine.createLayer();
    if (t.hadOff && img) { // the engine only has part of the source: take everything from the full render
      engine.takeTiles(t.layerId, tmp);
      const inside = clipToCanvas(img, W, H);
      if (inside) engine.writePixels(t.layerId, inside.x, inside.y, inside.w, inside.h, inside.data);
    } else {
      engine.transformLayer(t.layerId, tmp, inv, ft.box, box, { supersample: ss });
      engine.takeTiles(t.layerId, tmp);
    }
    engine.destroyLayer(tmp);
    if (layer?.mask) engine.transformMask(t.layerId, inv);
    if (keepsHidden(layer) && (t.hadOff || leaves || layer.off)) {
      layer.off = img ? trimOff(img, W, H) : null;
      endTransformUI(t);
      return pushCompound(t.label ?? (ft.mode === 'warp' ? 'Warp' : ft.mode === 'quad' ? ft.modeName : 'Free Transform'), engine.endEdit(), t.before, snapshot());
    }
  }
  endTransformUI(t);
  commitPixels(t.label ?? (ft.mode === 'warp' ? 'Warp' : ft.mode === 'quad' ? ft.modeName : 'Free Transform'));
}

function cancelTransform() {
  if (!tf) return;
  const t = tf;
  tf = null;
  if (t.floatId !== null) engine.destroyLayer(t.floatId);
  const p = engine.endEdit();
  if (p) { engine.applyPatch(p); engine.freePatch(p); }
  endTransformUI(t);
}

// ---- Pixels outside the canvas ----

// Pixel layers keep what's moved or transformed past the canvas edge (text and shapes are
// redrawn from their outlines anyway).
const keepsHidden = (l) => !!l && isPixels(l) && !l.text && !l.shape;

// Everything a layer has, on and off the canvas, as one image (or null when empty).
function fullContent(l) {
  const b = engine.layerBounds(l.id);
  const img = b ? { ...b, data: engine.readRect(l.id, b.x, b.y, b.w, b.h) } : null;
  return mergeImages(img, l.off);
}

// Paint an image (document coordinates, inside the canvas) over a layer's pixels.
function paintImageOver(id, img) {
  const tmp = engine.scratchLayer();
  try {
    engine.writePixels(tmp, img.x, img.y, img.w, img.h, img.data);
    engine.paintFrom(id, tmp, 1, 0, false, { selection: false });
  } finally {
    engine.destroyLayer(tmp);
  }
}

// Bake a whole-layer move, keeping what leaves the canvas and bringing back what re-enters it.
// Returns true when some layer's hidden pixels changed.
function moveHiddenPixels(d) {
  const W = engine.width, H = engine.height, updates = [];
  for (const id of d.layerIds) { // the tiles are still unmoved until commitOffset
    const l = findLayer(id);
    if (!keepsHidden(l)) continue;
    const b = engine.layerBounds(id);
    let leaving = null;
    if (b && (b.x + d.dx < 0 || b.y + d.dy < 0 || b.x + b.w + d.dx > W || b.y + b.h + d.dy > H)) {
      leaving = trimOff({ x: b.x + d.dx, y: b.y + d.dy, w: b.w, h: b.h, data: engine.readRect(id, b.x, b.y, b.w, b.h) }, W, H);
    }
    if (leaving || l.off) updates.push({ l, leaving });
  }
  for (const id of d.layerIds) engine.commitOffset(id);
  for (const { l, leaving } of updates) {
    const moved = shiftImage(l.off, d.dx, d.dy);
    const back = clipToCanvas(moved, W, H);
    if (back) paintImageOver(l.id, back);
    l.off = mergeImages(leaving, trimOff(moved, W, H));
  }
  return updates.length > 0;
}

// Before a canvas change (crop, canvas size, rotate, image size): where each layer's hidden
// pixels end up. inv maps new document coordinates to old ones.
function planHiddenPixels(w, h, inv, keep) {
  if (!keep) return [];
  const [a, b, c, d, e, f] = inv; // oldX = a·x + b·y + c, oldY = d·x + e·y + f
  const det = a * e - b * d;
  if (Math.abs(det) < 1e-12) return [];
  const ia = e / det, ib = -b / det, id = -d / det, ie = a / det; // new = M⁻¹ · (old − t)
  const fwd = [ia, id, ib, ie, -(ia * c + ib * f), -(id * c + ie * f)]; // canvas order
  const exact = [a, b, d, e].every((v) => Number.isInteger(v)) && Number.isInteger(c) && Number.isInteger(f);
  const plans = [];
  for (const l of allLayers()) {
    if (!keepsHidden(l)) continue;
    const bb = engine.layerBounds(l.id);
    let leaves = false;
    if (bb) {
      const xs = [bb.x, bb.x + bb.w].flatMap((x) => [bb.y, bb.y + bb.h].map((y) => fwd[0] * x + fwd[2] * y + fwd[4]));
      const ys = [bb.x, bb.x + bb.w].flatMap((x) => [bb.y, bb.y + bb.h].map((y) => fwd[1] * x + fwd[3] * y + fwd[5]));
      leaves = Math.min(...xs) < -0.5 || Math.min(...ys) < -0.5 || Math.max(...xs) > w + 0.5 || Math.max(...ys) > h + 0.5;
    }
    if (!l.off && !leaves) continue;
    const all = renderAffine(fullContent(l), fwd, { exact });
    plans.push({
      id: l.id,
      off: all ? trimOff(all, w, h) : null,
      inside: l.off ? clipToCanvas(renderAffine(l.off, fwd, { exact }), w, h) : null,
    });
  }
  return plans;
}

// Image > Reveal All: grow the canvas to show everything hidden outside it.
function revealAll() {
  let x0 = 0, y0 = 0, x1 = engine.width, y1 = engine.height;
  for (const l of allLayers()) {
    if (!l.off) continue;
    x0 = Math.min(x0, l.off.x); y0 = Math.min(y0, l.off.y);
    x1 = Math.max(x1, l.off.x + l.off.w); y1 = Math.max(y1, l.off.y + l.off.h);
  }
  if (x0 === 0 && y0 === 0 && x1 === engine.width && y1 === engine.height) return flash('Nothing is hidden outside the canvas');
  deriveDocument('Reveal All', x1 - x0, y1 - y0, [1, 0, x0, 0, 1, y0], {}, (l) => shiftText(l, -x0, -y0));
}

// While dragging layers, show their hidden pixels sliding into view.
function drawHiddenDuringMove(ctx) {
  if (drag?.type !== 'move' || drag.floatId !== null) return;
  const z = viewport.zoom;
  ctx.save();
  ctx.beginPath();
  ctx.rect(viewport.panX, viewport.panY, engine.width * z, engine.height * z);
  ctx.clip();
  ctx.translate(viewport.panX, viewport.panY);
  ctx.scale(z, z);
  ctx.imageSmoothingEnabled = z < 1;
  for (const id of drag.layerIds) {
    const l = findLayer(id);
    if (!l?.off || !l.visible) continue;
    ctx.globalAlpha = l.opacity;
    ctx.drawImage(offDrawable(l.off), l.off.x + drag.dx, l.off.y + drag.dy);
  }
  ctx.restore();
}

// ---- Move ----

function startMove(p) {
  const a = activeLayer();
  if (isGroup(a)) { // move everything in the group
    if (engine.hasSelection) return flash('To move selected pixels, select a single layer'), false;
    if (!a.visible) return flash('The group is hidden — show it first'), false;
    const ids = allLayers(a.children).filter((l) => isPixels(l) || l.mask).map((l) => l.id);
    if (!ids.length) return flash('The group is empty'), false;
    engine.beginEdit();
    drag = { type: 'move', start: p, dx: 0, dy: 0, floatId: null, layerId: a.id, layerIds: ids, before: snapshot() };
    prepareMoveSnap();
    return true;
  }
  if (!requireVisibleLayer()) return false;
  if (engine.hasSelection) ensureRaster(); // moving part of a text layer turns it into pixels
  const layer = activeLayer();
  engine.beginEdit();
  let floatId = null;
  if (engine.hasSelection) {
    // Lift the selected pixels onto a temporary layer right above the active one.
    floatId = engine.createLayer();
    engine.setBlend(floatId, layer.blend);
    engine.setOpacity(floatId, layer.opacity);
    engine.floatCut(layer.id, floatId);
    const ids = orderCodes();
    ids.splice(ids.indexOf(layer.id) + 1, 0, floatId);
    engine.setOrder(ids);
  }
  drag = { type: 'move', start: p, dx: 0, dy: 0, floatId, layerId: layer.id, layerIds: [layer.id], before: snapshot() };
  prepareMoveSnap();
  return true;
}

// What the Move tool snaps: the floating selection's bounds or the moved layers' bounds.
function prepareMoveSnap() {
  if (!drag?.start || !snapOn()) return;
  let box = null;
  if (drag.floatId !== null) box = engine.layerBounds(drag.floatId);
  else {
    for (const id of drag.layerIds) {
      const b = engine.layerBounds(id);
      if (!b) continue;
      box = box ? unionBox(box, b) : b;
    }
  }
  drag.box0 = box;
  if (box) buildSnapTargets(drag.layerIds);
}
const unionBox = (a, b) => {
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
};

function moveTo(dx, dy) {
  drag.dx = dx;
  drag.dy = dy;
  if (drag.floatId !== null) engine.setOffset(drag.floatId, dx, dy);
  else for (const id of drag.layerIds) engine.setOffset(id, dx, dy);
  if (drag.floatId !== null) viewport.antsOffset = { x: dx, y: dy };
  viewport.requestDraw();
  $('#status-pos').textContent = `Δ ${dx}, ${dy}`;
}

function finishMove() {
  const d = drag;
  drag = null;
  let offChanged = false;
  const moved = d.dx !== 0 || d.dy !== 0;
  if (d.floatId !== null) {
    if (moved) {
      engine.floatDrop(d.floatId, d.layerId);
      engine.offsetSelection(d.dx, d.dy);
    }
    engine.destroyLayer(d.floatId);
    syncEngineLayers();
  } else if (moved) {
    offChanged = moveHiddenPixels(d);
  }
  viewport.antsOffset = { x: 0, y: 0 };
  refreshSelectionOutline();
  if (!moved) { // nothing happened: undo the lift silently
    const p = engine.endEdit();
    if (p) {
      engine.applyPatch(p);
      engine.freePatch(p);
    }
    return;
  }
  const textLayers = d.floatId === null ? d.layerIds.map(findLayer).filter((l) => l?.text || l?.shape) : [];
  if (textLayers.length || offChanged) { // keep text and shapes editable: move their anchors too
    for (const t of textLayers) shiftText(t, d.dx, d.dy);
    return pushCompound('Move', engine.endEdit(), d.before, snapshot());
  }
  commitPixels('Move');
}

function nudge(dx, dy) {
  if (drag || !startMove(null)) return;
  moveTo(dx, dy);
  finishMove();
}

// Stop whatever is in progress (before switching documents, saving, …).
function cancelInteractions() {
  if (textEdit) commitText();
  if (tf) applyTransform();
  if (poly) cancelPoly();
  if (!drag) return;
  if (drag.type === 'stroke') endStroke();
  else if (drag.type === 'move') finishMove();
  else drag = null;
}

// ---- Overlay drawn on top of the canvas (tool previews) ----

// Where the Clone Stamp / Healing Brush is copying from, and the Spot Healing stroke.
function drawRetouchOverlay(ctx) {
  if (drag?.type === 'stroke' && drag.path) {
    ctx.fillStyle = 'rgba(20, 20, 24, 0.45)';
    ctx.beginPath();
    for (let i = 0; i < drag.path.length; i += 3) {
      const c = viewport.toScreen(drag.path[i], drag.path[i + 1]);
      ctx.moveTo(c.x + drag.path[i + 2] * viewport.zoom, c.y);
      ctx.arc(c.x, c.y, drag.path[i + 2] * viewport.zoom, 0, Math.PI * 2);
    }
    ctx.fill();
  }
  if (!SOURCE_TOOLS.includes(state.tool) || !state.cloneSource) return;
  let src = null;
  if (drag?.type === 'stroke' && drag.last) src = { x: drag.last.x + drag.dx, y: drag.last.y + drag.dy };
  else if (state.tools[state.tool].aligned && state.cloneOffset && lastPointer) src = { x: lastPointer.x + state.cloneOffset.dx, y: lastPointer.y + state.cloneOffset.dy };
  else src = state.cloneSource;
  const c = viewport.toScreen(src.x, src.y);
  const r = (state.tools[state.tool].size / 2) * viewport.zoom;
  ctx.beginPath();
  ctx.arc(c.x, c.y, Math.max(3, r), 0, Math.PI * 2);
  ctx.moveTo(c.x - 6, c.y); ctx.lineTo(c.x + 6, c.y);
  ctx.moveTo(c.x, c.y - 6); ctx.lineTo(c.x, c.y + 6);
  ctx.lineWidth = 3;
  ctx.strokeStyle = 'rgba(0,0,0,0.5)';
  ctx.stroke();
  ctx.lineWidth = 1;
  ctx.strokeStyle = '#fff';
  ctx.stroke();
}

function drawOverlay(ctx) {
  drawHiddenDuringMove(ctx);
  drawViewDecor(ctx);
  const dashed = () => {
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = '#000';
    ctx.stroke();
    ctx.lineDashOffset = 4;
    ctx.strokeStyle = '#fff';
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.lineDashOffset = 0;
  };
  const polyline = (pts, extra) => {
    ctx.beginPath();
    for (let i = 0; i < pts.length; i += 2) {
      const s = viewport.toScreen(pts[i], pts[i + 1]);
      if (i === 0) ctx.moveTo(s.x, s.y);
      else ctx.lineTo(s.x, s.y);
    }
    if (extra) {
      const s = viewport.toScreen(extra.x, extra.y);
      ctx.lineTo(s.x, s.y);
    }
  };

  if (drag?.type === 'marquee') {
    const r = marqueeRect(drag);
    const a = viewport.toScreen(r.x, r.y);
    const w = r.w * viewport.zoom, h = r.h * viewport.zoom;
    ctx.beginPath();
    if (drag.tool === 'marquee') ctx.rect(Math.round(a.x) + 0.5, Math.round(a.y) + 0.5, Math.round(w), Math.round(h));
    else ctx.ellipse(a.x + w / 2, a.y + h / 2, Math.max(0, w / 2), Math.max(0, h / 2), 0, 0, Math.PI * 2);
    dashed();
  } else if (drag?.type === 'lasso') {
    polyline(drag.points);
    dashed();
  }
  if (tf) tf.ft.draw(ctx);
  if (cropBox && state.tool === 'crop') drawCropOverlay(ctx);
  drawRetouchOverlay(ctx);
  drawPathOverlay(ctx);
  if (drag?.type === 'gradient') {
    const a = viewport.toScreen(drag.start.x, drag.start.y), b = viewport.toScreen(drag.cur.x, drag.cur.y);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(0,0,0,0.6)';
    ctx.stroke();
    ctx.lineWidth = 1;
    ctx.strokeStyle = '#fff';
    ctx.stroke();
    for (const q of [a, b]) {
      ctx.beginPath();
      ctx.arc(q.x, q.y, 4, 0, Math.PI * 2);
      ctx.fillStyle = '#fff';
      ctx.fill();
      ctx.strokeStyle = '#000';
      ctx.stroke();
    }
  }
  if (poly) {
    polyline(poly.points, poly.cur);
    dashed();
    const s = viewport.toScreen(poly.points[0], poly.points[1]);
    ctx.fillStyle = '#fff';
    ctx.strokeStyle = '#000';
    ctx.fillRect(s.x - 3, s.y - 3, 6, 6);
    ctx.strokeRect(s.x - 3.5, s.y - 3.5, 7, 7);
  }
  drawSnapDecor(ctx);
}

/* ---------------------------------------------------------------- */
/* Paths, Pen, Direct Selection and Shape layers                     */
/* ---------------------------------------------------------------- */

let pathIdSeq = 1;
let pathSel = null; // { si, ai } the selected anchor of the edited path
let penOpen = null; // { si } the open subpath the Pen keeps adding to

const isShape = (l) => !!l?.shape;
const hexOf = (c) => '#' + c.map((v) => v.toString(16).padStart(2, '0')).join('');
const rgbOf = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

function drawShapeLayer(id, shape) {
  engine.clearAll(id);
  const r = renderShape(shape);
  if (r) engine.writePixels(id, r.x, r.y, r.w, r.h, r.data);
}

// What the Pen and Direct Selection edit: the active shape layer's outline, else the selected path.
function pathTarget() {
  const l = activeLayer();
  if (isShape(l)) {
    return { kind: 'shape', layer: l, get: () => l.shape.path, set: (path) => { l.shape = { ...l.shape, path }; drawShapeLayer(l.id, l.shape); } };
  }
  const e = state.paths.find((p) => p.id === state.activePath);
  if (e) return { kind: 'path', entry: e, get: () => e.path, set: (path) => { e.path = path; } };
  return null;
}

// The Work Path holds what the Pen draws until it's saved; drawing a new one replaces it.
function freshWorkPath() {
  let w = state.paths.find((p) => p.work);
  if (!w) { w = { id: pathIdSeq++, name: 'Work Path', path: emptyPath(), work: true }; state.paths.push(w); }
  else w.path = emptyPath();
  state.activePath = w.id;
  showTab('paths');
  return w;
}

// Every path edit is one undo step; shape edits also carry their re-rendered pixels.
let pathEditBefore = null;
function beginPathEdit() {
  pathEditBefore = snapshot();
  engine.beginEdit();
}
function endPathEdit(label) {
  const before = pathEditBefore;
  pathEditBefore = null;
  pushCompound(label, engine.endEdit(), before, snapshot());
  renderPaths();
  viewport.requestDraw();
}

const pathTol = () => 6 / viewport.zoom;
const targetKey = (t) => (!t ? null : t.kind === 'shape' ? `L${t.layer.id}` : `P${t.entry.id}`);

// Shift: the new point snaps to 45° from the previous one.
function constrain45(from, p) {
  const dx = p.x - from.x, dy = p.y - from.y, len = Math.hypot(dx, dy);
  const a = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
  return { x: from.x + Math.cos(a) * len, y: from.y + Math.sin(a) * len };
}

function penDown(p, e) {
  const tol = pathTol();
  let t = pathTarget();
  const shapeMode = state.tools.pen.mode === 'shape';
  beginPathEdit();
  if (penOpen && penOpen.key !== targetKey(t)) penOpen = null; // a different path is selected now
  if (shapeMode && !(t?.kind === 'shape' && penOpen)) { // start a new shape layer
    const id = engine.createLayer();
    insertLayerAboveActive({ id, name: `Shape ${++state.layerCounter}`, visible: true, opacity: 1, blend: 0, mask: null, text: null, fx: null,
      shape: { path: emptyPath(), fill: state.fg.slice(), stroke: null } });
    syncEngineLayers();
    penOpen = null;
    t = pathTarget();
  } else if (!t) {
    freshWorkPath();
    t = pathTarget();
  }
  let path = clonePath(t.get());
  // continuing an open subpath
  if (penOpen && path.subpaths[penOpen.si] && !path.subpaths[penOpen.si].closed) {
    const sp = path.subpaths[penOpen.si];
    const first = sp.pts[0];
    if (sp.pts.length >= 2 && Math.hypot(first.x - p.x, first.y - p.y) <= tol) {
      sp.closed = true;
      t.set(path);
      drag = { type: 'pen-handle', target: t, si: penOpen.si, ai: 0, start: { x: first.x, y: first.y }, label: 'Close Path', moved: false };
      pathSel = { si: penOpen.si, ai: 0 };
      penOpen = null;
      return;
    }
    const last = sp.pts[sp.pts.length - 1];
    const q = e.shiftKey ? constrain45(last, p) : p;
    sp.pts.push(anchor(q.x, q.y));
    t.set(path);
    drag = { type: 'pen-handle', target: t, si: penOpen.si, ai: sp.pts.length - 1, start: q, label: 'Add Anchor Point', moved: false };
    pathSel = { si: penOpen.si, ai: sp.pts.length - 1 };
    return;
  }
  const hit = hitPoint(path, p.x, p.y, tol, false);
  if (hit) {
    const sp = path.subpaths[hit.si], a = sp.pts[hit.ai];
    if (e.altKey) { // convert: smooth -> corner, or drag out new handles
      if (hasHandles(a)) {
        Object.assign(a, { ix: a.x, iy: a.y, ox: a.x, oy: a.y, smooth: false });
        t.set(path);
        endPathEdit('Convert Point');
        drag = null;
        return;
      }
      drag = { type: 'pen-handle', target: t, si: hit.si, ai: hit.ai, start: { x: a.x, y: a.y }, label: 'Convert Point', moved: false };
      return;
    }
    if (!sp.closed && (hit.ai === 0 || hit.ai === sp.pts.length - 1)) { // continue from an end
      if (hit.ai === 0) sp.pts = sp.pts.reverse().map((q) => ({ ...q, ix: q.ox, iy: q.oy, ox: q.ix, oy: q.iy }));
      t.set(path);
      penOpen = { si: hit.si, key: targetKey(t) };
      pathSel = { si: hit.si, ai: sp.pts.length - 1 };
      pathEditBefore = null;
      engine.endEdit();
      viewport.requestDraw();
      return;
    }
    sp.pts.splice(hit.ai, 1); // delete anchor
    if (sp.pts.length < 2) path.subpaths.splice(hit.si, 1);
    t.set(path);
    pathSel = null;
    return endPathEdit('Delete Anchor Point');
  }
  const seg = hitSegment(path, p.x, p.y, tol);
  if (seg) {
    path = insertAnchor(path, seg.si, seg.seg, seg.t);
    t.set(path);
    pathSel = { si: seg.si, ai: seg.seg + 1 };
    return endPathEdit('Add Anchor Point');
  }
  // a new subpath
  path.subpaths.push({ closed: false, pts: [anchor(p.x, p.y)] });
  t.set(path);
  penOpen = { si: path.subpaths.length - 1, key: targetKey(t) };
  pathSel = { si: penOpen.si, ai: 0 };
  drag = { type: 'pen-handle', target: t, si: penOpen.si, ai: 0, start: p, label: 'New Path Point', moved: false };
}

function directDown(p, e) {
  const tol = pathTol();
  let t = pathTarget();
  let hit = t && hitPoint(t.get(), p.x, p.y, tol, true);
  let seg = !hit && t && hitSegment(t.get(), p.x, p.y, tol);
  if (!hit && !seg) { // pick a shape layer by clicking its outline or inside it
    const l = shapeLayerAt(p);
    if (l) {
      state.active = l.id;
      state.maskEdit = false;
      renderLayers();
      t = pathTarget();
      seg = { si: 0, seg: 0, t: 0, whole: true };
    }
  }
  if (!hit && !seg) {
    pathSel = null;
    viewport.requestDraw();
    return;
  }
  beginPathEdit();
  if (hit) {
    pathSel = { si: hit.si, ai: hit.ai };
    drag = { type: 'direct', target: t, ...hit, start: p, orig: clonePath(t.get()), label: hit.part === 'anchor' ? 'Move Anchor Point' : 'Edit Curve', alt: e.altKey, moved: false };
  } else {
    pathSel = null;
    drag = { type: 'direct', target: t, si: seg.si, part: seg.whole ? 'all' : 'subpath', start: p, orig: clonePath(t.get()), label: seg.whole ? 'Move Shape' : 'Move Subpath', moved: false };
  }
  viewport.requestDraw();
}

function shapeLayerAt(p) {
  for (const l of allLayers().reverse()) {
    if (!isShape(l) || !l.visible) continue;
    const b = pathBounds(l.shape.path);
    if (!b || p.x < b.x - 4 || p.y < b.y - 4 || p.x > b.x + b.w + 4 || p.y > b.y + b.h + 4) continue;
    if (hitSegment(l.shape.path, p.x, p.y, pathTol())) return l;
    const ctx = pathHitCtx();
    if (l.shape.fill && ctx.isPointInPath(toPath2D(l.shape.path), p.x, p.y, 'evenodd')) return l;
  }
  return null;
}
let hitCtx = null;
const pathHitCtx = () => (hitCtx ??= new OffscreenCanvas(1, 1).getContext('2d'));

function pathDragMove(p, e) {
  const d = drag, t = d.target;
  if (!d.moved && Math.hypot(p.x - d.start.x, p.y - d.start.y) < 1.5 / viewport.zoom) return;
  d.moved = true;
  if (d.type === 'pen-handle') { // dragging out symmetric handles from the new / converted point
    const path = clonePath(t.get()), a = path.subpaths[d.si].pts[d.ai];
    const dx = p.x - a.x, dy = p.y - a.y;
    Object.assign(a, { ox: a.x + dx, oy: a.y + dy, ix: a.x - dx, iy: a.y - dy, smooth: true });
    if (d.label === 'Close Path') Object.assign(a, { ix: a.x + dx, iy: a.y + dy, ox: a.x - dx, oy: a.y - dy }); // closing drags the incoming side
    t.set(path);
    return;
  }
  const path = clonePath(d.orig);
  const dx = p.x - d.start.x, dy = p.y - d.start.y;
  if (d.part === 'all' || d.part === 'subpath') {
    const moved = translatePath(d.part === 'all' ? path : { subpaths: [path.subpaths[d.si]] }, dx, dy);
    if (d.part === 'all') return t.set(moved);
    path.subpaths[d.si] = moved.subpaths[0];
    return t.set(path);
  }
  const a = path.subpaths[d.si].pts[d.ai];
  if (d.part === 'anchor') {
    for (const [kx, ky] of [['x', 'y'], ['ix', 'iy'], ['ox', 'oy']]) { a[kx] += dx; a[ky] += dy; }
  } else {
    const [hx, hy, ox, oy] = d.part === 'in' ? ['ix', 'iy', 'ox', 'oy'] : ['ox', 'oy', 'ix', 'iy'];
    a[hx] = d.orig.subpaths[d.si].pts[d.ai][hx] + dx;
    a[hy] = d.orig.subpaths[d.si].pts[d.ai][hy] + dy;
    if (e.altKey || d.alt) a.smooth = false;
    if (a.smooth) { // keep the opposite handle in line, at its own length
      const len = Math.hypot(a[ox] - a.x, a[oy] - a.y), hl = Math.hypot(a[hx] - a.x, a[hy] - a.y) || 1;
      a[ox] = a.x - ((a[hx] - a.x) / hl) * len;
      a[oy] = a.y - ((a[hy] - a.y) / hl) * len;
    }
  }
  t.set(path);
}

function pathDragEnd() {
  const d = drag;
  drag = null;
  if (d.type === 'direct' && !d.moved) {
    pathEditBefore = null;
    const p = engine.endEdit();
    if (p) { engine.applyPatch(p); engine.freePatch(p); }
    return viewport.requestDraw();
  }
  endPathEdit(d.label);
}

// End the open subpath (Enter / Esc with the Pen).
function finishPenPath() {
  penOpen = null;
  viewport.requestDraw();
}

function deleteSelectedAnchor() {
  const t = pathTarget();
  if (!t || !pathSel) return false;
  beginPathEdit();
  const path = clonePath(t.get()), sp = path.subpaths[pathSel.si];
  if (!sp) { engine.endEdit(); pathEditBefore = null; return false; }
  sp.pts.splice(pathSel.ai, 1);
  if (sp.pts.length < 2) path.subpaths.splice(pathSel.si, 1);
  t.set(path);
  pathSel = null;
  penOpen = null;
  endPathEdit('Delete Anchor Point');
  return true;
}

/* ---- shape tools ---- */

function shapeGeometry(d) {
  const s = state.tools[d.tool];
  let { x: x0, y: y0 } = d.start, { x: x1, y: y1 } = d.cur;
  if (d.tool === 'shapeline') {
    if (d.shift) ({ x: x1, y: y1 } = constrain45(d.start, d.cur));
    return linePath(x0, y0, x1, y1, s.weight);
  }
  if (d.tool === 'shapepolygon') {
    let ang = Math.atan2(y1 - y0, x1 - x0);
    if (d.shift) ang = Math.round(ang / (Math.PI / 12)) * (Math.PI / 12);
    return polygonPath(x0, y0, Math.hypot(x1 - x0, y1 - y0), s.sides, s.inset, ang);
  }
  let w = x1 - x0, h = y1 - y0;
  if (d.shift) { const m = Math.max(Math.abs(w), Math.abs(h)); w = Math.sign(w || 1) * m; h = Math.sign(h || 1) * m; }
  if (d.alt) { x0 -= w; y0 -= h; w *= 2; h *= 2; }
  const x = Math.min(x0, x0 + w), y = Math.min(y0, y0 + h), aw = Math.abs(w), ah = Math.abs(h);
  if (d.tool === 'shapeellipse') return ellipsePath(x + aw / 2, y + ah / 2, aw / 2, ah / 2);
  if (d.tool === 'shaperound') return roundRectPath(x, y, aw, ah, s.radius);
  return rectPath(x, y, aw, ah);
}

const shapeStyleFrom = (s) => ({ fill: s.fillOn ? rgbOf(s.fill) : null, stroke: s.strokeOn ? { color: rgbOf(s.stroke), width: s.strokeWidth } : null });

function finishShape() {
  const d = drag;
  drag = null;
  viewport.requestDraw();
  if (Math.hypot(d.cur.x - d.start.x, d.cur.y - d.start.y) < 2) return;
  const s = state.tools[d.tool], path = shapeGeometry(d);
  if (s.mode === 'path') {
    beginPathEdit();
    let t = pathTarget();
    if (!t || t.kind === 'shape') { freshWorkPath(); t = pathTarget(); }
    t.set({ subpaths: [...t.get().subpaths, ...path.subpaths] });
    return endPathEdit(TOOLS[d.tool].name);
  }
  const style = shapeStyleFrom(s);
  if (!style.fill && !style.stroke) return flash('Turn on Fill or Stroke to make a visible shape');
  beginPathEdit();
  const id = engine.createLayer();
  const shape = { path, ...style };
  insertLayerAboveActive({ id, name: `${TOOLS[d.tool].name} ${++state.layerCounter}`, visible: true, opacity: 1, blend: 0, mask: null, text: null, fx: null, shape });
  syncEngineLayers();
  drawShapeLayer(id, shape);
  endPathEdit(`New ${TOOLS[d.tool].name}`);
  renderLayers();
}

// The colors in a shape tool's options bar restyle the selected shape layer.
function applyShapeStyle() {
  const l = activeLayer();
  if (!SHAPE_TOOLS.includes(state.tool) || !isShape(l)) return;
  const style = shapeStyleFrom(state.tools[state.tool]);
  if (!style.fill && !style.stroke) return flash('A shape needs a fill or a stroke');
  beginPathEdit();
  l.shape = { ...l.shape, ...style };
  drawShapeLayer(l.id, l.shape);
  endPathEdit('Shape Style');
  refreshThumb(l.id);
}

/* ---- overlay ---- */

function drawPathOverlay(ctx) {
  if (drag?.type === 'shape') {
    const p2 = toPath2D(shapeGeometry(drag), (x, y) => { const s = viewport.toScreen(x, y); return [s.x, s.y]; });
    ctx.lineWidth = 1;
    ctx.strokeStyle = '#4a8dff';
    ctx.stroke(p2);
  }
  const showPath = PATH_TOOLS.includes(state.tool) || state.activePath !== null;
  const t = showPath && pathTarget();
  if (!t) return;
  const path = t.get();
  const S = (x, y) => { const s = viewport.toScreen(x, y); return [s.x, s.y]; };
  ctx.save();
  ctx.lineWidth = 1;
  ctx.strokeStyle = '#4a8dff';
  ctx.stroke(toPath2D(path, S));
  if (penOpen && penOpen.key === targetKey(t) && state.tool === 'pen' && lastPointer && !drag) { // rubber band to the pointer
    const sp = path.subpaths[penOpen.si];
    const a = sp?.pts[sp.pts.length - 1];
    if (a) {
      const [ax, ay] = S(a.x, a.y), [bx, by] = S(lastPointer.x, lastPointer.y), [cx, cy] = S(a.ox, a.oy);
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.bezierCurveTo(cx, cy, bx, by, bx, by);
      ctx.setLineDash([3, 3]);
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }
  if (PATH_TOOLS.includes(state.tool)) {
    path.subpaths.forEach((sp, si) => sp.pts.forEach((a, ai) => {
      const sel = pathSel && pathSel.si === si && pathSel.ai === ai;
      const near = pathSel && pathSel.si === si && Math.abs(pathSel.ai - ai) <= 1;
      if ((sel || near || state.tool === 'direct') && hasHandles(a)) {
        const [x, y] = S(a.x, a.y);
        for (const [hx, hy] of [[a.ix, a.iy], [a.ox, a.oy]]) {
          if (hx === a.x && hy === a.y) continue;
          const [px, py] = S(hx, hy);
          ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(px, py); ctx.stroke();
          ctx.beginPath(); ctx.arc(px, py, 3, 0, Math.PI * 2); ctx.fillStyle = '#4a8dff'; ctx.fill();
        }
      }
      const [x, y] = S(a.x, a.y);
      ctx.fillStyle = sel ? '#4a8dff' : '#fff';
      ctx.fillRect(Math.round(x) - 3.5, Math.round(y) - 3.5, 7, 7);
      ctx.strokeRect(Math.round(x) - 3.5, Math.round(y) - 3.5, 7, 7);
    }));
  }
  ctx.restore();
}

/* ---- Paths panel ---- */

function renderPaths() {
  const list = $('#path-list');
  if (!list) return;
  list.innerHTML = '';
  const rows = state.paths.map((e) => ({ e, name: e.name, cls: e.work ? 'work' : '', active: e.id === state.activePath && !isShape(activeLayer()) }));
  const l = activeLayer();
  if (isShape(l)) rows.unshift({ e: null, name: `${l.name} Shape Path`, cls: 'shape', active: true, path: l.shape.path });
  for (const r of rows) {
    const li = document.createElement('li');
    li.className = `path-item ${r.cls}${r.active ? ' active' : ''}`;
    const cv = document.createElement('canvas');
    cv.width = 34; cv.height = 26;
    const c = cv.getContext('2d'), k = Math.min(34 / engine.width, 26 / engine.height);
    c.setTransform(k, 0, 0, k, (34 - engine.width * k) / 2, (26 - engine.height * k) / 2);
    c.fillStyle = '#444';
    c.fill(toPath2D(r.path ?? r.e.path), 'evenodd');
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = r.name;
    li.append(cv, name);
    if (r.e) {
      li.addEventListener('click', (ev) => {
        if (ev.ctrlKey || ev.metaKey) { state.activePath = r.e.id; return runCommand('path-select'); }
        state.activePath = r.e.id;
        pathSel = null; penOpen = null;
        renderPaths();
        viewport.requestDraw();
      });
      li.addEventListener('dblclick', () => renamePath(r.e));
    }
    list.append(li);
  }
}

async function renamePath(entry) {
  const v = await askForm({
    title: entry.work ? 'Save Path' : 'Rename Path',
    values: { name: entry.work ? `Path ${state.paths.filter((p) => !p.work).length + 1}` : entry.name },
    build: (box, values) => {
      box.innerHTML = '<label class="field choice"><span class="lbl">Name</span><input type="text" data-k="name" style="flex:1"></label>';
      const inp = box.querySelector('input');
      inp.value = values.name;
      inp.addEventListener('input', () => { values.name = inp.value; });
    },
  });
  if (!v || !v.name.trim()) return;
  layerEdit(entry.work ? 'Save Path' : 'Rename Path', () => {
    const e = state.paths.find((p) => p.id === entry.id);
    e.name = v.name.trim();
    e.work = false;
  });
  renderPaths();
}

// The path the panel buttons act on.
function panelPath() {
  const l = activeLayer();
  if (isShape(l)) return l.shape.path;
  return state.paths.find((p) => p.id === state.activePath)?.path ?? null;
}

function pathCommand(cmd) {
  const path = panelPath();
  const need = () => { if (!path || !path.subpaths.length) { flash('Select a path in the Paths panel first'); return false; } return true; };
  switch (cmd) {
    case 'path-select':
      if (!need()) return;
      return pixelEdit('Make Selection', () => { if (!engine.selectPaths(flatten(path))) flash('The path needs at least three points to make a selection'); });
    case 'path-fill': {
      if (!need() || !requireVisibleLayer() || notOnMask()) return;
      if (isShape(activeLayer())) return flash('Select a pixel layer to fill the path on');
      ensureRaster();
      return pixelEdit('Fill Path', () => engine.fillPaths(state.active, flatten(path).map((p) => ({ pts: p.pts })), state.fg));
    }
    case 'path-stroke': {
      if (!need() || !requireVisibleLayer() || notOnMask()) return;
      if (isShape(activeLayer())) return flash('Select a pixel layer to stroke the path on');
      ensureRaster();
      const b = state.tools.brush, r = b.size / 2, spacing = Math.max(0.5, b.size * 0.1);
      return pixelEdit('Stroke Path', () => {
        for (const { pts, closed } of flatten(path, 0.2)) {
          const P = closed ? [...pts, pts[0], pts[1]] : pts;
          let carry = 0;
          engine.dab(state.active, P[0], P[1], r, b.hardness / 100, state.fg, b.flow / 100);
          for (let i = 2; i < P.length; i += 2) {
            const x0 = P[i - 2], y0 = P[i - 1], dx = P[i] - x0, dy = P[i + 1] - y0, len = Math.hypot(dx, dy);
            let t = spacing - carry;
            for (; t <= len; t += spacing) engine.dab(state.active, x0 + (dx * t) / len, y0 + (dy * t) / len, r, b.hardness / 100, state.fg, b.flow / 100);
            carry = len - (t - spacing);
          }
        }
      });
    }
    case 'path-from-selection': {
      if (!requireSelection()) return;
      const traced = pathFromOutline(engine.selectionOutline(), 1.2);
      if (!traced.subpaths.length) return flash('The selection is too small to trace');
      return layerEdit('Make Work Path', () => { const w = freshWorkPath(); w.path = traced; pathSel = null; penOpen = null; });
    }
    case 'path-new':
      return layerEdit('New Path', () => {
        const e = { id: pathIdSeq++, name: `Path ${state.paths.filter((p) => !p.work).length + 1}`, path: emptyPath(), work: false };
        state.paths.push(e);
        state.activePath = e.id;
        if (isShape(activeLayer())) selectNonShapeForPaths();
      });
    case 'path-delete': {
      const e = state.paths.find((p) => p.id === state.activePath);
      if (!e) return flash(isShape(activeLayer()) ? 'A shape’s outline goes with its layer — delete the layer instead' : 'Select a path to delete');
      return layerEdit('Delete Path', () => { state.paths = state.paths.filter((p) => p !== e); state.activePath = null; pathSel = null; penOpen = null; });
    }
  }
}

// New paths are edited on their own, not through a shape layer's outline.
function selectNonShapeForPaths() {
  const l = allLayers().reverse().find((x) => isPixels(x) && !isShape(x));
  if (l) state.active = l.id;
}

/* ---------------------------------------------------------------- */
/* Actions & Batch                                                   */
/* ---------------------------------------------------------------- */

let actions = [];          // [{ id, name, steps }]
let actionSel = null;      // { id, step } (step = index or null)
const actionOpen = new Set();
let recording = null;      // the action being recorded into
let playing = false;
let actionPreset = null;   // dialog values to use instead of asking, while a step plays

const FILTER_TITLES = () => Object.fromEntries([
  ...LOOKS.map((l) => [`look:${l.id}`, l.name]),
  ...EFFECTS.map((f) => [`fx:${f.id}`, f.name]),
  ...Object.entries(ADJUSTMENTS).map(([k, d]) => [k, d.title]),
  ...Object.entries(QUICK_FILTERS).map(([k, d]) => [k, d.title]),
  ...Object.entries(ADJ_NAMES),
]);

let recordMute = 0; // > 0 while a quick action runs its own steps
function record(step) {
  if (!recording || playing || recordMute) return;
  recording.steps.push({ on: true, ...structuredClone(step) });
  actionSel = { id: recording.id, step: recording.steps.length - 1 };
  actionOpen.add(recording.id);
  storeActions(actions);
  renderActions();
}

// While an action plays, dialogs take their recorded values instead of asking.
async function askOrPreset(ask) {
  if (actionPreset) {
    const v = structuredClone(actionPreset);
    actionPreset = null;
    return v;
  }
  return ask();
}
async function askNumberOrPreset(cmd, opts) {
  const v = await askOrPreset(() => askNumber(opts).then((n) => (n == null ? null : { v: n })));
  if (v?.v) record({ cmd, values: { v: v.v } });
  return v?.v ?? null;
}

const selectedAction = () => actions.find((a) => a.id === actionSel?.id) ?? null;

function showTab(name) {
  document.querySelectorAll('#dock .tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === name));
  document.querySelectorAll('#dock .tab-pane').forEach((p) => { p.hidden = p.dataset.pane !== name; });
}

function renderActions() {
  const list = $('#action-list');
  if (!list) return;
  list.innerHTML = '';
  const titles = FILTER_TITLES();
  for (const a of actions) {
    const li = document.createElement('li');
    const open = actionOpen.has(a.id);
    li.className = `action${open ? ' open' : ''}${actionSel?.id === a.id && actionSel.step == null ? ' sel' : ''}${recording === a ? ' recording' : ''}`;
    li.innerHTML = `<svg class="caret" viewBox="0 0 24 24"><path d="M9 6l6 6-6 6z"/></svg><span class="aname"></span><span class="count">${a.steps.length}</span>`;
    li.querySelector('.aname').textContent = a.name;
    li.querySelector('.caret').addEventListener('click', (e) => {
      e.stopPropagation();
      if (open) actionOpen.delete(a.id); else actionOpen.add(a.id);
      renderActions();
    });
    li.addEventListener('click', () => { actionSel = { id: a.id, step: null }; renderActions(); });
    li.addEventListener('dblclick', () => renameAction(a));
    list.append(li);
    if (!open) continue;
    a.steps.forEach((st, i) => {
      const row = document.createElement('li');
      row.className = `step${st.on === false ? ' off' : ''}${actionSel?.id === a.id && actionSel.step === i ? ' sel' : ''}`;
      row.innerHTML = '<input type="checkbox" title="Include this step"><span class="desc"></span><button class="del" title="Delete step">✕</button>';
      const cb = row.querySelector('input');
      cb.checked = st.on !== false;
      cb.addEventListener('click', (e) => e.stopPropagation());
      cb.addEventListener('change', () => { st.on = cb.checked; storeActions(actions); renderActions(); });
      row.querySelector('.desc').textContent = describeStep(st, titles);
      row.querySelector('.del').addEventListener('click', (e) => {
        e.stopPropagation();
        a.steps.splice(i, 1);
        storeActions(actions);
        renderActions();
      });
      row.addEventListener('click', () => { actionSel = { id: a.id, step: i }; renderActions(); });
      list.append(row);
    });
  }
  document.body.classList.toggle('recording', !!recording);
}

async function askName(title, value) {
  const v = await askForm({
    title,
    values: { name: value },
    build: (box, values) => {
      box.innerHTML = '<label class="field choice"><span class="lbl">Name</span><input type="text" style="flex:1"></label>';
      const inp = box.querySelector('input');
      inp.value = values.name;
      inp.addEventListener('input', () => { values.name = inp.value; });
    },
  });
  return v && v.name.trim() ? v.name.trim() : null;
}

async function renameAction(a) {
  const name = await askName('Rename Action', a.name);
  if (!name) return;
  a.name = name;
  storeActions(actions);
  renderActions();
}

async function playAction(a, from = 0) {
  if (playing) return false;
  playing = true;
  document.body.classList.add('busy');
  let ok = true;
  try {
    for (let i = from; i < a.steps.length; i++) {
      const st = a.steps[i];
      if (st.on === false) continue;
      actionSel = { id: a.id, step: i };
      renderActions();
      try {
        await runStep(st);
      } catch (err) {
        flash(`Action stopped at “${describeStep(st, FILTER_TITLES())}”: ${err.message}`);
        ok = false;
        break;
      }
      await new Promise((r) => requestAnimationFrame(() => r()));
    }
  } finally {
    actionPreset = null;
    playing = false;
    document.body.classList.remove('busy');
    renderActions();
    viewport.requestDraw();
  }
  return ok;
}

async function runStep(st) {
  if (st.adjust) {
    const def = ADJUSTMENTS[st.adjust];
    if (!def) throw new Error('unknown adjustment');
    if (st.adjust === 'refine') {
      if (!engine.hasSelection) throw new Error('there is no selection');
      viewport.flush();
      return pixelEdit(def.title, () => engine.refineEdge(-1, st.values.radius, st.values.contrast, st.values.shift));
    }
    const mask = editingMask();
    if (!requireVisibleLayer()) throw new Error('the layer is hidden');
    if (mask && !def.maskRun) throw new Error('it needs a pixel layer, not a mask');
    if (!mask && !isPixels(activeLayer())) throw new Error('it needs a pixel layer');
    ensureRaster();
    const run = mask ? def.maskRun : def.run;
    return asyncPixelEdit(def.title, () => run(engine, state.active, structuredClone(st.values)));
  }
  if (st.fill) {
    if (!requireVisibleLayer()) throw new Error('the layer is hidden');
    ensureRaster();
    return pixelEdit('Fill', () => engine.fill(state.active, st.fill));
  }
  if (st.layer) {
    const l = activeLayer();
    return layerEdit(st.layer === 'opacity' ? 'Layer Opacity' : 'Blend Mode', () => { l[st.layer] = st.value; });
  }
  if (st.effect) {
    const fx = EFFECT[st.effect];
    if (!fx) throw new Error('unknown effect');
    if (!requireVisibleLayer() || editingMask() || !isPixels(activeLayer())) throw new Error('it needs a pixel layer');
    ensureRaster();
    return asyncPixelEdit(fx.name, () => applyEffect(engine, state.active, fx, st.amount));
  }
  if (st.newAdj) {
    cancelInteractions();
    const before = snapshot();
    const id = engine.createLayer();
    adjCounters[st.newAdj] = (adjCounters[st.newAdj] ?? 0) + 1;
    insertLayerAboveActive({ id, kind: 'adjust', name: st.newAdj === 'look' ? `Look: ${LOOKS.find((l) => l.id === st.values.look)?.name ?? ''}` : `${ADJ_NAMES[st.newAdj]} ${adjCounters[st.newAdj]}`, visible: true, opacity: 1, blend: 0,
      mask: { has: true, on: true, fill: 255 }, text: null, fx: null, adj: { type: st.newAdj, values: structuredClone(st.values ?? {}) } });
    const after = snapshot();
    history.push({ label: `New ${ADJ_NAMES[st.newAdj]} Layer`, undo: () => restore(before), redo: () => restore(after) });
    syncEngineLayers();
    return renderLayers();
  }
  if (st.values) actionPreset = st.values;
  try {
    await runCommand(st.cmd);
  } finally {
    actionPreset = null;
  }
}

async function actionCommand(cmd) {
  const a = selectedAction();
  switch (cmd) {
    case 'action-new': {
      const name = await askName('New Action', `Action ${actions.length + 1}`);
      if (!name) return;
      const n = newAction(name);
      actions.push(n);
      actionSel = { id: n.id, step: null };
      actionOpen.add(n.id);
      storeActions(actions);
      showTab('actions');
      recording = n; // like Photoshop: a new action starts recording
      flash('Recording — do the steps, then press Stop');
      return renderActions();
    }
    case 'action-record':
      if (!a) return flash('Select an action to record into (or make a new one)');
      recording = a;
      actionOpen.add(a.id);
      showTab('actions');
      flash(`Recording into “${a.name}” — press Stop when you're done`);
      return renderActions();
    case 'action-stop':
      if (!recording) return;
      flash(`Recorded ${recording.steps.length} step${recording.steps.length === 1 ? '' : 's'} in “${recording.name}”`);
      recording = null;
      return renderActions();
    case 'action-play':
      if (!a) return flash('Select an action to play');
      if (recording) return flash('Stop recording first');
      if (!a.steps.length) return flash('This action has no steps yet');
      return playAction(a, actionSel.step ?? 0);
    case 'action-delete':
      if (!a) return;
      if (recording === a) recording = null;
      if (actionSel.step != null) a.steps.splice(actionSel.step, 1);
      else actions = actions.filter((x) => x !== a);
      actionSel = null;
      storeActions(actions);
      return renderActions();
    case 'actions-save': {
      const saved = await api.saveAs(exportActions(actions), 'Strata Actions.strata-actions', 'actions');
      if (saved) flash(`Saved ${actions.length} actions to ${saved.name}`);
      return;
    }
    case 'actions-load': {
      const file = await api.openFile('actions');
      if (!file) return;
      try {
        const loaded = importActions(file.bytes);
        actions.push(...loaded);
        storeActions(actions);
        showTab('actions');
        renderActions();
        flash(`Loaded ${loaded.length} action${loaded.length === 1 ? '' : 's'}`);
      } catch (err) {
        flash(`Couldn't load actions: ${err.message}`);
      }
      return;
    }
    case 'batch': return batchDialog();
  }
}

/* ---- Batch ---- */

const BATCH_EXT = { png: 'png', jpeg: 'jpg', psd: 'psd', strata: 'strata' };

async function batchDialog() {
  if (!api.pickBatchFiles) return flash('Batch processing needs the Strata desktop app');
  if (!actions.length) return flash('Make an action first (Actions tab)');
  if (recording) return flash('Stop recording first');
  let files = [], folder = null;
  const v = await askForm({
    title: 'Batch',
    values: { action: selectedAction()?.id ?? actions[0].id, format: 'png', quality: 90, suffix: '' },
    build: (box, values) => {
      box.innerHTML = `<label class="field choice"><span class="lbl">Action</span><select data-k="action">${actions.map((x) => `<option value="${x.id}">${x.name.replace(/</g, '&lt;')}</option>`).join('')}</select></label>
        <div class="field choice"><button type="button" class="btn" data-pick="files">Choose files…</button><span class="lbl" data-show="files">No files chosen</span></div>
        <div class="field choice"><button type="button" class="btn" data-pick="folder">Output folder…</button><span class="lbl" data-show="folder">Not chosen</span></div>
        <label class="field choice"><span class="lbl">Save as</span><select data-k="format"><option value="png">PNG</option><option value="jpeg">JPEG</option><option value="psd">Photoshop (PSD)</option><option value="strata">Strata project</option></select></label>
        <label class="field choice"><span class="lbl">JPEG quality</span><input type="number" data-k="quality" min="1" max="100" style="width:70px"></label>
        <label class="field choice"><span class="lbl">Add to file names</span><input type="text" data-k="suffix" placeholder="e.g. -edited" style="flex:1"></label>
        <div class="form-note">Each file is opened, the action is played, and the result is saved to the output folder. Originals are never changed.</div>`;
      box.querySelectorAll('[data-k]').forEach((i) => {
        i.value = values[i.dataset.k];
        i.addEventListener('input', () => { values[i.dataset.k] = i.type === 'number' || i.dataset.k === 'action' ? Number(i.value) : i.value; });
      });
      box.querySelector('[data-pick="files"]').addEventListener('click', async () => {
        files = await api.pickBatchFiles();
        box.querySelector('[data-show="files"]').textContent = files.length ? `${files.length} file${files.length === 1 ? '' : 's'}` : 'No files chosen';
      });
      box.querySelector('[data-pick="folder"]').addEventListener('click', async () => {
        folder = (await api.pickBatchFolder()) ?? folder;
        box.querySelector('[data-show="folder"]').textContent = folder ?? 'Not chosen';
      });
    },
  });
  if (!v) return;
  if (!files.length || !folder) return flash('Choose some files and an output folder');
  const action = actions.find((x) => x.id === v.action);
  const back = activeDoc;
  await newTab(); // batch works in a tab of its own, closed afterwards
  try { return await runBatch(action, files, folder, v); } finally { await closeDoc(activeDoc, { force: true, back }); }
}

async function runBatch(action, files, folder, { format = 'png', quality = 90, suffix = '' } = {}) {
  const failed = [];
  let done = 0;
  for (const [i, f] of files.entries()) {
    flash(`Batch: ${i + 1} of ${files.length} — ${f.name}`);
    try {
      const bytes = await api.readBatchFile(f.path);
      if (!(await openBytes({ name: f.name, path: null, bytes }))) throw new Error('could not open it');
      if (!(await playAction(action))) throw new Error('the action stopped');
      const out = await documentBytes(format, quality);
      await api.writeBatchFile(folder, `${baseName(f.name)}${suffix}.${BATCH_EXT[format]}`, out);
      done++;
    } catch (err) {
      failed.push(`${f.name} (${err.message})`);
    }
  }
  savedEntry = history.entries[history.index - 1] ?? null; // the last result was saved by the batch
  updateDirty();
  flash(failed.length ? `Batch done: ${done} saved, ${failed.length} failed — ${failed.join('; ')}` : `Batch done: ${done} file${done === 1 ? '' : 's'} saved to ${folder}`);
  return { done, failed };
}

function bindDock() {
  document.querySelectorAll('#dock .tabs button').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));
  actions = loadActions();
  renderActions();
}

/* ---------------------------------------------------------------- */
/* Looks & Effects gallery, Quick Actions, Auto fixes                */
/* ---------------------------------------------------------------- */

// A small single-threaded engine for gallery thumbnails: same code as the real thing.
let previewEnginePromise = null;
const getPreviewEngine = () => (previewEnginePromise ??= api.loadEngine().then((b) => Engine.load(b)));

// Collapse the history entries made by fn into one undo step. If fn returns false, they're undone.
async function historyGroup(label, fn) {
  const startEntry = history.entries[history.index - 1] ?? null;
  let ok = false;
  recordMute++;
  try {
    ok = (await fn()) !== false;
  } finally {
    recordMute--;
    const start = startEntry ? history.entries.indexOf(startEntry) + 1 : 0;
    const group = history.entries.slice(start, history.index);
    if (!ok) {
      for (const g of [...group].reverse()) g.undo();
      history.entries.splice(start, group.length);
      history.index = start;
      group.forEach((g) => g.dispose?.());
      history.onChange();
    } else if (group.length) {
      history.entries.splice(start, group.length, {
        label,
        undo: () => { for (const g of [...group].reverse()) g.undo(); },
        redo: () => { for (const g of group) g.redo(); },
        dispose: () => group.forEach((g) => g.dispose?.()),
      });
      history.index = start + 1;
      history.onChange();
    }
  }
  return ok;
}

function pixelLayerReady(what) {
  if (!requireVisibleLayer()) return false;
  if (editingMask()) { flash(`${what} works on pixels — click the layer thumbnail to edit pixels`); return false; }
  if (!isPixels(activeLayer())) { flash('Select a pixel layer first'); return false; }
  ensureRaster();
  return true;
}

/* ---- auto fixes ---- */

function autoLut(kind, e, id) {
  const h = e.histogram(id);
  if (kind === 'auto-contrast') return autoLevels(h, { perChannel: false, clip: 0.001 });
  const lut = autoLevels(h, { perChannel: true, clip: kind === 'auto-color' ? 0.005 : 0.001 });
  if (kind === 'auto-color') { // also pull the channels' average brightness together (removes color casts)
    const ch = [h.r, h.g, h.b], means = [0, 0, 0];
    for (let c = 0; c < 3; c++) {
      let sum = 0, n = 0;
      for (let i = 0; i < 256; i++) { sum += ch[c][i] * lut[c * 256 + i]; n += ch[c][i]; }
      means[c] = n ? sum / n / 255 : 0.5;
    }
    const target = (means[0] + means[1] + means[2]) / 3;
    for (let c = 0; c < 3; c++) {
      if (means[c] <= 0.02 || means[c] >= 0.98) continue;
      const g = Math.min(2.5, Math.max(0.4, Math.log(target) / Math.log(means[c])));
      for (let i = 0; i < 256; i++) lut[c * 256 + i] = Math.round(Math.pow(lut[c * 256 + i] / 255, g) * 255);
    }
  }
  return lut;
}

function autoFix(cmd) {
  if (!pixelLayerReady('Auto adjustments')) return;
  const lut = autoLut(cmd, engine, state.active);
  pixelEdit({ 'auto-tone': 'Auto Tone', 'auto-contrast': 'Auto Contrast', 'auto-color': 'Auto Color' }[cmd], () => engine.applyLut(state.active, lut));
}

/* ---- quick actions ---- */
// Engine-level steps, so the gallery can preview them on its small engine.

const shadowLift = (() => { const t = new Uint8Array(768); for (let c = 0; c < 3; c++) for (let i = 0; i < 256; i++) { const x = i / 255; t[c * 256 + i] = Math.round(Math.min(1, x + 0.75 * x * (1 - x) ** 2.2) * 255); } return t; })();

async function enhanceOn(e, id) {
  e.applyLut(id, autoLut('auto-color', e, id));
  const v = makeCube(vibranceFn({ vibrance: 22, saturation: 0 }));
  e.applyLut3(id, v.lut, v.n);
  await e.blurAsync(id, Math.max(3, Math.max(e.width, e.height) * 0.015), 0.22, 0); // a touch of local contrast
}
async function brightenOn(e, id) {
  e.applyLut(id, shadowLift);
  const v = makeCube(vibranceFn({ vibrance: 12, saturation: 0 }));
  e.applyLut3(id, v.lut, v.n);
}

const QUICK = [
  { id: 'enhance', name: 'Auto Enhance', desc: 'Fixes brightness, contrast and color in one click',
    preview: (e, id) => enhanceOn(e, id) },
  { id: 'remove-bg', name: 'Remove Background', desc: 'Cuts out the subject with a layer mask you can touch up',
    preview: async (e, id) => { if (e.selectSubject(-1)) { e.invertSelection(); e.clear(id); e.deselect(); } } },
  { id: 'blur-bg', name: 'Blur Background', desc: 'Keeps the subject sharp and softens what’s behind it',
    preview: async (e, id) => { if (e.selectSubject(-1)) { e.invertSelection(); e.featherSelection(1.5); await e.blurAsync(id, Math.max(e.width, e.height) * 0.01); e.deselect(); } } },
  { id: 'splash', name: 'Color Splash', desc: 'Subject in color, background in black & white',
    preview: async (e, id) => { if (e.selectSubject(-1)) { e.invertSelection(); e.hueSaturation(id, 0, -100, 0); e.deselect(); } } },
  { id: 'brighten', name: 'Brighten Shadows', desc: 'Opens up dark areas without washing out the highlights',
    preview: (e, id) => brightenOn(e, id) },
  { id: 'vignette', name: 'Add Vignette', desc: 'Darkens the edges to draw the eye to the middle',
    preview: (e, id) => applyEffect(e, id, EFFECT.vignette) },
  { id: 'square', name: 'Make Square', desc: 'Crops to a centered square for social posts', square: true },
];

async function runQuickAction(id) {
  const q = QUICK.find((x) => x.id === id);
  if (!q) return;
  cancelInteractions();
  const subjectFirst = async () => {
    viewport.flush();
    if (!(await selectSubject())) return false;
    return true;
  };
  switch (id) {
    case 'enhance':
      if (!pixelLayerReady(q.name)) return;
      return historyGroup(q.name, () => asyncPixelEdit(q.name, () => enhanceOn(engine, state.active)));
    case 'brighten':
      if (!pixelLayerReady(q.name)) return;
      return historyGroup(q.name, () => asyncPixelEdit(q.name, () => brightenOn(engine, state.active)));
    case 'vignette':
      if (!pixelLayerReady(q.name)) return;
      return historyGroup(q.name, () => asyncPixelEdit(q.name, () => applyEffect(engine, state.active, EFFECT.vignette)));
    case 'remove-bg':
      if (!requireVisibleLayer()) return;
      if (activeLayer().mask) return flash('This layer already has a mask — delete it first (Layer › Layer Mask › Delete)');
      return historyGroup(q.name, async () => {
        if (!(await subjectFirst())) return false;
        addMask('reveal-sel');
        state.maskEdit = false;
        renderLayers();
        flash('Background removed — paint on the mask (white brings back, black hides) to touch it up');
        return true;
      });
    case 'blur-bg':
      if (!pixelLayerReady(q.name)) return;
      return historyGroup(q.name, async () => {
        if (!(await subjectFirst())) return false;
        pixelEdit('Select Inverse', () => { engine.invertSelection(); engine.featherSelection(2); });
        await asyncPixelEdit('Gaussian Blur', () => engine.blurAsync(state.active, Math.max(3, sizeOfDoc() * 0.01)));
        pixelEdit('Deselect', () => engine.deselect());
        return true;
      });
    case 'splash':
      if (!pixelLayerReady(q.name)) return;
      return historyGroup(q.name, async () => {
        if (!(await subjectFirst())) return false;
        pixelEdit('Select Inverse', () => { engine.invertSelection(); engine.featherSelection(1); });
        pixelEdit('Desaturate', () => engine.hueSaturation(state.active, 0, -100, 0));
        pixelEdit('Deselect', () => engine.deselect());
        return true;
      });
    case 'square': {
      const W = engine.width, H = engine.height, m = Math.min(W, H);
      if (W === H) return flash('The image is already square');
      return historyGroup(q.name, async () => {
        pixelEdit('Select', () => engine.selectRect(Math.floor((W - m) / 2), Math.floor((H - m) / 2), m, m));
        await runCommand('crop-selection');
        if (engine.hasSelection) pixelEdit('Deselect', () => engine.deselect());
        return engine.width === m && engine.height === m;
      });
    }
  }
}
const sizeOfDoc = () => Math.max(engine.width, engine.height);

/* ---- .cube files ---- */

async function loadCube() {
  const file = await api.openFile('cube');
  if (!file) return;
  try {
    const c = parseCube(new TextDecoder().decode(file.bytes));
    const name = c.title || baseName(file.name);
    addAdjustmentLayer('cube', { name, n: c.n, data: cubeToBase64(c.lut), amount: 100 }, `LUT: ${name}`);
    flash(`Added “${name}” as an adjustment layer — lower its opacity or Intensity (double-click) to tone it down`);
  } catch (err) {
    flash(`Couldn't load ${file.name}: ${err.message}`);
  }
}

function addAdjustmentLayer(type, values, name) {
  cancelInteractions();
  const before = snapshot();
  const id = engine.createLayer();
  insertLayerAboveActive({ id, kind: 'adjust', name, visible: true, opacity: 1, blend: 0, mask: { has: true, on: true, fill: 255 }, text: null, fx: null, adj: { type, values } });
  syncEngineLayers();
  const after = snapshot();
  history.push({ label: `New ${name}`, undo: () => restore(before), redo: () => restore(after) });
  record({ newAdj: type, values });
  renderLayers();
  return id;
}

/* ---- the gallery ---- */

const gal = { tab: 'quick', token: 0, base: null, pick: null, look: null, fx: null };
// gal.look = { before, layerId }   a Look being previewed as an adjustment layer
// gal.fx   = { id, scratch, patch } an effect being previewed (scratch = its full-strength result)

function galAmount() { return Number($('#gal-amount').value); }

async function openGallery(tab = gal.tab) {
  if ($('#gallery-dialog').open) return;
  cancelInteractions();
  viewport.flush();
  // a small copy of the image for the thumbnails (fits 240 × 165)
  const k = Math.min(240 / engine.width, 165 / engine.height, 1);
  const w = Math.max(8, Math.round(engine.width * k)), h = Math.max(8, Math.round(engine.height * k));
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const cx = c.getContext('2d');
  cx.imageSmoothingQuality = 'high';
  cx.drawImage(viewport.docCanvas, 0, 0, w, h);
  gal.base = cx.getImageData(0, 0, w, h);
  gal.pick = null;
  $('#gallery-dialog').showModal();
  showGalleryTab(tab);
}

function showGalleryTab(tab) {
  gal.tab = tab;
  const token = ++gal.token;
  document.querySelectorAll('.gal-nav button').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
  $('.gal-amount').hidden = tab === 'quick';
  $('#gal-cube').hidden = tab !== 'looks';
  $('#gal-apply').hidden = tab === 'quick';
  $('#gal-sub').textContent = {
    quick: 'One click, one undo. Each works on the selected layer.',
    looks: 'Color grades. Applied as an adjustment layer you can tweak or hide later.',
    effects: 'Applied to the selected layer — use Intensity to dial it in.',
  }[tab];
  const grid = $('#gal-grid');
  grid.innerHTML = '';
  const cards = [];
  const card = (item, group) => {
    if (group && group !== cards.lastGroup) {
      const h = document.createElement('h4');
      h.textContent = group;
      grid.append(h);
      cards.lastGroup = group;
    }
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'gal-card';
    b.innerHTML = `<canvas class="loading" width="${gal.base.width}" height="${gal.base.height}"></canvas><span class="nm"></span>${item.desc ? '<span class="ds"></span>' : ''}`;
    b.querySelector('.nm').textContent = item.name;
    if (item.desc) b.querySelector('.ds').textContent = item.desc;
    b.querySelector('canvas').getContext('2d').putImageData(gal.base, 0, 0);
    b.addEventListener('click', () => pickGalleryItem(tab, item, b));
    grid.append(b);
    cards.push([item, b.querySelector('canvas')]);
  };
  const items = tab === 'quick' ? QUICK : tab === 'looks' ? LOOKS : EFFECTS;
  items.forEach((it) => card(it, tab === 'effects' ? it.group : null));
  if (gal.pick && gal.pick.tab === tab) grid.querySelectorAll('.gal-card')[items.indexOf(gal.pick.item)]?.classList.add('on');
  renderThumbnails(tab, cards, token);
}

async function renderThumbnails(tab, cards, token) {
  const { width: w, height: h } = gal.base;
  for (const [item, canvas] of cards) {
    if (token !== gal.token || !$('#gallery-dialog').open) return;
    try {
      const px = new Uint8ClampedArray(gal.base.data);
      if (tab === 'looks') {
        applyCubeToPixels(px, lookCube(item.id, 100));
      } else if (item.square) {
        const m = Math.min(w, h), c = canvas.getContext('2d');
        c.putImageData(gal.base, 0, 0);
        c.fillStyle = 'rgba(0,0,0,0.6)'; // dim what gets cropped away
        c.fillRect(0, 0, w, h);
        c.drawImage(await createImageBitmap(gal.base, (w - m) / 2, (h - m) / 2, m, m), (w - m) / 2, (h - m) / 2);
        canvas.classList.remove('loading');
        continue;
      } else {
        const e = await getPreviewEngine();
        e.newDocument(w, h);
        const id = e.createLayer();
        e.writePixels(id, 0, 0, w, h, px);
        e.setOrder([id]);
        e.compositeAll();
        if (tab === 'quick') await item.preview(e, id);
        else await applyEffect(e, id, item, item.amount);
        e.compositeAll();
        px.set(e.outputPixels());
      }
      if (token !== gal.token) return;
      canvas.getContext('2d').putImageData(new ImageData(px, w, h), 0, 0);
    } catch (err) {
      console.warn('thumbnail', item.id, err);
    }
    canvas.classList.remove('loading');
    await new Promise((r) => setTimeout(r, 0)); // keep the UI responsive
  }
}

// Undo whatever is being previewed. keepLook: leave a Look layer in place (switching looks reuses it).
function galRevert({ keepLook = false } = {}) {
  if (gal.fx) {
    if (gal.fx.patch) { engine.applyPatch(gal.fx.patch); engine.freePatch(gal.fx.patch); }
    if (gal.fx.scratch !== null) engine.destroyLayer(gal.fx.scratch);
    gal.fx = null;
  }
  if (gal.look && !keepLook) {
    restore(gal.look.before);
    gal.look = null;
    renderLayers();
  }
  viewport.requestDraw();
}

async function pickGalleryItem(tab, item, cardEl) {
  document.querySelectorAll('.gal-card').forEach((c) => c.classList.toggle('on', c === cardEl));
  if (tab === 'quick') {
    closeGallery();
    return runQuickAction(item.id);
  }
  gal.pick = { tab, item };
  $('#gal-apply').disabled = false;
  if (tab === 'looks') {
    galRevert({ keepLook: true });
    $('#gal-amount').value = gal.look ? galAmount() : 100;
    updateAmountLabel();
    const values = { look: item.id, amount: galAmount() };
    if (!gal.look) {
      const before = snapshot();
      const id = engine.createLayer();
      insertLayerAboveActive({ id, kind: 'adjust', name: `Look: ${item.name}`, visible: true, opacity: 1, blend: 0, mask: { has: true, on: true, fill: 255 }, text: null, fx: null, adj: { type: 'look', values } });
      gal.look = { before, layerId: id };
    } else {
      const l = findLayer(gal.look.layerId);
      l.adj = { type: 'look', values };
      l.name = `Look: ${item.name}`;
    }
    syncEngineLayers();
    renderLayers();
    return;
  }
  // an effect
  galRevert();
  if (!pixelLayerReady(item.name)) return;
  $('#gal-amount').value = item.amount;
  updateAmountLabel();
  const token = ++gal.token;
  const sub = $('#gal-sub');
  sub.textContent = `Rendering ${item.name}…`;
  document.body.classList.add('busy');
  let scratch = null;
  try {
    scratch = await item.build(engine, state.active);
  } catch (err) {
    flash(err.message);
  } finally {
    document.body.classList.remove('busy');
  }
  if (token !== gal.token || !$('#gallery-dialog').open) { if (scratch !== null) engine.destroyLayer(scratch); return; }
  sub.textContent = 'Applied to the selected layer — use Intensity to dial it in.';
  if (scratch === null) return;
  gal.fx = { id: item.id, scratch, patch: 0, layer: state.active };
  blendEffectPreview();
}

function blendEffectPreview() {
  const f = gal.fx;
  if (!f) return;
  if (f.patch) { engine.applyPatch(f.patch); engine.freePatch(f.patch); f.patch = 0; }
  engine.beginEdit();
  engine.blendFrom(f.layer, f.scratch, galAmount() / 100, EFFECT[f.id].shape?.(engine) ?? null);
  f.patch = engine.endEdit();
  viewport.requestDraw();
}

function updateAmountLabel() { $('#gal-amount-out').textContent = `${galAmount()}%`; }

function applyGallery() {
  if (gal.fx) {
    const f = gal.fx;
    pushPatch(EFFECT[f.id].name, f.patch);
    record({ effect: f.id, amount: galAmount() });
    engine.destroyLayer(f.scratch);
    gal.fx = null;
  } else if (gal.look) {
    const l = findLayer(gal.look.layerId), before = gal.look.before, after = snapshot();
    history.push({ label: `New ${l.name}`, undo: () => restore(before), redo: () => restore(after) });
    record({ newAdj: 'look', values: structuredClone(l.adj.values) });
    gal.look = null;
  }
  closeGallery();
}

function closeGallery() {
  galRevert();
  gal.token++;
  gal.pick = null;
  $('#gal-apply').disabled = true;
  if ($('#gallery-dialog').open) $('#gallery-dialog').close();
  renderLayers();
}

function bindGallery() {
  $('#gallery-btn').addEventListener('click', () => runCommand('gallery'));
  document.querySelectorAll('.gal-nav button').forEach((b) => b.addEventListener('click', () => { if (b.dataset.tab !== gal.tab) showGalleryTab(b.dataset.tab); }));
  let timer = null;
  $('#gal-amount').addEventListener('input', () => {
    updateAmountLabel();
    if (gal.look) {
      const l = findLayer(gal.look.layerId);
      l.adj = { type: 'look', values: { ...l.adj.values, amount: galAmount() } };
      syncEngineLayers();
    } else if (gal.fx) {
      clearTimeout(timer);
      timer = setTimeout(blendEffectPreview, 30);
    }
  });
  $('#gal-apply').addEventListener('click', applyGallery);
  $('#gal-cancel').addEventListener('click', closeGallery);
  $('#gal-cube').addEventListener('click', () => { closeGallery(); loadCube(); });
  $('#gallery-dialog').addEventListener('cancel', (e) => { e.preventDefault(); closeGallery(); });
}

function bindCanvas() {
  const canvas = $('#view');
  document.addEventListener('pointerdown', (e) => {
    if (!textEdit) return;
    if (e.target === textEdit.editor.el || e.target.closest('#tool-options')) return;
    if (e.button === 1 || spaceDown) return; // panning is fine while typing
    commitText();
    if (e.target === canvas) {
      e.stopPropagation();
      e.preventDefault();
    }
  }, true);

  canvas.addEventListener('pointerdown', (e) => {
    if (animPlay) stopPlayback();
    if (drag) return;
    canvas.focus();
    const local = viewport.toLocal(e.clientX, e.clientY);
    const p = viewport.toDoc(e.clientX, e.clientY);

    if (e.button === 1 || (e.button === 0 && (spaceDown || state.tool === 'hand'))) {
      e.preventDefault();
      canvas.setPointerCapture(e.pointerId);
      drag = { type: 'pan', x: e.clientX, y: e.clientY };
      updateCursor();
      return;
    }
    if (e.button !== 0) return;
    const tool = state.tool;
    const capture = () => canvas.setPointerCapture(e.pointerId);

    if (tf) {
      if (e.detail >= 2 && tf.ft.isInside(p)) return applyTransform(); // double-click inside applies
      capture();
      buildSnapTargets([tf.layerId]);
      tf.ft.down(p, { ctrl: e.ctrlKey || e.metaKey, shift: e.shiftKey, alt: e.altKey });
      drag = { type: 'transform' };
      return;
    }

    switch (tool) {
      case 'zoom':
        return viewport.zoomStep(e.altKey ? -1 : 1, local.x, local.y);
      case 'eyedropper':
        capture();
        drag = { type: 'pick' };
        return pickColor(p);
      case 'brush':
      case 'eraser':
        capture();
        if (e.altKey) {
          drag = { type: 'pick' };
          return pickColor(p);
        }
        return startStroke(p, e);
      case 'blur':
      case 'sharpen':
      case 'smudge':
      case 'dodge':
      case 'burn':
      case 'spotheal':
        capture();
        return startStroke(p, e);
      case 'clone':
      case 'heal':
        if (e.altKey) return setCloneSource(p);
        capture();
        return startStroke(p, e);
      case 'patch':
        capture();
        return startPatch(p, e, local);
      case 'redeye':
        return redEyeAt(p);
      case 'crop':
        if (e.detail >= 2 && cropBox && cropHit(p).type === 'move') return applyCrop();
        capture();
        buildSnapTargets();
        return startCrop(cropHit(p).type === 'new' ? snapP(p) : p);
      case 'marquee':
      case 'ellipse': {
        capture();
        buildSnapTargets();
        const sp = snapP(p);
        drag = { type: 'marquee', tool, start: sp, cur: sp, mode: selModeFrom(e), shiftAtStart: e.shiftKey, altAtStart: e.altKey, shift: e.shiftKey, alt: e.altKey };
        return;
      }
      case 'lasso':
        capture();
        drag = { type: 'lasso', points: [p.x, p.y], mode: selModeFrom(e), lastScreen: local };
        return;
      case 'polylasso':
        return polyClick(p, e);
      case 'wand':
        return wandAt(p, selModeFrom(e));
      case 'quicksel':
        capture();
        return startQuickSelect(p, e);
      case 'bucket':
        return bucketAt(p);
      case 'magiceraser':
        return magicEraseAt(p);
      case 'gradient':
        if (!requireVisibleLayer()) return;
        capture();
        drag = { type: 'gradient', start: p, cur: p };
        return;
      case 'text':
        e.preventDefault(); // keep keyboard focus for the text editor
        return beginText(p);
      case 'pen':
        capture();
        if (e.ctrlKey || e.metaKey) return directDown(p, e);
        buildSnapTargets();
        return penDown(snapP(p), e);
      case 'direct':
        capture();
        return directDown(p, e);
      case 'shaperect':
      case 'shaperound':
      case 'shapeellipse':
      case 'shapepolygon':
      case 'shapeline': {
        capture();
        buildSnapTargets();
        const sp = snapP(p);
        drag = { type: 'shape', tool, start: sp, cur: sp, shift: e.shiftKey, alt: e.altKey };
        return;
      }
      case 'move': {
        const g = guideAt(p);
        if (g) return e.detail >= 2 ? newGuideDialog(g) : startGuideMove(g, e);
        if (startMove(p)) capture();
        return;
      }
    }
  });

  canvas.addEventListener('pointermove', (e) => {
    const p = viewport.toDoc(e.clientX, e.clientY);
    lastPointer = p;
    lastMods = { ctrl: e.ctrlKey || e.metaKey, shift: e.shiftKey, alt: e.altKey };
    if (rulers && viewPrefs.rulers) { rulers.pointer = p; rulers.draw(); }
    if (guideDrag?.el === canvas) return guideDragMove(e);
    const x = Math.floor(p.x), y = Math.floor(p.y);
    $('#status-pos').textContent = x >= 0 && y >= 0 && x < engine.width && y < engine.height ? `${x}, ${y}` : '';

    if (poly) {
      poly.cur = p;
      viewport.requestDraw();
    }
    if (!drag) {
      if (tf) return updateCursor();
      if (state.tool === 'move' && !spaceDown) {
        const g = guideAt(p);
        canvas.style.cursor = g ? (g.o === 'v' ? 'col-resize' : 'row-resize') : 'move';
      }
      return updateBrushCursor();
    }

    switch (drag.type) {
      case 'pan':
        viewport.panBy(e.clientX - drag.x, e.clientY - drag.y);
        drag.x = e.clientX;
        drag.y = e.clientY;
        return;
      case 'pick':
        return pickColor(p);
      case 'stroke': {
        const events = e.getCoalescedEvents?.() ?? [];
        for (const ev of events.length ? events : [e]) strokeTo(viewport.toDoc(ev.clientX, ev.clientY), pressureOf(ev));
        return updateBrushCursor();
      }
      case 'marquee': {
        Object.assign(drag, { cur: snapP(p), shift: e.shiftKey, alt: e.altKey });
        const r = marqueeRect(drag);
        $('#status-pos').textContent = `${r.w} × ${r.h}`;
        return viewport.requestDraw();
      }
      case 'lasso': {
        const local = viewport.toLocal(e.clientX, e.clientY);
        if (Math.hypot(local.x - drag.lastScreen.x, local.y - drag.lastScreen.y) >= 2) {
          drag.points.push(p.x, p.y);
          drag.lastScreen = local;
          viewport.requestDraw();
        }
        return;
      }
      case 'gradient':
        drag.cur = gradientEnd(drag, p, e.shiftKey);
        return viewport.requestDraw();
      case 'pen-handle':
      case 'direct':
        pathDragMove(p, e);
        return viewport.requestDraw();
      case 'shape':
        Object.assign(drag, { cur: snapP(p), shift: e.shiftKey, alt: e.altKey });
        return viewport.requestDraw();
      case 'quicksel': {
        const events = e.getCoalescedEvents?.() ?? [];
        for (const ev of events.length ? events : [e]) quickSelectTo(viewport.toDoc(ev.clientX, ev.clientY));
        return updateBrushCursor();
      }
      case 'patch':
        drag.dx = Math.round(p.x - drag.start.x);
        drag.dy = Math.round(p.y - drag.start.y);
        viewport.antsOffset = { x: drag.dx, y: drag.dy };
        return viewport.requestDraw();
      case 'crop':
        moveCrop(drag.hit.type === 'move' ? p : snapP(p), e.shiftKey);
        return viewport.requestDraw();
      case 'transform': {
        const ft = tf.ft, kind = ft.drag?.type, mods = { shift: e.shiftKey, alt: e.altKey };
        snapLines = [];
        if (kind === 'move') { // align the shape's edges / centers
          ft.move(p, mods);
          const c = ft.corners(), xs = c.map((q) => q.x), ys = c.map((q) => q.y);
          const x0 = Math.min(...xs), y0 = Math.min(...ys);
          const r = snapBox({ x: x0, y: y0, w: Math.max(...xs) - x0, h: Math.max(...ys) - y0 });
          if (r.dx || r.dy) ft.move({ x: p.x + r.dx, y: p.y + r.dy }, mods);
        } else if (kind === 'scale' || kind === 'point') {
          ft.move(snapP(p), mods);
        } else {
          ft.move(p, mods);
        }
        updateTransformFields();
        updateCursor();
        return viewport.requestDraw();
      }
      case 'move': {
        let dx = Math.round(p.x - drag.start.x), dy = Math.round(p.y - drag.start.y);
        if (e.shiftKey) {
          if (Math.abs(dx) > Math.abs(dy)) dy = 0;
          else dx = 0;
        }
        if (drag.box0) {
          const b = drag.box0, r = snapBox({ x: b.x + dx, y: b.y + dy, w: b.w, h: b.h });
          if (!e.shiftKey || dy === 0) dx += Math.round(r.dx);
          if (!e.shiftKey || dx === 0 || r.dx === 0) dy += Math.round(r.dy);
        }
        return moveTo(dx, dy);
      }
    }
  });

  const finish = (e) => {
    snapLines = [];
    snapMoving = null;
    if (guideDrag?.el === canvas) return guideDragEnd(e);
    if (!drag) return;
    switch (drag.type) {
      case 'pan': drag = null; return updateCursor();
      case 'stroke': return endStroke();
      case 'marquee': return finishMarquee();
      case 'lasso': return finishLasso();
      case 'move': return finishMove();
      case 'gradient': return finishGradient();
      case 'patch': return finishPatch();
      case 'quicksel': return finishQuickSelect();
      case 'pen-handle':
      case 'direct': return pathDragEnd();
      case 'shape': return finishShape();
      case 'crop':
        drag = null;
        if (cropBox && (Math.abs(cropBox.w) < 2 || Math.abs(cropBox.h) < 2)) cropBox = null;
        renderToolOptions();
        return viewport.requestDraw();
      case 'transform': drag = null; tf?.ft.up(); return updateCursor();
      default: drag = null;
    }
  };
  canvas.addEventListener('pointerup', finish);
  canvas.addEventListener('pointercancel', finish);
  canvas.addEventListener('lostpointercapture', finish);
  canvas.addEventListener('pointerleave', () => {
    lastPointer = null;
    if (!drag) $('#status-pos').textContent = '';
    updateBrushCursor();
  });

  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const local = viewport.toLocal(e.clientX, e.clientY);
    if (e.shiftKey) return viewport.panBy(-e.deltaY, 0);
    const factor = Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0015));
    viewport.setZoom(viewport.zoom * factor, local.x, local.y);
  }, { passive: false });

  canvas.tabIndex = 0;
  canvas.addEventListener('auxclick', (e) => e.preventDefault());
}

function onViewChange(v) {
  textEdit?.editor.position();
  $('#status-zoom').textContent = `${(v.zoom * 100).toFixed(v.zoom < 0.1 ? 1 : 0)}%`;
  updateBrushCursor();
  updateTitle();
}

/* ---------------------------------------------------------------- */
/* Toolbar & colors                                                  */
/* ---------------------------------------------------------------- */

const hex = ([r, g, b]) => '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('');
const fromHex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));

function updateSwatches() {
  $('#swatch-fg').style.background = hex(state.fg);
  $('#swatch-bg').style.background = hex(state.bg);
}

function bindToolbar() {
  renderToolbar();
  const input = $('#color-input');
  let target = 'fg';
  const openPicker = (which) => {
    target = which;
    input.value = hex(state[which]);
    input.click();
  };
  $('#swatch-fg').addEventListener('click', () => openPicker('fg'));
  $('#swatch-bg').addEventListener('click', () => openPicker('bg'));
  input.addEventListener('input', () => { state[target] = fromHex(input.value); updateSwatches(); });
  $('#swap-colors').addEventListener('click', swapColors);
  $('#reset-colors').addEventListener('click', resetColors);
}

function swapColors() { [state.fg, state.bg] = [state.bg, state.fg]; updateSwatches(); }
function resetColors() { state.fg = [0, 0, 0]; state.bg = [255, 255, 255]; updateSwatches(); }

/* ---------------------------------------------------------------- */
/* Keyboard                                                          */
/* ---------------------------------------------------------------- */

function bindKeyboard() {
  window.addEventListener('keydown', (e) => {
    if (dialogOpen() || isTyping()) return;
    if (homeOpen()) {
      if (e.key === 'Escape') { e.preventDefault(); hideHome(); }
      return;
    }
    if (document.activeElement?.tagName === 'SELECT') return;
    const k = e.key.toLowerCase();
    const mod = e.ctrlKey || e.metaKey;

    if (tf) {
      if (e.key === 'Enter') { e.preventDefault(); return applyTransform(); }
      if (e.key === 'Escape') { e.preventDefault(); return cancelTransform(); }
      if (mod && !e.altKey && k === 'z') { e.preventDefault(); return cancelTransform(); }
      if (e.code === 'Space') {
        e.preventDefault();
        if (!spaceDown) { spaceDown = true; updateCursor(); }
      }
      return;
    }

    // These are handled here rather than as menu accelerators so text fields keep their own meaning.
    if (mod && !e.altKey && k === 'x') { e.preventDefault(); return runCommand('cut'); }
    if (mod && !e.altKey && k === 'c') { e.preventDefault(); return runCommand(e.shiftKey ? 'copy-merged' : 'copy'); }
    if (mod && !e.altKey && k === 'v') { e.preventDefault(); return runCommand(e.shiftKey ? 'paste-in-place' : 'paste'); }
    if (mod && !e.altKey && k === 'z') { e.preventDefault(); return runCommand(e.shiftKey ? 'redo' : 'undo'); }
    if (mod && !e.altKey && k === 'y') { e.preventDefault(); return runCommand('redo'); }
    if (mod && !e.altKey && !e.shiftKey && k === 'a') { e.preventDefault(); return runCommand('select-all'); }
    if (['pen', 'direct'].includes(state.tool) && !drag) { // path editing keys
      if (mod && e.key === 'Enter') { e.preventDefault(); return runCommand('path-select'); }
      if ((e.key === 'Enter' || e.key === 'Escape') && penOpen) { e.preventDefault(); return finishPenPath(); }
      if ((e.key === 'Delete' || e.key === 'Backspace') && pathSel) { e.preventDefault(); return deleteSelectedAnchor(); }
    }
    if (e.key === 'Delete') { e.preventDefault(); return runCommand('clear'); }
    if (e.key === 'Backspace') {
      e.preventDefault();
      if (poly) {
        if (poly.points.length > 2) poly.points.length -= 2;
        else cancelPoly();
        return viewport.requestDraw();
      }
      if (e.altKey) return runCommand('fill-fg');
      if (mod) return runCommand('fill-bg');
      return runCommand('clear');
    }
    if (e.key === 'Escape') {
      if (poly) cancelPoly();
      if (drag?.type === 'marquee' || drag?.type === 'lasso') { drag = null; viewport.requestDraw(); }
      return;
    }
    if (e.key === 'Enter' && poly) return closePoly();
    if (state.tool === 'crop' && cropBox && !drag) {
      if (e.key === 'Enter') { e.preventDefault(); return applyCrop(); }
      if (e.key === 'Escape') { cropBox = null; renderToolOptions(); return viewport.requestDraw(); }
    }
    if (mod) return;

    if (e.code === 'Space') {
      e.preventDefault();
      if (!spaceDown) { spaceDown = true; updateCursor(); }
      return;
    }
    if (e.altKey) return;

    const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    if (arrows[e.key] && state.tool === 'move') {
      e.preventDefault();
      const step = e.shiftKey ? 10 : 1;
      return nudge(arrows[e.key][0] * step, arrows[e.key][1] * step);
    }
    if (drag) return;
    // A tool key picks its group's current tool; with Shift it cycles through the group.
    const group = TOOLBAR.find((g) => Array.isArray(g) && TOOL_KEYS[g[0]] === k.toUpperCase());
    if (group) {
      const cur = groupCurrent.get(group[0]) ?? group[0];
      return selectTool(e.shiftKey && group.length > 1 ? group[(group.indexOf(cur) + 1) % group.length] : cur);
    }
    if (k === 'x') return swapColors();
    if (k === 'd') {
      if (editingMask()) { state.fg = [255, 255, 255]; state.bg = [0, 0, 0]; return updateSwatches(); }
      return resetColors();
    }
    if (e.key === '\\' && activeLayer().mask) return toggleViewMask(state.active);

    const s = state.tools[state.tool];
    if (!s) return;
    if (PAINT_TOOLS.includes(state.tool) && (e.code === 'BracketLeft' || e.code === 'BracketRight')) {
      const dir = e.code === 'BracketRight' ? 1 : -1;
      if (e.shiftKey) return setToolSetting('hardness', s.hardness + dir * 25);
      const step = s.size < 10 ? 1 : s.size < 50 ? 5 : s.size < 200 ? 10 : 50;
      return setToolSetting('size', s.size + dir * step);
    }
    if (/^[0-9]$/.test(e.key)) {
      const v = e.key === '0' ? 100 : Number(e.key) * 10;
      if (['blur', 'sharpen', 'smudge'].includes(state.tool)) return setToolSetting('strength', v);
      if (state.tool === 'dodge' || state.tool === 'burn') return setToolSetting('exposure', v);
      if (PAINT_TOOLS.includes(state.tool)) return setToolSetting('flow', v);
      if (state.tool === 'bucket' || state.tool === 'gradient') return setToolSetting('opacity', v);
    }
  });
  window.addEventListener('keyup', (e) => {
    if (e.code === 'Space') { spaceDown = false; updateCursor(); }
  });
  window.addEventListener('blur', () => { spaceDown = false; updateCursor(); });
}

/* ---------------------------------------------------------------- */
/* Layers panel                                                      */
/* ---------------------------------------------------------------- */

function thumbSize() {
  const box = { w: 44, h: 34 };
  const s = Math.min(box.w / engine.width, box.h / engine.height);
  return { w: Math.max(1, Math.round(engine.width * s)), h: Math.max(1, Math.round(engine.height * s)) };
}

function drawThumb(canvas, id) {
  const { w, h } = thumbSize();
  canvas.width = w;
  canvas.height = h;
  const px = engine.thumbnail(id, w, h);
  if (px) canvas.getContext('2d').putImageData(new ImageData(px, w, h), 0, 0);
}

function drawMaskThumb(canvas, id) {
  const { w, h } = thumbSize();
  canvas.width = w;
  canvas.height = h;
  const px = engine.maskThumbnail(id, w, h);
  if (px) canvas.getContext('2d').putImageData(new ImageData(px, w, h), 0, 0);
}

function refreshThumb(id) {
  const c = document.querySelector(`#layer-list li[data-id="${id}"] canvas.thumb`);
  if (c) drawThumb(c, id);
  const m = document.querySelector(`#layer-list li[data-id="${id}"] canvas.mask-thumb`);
  if (m) drawMaskThumb(m, id);
}

let dragId = null;

const ICON_FOLDER = '<svg viewBox="0 0 24 24"><path d="M3 5a2 2 0 0 1 2-2h4.6l2 2H19a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>';
const ICON_ADJUST = '<svg viewBox="0 0 24 24"><path d="M12 3a9 9 0 1 1 0 18 9 9 0 0 1 0-18zm0 2v14a7 7 0 0 0 0-14z"/></svg>';
const ICON_CARET = '<svg viewBox="0 0 24 24"><path d="M9 6l6 6-6 6z"/></svg>';

// Rows shown top-first; children of open groups are indented under them.
function layerRows(list = state.layers, depth = 0, out = []) {
  for (const l of [...list].reverse()) {
    out.push([l, depth]);
    if (isGroup(l) && !l.collapsed) layerRows(l.children, depth + 1, out);
  }
  return out;
}

// Drop `moving` relative to `target`: 'above' / 'below' it, or 'into' a group (top).
function dropLayer(moving, target, where) {
  if (moving === target.id) return;
  const m = findLayer(moving);
  if (isGroup(m) && (m.id === target.id || contains(m, target.id))) return flash("A group can't go inside itself");
  layerEdit('Move Layer', () => {
    const from = locate(moving);
    const [node] = from.list.splice(from.index, 1);
    if (where === 'into') {
      findLayer(target.id).children.push(node);
      findLayer(target.id).collapsed = false;
    } else {
      const to = locate(target.id);
      to.list.splice(where === 'above' ? to.index + 1 : to.index, 0, node); // lists are bottom-first
    }
  });
}

function renderLayers() {
  renderPaths();
  const list = $('#layer-list');
  list.innerHTML = '';
  for (const [layer, depth] of layerRows()) {
    const group = isGroup(layer), adjust = isAdjust(layer);
    const li = document.createElement('li');
    li.className = 'layer' + (layer.id === state.active ? ' active' : '') + (layer.visible ? '' : ' hidden') + (group ? ' group' : '');
    li.dataset.id = layer.id;
    li.draggable = true;
    li.style.paddingLeft = `${6 + depth * 16}px`;

    const eye = document.createElement('button');
    eye.className = 'eye';
    eye.title = layer.visible ? 'Hide layer' : 'Show layer';
    eye.innerHTML = layer.visible ? ICON_EYE : ICON_EYE_OFF;
    eye.addEventListener('click', (e) => {
      e.stopPropagation();
      layerEdit(layer.visible ? 'Hide Layer' : 'Show Layer', () => {
        findLayer(layer.id).visible = !layer.visible;
      });
    });

    const isActive = layer.id === state.active;
    let thumbEl;
    if (group) {
      const caret = document.createElement('button');
      caret.className = 'caret' + (layer.collapsed ? '' : ' open');
      caret.innerHTML = ICON_CARET;
      caret.title = layer.collapsed ? 'Expand' : 'Collapse';
      caret.addEventListener('click', (e) => {
        e.stopPropagation();
        findLayer(layer.id).collapsed = !layer.collapsed;
        renderLayers();
      });
      const icon = document.createElement('span');
      icon.className = 'kind-icon folder' + (isActive && !state.maskEdit ? ' target' : '');
      icon.innerHTML = ICON_FOLDER;
      icon.addEventListener('pointerdown', (e) => { if (drag || tf) return; e.stopPropagation(); setActive(layer.id, false); });
      thumbEl = document.createElement('span');
      thumbEl.className = 'thumb-box';
      thumbEl.append(caret, icon);
    } else if (adjust) {
      thumbEl = document.createElement('span');
      thumbEl.className = 'kind-icon adjust';
      thumbEl.innerHTML = ICON_ADJUST;
      thumbEl.title = `${ADJ_NAMES[layer.adj.type] ?? 'Adjustment'} — double-click to change the settings`;
      thumbEl.addEventListener('dblclick', () => {
        if (layer.adj.type === 'invert') return flash('Invert has no settings');
        editAdjustment(layer, { snap: snapshot(), adj: structuredClone(layer.adj) }, false);
      });
    } else {
      const thumb = document.createElement('canvas');
      thumb.className = 'thumb' + (isActive && !state.maskEdit ? ' target' : '');
      thumb.title = 'Layer pixels — click to edit';
      drawThumb(thumb, layer.id);
      thumb.addEventListener('pointerdown', (e) => {
        if (drag || tf || e.button !== 0) return;
        e.stopPropagation();
        if (e.ctrlKey || e.metaKey) return selectLayerPixels(layer.id, e.shiftKey && e.altKey ? 3 : e.shiftKey ? 1 : e.altKey ? 2 : 0);
        setActive(layer.id, false);
      });
      thumbEl = thumb;
      if (layer.text) {
        thumbEl = document.createElement('span');
        thumbEl.className = 'thumb-box';
        const badge = document.createElement('span');
        badge.className = 'text-badge';
        badge.textContent = 'T';
        thumbEl.append(thumb, badge);
        thumb.title = 'Text layer — double-click to edit the text';
        thumb.addEventListener('dblclick', () => {
          selectTool('text');
          beginText(null, layer);
        });
      }
    }

    let maskBox = null;
    if (layer.mask) {
      maskBox = document.createElement('span');
      maskBox.className = 'mask-box' + (layer.mask.on ? '' : ' disabled') + (state.viewMask === layer.id ? ' viewing' : '');
      maskBox.title = 'Layer mask — click to edit · Shift-click: disable · Alt-click: view · Ctrl-click: load as selection';
      const mc = document.createElement('canvas');
      mc.className = 'mask-thumb' + (isActive && state.maskEdit ? ' target' : '');
      drawMaskThumb(mc, layer.id);
      maskBox.append(mc);
      maskBox.addEventListener('pointerdown', (e) => {
        if (drag || tf || e.button !== 0) return;
        e.stopPropagation();
        if (e.shiftKey) return toggleMask(layer.id);
        if (e.altKey) return toggleViewMask(layer.id);
        if (e.ctrlKey || e.metaKey) return loadSelectionFromMask(layer.id);
        setActive(layer.id, true);
      });
    }

    const label = document.createElement('div');
    label.className = 'name';
    const meta = [];
    if (layer.blend && !(group && layer.blend === PASS_THROUGH)) meta.push(BLEND_MODES[layer.blend][1]);
    if (layer.opacity < 1) meta.push(`${Math.round(layer.opacity * 100)}%`);
    if (hasEffects(layer.fx)) meta.push('fx');
    if (group) meta.push(`${layer.children.length} item${layer.children.length === 1 ? '' : 's'}`);
    label.innerHTML = `<div class="name-text"></div>${meta.length ? `<div class="meta">${meta.join(' · ')}</div>` : ''}`;
    label.firstChild.textContent = layer.name;
    label.title = 'Double-click to rename';
    label.addEventListener('dblclick', () => startRename(li, layer));

    li.append(eye, thumbEl, ...(maskBox ? [maskBox] : []), label);
    li.addEventListener('pointerdown', () => {
      if (state.active !== layer.id && !drag && !tf) setActive(layer.id, adjust || (state.maskEdit && !!layer.mask));
    });
    li.addEventListener('dblclick', (e) => {
      if (e.target.closest('.name, .eye, canvas, input, .kind-icon, .caret')) return;
      if (isPixels(layer)) runCommand('layer-style');
    });

    li.addEventListener('dragstart', (e) => { dragId = layer.id; e.dataTransfer.effectAllowed = 'move'; });
    li.addEventListener('dragend', () => { dragId = null; clearDragMarks(); });
    li.addEventListener('dragover', (e) => {
      if (dragId === null || dragId === layer.id) return;
      e.preventDefault();
      const f = e.offsetY / li.offsetHeight;
      const where = group && f > 0.28 && f < 0.72 ? 'into' : f < 0.5 ? 'above' : 'below';
      clearDragMarks();
      li.classList.add(`drag-${where}`);
    });
    li.addEventListener('drop', (e) => {
      if (dragId === null) return;
      e.preventDefault();
      e.stopPropagation();
      const where = li.classList.contains('drag-into') ? 'into' : li.classList.contains('drag-above') ? 'above' : 'below';
      const moving = dragId;
      clearDragMarks();
      dropLayer(moving, layer, where);
    });
    list.append(li);
  }

  const a = activeLayer();
  const blendSel = $('#blend-mode');
  blendSel.innerHTML = BLEND_MODES.map(([, label], i) => (i === PASS_THROUGH && !isGroup(a) ? '' :
    `${[1, 6, 10, 14].includes(i) ? '<option disabled>──────────</option>' : ''}${i === PASS_THROUGH ? '<option disabled>──────────</option>' : ''}<option value="${i}">${label}</option>`)).join('');
  blendSel.value = String(a.blend);
  $('#layer-opacity').value = Math.round(a.opacity * 100);
  $('#layer-opacity-value').textContent = `${Math.round(a.opacity * 100)}%`;
  document.querySelector('[data-cmd="layer-up"]').disabled = !canMove(1);
  document.querySelector('[data-cmd="layer-down"]').disabled = !canMove(-1);
  document.querySelector('[data-cmd="layer-del"]').disabled = allLayers().length <= 1;
  document.querySelector('[data-cmd="mask-add"]').disabled = !!a.mask;
  document.querySelector('[data-cmd="layer-style"]').disabled = !isPixels(a);
  const chip = $('#target-chip');
  chip.hidden = !(state.maskEdit && a.mask) && state.viewMask === null;
  chip.textContent = state.viewMask !== null ? 'Viewing layer mask'
    : isAdjust(a) ? 'Adjustment layer — paint on its mask to choose where it applies'
    : 'Editing layer mask — black hides, white reveals';
}

function clearDragMarks() {
  document.querySelectorAll('.drag-above, .drag-below, .drag-into').forEach((n) => n.classList.remove('drag-above', 'drag-below', 'drag-into'));
}

function startRename(li, layer) {
  const label = li.querySelector('.name');
  const input = document.createElement('input');
  input.className = 'rename';
  input.value = layer.name;
  label.replaceWith(input);
  input.focus();
  input.select();
  let done = false;
  const finish = (save) => {
    if (done) return;
    done = true;
    const name = input.value.trim();
    if (save && name && name !== layer.name) {
      layerEdit('Rename Layer', () => { findLayer(layer.id).name = name; });
    } else renderLayers();
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') finish(true);
    if (e.key === 'Escape') finish(false);
    e.stopPropagation();
  });
  input.addEventListener('blur', () => finish(true));
}

function bindLayersPanel() {
  document.querySelectorAll('.panel-actions [data-cmd]').forEach((b) => b.addEventListener('click', (e) => {
    if (b.dataset.cmd === 'mask-add' && e.altKey) return runCommand('mask-add-hide');
    runCommand(b.dataset.cmd);
  }));

  $('#blend-mode').addEventListener('change', (e) => {
    const mode = Number(e.target.value);
    layerEdit('Blend Mode', () => { activeLayer().blend = mode; });
    record({ layer: 'blend', value: mode });
    e.target.blur();
  });

  // Opacity previews live while dragging, and lands in history once on release.
  let before = null;
  const slider = $('#layer-opacity');
  slider.addEventListener('input', () => {
    before ??= snapshot();
    const v = Number(slider.value);
    activeLayer().opacity = v / 100;
    engine.setOpacity(state.active, v / 100);
    $('#layer-opacity-value').textContent = `${v}%`;
  });
  slider.addEventListener('change', () => {
    if (!before) return;
    const b = before;
    before = null;
    layerEdit('Layer Opacity', () => {}, b);
    record({ layer: 'opacity', value: activeLayer().opacity });
    slider.blur();
  });
}

/* ---------------------------------------------------------------- */
/* History panel & status                                            */
/* ---------------------------------------------------------------- */

function renderHistory() {
  const list = $('#history-list');
  list.innerHTML = '';
  const items = [{ label: state.firstLabel }, ...history.entries];
  items.forEach((entry, i) => {
    const li = document.createElement('li');
    li.textContent = entry.label;
    if (i === history.index) li.className = 'current';
    else if (i > history.index) li.className = 'undone';
    li.addEventListener('click', () => {
      if (drag || dialogOpen() || tf) return;
      if (poly) cancelPoly();
      history.goTo(i);
      afterHistoryJump();
    });
    list.append(li);
  });
  list.querySelector('.current')?.scrollIntoView({ block: 'nearest' });
  const mb = engine.stats().memoryBytes / (1024 * 1024);
  $('#status-mem').textContent = `Memory ${mb.toFixed(0)} MB · ${engine.threads} ${engine.threads === 1 ? 'thread' : 'threads'}`;
}

let flashTimer;
function flash(msg) {
  $('#status-msg').textContent = msg;
  clearTimeout(flashTimer);
  if (msg) flashTimer = setTimeout(() => { $('#status-msg').textContent = ''; }, 3500);
}

/* ---------------------------------------------------------------- */
/* Dialogs & drag-and-drop                                           */
/* ---------------------------------------------------------------- */

function showNewDialog() {
  const dlg = $('#new-dialog');
  const f = dlg.querySelector('form');
  f.w.value = engine.width;
  f.h.value = engine.height;
  dlg.returnValue = '';
  dlg.showModal();
}

function bindDialogs() {
  // Cancel buttons must not be the form's default button (Enter would cancel).
  document.querySelectorAll('dialog button[value="cancel"]').forEach((b) => {
    b.type = 'button';
    b.addEventListener('click', () => b.closest('dialog').close('cancel'));
  });

  const dlg = $('#new-dialog');
  const f = dlg.querySelector('form');
  let presetTarget = null; // the Stream presets remember what they're for (Export for Twitch, timeline)
  dlg.querySelectorAll('[data-size]').forEach((b) => b.addEventListener('click', () => {
    const [w, h] = b.dataset.size.split('x');
    f.w.value = w;
    f.h.value = h;
    presetTarget = b.dataset.target ?? null;
    if (presetTarget) f.bg.value = 'transparent';
  }));
  for (const inp of [f.w, f.h]) inp.addEventListener('input', () => { presetTarget = null; });
  dlg.addEventListener('close', async () => {
    if (dlg.returnValue !== 'ok') return;
    const w = Math.round(Number(f.w.value)), h = Math.round(Number(f.h.value));
    try {
      await targetTab();
      hideHome();
      newDocument(w, h, { background: f.bg.value });
      state.docTarget = presetTarget;
      if (presetTarget && TARGETS[presetTarget]?.animated) createAnimation();
    } catch (err) {
      flash(err.message);
      newDocument(1920, 1080);
    }
  });
}

/* ---------------------------------------------------------------- */
/* Frame animation (Timeline)                                        */
/* ---------------------------------------------------------------- */

// state.anim = { frames: [{ delay: ms, hidden: [layer ids] }], current } or null.
// A frame is a choice of which layers show, plus how long it stays on screen. Layers a frame
// doesn't mention are visible, so a layer added later shows in every frame. The current frame
// always matches the Layers panel's eye icons (syncFrameFromLayers), so ordinary layer edits
// — hiding a layer, painting — work on the current frame and are undoable as usual.

const DELAYS = [20, 30, 40, 50, 70, 100, 150, 200, 500, 1000];
let animPlay = null;          // { timer, i }
let thumbJob = 0;            // cancels an older thumbnail pass
const frameThumbs = [];      // canvases, by frame index
let timelineOpen = false;

const animOn = () => !!state.anim && state.anim.frames.length > 0;

// Saved files refer to layers by their position in the stack (ids change when a file is opened).
function animForSave() {
  if (!animOn()) return null;
  syncFrameFromLayers();
  const pos = new Map(allLayers().map((l, i) => [l.id, i]));
  return { current: state.anim.current, frames: state.anim.frames.map((f) => ({ delay: f.delay, hidden: f.hidden.map((id) => pos.get(id)).filter((i) => i !== undefined) })) };
}
function animFromSave(a) {
  const ids = allLayers().map((l) => l.id);
  const frames = a.frames.map((f) => ({ delay: Math.max(10, Number(f.delay) || 100), hidden: (f.hidden ?? []).map((i) => ids[i]).filter((id) => id !== undefined) }));
  return { frames, current: Math.max(0, Math.min(frames.length - 1, a.current | 0)) };
}

function syncFrameFromLayers() {
  if (!animOn()) return;
  const f = state.anim.frames[state.anim.current];
  if (f) f.hidden = allLayers().filter((l) => !l.visible).map((l) => l.id);
}

// Show frame i in the editor (not an undo step).
function applyFrame(i, { render = true } = {}) {
  if (!animOn()) return;
  syncFrameFromLayers();
  stopPlayback(false);
  state.anim.current = Math.max(0, Math.min(state.anim.frames.length - 1, i));
  const hidden = new Set(state.anim.frames[state.anim.current].hidden);
  for (const l of allLayers()) l.visible = !hidden.has(l.id);
  syncEngineLayers();
  if (render) {
    renderLayers();
    renderTimeline({ thumbs: false });
  }
  if (onion.on) scheduleOnion();
}

// Composite every frame: [{ data, delay }] (data: RGBA copy at document size).
function renderFrames() {
  viewport.flush();
  if (!animOn()) return [{ data: engine.outputPixels().slice(), delay: 100 }];
  syncFrameFromLayers();
  const out = [];
  try {
    for (const f of state.anim.frames) {
      const hidden = new Set(f.hidden);
      for (const l of allLayers()) engine.setVisible(l.id, !hidden.has(l.id));
      engine.compositeAll();
      out.push({ data: engine.outputPixels().slice(), delay: f.delay });
    }
  } finally {
    syncEngineLayers();
    viewport.upload(engine.compositeAll());
    viewport.requestDraw();
  }
  return out;
}

function animEdit(label, mutate) {
  syncFrameFromLayers();
  const before = snapshot();
  mutate();
  const a = state.anim;
  if (a) {
    a.current = Math.max(0, Math.min(a.frames.length - 1, a.current));
    const hidden = new Set(a.frames[a.current]?.hidden ?? []);
    for (const l of allLayers()) l.visible = !hidden.has(l.id);
  }
  layerEdit(label, () => {}, before);
  renderTimeline();
}

function createAnimation() {
  if (animOn()) return showTimeline(true);
  animEdit('Create Frame Animation', () => {
    state.anim = { frames: [{ delay: 100, hidden: allLayers().filter((l) => !l.visible).map((l) => l.id) }], current: 0 };
  });
  showTimeline(true);
}

// One frame per pixel layer (bottom to top), each showing only that layer.
function framesFromLayers() {
  const all = state.layers.filter((l) => isPixels(l));
  const pix = all.filter((l) => engine.layerBounds(l.id)); // empty layers (a blank background) don't make frames
  if (pix.length < 2) return flash('Make Frames From Layers needs at least two layers with something on them');
  animEdit('Make Frames From Layers', () => {
    const delay = state.anim?.frames[0]?.delay ?? 100;
    state.anim = { frames: pix.map((l) => ({ delay, hidden: all.filter((o) => o !== l).map((o) => o.id) })), current: 0 };
  });
  showTimeline(true);
}

function frameCommand(cmd, arg) {
  const a = state.anim;
  if (!animOn() && cmd !== 'create') return;
  switch (cmd) {
    case 'create': return createAnimation();
    case 'from-layers': return framesFromLayers();
    case 'duplicate': return animEdit('Duplicate Frame', () => {
      syncFrameFromLayers();
      a.frames.splice(a.current + 1, 0, structuredClone(a.frames[a.current]));
      a.current++;
    });
    case 'delete':
      if (a.frames.length === 1) return animEdit('Delete Animation', () => { state.anim = null; });
      return animEdit('Delete Frame', () => { a.frames.splice(a.current, 1); });
    case 'left':
    case 'right': {
      const j = a.current + (cmd === 'left' ? -1 : 1);
      if (j < 0 || j >= a.frames.length) return;
      return animEdit('Move Frame', () => {
        [a.frames[a.current], a.frames[j]] = [a.frames[j], a.frames[a.current]];
        a.current = j;
      });
    }
    case 'reverse': return animEdit('Reverse Frames', () => {
      a.frames.reverse();
      a.current = a.frames.length - 1 - a.current;
    });
    case 'delay': return animEdit('Frame Delay', () => { a.frames[arg.index ?? a.current].delay = arg.ms; });
    case 'delay-all': return animEdit('Frame Delay', () => { for (const f of a.frames) f.delay = arg.ms; });
    case 'reduce': {
      const max = arg?.max ?? 60;
      if (a.frames.length <= max) return flash(`Already ${a.frames.length} frames`);
      return animEdit(`Reduce to ${max} Frames`, () => {
        a.frames = reduceFrames(a.frames, max);
        a.current = Math.min(a.current, a.frames.length - 1);
      });
    }
    case 'delete-anim': return animEdit('Delete Animation', () => { state.anim = null; });
  }
}

async function askDelay(all) {
  const a = state.anim;
  const v = await askForm({
    title: all ? 'Set Delay for All Frames' : 'Frame Delay',
    values: { mode: 'ms', ms: a.frames[a.current].delay, fps: Math.round(1000 / a.frames[a.current].delay) },
    build: (box, values) => {
      box.innerHTML = `<div class="form-grid">
        <span>Set by</span><select data-k="mode"><option value="ms">Delay per frame</option><option value="fps">Frames per second</option></select>
        <span data-show="ms">Delay</span><span data-show="ms"><input type="number" data-k="ms" min="10" max="60000" step="1"> ms</span>
        <span data-show="fps">Speed</span><span data-show="fps"><input type="number" data-k="fps" min="1" max="100" step="1"> fps</span></div>
        <div class="form-note">GIFs can't go faster than 50 fps (0.02 s a frame) and Discord stickers 60 fps — when saving, quicker frames are merged so the loop keeps its length.</div>`;
      const sync = () => box.querySelectorAll('[data-show]').forEach((el) => { el.hidden = el.dataset.show !== values.mode; });
      bindValues(box, values, sync);
      sync();
    },
  });
  if (!v) return;
  const ms = Math.max(10, Math.min(60000, Math.round(v.mode === 'fps' ? 1000 / Math.max(1, v.fps) : v.ms)));
  frameCommand(all ? 'delay-all' : 'delay', { ms });
}

// ---- playback ----

function togglePlayback() {
  if (animPlay) return stopPlayback();
  if (!animOn() || state.anim.frames.length < 2) return;
  cancelInteractions();
  syncFrameFromLayers();
  const a = state.anim;
  animPlay = { i: a.current, timer: 0 };
  if (viewport.onion) viewport.onion = null;
  const step = () => {
    if (!animPlay) return;
    const f = a.frames[animPlay.i], hidden = new Set(f.hidden);
    for (const l of allLayers()) engine.setVisible(l.id, !hidden.has(l.id));
    viewport.upload(engine.compositeAll());
    viewport.requestDraw();
    highlightFrame(animPlay.i);
    const delay = Math.max(20, f.delay);
    animPlay.i = (animPlay.i + 1) % a.frames.length;
    animPlay.timer = setTimeout(step, delay);
  };
  step();
  renderTimeline({ thumbs: false });
}

function stopPlayback(rerender = true) {
  if (!animPlay) return;
  clearTimeout(animPlay.timer);
  animPlay = null;
  syncEngineLayers();
  viewport.upload(engine.compositeAll());
  viewport.requestDraw();
  if (rerender) renderTimeline({ thumbs: false });
  if (onion.on) { onion.key = ''; scheduleOnion(); }
}

// ---- panel ----

function showTimeline(open = !timelineOpen) {
  timelineOpen = open;
  if (onion.on) scheduleOnion();
  $('#timeline').hidden = !open;
  document.body.classList.toggle('timeline-open', open);
  if (api.setMenuChecks) api.setMenuChecks({ 'view-timeline': open });
  renderTimeline();
}

function highlightFrame(i) {
  $('#tl-frames').querySelectorAll('.tl-frame').forEach((el, k) => el.classList.toggle('active', k === i));
}

const delayLabel = (ms) => (ms >= 1000 ? `${(ms / 1000).toFixed(ms % 1000 ? 1 : 0)} s` : `${(ms / 1000).toFixed(2).replace(/^0/, '')} s`);

function renderTimeline({ thumbs = true } = {}) {
  const panel = $('#timeline');
  if (!panel || panel.hidden) return;
  const a = state.anim, strip = $('#tl-frames'), info = $('#tl-info');
  $('#tl-play').classList.toggle('on', !!animPlay);
  $('#tl-play').title = animPlay ? 'Stop (Space in the timeline)' : 'Play';
  panel.classList.toggle('empty', !animOn());
  if (!animOn()) {
    strip.innerHTML = `<div class="tl-empty">No animation yet. <button class="btn" data-tl="create">Create Frame Animation</button>
      <button class="btn" data-tl="from-layers">Make Frames From Layers</button> or open an animated GIF.</div>`;
    info.textContent = '';
    return;
  }
  const total = a.frames.reduce((s, f) => s + f.delay, 0);
  info.textContent = `${a.frames.length} frame${a.frames.length === 1 ? '' : 's'} · ${(total / 1000).toFixed(2)} s · ~${Math.round((a.frames.length * 1000) / Math.max(1, total))} fps${a.frames.length > 60 ? ' · over Twitch’s 60' : ''}`;
  info.classList.toggle('warn', a.frames.length > 60);
  strip.innerHTML = '';
  a.frames.forEach((f, i) => {
    const el = document.createElement('div');
    el.className = 'tl-frame' + (i === (animPlay ? animPlay.i : a.current) ? ' active' : '');
    el.dataset.i = i;
    const c = frameThumbs[i] ?? document.createElement('canvas');
    c.className = 'tl-thumb';
    frameThumbs[i] = c;
    const sel = document.createElement('select');
    sel.className = 'tl-delay';
    sel.title = 'How long this frame shows';
    const opts = DELAYS.includes(f.delay) ? DELAYS : [...DELAYS, f.delay].sort((x, y) => x - y);
    sel.innerHTML = opts.map((ms) => `<option value="${ms}" ${ms === f.delay ? 'selected' : ''}>${delayLabel(ms)}</option>`).join('') + '<option value="other">Other…</option>';
    sel.addEventListener('change', () => {
      if (sel.value === 'other') { applyFrame(i); askDelay(false); return; }
      frameCommand('delay', { index: i, ms: Number(sel.value) });
    });
    sel.addEventListener('click', (e) => e.stopPropagation());
    const num = document.createElement('span');
    num.className = 'tl-num';
    num.textContent = i + 1;
    el.append(num, c, sel);
    el.addEventListener('click', () => applyFrame(i));
    el.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      applyFrame(i);
      showMenu(e.clientX, e.clientY, frameMenu());
    });
    strip.append(el);
  });
  frameThumbs.length = a.frames.length;
  strip.querySelector('.tl-frame.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  if (thumbs) scheduleThumbs();
}

function frameMenu() {
  const a = state.anim;
  return [
    { label: 'Duplicate Frame', run: () => frameCommand('duplicate') },
    { label: 'Delete Frame', run: () => frameCommand('delete') },
    { sep: true },
    { label: 'Move Left', disabled: a.current === 0, run: () => frameCommand('left') },
    { label: 'Move Right', disabled: a.current === a.frames.length - 1, run: () => frameCommand('right') },
    { label: 'Reverse Frames', run: () => frameCommand('reverse') },
    { sep: true },
    { label: 'Frame Delay…', run: () => askDelay(false) },
    { label: 'Set Delay for All Frames…', run: () => askDelay(true) },
    a.frames.length > 60 && { label: 'Reduce to 60 Frames', run: () => frameCommand('reduce', { max: 60 }) },
    { sep: true },
    { label: 'Make Frames From Layers', run: () => frameCommand('from-layers') },
    { label: 'Delete Animation', run: () => frameCommand('delete-anim') },
    { sep: true },
    { label: 'Save Animated GIF…', run: () => runCommand('export-gif') },
    { label: 'Save Animated PNG…', run: () => runCommand('export-apng') },
    { label: 'Export for Stream…', run: () => runCommand('export-twitch') },
  ];
}

// Thumbnails: composite frames in short slices so the app stays responsive. The engine's layer
// visibility is put back after every slice, so edits in between are never affected.
function scheduleThumbs() {
  const job = ++thumbJob;
  const a = state.anim;
  if (!animOn()) return;
  const W = engine.width, H = engine.height, s = Math.min(1, 56 / Math.max(W, H));
  const tw = Math.max(1, Math.round(W * s)), th = Math.max(1, Math.round(H * s));
  let i = 0;
  const src = new OffscreenCanvas(W, H), sctx = src.getContext('2d');
  syncFrameFromLayers();
  const slice = () => {
    if (job !== thumbJob || !animOn() || animPlay) return;
    const t0 = performance.now();
    try {
      while (i < a.frames.length && performance.now() - t0 < 30) {
        const hidden = new Set(a.frames[i].hidden);
        for (const l of allLayers()) engine.setVisible(l.id, !hidden.has(l.id));
        engine.compositeAll();
        sctx.putImageData(new ImageData(engine.outputPixels().slice(), W, H), 0, 0);
        const c = frameThumbs[i];
        if (c) {
          c.width = tw; c.height = th;
          const ctx = c.getContext('2d');
          ctx.imageSmoothingQuality = 'high';
          ctx.clearRect(0, 0, tw, th);
          ctx.drawImage(src, 0, 0, tw, th);
        }
        i++;
      }
    } finally {
      syncEngineLayers();
      viewport.upload(engine.compositeAll());
      viewport.requestDraw();
    }
    if (i < a.frames.length) setTimeout(slice, 0);
  };
  setTimeout(slice, 0);
}

function bindTimeline() {
  const panel = $('#timeline');
  panel.addEventListener('click', (e) => {
    const b = e.target.closest('[data-tl]');
    if (!b) return;
    const cmd = b.dataset.tl;
    if (cmd === 'play') return togglePlayback();
    if (cmd === 'close') return showTimeline(false);
    if (cmd === 'first') return applyFrame(0);
    if (cmd === 'prev') return applyFrame((state.anim.current - 1 + state.anim.frames.length) % state.anim.frames.length);
    if (cmd === 'next') return applyFrame((state.anim.current + 1) % state.anim.frames.length);
    if (cmd === 'last') return applyFrame(state.anim.frames.length - 1);
    if (cmd === 'twitch') return runCommand('export-twitch');
    if (cmd === 'onion') return toggleOnion();
    if (cmd === 'animate') {
      const r = b.getBoundingClientRect();
      return showMenu(r.left, r.bottom + 2, [...Object.entries(MOTIONS).map(([id, m]) => ({ label: m.name, run: () => animateLayerDialog(id) })),
        { sep: true }, { label: 'Custom Motion…', run: () => animateLayerDialog('custom') }]);
    }
    if (cmd === 'more') {
      const r = b.getBoundingClientRect();
      return showMenu(r.left, r.bottom + 2, animOn() ? frameMenu() : [{ label: 'Create Frame Animation', run: () => frameCommand('create') }, { label: 'Make Frames From Layers', run: () => frameCommand('from-layers') }]);
    }
    frameCommand(cmd);
  });
  panel.addEventListener('keydown', (e) => {
    if (e.target.closest('select, input')) return;
    if (e.key === ' ') { e.preventDefault(); togglePlayback(); }
  });
}

/* ---- Layer › Animate: emote motions and custom start → end motion ---- */

const animPrefs = { motion: 'bounce', strength: 1, frames: 0, delay: 0, keepInside: 1,
  custom: { from: { dx: 0, dy: 0, scale: 100, rot: 0, op: 100 }, to: { dx: 0, dy: -40, scale: 100, rot: 0, op: 100 }, easing: 'inout', pingpong: 1 } };

// The layer's visible artwork (its mask applied) and the box around it: what Animate moves.
function layerArt(src) {
  const raw = engine.layerBounds(src.id);
  if (!raw) return null;
  const masked = !!(src.mask?.has && src.mask.on);
  const px = engine.readRect(src.id, raw.x, raw.y, raw.w, raw.h);
  if (!masked) return { box: raw, px };
  const plane = engine.readMaskPlane(src.id), W = engine.width; // layer mask: 255 shows, 0 hides
  for (let y = 0; y < raw.h; y++) for (let x = 0; x < raw.w; x++) {
    const i = (y * raw.w + x) * 4 + 3, X = raw.x + x, Y = raw.y + y;
    const m = X >= 0 && Y >= 0 && X < W && Y < engine.height ? plane[Y * W + X] : src.mask.fill ?? 0;
    px[i] = (px[i] * m + 127) / 255;
  }
  let x0 = raw.w, y0 = raw.h, x1 = -1, y1 = -1;
  for (let y = 0; y < raw.h; y++) for (let x = 0; x < raw.w; x++) {
    if (px[(y * raw.w + x) * 4 + 3] > 0) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  }
  if (x1 < 0) return null;
  const box = { x: raw.x + x0, y: raw.y + y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
  const out = new Uint8ClampedArray(box.w * box.h * 4);
  for (let y = 0; y < box.h; y++) out.set(px.subarray(((y0 + y) * raw.w + x0) * 4, ((y0 + y) * raw.w + x1 + 1) * 4), y * box.w * 4);
  return { box, px: out, masked };
}

async function animateLayerDialog(preset) {
  cancelInteractions();
  stopPlayback(false);
  const src = activeLayer();
  if (!src || !isPixels(src)) return flash('Pick a layer with something on it to animate (text and shapes work too)');
  const art = layerArt(src);
  if (!art) return flash('That layer is empty');
  const b = art.box;
  const W = engine.width, H = engine.height;
  // a picture of the layer for the live preview
  const px = art.px;
  const bmp = new OffscreenCanvas(b.w, b.h);
  bmp.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(px), b.w, b.h), 0, 0);
  viewport.flush();
  const under = document.createElement('canvas'); // everything else, as it looks now (hidden source)
  under.width = W; under.height = H;
  engine.setVisible(src.id, false);
  engine.compositeAll();
  under.getContext('2d').putImageData(new ImageData(engine.outputPixels().slice(), W, H), 0, 0);
  syncEngineLayers();
  viewport.upload(engine.compositeAll());
  let timer = 0;
  const values = { ...animPrefs, motion: preset ?? animPrefs.motion, custom: structuredClone(animPrefs.custom) };
  const opts = () => ({
    frames: values.frames || undefined, delay: values.delay || undefined, strength: Number(values.strength),
    keepInside: !!values.keepInside, custom: values.custom,
  });
  const v = await askForm({
    title: `Animate “${src.name}”`,
    values,
    build: (box) => {
      const motionButtons = [...Object.entries(MOTIONS), ['custom', { name: 'Custom…' }]]
        .map(([id, m]) => `<button type="button" data-motion="${id}" class="${values.motion === id ? 'on' : ''}">${m.name}</button>`).join('');
      const pair = (k, label, unit, min, max) => `<span>${label}</span>
        <span><input type="number" data-c="from.${k}" min="${min}" max="${max}"> → <input type="number" data-c="to.${k}" min="${min}" max="${max}"> ${unit}</span>`;
      box.innerHTML = `<div class="anim-dlg">
        <div class="anim-motions">${motionButtons}</div>
        <canvas class="anim-preview" width="240" height="240"></canvas>
        <div class="form-grid anim-opts">
          <span data-hide="custom">Strength</span><span data-hide="custom"><input type="range" data-k="strength" min="0.25" max="2" step="0.05"></span>
          <span>Frames</span><span><input type="number" data-k="frames" min="0" max="60" placeholder="auto"> <small>(0 = the motion's own)</small></span>
          <span>Frame time</span><span><input type="number" data-k="delay" min="0" max="2000" step="10" placeholder="auto"> ms</span>
          <span></span><label><input type="checkbox" data-k="keepInside"> Keep inside the canvas (shrinks the motion if it would go off the edge)</label>
        </div>
        <div class="form-grid anim-custom" data-show="custom">
          ${pair('dx', 'Move across', 'px', -4000, 4000)}${pair('dy', 'Move down', 'px', -4000, 4000)}
          ${pair('scale', 'Size', '%', 1, 1000)}${pair('rot', 'Angle', '°', -3600, 3600)}${pair('op', 'Opacity', '%', 0, 100)}
          <span>Easing</span><span><select data-c="easing"><option value="linear">Linear</option><option value="inout">Ease in and out</option>
            <option value="out">Ease out</option><option value="in">Ease in</option><option value="back">Overshoot</option><option value="bounce">Bounce</option></select></span>
          <span></span><label><input type="checkbox" data-c="pingpong"> Play back to the start (ping-pong)</label>
        </div>
        <div class="form-note" data-info></div>
        <div class="form-note">Makes one layer per frame from “${escapeHtml(src.name)}” and replaces the current frames. The original layer stays, hidden. Undo removes it all.</div>
      </div>`;
      const cv = box.querySelector('.anim-preview'), ctx = cv.getContext('2d');
      let plan = [], k = 0;
      const show = () => {
        box.querySelectorAll('[data-show]').forEach((el) => { el.hidden = values.motion !== el.dataset.show; });
        box.querySelectorAll('[data-hide]').forEach((el) => { el.hidden = values.motion === el.dataset.hide; });
        box.querySelectorAll('[data-motion]').forEach((el) => el.classList.toggle('on', el.dataset.motion === values.motion));
        try { plan = planMotion(values.motion, opts(), b, W, H); } catch { plan = []; }
        const total = plan.reduce((t, f) => t + f.delay, 0);
        box.querySelector('[data-info]').textContent = plan.length ? `${plan.length} frames · ${(total / 1000).toFixed(2)} s loop` : '';
        k = 0;
      };
      const draw = () => {
        if (!cv.isConnected) return;
        const f = plan[k % Math.max(1, plan.length)];
        const z = Math.min(cv.width / W, cv.height / H), ox = (cv.width - W * z) / 2, oy = (cv.height - H * z) / 2;
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.fillStyle = '#2b2b30'; ctx.fillRect(0, 0, cv.width, cv.height);
        ctx.fillStyle = viewport.checker; ctx.fillRect(ox, oy, W * z, H * z);
        ctx.drawImage(under, ox, oy, W * z, H * z);
        if (f) {
          const m = f.map;
          ctx.save();
          ctx.beginPath(); ctx.rect(ox, oy, W * z, H * z); ctx.clip();
          ctx.setTransform(z * m[0], z * m[3], z * m[1], z * m[4], ox + z * m[2], oy + z * m[5]);
          ctx.globalAlpha = f.op * src.opacity;
          ctx.drawImage(bmp, b.x, b.y);
          ctx.restore();
        }
        k++;
        timer = setTimeout(draw, f ? f.delay : 100);
      };
      // fields
      bindValues(box, values, show);
      box.querySelectorAll('[data-c]').forEach((i) => {
        const path = i.dataset.c.split('.');
        const get = () => path.reduce((o, p) => o[p], values.custom);
        const set = (val) => { let o = values.custom; for (const p of path.slice(0, -1)) o = o[p]; o[path.at(-1)] = val; };
        if (i.type === 'checkbox') i.checked = !!get(); else i.value = get();
        i.addEventListener(i.tagName === 'SELECT' || i.type === 'checkbox' ? 'change' : 'input', () => {
          set(i.type === 'checkbox' ? (i.checked ? 1 : 0) : i.tagName === 'SELECT' ? i.value : Number(i.value) || 0);
          show();
        });
      });
      box.querySelector('.anim-motions').addEventListener('click', (e) => {
        const m = e.target.closest('[data-motion]');
        if (!m) return;
        values.motion = m.dataset.motion;
        show();
      });
      show();
      draw();
    },
  });
  clearTimeout(timer);
  if (!v) return;
  Object.assign(animPrefs, { motion: v.motion, strength: v.strength, frames: v.frames, delay: v.delay, keepInside: v.keepInside, custom: v.custom });
  makeMotionFrames(src, v.motion, opts());
}

function makeMotionFrames(src, motion, opts) {
  const art = layerArt(src);
  if (!art) return flash('That layer is empty');
  const b = art.box;
  const W = engine.width, H = engine.height;
  // with a layer mask, move a masked copy (so what's hidden stays hidden)
  let from = src.id;
  if (art.masked) {
    from = engine.createLayer();
    engine.writePixels(from, b.x, b.y, b.w, b.h, art.px);
  }
  const plan = planMotion(motion, opts, b, W, H);
  const label = motion === 'custom' ? 'Motion' : MOTIONS[motion].name;
  syncFrameFromLayers();
  const keepHidden = allLayers().filter((l) => !l.visible).map((l) => l.id); // what's hidden now stays hidden
  compoundEdit(`Animate: ${label}`, () => {
    const nodes = [];
    const loc = locate(src.id);
    plan.forEach((f, i) => {
      const id = engine.createLayer();
      if (f.inverse && f.box.x1 > f.box.x0 && f.box.y1 > f.box.y0) {
        engine.transformLayer(from, id, f.inverse, b, f.box, { supersample: 2 });
      }
      nodes.push(pixelNode(id, `${src.name} · ${label} ${i + 1}`, { opacity: src.opacity * f.op, blend: src.blend, fx: src.fx ? structuredClone(src.fx) : null }));
    });
    loc.list.splice(loc.index + 1, 0, ...nodes);
    const ids = nodes.map((n) => n.id);
    state.anim = {
      frames: nodes.map((n, i) => ({ delay: plan[i].delay, hidden: [...keepHidden, src.id, ...ids.filter((x) => x !== n.id)] })),
      current: 0,
    };
    const hidden = new Set(state.anim.frames[0].hidden);
    for (const l of allLayers()) l.visible = !hidden.has(l.id);
    state.active = nodes[0].id;
  });
  if (from !== src.id) engine.destroyLayer(from);
  showTimeline(true);
  renderTimeline();
  flash(`${label}: ${plan.length} frames — press Space on the timeline to play, then File › Export for Stream`);
}

// Onion skin: the frames before and after, faintly, while drawing an animation.
const onion = { on: false, prev: 1, next: 1, key: '', timer: 0, version: 0 };

function scheduleOnion() {
  clearTimeout(onion.timer);
  onion.timer = setTimeout(updateOnion, 80);
}

function updateOnion() {
  if (!onion.on || !animOn() || !timelineOpen || animPlay || drag) {
    if (viewport.onion) { viewport.onion = null; viewport.requestDraw(); }
    return;
  }
  const a = state.anim, W = engine.width, H = engine.height;
  syncFrameFromLayers();
  const want = [];
  for (let i = 1; i <= onion.prev; i++) if (a.current - i >= 0) want.push([a.current - i, 0.3 / i, 'prev']);
  for (let i = 1; i <= onion.next; i++) if (a.current + i < a.frames.length) want.push([a.current + i, 0.18 / i, 'next']);
  const key = `${onion.version}:${a.current}:${a.frames.length}:${W}x${H}:${want.map((w) => w[0]).join(',')}`;
  if (key === onion.key && viewport.onion) return;
  onion.key = key;
  const out = [];
  try {
    for (const [i, alpha, kind] of want) {
      const hidden = new Set(a.frames[i].hidden);
      for (const l of allLayers()) engine.setVisible(l.id, !hidden.has(l.id));
      engine.compositeAll();
      const c = document.createElement('canvas');
      c.width = W; c.height = H;
      c.getContext('2d').putImageData(new ImageData(engine.outputPixels().slice(), W, H), 0, 0);
      out.push({ canvas: c, alpha, kind });
    }
  } finally {
    syncEngineLayers();
    viewport.upload(engine.compositeAll());
  }
  viewport.onion = out.length ? out : null;
  viewport.requestDraw();
}

function toggleOnion(on = !onion.on) {
  onion.on = on;
  onion.key = '';
  $('#tl-onion')?.classList.toggle('on', on);
  if (api.setMenuChecks) api.setMenuChecks({ 'onion-skin': on });
  try { localStorage.setItem('strata.onion.v1', on ? '1' : '0'); } catch { /* storage off */ }
  if (on) updateOnion(); else { viewport.onion = null; viewport.requestDraw(); }
}

// Open an animated GIF / WebP / APNG as one layer per frame. Returns false for still images.
async function openAnimated(file) {
  if (typeof ImageDecoder === 'undefined') return false;
  const b = file.bytes;
  const type = b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 ? 'image/gif'
    : b[0] === 0x52 && b[1] === 0x49 && b[8] === 0x57 && b[9] === 0x45 ? 'image/webp'
      : b[0] === 0x89 && b[1] === 0x50 ? 'image/png' : null;
  if (!type || !(await ImageDecoder.isTypeSupported(type))) return false;
  const dec = new ImageDecoder({ data: b, type });
  try {
    await dec.tracks.ready;
    const track = dec.tracks.selectedTrack;
    if (!track?.animated || track.frameCount < 2) return false;
    await dec.completed;
    const frames = [];
    let W = 0, H = 0;
    for (let i = 0; i < track.frameCount; i++) {
      const { image } = await dec.decode({ frameIndex: i, completeFramesOnly: true });
      W = image.displayWidth; H = image.displayHeight;
      const c = new OffscreenCanvas(W, H), ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(image, 0, 0);
      const delay = image.duration ? Math.max(10, Math.round(image.duration / 1000)) : 100;
      image.close();
      frames.push({ data: ctx.getImageData(0, 0, W, H).data, delay });
    }
    newDocument(W, H, {
      name: baseName(file.name),
      firstLabel: 'Open',
      build: () => frames.map((f, i) => {
        const id = engine.createLayer();
        engine.writePixels(id, 0, 0, W, H, f.data);
        return { id, name: `Frame ${i + 1}`, visible: i === 0, opacity: 1, blend: 0 };
      }),
    });
    const ids = state.layers.map((l) => l.id);
    state.anim = { frames: frames.map((f, i) => ({ delay: f.delay, hidden: ids.filter((_, k) => k !== i) })), current: 0 };
    state.active = ids[0];
    renderLayers();
    showTimeline(true);
    flash(`Opened ${file.name}: ${frames.length} frames`);
    return true;
  } finally {
    dec.close();
  }
}

// File > Export > Save Animated GIF
async function exportGif() {
  cancelInteractions();
  stopPlayback();
  const frames = renderFrames();
  const v = await askForm({
    title: 'Save Animated GIF',
    values: { colors: 256, dither: 1, loop: 1 },
    build: (box, values) => {
      box.innerHTML = `<div class="form-grid">
        <span>Colors</span><select data-k="colors" data-num>${[256, 128, 64, 32, 16].map((c) => `<option value="${c}">${c}</option>`).join('')}</select>
        <span></span><label><input type="checkbox" data-k="dither"> Dither (smoother gradients, bigger file)</label>
        <span></span><label><input type="checkbox" data-k="loop"> Loop forever</label></div>
        <div class="form-note">${frames.length} frame${frames.length === 1 ? '' : 's'}, ${engine.width} × ${engine.height}. Semi-transparent edges become solid or clear, since GIF has no partial transparency.</div>`;
      bindValues(box, values);
    },
  });
  if (!v) return;
  const timed = limitFps(frames, 20); // GIF's 0.02 s floor
  const bytes = encodeGif(timed, engine.width, engine.height, { colors: Number(v.colors), dither: !!v.dither, loop: v.loop ? 0 : -1 });
  const saved = await api.saveAs(bytes, `${state.docName}.gif`, 'gif');
  if (saved) flash(`Saved ${saved.name} (${formatBytes(bytes.length)})${timed.length < frames.length ? ` — ${frames.length - timed.length} frames faster than 50 fps were merged` : ''}`);
}

async function exportApng() {
  cancelInteractions();
  stopPlayback();
  const frames = renderFrames();
  const v = await askForm({
    title: 'Save Animated PNG',
    values: { colors: 0, loop: 1 },
    build: (box, values) => {
      box.innerHTML = `<div class="form-grid">
        <span>Colors</span><select data-k="colors" data-num><option value="0">Full color (soft edges)</option>${[256, 128, 64].map((c) => `<option value="${c}">${c} (smaller file)</option>`).join('')}</select>
        <span></span><label><input type="checkbox" data-k="loop"> Loop forever</label></div>
        <div class="form-note">${frames.length} frame${frames.length === 1 ? '' : 's'}, ${engine.width} × ${engine.height}. APNG keeps full color and soft transparency; it plays in browsers and Discord.</div>`;
      bindValues(box, values);
    },
  });
  if (!v) return;
  const bytes = await encodeApng(frames, engine.width, engine.height, { colors: Number(v.colors), loop: v.loop ? 0 : 1 });
  const saved = await api.saveAs(bytes, `${state.docName}.png`, 'png');
  if (saved) flash(`Saved ${saved.name} (${formatBytes(bytes.length)})`);
}

/* ---------------------------------------------------------------- */
/* Export for Stream (Twitch, Discord)                               */
/* ---------------------------------------------------------------- */

// Builds the files Twitch or Discord wants from the document (every frame when it's animated),
// shows them at real size on dark and light chat, checks them against the platform's rules,
// then saves them into a folder you pick.
let tw = null; // { frames, files, checks, job, urls }

function twitchSettings() {
  const d = $('#twitch-dialog');
  return {
    platform: d.querySelector('input[name="tw-platform"]:checked')?.value ?? 'twitch',
    target: d.querySelector('input[name="tw-target"]:checked')?.value ?? 'emote',
    fps: $('#tw-fps').checked,
    mode: $('#tw-mode').value,
    autoSize: Number($('#tw-auto-size').value) || 112,
    name: $('#tw-name').value.trim() || state.docName,
    sharpen: $('#tw-sharpen').checked,
    pad: $('#tw-pad').checked,
    colors: $('#tw-colors').value,
    dither: $('#tw-dither').checked,
    reduce: $('#tw-reduce').checked,
  };
}

async function pngBytes(img) {
  const c = new OffscreenCanvas(img.w, img.h);
  c.getContext('2d').putImageData(new ImageData(img.data, img.w, img.h), 0, 0);
  return new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer());
}

// Make the files for the current settings: [{ name, size, w, h, bytes, opaqueCorners }].
async function buildTwitchFiles(src, set) {
  const t = TARGETS[set.target];
  const W = engine.width, H = engine.height;
  let frames = t.animated ? src : [src[animOn() ? state.anim.current : 0] ?? src[0]];
  if (t.animated && set.fps) frames = limitFps(frames, minDelay(t));
  if (t.animated && set.reduce && t.maxFrames) frames = reduceFrames(frames, t.maxFrames);
  let images = frames.map((f) => ({ w: W, h: H, data: f.data }));
  if (set.pad && W !== H) images = images.map(padSquare);
  const sizes = set.mode === 'auto' && t.auto ? [set.autoSize] : t.sizes;
  const limit = set.mode === 'auto' && t.auto ? t.auto.maxBytes : t.manualMaxBytes;
  const small = Math.min(...t.sizes);
  const files = [];
  for (const size of sizes) {
    const side = images[0].w === images[0].h ? size : null;
    const w = side ?? Math.round((size * images[0].w) / Math.max(images[0].w, images[0].h));
    const h = side ?? Math.round((size * images[0].h) / Math.max(images[0].w, images[0].h));
    const sharpen = set.sharpen && size < 112 ? (size <= small ? 0.6 : 0.35) : 0;
    const scaled = images.map((img) => resizeImage(img, w, h, { sharpen }));
    let bytes, note = '';
    if (t.format === 'apng') {
      const fr = scaled.map((img, i) => ({ data: img.data, delay: frames[i].delay }));
      if (set.colors === 'fit') {
        const r = await encodeApngToFit(fr, w, h, limit, { dither: set.dither });
        bytes = r.bytes;
        note = r.colors ? `${r.colors} colors` : 'full color';
      } else {
        const colors = set.colors === 'full' ? 0 : Number(set.colors);
        bytes = await encodeApng(fr, w, h, { colors, dither: set.dither });
        note = colors ? `${colors} colors` : 'full color';
      }
    } else if (t.format === 'gif') {
      const fr = scaled.map((img, i) => ({ data: img.data, delay: frames[i].delay }));
      if (set.colors === 'fit') {
        const r = encodeGifToFit(fr, w, h, limit, { dither: set.dither });
        bytes = r.bytes;
        note = `${r.colors} colors${r.dither ? ', dithered' : ''}`;
      } else {
        const colors = set.colors === 'full' ? 256 : Number(set.colors);
        bytes = encodeGif(fr, w, h, { colors, dither: set.dither });
        note = `${colors} colors`;
      }
    } else {
      bytes = await pngBytes(scaled[0]);
    }
    files.push({ name: fileNameFor(set.name, set.target, size, set.mode), size, w, h, bytes, note, opaqueCorners: opaqueCorners(scaled[0]) });
  }
  let anim = null;
  if (t.animated) {
    let flashes = 0;
    if (t.maxFlashesPerSecond) {
      const probe = images.map((img) => resizeImage(img, 48, Math.max(1, Math.round((48 * img.h) / img.w))));
      flashes = flashesPerSecond(probe.map((p, i) => ({ data: p.data, delay: frames[i].delay })), probe[0].w, probe[0].h);
    }
    anim = { frames: frames.map((f) => ({ delay: f.delay })), flashes };
  }
  return { files, anim, frameCount: frames.length };
}

async function refreshTwitch() {
  if (!tw) return;
  const d = $('#twitch-dialog');
  if (TARGETS[twitchSettings().target]?.platform !== twitchSettings().platform) renderTwTargets(twitchSettings().platform);
  const job = ++tw.job, set = twitchSettings(), t = TARGETS[set.target];
  d.querySelector('h3').textContent = `Export for ${PLATFORMS[t.platform]}`;
  // what applies to this target
  $('#tw-mode-row').hidden = !t.auto;
  if (!t.auto) $('#tw-mode').value = 'manual';
  $('#tw-auto-row').hidden = !(t.auto && set.mode === 'auto');
  $('#tw-anim-opts').hidden = !t.animated;
  $('#tw-pad-row').hidden = engine.width === engine.height;
  $('#tw-reduce-row').hidden = !(t.animated && t.maxFrames && tw.frames.length > t.maxFrames);
  const min = minDelay(t);
  $('#tw-fps-row').hidden = !(t.animated && min && tw.frames.some((f) => f.delay < min));
  $('#tw-fps-label').textContent = `Limit to ${t.maxFps ?? Math.floor(1000 / Math.max(1, min))} fps (merges the quickest frames)`;
  $('#tw-colors-full').hidden = t.format !== 'apng';
  if (t.format !== 'apng' && $('#tw-colors').value === 'full') $('#tw-colors').value = 'fit';
  $('#tw-status').textContent = 'Making files…';
  await new Promise((r) => setTimeout(r, 10));
  let out;
  try {
    out = await buildTwitchFiles(tw.frames, set);
  } catch (err) {
    if (job === tw?.job) $('#tw-status').textContent = `Couldn't make the files: ${err.message}`;
    return;
  }
  if (!tw || job !== tw.job) return;
  tw.files = out.files;
  tw.checks = checkExport(set.target, set.mode, out.files, out.anim);
  if (!set.pad && engine.width !== engine.height) tw.checks.unshift({ level: 'fail', text: 'The document isn’t square: turn on "Pad to a square"' });
  if (set.pad && engine.width !== engine.height) tw.checks.unshift({ level: 'warn', text: `Padded from ${engine.width} × ${engine.height} to a square` });
  if (Math.max(engine.width, engine.height) < Math.max(...out.files.map((f) => f.size))) tw.checks.push({ level: 'warn', text: `The document is smaller than ${Math.max(...out.files.map((f) => f.size))} px, so it's enlarged and may look soft` });
  if (t.animated && !animOn()) tw.checks.push({ level: 'warn', text: 'There’s no animation yet: open Window › Timeline to add frames' });
  // previews
  for (const u of tw.urls) URL.revokeObjectURL(u);
  tw.urls = [];
  const mime = t.format === 'gif' ? 'image/gif' : 'image/png'; // APNG plays as image/png
  const imgs = out.files.map((f) => {
    const url = URL.createObjectURL(new Blob([f.bytes], { type: mime }));
    tw.urls.push(url);
    return { ...f, url };
  });
  const chatSizes = set.target === 'badge' ? imgs.filter((f) => f.size <= 18).concat(imgs.filter((f) => f.size > 18)).slice(0, 1) : imgs.filter((f) => f.size <= 28).concat(imgs).slice(0, 1);
  const chatImg = chatSizes[0];
  const shown = (f, px) => `<img src="${f.url}" width="${px}" height="${px}" alt="">`;
  const line = (cls) => set.target === 'badge'
    ? `<div class="tw-chat ${cls}">${shown(chatImg, 18)} <span><span class="who">viewer123</span>: this is how your badge looks in chat</span></div>`
    : t.platform === 'discord' && t.exact
      ? `<div class="tw-chat sticker discord-${cls}"><span class="who">viewer123</span>${shown(imgs[0], 160)}</div>`
      : t.platform === 'discord'
        ? `<div class="tw-chat discord-${cls}"><span><span class="who">viewer123</span> let's go ${shown(imgs[0], 22)} that was amazing ${shown(imgs[0], 22)}</span> ${shown(imgs[0], 48)}</div>`
        : t.platform === 'youtube'
          ? `<div class="tw-chat yt-${cls}"><span><span class="who">viewer123</span> let's go ${shown(imgs[0], 24)} that was amazing ${shown(imgs[0], 24)}</span></div>`
          : `<div class="tw-chat ${cls}"><span><span class="who">viewer123</span>: let's go ${shown(chatImg, 28)} that was amazing ${shown(chatImg, 28)}</span></div>`;
  $('#tw-previews').innerHTML = line('dark') + line('light') +
    `<div class="tw-sizes">${imgs.map((f) => `<figure><span class="chk">${shown(f, Math.min(f.size, 112))}</span><figcaption>${f.w} px · ${formatBytes(f.bytes.length)}${f.note ? ` · ${f.note}` : ''}</figcaption></figure>`).join('')}</div>`;
  $('#tw-checks').innerHTML = tw.checks.map((c) => `<li class="${c.level}"></li>`).join('');
  $('#tw-checks').querySelectorAll('li').forEach((li, i) => { li.textContent = tw.checks[i].text; });
  const fails = tw.checks.filter((c) => c.level === 'fail').length;
  $('#tw-save').textContent = fails ? 'Save Anyway…' : 'Save Files…';
  $('#tw-save').classList.toggle('danger', !!fails);
  $('#tw-status').textContent = fails ? `${fails} problem${fails === 1 ? '' : 's'} to fix before uploading` : `Ready for ${PLATFORMS[t.platform]}: ${out.files.map((f) => f.name).join(', ')}`;
}

async function exportTwitch() {
  cancelInteractions();
  stopPlayback();
  const d = $('#twitch-dialog');
  tw = { frames: renderFrames(), files: [], checks: [], job: 0, urls: [] };
  const moving = animOn() && state.anim.frames.length > 1;
  const platform = TARGETS[state.docTarget]?.platform ?? exportTwitch.platform ?? 'twitch';
  const target = state.docTarget && TARGETS[state.docTarget]?.platform === platform ? state.docTarget
    : platform === 'discord' ? (moving ? 'dStickerAnim' : 'dEmoji') : defaultTarget(platform, moving);
  d.querySelector(`input[name="tw-platform"][value="${platform}"]`).checked = true;
  renderTwTargets(platform, target);
  $('#tw-fps').checked = true;
  const big = Math.max(engine.width, engine.height);
  $('#tw-auto-size').innerHTML = [112, 224, 448, 896, 1024].filter((s) => s === 112 || s <= big)
    .map((s) => `<option value="${s}">${s} × ${s}</option>`).join('');
  $('#tw-auto-size').value = String([448, 224, 112].find((s) => s <= big) ?? 112);
  $('#tw-name').value = state.docName.replace(/\.[^.]+$/, '');
  d.returnValue = '';
  d.showModal();
  refreshTwitch();
}

// The "what you're making" choices for a platform.
function renderTwTargets(platform, selected) {
  const ids = targetsFor(platform);
  const keep = selected ?? ids[0];
  $('#tw-targets').innerHTML = ids.map((id) => `<label><input type="radio" name="tw-target" value="${id}" ${id === keep ? 'checked' : ''}><span>${TARGETS[id].name}</span></label>`).join('');
  exportTwitch.platform = platform;
}

async function saveTwitchFiles() {
  if (!tw?.files.length) return;
  const files = tw.files;
  if (!api.pickBatchFolder) {
    // browser preview: download each file
    for (const f of files) {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([f.bytes]));
      a.download = f.name;
      a.click();
    }
    return;
  }
  const folder = await api.pickBatchFolder();
  if (!folder) return;
  for (const f of files) await api.writeBatchFile(folder, f.name, f.bytes);
  flash(`Saved ${files.map((f) => f.name).join(', ')}`);
}

function bindTwitchDialog() {
  const d = $('#twitch-dialog');
  const again = () => { clearTimeout(bindTwitchDialog.t); bindTwitchDialog.t = setTimeout(refreshTwitch, 120); };
  // delegated, since the target list is rebuilt per platform
  d.addEventListener('change', (e) => {
    if (e.target.name === 'tw-platform') {
      const moving = animOn() && state.anim.frames.length > 1;
      const p = e.target.value;
      renderTwTargets(p, p === 'discord' ? (moving ? 'dStickerAnim' : 'dEmoji') : defaultTarget(p, moving));
    }
    if (e.target.matches('input, select')) again();
  });
  d.addEventListener('input', (e) => { if (e.target.type === 'text') again(); });
  d.addEventListener('close', async () => {
    const ok = d.returnValue === 'ok';
    if (ok) await saveTwitchFiles();
    for (const u of tw?.urls ?? []) URL.revokeObjectURL(u);
    tw = null;
  });
}

/* ---------------------------------------------------------------- */
/* Updates                                                           */
/* ---------------------------------------------------------------- */

// The main process checks GitHub for a newer release, downloads its installer in the
// background and reports progress here; the header button offers "Restart to update".
let manualUpdateCheck = false;

function showUpdateState(st) {
  const btn = $('#update-btn');
  if (!btn || !st) return;
  const v = st.update?.version ? `v${st.update.version}` : '';
  btn.classList.remove('busy');
  if (st.status === 'downloading') {
    btn.hidden = false;
    btn.classList.add('busy');
    btn.textContent = `Downloading ${v}… ${Math.round((st.progress ?? 0) * 100)}%`;
    btn.title = 'A new version of Strata is downloading in the background';
  } else if (st.status === 'ready') {
    btn.hidden = false;
    btn.textContent = `Restart to update to ${v}`;
    btn.title = st.update?.notes ? `What's new:\n${st.update.notes}` : 'Install the new version and reopen Strata';
  } else {
    btn.hidden = true;
  }
  if (!manualUpdateCheck) return;
  const msg = {
    none: `Strata v${st.current?.version ?? ''} is up to date`,
    ready: `Strata ${v} is ready: click "Restart to update" at the top`,
    available: st.packaged === false ? `Strata ${v} is available (updates install only in the installed app)` : null,
    downloading: null,
    checking: null,
    error: st.reason === 'offline' ? "Couldn't reach GitHub to check for updates. Check your connection and try again."
      : st.reason === 'missing' ? 'No published Strata release was found yet.'
        : `Couldn't update: ${st.error ?? 'unknown error'}`,
  }[st.status];
  if (msg === null || msg === undefined) {
    if (st.status === 'downloading' && !showUpdateState.saidDownloading) { showUpdateState.saidDownloading = true; flash(`Downloading Strata ${v}…`); }
    return;
  }
  manualUpdateCheck = false;
  showUpdateState.saidDownloading = false;
  flash(msg);
}

async function checkForUpdates() {
  if (!api.checkForUpdates) return flash('Updates are only available in the Strata app');
  manualUpdateCheck = true;
  flash('Checking for updates…');
  const st = await api.checkForUpdates();
  showUpdateState(st);
}

async function installUpdate() {
  const st = await api.updateState?.();
  if (st?.status !== 'ready') return;
  if (!(await confirmDiscard())) return; // save (or not) before Strata closes
  const r = await api.installUpdate();
  if (r?.ok) flash('Installing the update — Strata will reopen when it’s done');
  else flash(r?.reason ?? "Couldn't start the update");
}

function bindUpdates() {
  if (!api.onUpdateState) return;
  $('#update-btn').addEventListener('click', () => { if (!$('#update-btn').classList.contains('busy')) installUpdate(); });
  api.onUpdateState((st) => showUpdateState(st));
  api.updateState().then(showUpdateState).catch(() => {});
  api.updateResult?.().then((r) => {
    if (!r) return;
    if (r.ok) flash(`Updated to Strata v${r.version}`);
    else flash(`The update to v${r.version} didn't install. ${r.detail ?? ''}`.trim());
  }).catch(() => {});
}

/* ---------------------------------------------------------------- */
/* Rulers, guides, grid and snapping                                 */
/* ---------------------------------------------------------------- */

const VIEW_KEY = 'strata.view.v1';
const VIEW_DEFAULTS = {
  rulers: false, unit: 'px', showGuides: true, lockGuides: false, showGrid: false, smartGuides: true, snap: true,
  snapTo: { guides: true, grid: true, layers: true, doc: true, selection: true },
  grid: { spacing: 100, unit: 'px', subdivisions: 4, color: '#8c8c96' }, guideColor: '#00c8ff',
};
const viewPrefs = (() => {
  try {
    const v = JSON.parse(localStorage.getItem(VIEW_KEY) ?? 'null');
    if (v) return { ...VIEW_DEFAULTS, ...v, snapTo: { ...VIEW_DEFAULTS.snapTo, ...v.snapTo }, grid: { ...VIEW_DEFAULTS.grid, ...v.grid } };
  } catch { /* storage unavailable: defaults */ }
  return structuredClone(VIEW_DEFAULTS);
})();
function saveViewPrefs() {
  try { localStorage.setItem(VIEW_KEY, JSON.stringify(viewPrefs)); } catch { /* not fatal */ }
  syncViewMenu();
}

let rulers = null;
let guideDrag = null;      // { guide, isNew, before, over }
let snapLines = [];        // what the current drag snapped to (smart guides)
let snapMoving = null;     // the moving box, for drawing smart guides across it
const snapper = new Snapper();

const MENU_CHECKS = () => ({
  'view-rulers': viewPrefs.rulers, 'view-guides': viewPrefs.showGuides, 'view-grid': viewPrefs.showGrid,
  'view-smart-guides': viewPrefs.smartGuides, 'view-snap': viewPrefs.snap, 'lock-guides': viewPrefs.lockGuides,
  ...Object.fromEntries(Object.entries(viewPrefs.snapTo).map(([k, v]) => [`snap-to-${k}`, v])),
});
function syncViewMenu() {
  document.body.classList.toggle('rulers', viewPrefs.rulers);
  if (api.setMenuChecks) api.setMenuChecks(MENU_CHECKS());
  rulers?.draw();
  viewport?.requestDraw();
}

const gridPx = () => {
  const g = viewPrefs.grid;
  const spacing = fromUnit(g.spacing, g.unit, state.ppi, engine.width);
  return { spacing: Math.max(1, spacing), subdivisions: Math.max(1, Math.round(g.subdivisions)) };
};

function bindRulers() {
  rulers = new Rulers({ top: $('#ruler-top'), left: $('#ruler-left'), viewport, getUnit: () => viewPrefs.unit, getPpi: () => state.ppi });
  const unitMenu = (e) => {
    e.preventDefault();
    e.stopPropagation();
    showMenu(e.clientX, e.clientY, [
      { header: 'Ruler units' },
      ...UNITS.map(([id, name]) => ({ label: name, checked: viewPrefs.unit === id, run: () => { viewPrefs.unit = id; saveViewPrefs(); } })),
      { sep: true },
      { label: 'Rulers, Guides & Grid…', run: () => runCommand('grid-settings') },
    ]);
  };
  for (const [el, o] of [[$('#ruler-top'), 'h'], [$('#ruler-left'), 'v']]) {
    el.addEventListener('contextmenu', unitMenu);
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || !engine || tf || drag) return;
      e.preventDefault();
      el.setPointerCapture(e.pointerId);
      if (!viewPrefs.showGuides) { viewPrefs.showGuides = true; saveViewPrefs(); }
      buildSnapTargets([], { forGuide: true });
      guideDrag = { guide: { o: e.altKey ? (o === 'h' ? 'v' : 'h') : o, p: -1e9 }, isNew: true, before: snapshot(), el };
      guideDragMove(e);
    });
    el.addEventListener('pointermove', (e) => { if (guideDrag?.el === el) guideDragMove(e); });
    el.addEventListener('pointerup', (e) => { if (guideDrag?.el === el) guideDragEnd(e); });
    el.addEventListener('lostpointercapture', (e) => { if (guideDrag?.el === el) guideDragEnd(e); });
  }
  $('#ruler-corner').addEventListener('contextmenu', unitMenu);
  syncViewMenu();
}

// Is a client point over the document view (not the rulers or panels)?
function overView(e) {
  const r = $('#view').getBoundingClientRect();
  return e.clientX >= r.left && e.clientX < r.right && e.clientY >= r.top && e.clientY < r.bottom;
}

function guideDragMove(e) {
  const g = guideDrag.guide, p = viewport.toDoc(e.clientX, e.clientY);
  let v = g.o === 'v' ? p.x : p.y;
  if (e.shiftKey) { // snap to the ruler's ticks
    const unit = viewPrefs.unit, size = g.o === 'v' ? engine.width : engine.height;
    const ppu = pxPerUnit(unit, state.ppi, size), step = niceStep(1 / (viewport.zoom * ppu), 10);
    v = fromUnit(Math.round(toUnit(v, unit, state.ppi, size) / step) * step, unit, state.ppi, size);
    snapLines = [];
  } else if (viewPrefs.snap) {
    const r = snapper.snapPoint(g.o === 'v' ? { x: v, y: 0 } : { x: 0, y: v }, 7 / viewport.zoom);
    const hit = r.lines.find((l) => l.o === g.o);
    if (hit) v = g.o === 'v' ? r.x : r.y;
    snapLines = hit ? [hit] : [];
  }
  g.p = viewport.zoom >= 2 ? Math.round(v * 2) / 2 : Math.round(v); // whole pixels (half pixels when zoomed in)
  guideDrag.over = overView(e);
  const size = g.o === 'v' ? engine.width : engine.height;
  $('#status-pos').textContent = guideDrag.over ? `${g.o === 'v' ? 'X' : 'Y'} ${formatUnit(toUnit(g.p, viewPrefs.unit, state.ppi, size), viewPrefs.unit)}` : 'Release to remove the guide';
  rulers.pointer = p;
  rulers.draw();
  viewport.requestDraw();
}

function guideDragEnd(e) {
  const d = guideDrag;
  guideDrag = null;
  snapLines = [];
  if (!d) return;
  const keep = e.type === 'pointerup' ? overView(e) : d.over;
  if (d.isNew) {
    if (keep) layerEdit('New Guide', () => { state.guides.push({ ...d.guide }); }, d.before);
  } else if (!keep) {
    layerEdit('Delete Guide', () => { state.guides = state.guides.filter((g) => g !== d.guide); }, d.before);
  } else if (d.guide.p !== d.start) {
    layerEdit('Move Guide', () => {}, d.before);
  }
  $('#status-pos').textContent = '';
  viewport.requestDraw();
}

// The guide under a document point (within a few screen pixels), if guides are on and unlocked.
function guideAt(p) {
  if (!viewPrefs.showGuides || viewPrefs.lockGuides || !state.guides.length) return null;
  const tol = 4 / viewport.zoom;
  let best = null;
  for (const g of state.guides) {
    const d = Math.abs((g.o === 'v' ? p.x : p.y) - g.p);
    if (d <= tol && (!best || d < best.d)) best = { g, d };
  }
  return best?.g ?? null;
}

function startGuideMove(g, e) {
  buildSnapTargets([], { forGuide: true });
  guideDrag = { guide: g, isNew: false, before: snapshot(), start: g.p, el: $('#view'), over: true };
  $('#view').setPointerCapture(e.pointerId);
}

// Collect what can be snapped to. excludeIds: layers being moved.
function buildSnapTargets(excludeIds = [], { forGuide = false } = {}) {
  const t = [], s = viewPrefs.snapTo;
  if (s.guides && viewPrefs.showGuides && !forGuide) for (const g of state.guides) t.push({ o: g.o, p: g.p, kind: 'guide' });
  if (s.doc) t.push(...boxLines({ x: 0, y: 0, w: engine.width, h: engine.height }, 'doc'));
  if (s.layers) {
    for (const l of allLayers()) {
      if (!isPixels(l) || !l.visible || excludeIds.includes(l.id)) continue;
      const b = engine.layerBounds(l.id);
      if (b && (b.w < engine.width || b.h < engine.height || b.x || b.y)) t.push(...boxLines(b, 'layer'));
    }
  }
  if (s.selection && engine.hasSelection && !excludeIds.length) t.push(...boxLines(engine.selectionBounds(), 'selection'));
  snapper.setTargets(t, s.grid && viewPrefs.showGrid ? gridPx() : null);
}

const snapOn = () => viewPrefs.snap && !!engine;
const snapTol = () => 7 / viewport.zoom;

// Snap a point (marquee corners, crop and shape corners, transform handles, pen anchors).
function snapP(p) {
  if (!snapOn()) { snapLines = []; return p; }
  const r = snapper.snapPoint(p, snapTol());
  snapLines = r.lines;
  snapMoving = null;
  return { x: r.x, y: r.y };
}

// Snap a moving box: returns the extra offset that aligns one of its edges / centers.
function snapBox(box) {
  if (!snapOn() || !box) { snapLines = []; return { dx: 0, dy: 0 }; }
  const r = snapper.snapMove(box, snapTol());
  snapLines = r.lines;
  snapMoving = { x: box.x + r.dx, y: box.y + r.dy, w: box.w, h: box.h };
  return r;
}

function drawViewDecor(ctx) {
  if (viewPrefs.showGrid) drawGrid(ctx, viewport, { ...gridPx(), color: viewPrefs.grid.color });
  if (viewPrefs.showGuides) {
    const list = guideDrag?.isNew ? [...state.guides, guideDrag.guide] : state.guides;
    drawGuides(ctx, viewport, list, { color: viewPrefs.guideColor, active: guideDrag?.guide });
  }
}

function drawSnapDecor(ctx) {
  if (snapLines.length && viewPrefs.smartGuides && drag) drawSmartGuides(ctx, viewport, snapLines, snapMoving);
  rulers?.draw();
}

async function newGuideDialog(existing = null) {
  const unit = viewPrefs.unit;
  const g = existing ?? { o: 'v', p: Math.round(engine.width / 2) };
  const size = (o) => (o === 'v' ? engine.width : engine.height);
  const v = await askForm({
    title: existing ? 'Edit Guide' : 'New Guide',
    values: { o: g.o, pos: Math.round(toUnit(g.p, unit, state.ppi, size(g.o)) * 100) / 100 },
    build: (box, values) => {
      box.innerHTML = `<div class="form-grid">
        <span>Orientation</span><select data-k="o"><option value="v">Vertical</option><option value="h">Horizontal</option></select>
        <span>Position</span><span><input type="number" data-k="pos" step="any"> ${UNITS.find(([id]) => id === unit)[1].toLowerCase()}</span></div>`;
      bindValues(box, values);
    },
  });
  if (!v || !Number.isFinite(v.pos)) return;
  const p = fromUnit(v.pos, unit, state.ppi, size(v.o));
  if (existing) layerEdit('Move Guide', () => { const t = state.guides.find((x) => x === existing) ?? existing; t.o = v.o; t.p = p; });
  else layerEdit('New Guide', () => { state.guides.push({ o: v.o, p }); });
  if (!viewPrefs.showGuides) { viewPrefs.showGuides = true; saveViewPrefs(); }
}

// Columns / rows with gutters and margins (View > New Guide Layout).
async function guideLayoutDialog() {
  const v = await askForm({
    title: 'New Guide Layout',
    values: { cols: 3, colGutter: 20, rows: 0, rowGutter: 20, margin: 40, clear: 1 },
    build: (box, values) => {
      box.innerHTML = `<div class="form-grid">
        <h4>Columns</h4><span>Number</span><input type="number" data-k="cols" min="0" max="50">
        <span>Gutter</span><span><input type="number" data-k="colGutter" min="0"> px</span>
        <h4>Rows</h4><span>Number</span><input type="number" data-k="rows" min="0" max="50">
        <span>Gutter</span><span><input type="number" data-k="rowGutter" min="0"> px</span>
        <h4>Margin</h4><span>All sides</span><span><input type="number" data-k="margin" min="0"> px</span>
        <span></span><label><input type="checkbox" data-k="clear"> Clear existing guides</label></div>`;
      bindValues(box, values);
    },
  });
  if (!v) return;
  const make = (n, gutter, margin, size, o) => {
    const out = [];
    if (margin > 0) out.push({ o, p: margin }, { o, p: size - margin });
    if (n > 0) {
      const inner = size - 2 * margin, cell = (inner - gutter * (n - 1)) / n;
      if (cell <= 0) return out;
      for (let i = 0; i < n; i++) {
        const a = margin + i * (cell + gutter);
        if (i > 0) out.push({ o, p: Math.round(a * 2) / 2 });
        if (i < n - 1) out.push({ o, p: Math.round((a + cell) * 2) / 2 });
      }
    }
    return out;
  };
  const list = [...make(v.cols, v.colGutter, v.margin, engine.width, 'v'), ...make(v.rows, v.rowGutter, v.margin, engine.height, 'h')];
  layerEdit('New Guide Layout', () => {
    const base = v.clear ? [] : state.guides;
    const seen = new Set(base.map((g) => `${g.o}${g.p}`));
    state.guides = [...base, ...list.filter((g) => !seen.has(`${g.o}${g.p}`) && seen.add(`${g.o}${g.p}`))];
  });
  if (!viewPrefs.showGuides) { viewPrefs.showGuides = true; saveViewPrefs(); }
}

// Guides along the active layer's (or the selection's) edges and center.
function guidesFromLayer() {
  const b = engine.hasSelection ? engine.selectionBounds() : (isPixels(activeLayer()) ? engine.layerBounds(state.active) : null);
  if (!b) return flash('Nothing to make guides from — the layer is empty');
  const list = boxLines(b, 'guide').map(({ o, p }) => ({ o, p }));
  layerEdit('New Guides From Layer', () => {
    const seen = new Set(state.guides.map((g) => `${g.o}${g.p}`));
    state.guides.push(...list.filter((g) => !seen.has(`${g.o}${g.p}`)));
  });
  if (!viewPrefs.showGuides) { viewPrefs.showGuides = true; saveViewPrefs(); }
}

async function gridSettingsDialog() {
  const g = viewPrefs.grid;
  const v = await askForm({
    title: 'Rulers, Guides & Grid',
    values: { unit: viewPrefs.unit, ppi: state.ppi, spacing: g.spacing, gridUnit: g.unit, subdivisions: g.subdivisions, gridColor: g.color, guideColor: viewPrefs.guideColor },
    build: (box, values) => {
      const opts = (list) => list.map(([id, name]) => `<option value="${id}">${name}</option>`).join('');
      box.innerHTML = `<div class="form-grid">
        <h4>Rulers</h4><span>Units</span><select data-k="unit">${opts(UNITS)}</select>
        <span>Resolution</span><span><input type="number" data-k="ppi" min="1" max="10000" step="any"> pixels/inch</span>
        <h4>Grid</h4><span>Gridline every</span><span><input type="number" data-k="spacing" min="0.01" step="any">
          <select data-k="gridUnit">${opts(UNITS.filter(([id]) => id !== 'pct'))}</select></span>
        <span>Subdivisions</span><input type="number" data-k="subdivisions" min="1" max="100">
        <span>Grid color</span><input type="color" data-k="gridColor">
        <h4>Guides</h4><span>Guide color</span><input type="color" data-k="guideColor"></div>
        <div class="form-note">Resolution belongs to this document (it's saved with it and doesn't change any pixels). The rest are your settings for every document.</div>`;
      bindValues(box, values);
    },
  });
  if (!v) return;
  Object.assign(viewPrefs, { unit: v.unit, guideColor: v.guideColor });
  Object.assign(viewPrefs.grid, { spacing: Math.max(0.01, v.spacing || 1), unit: v.gridUnit, subdivisions: Math.max(1, Math.round(v.subdivisions || 1)), color: v.gridColor });
  saveViewPrefs();
  if (v.ppi > 0 && v.ppi !== state.ppi) layerEdit('Resolution', () => { state.ppi = v.ppi; });
}

function viewCommand(cmd) {
  const TOGGLES = ['view-rulers', 'view-guides', 'view-grid', 'view-smart-guides', 'view-snap', 'lock-guides'];
  if (tf && !TOGGLES.includes(cmd) && !cmd.startsWith('snap-to-')) return flash('Apply or cancel the transform first');
  const toggle = (k) => { viewPrefs[k] = !viewPrefs[k]; saveViewPrefs(); };
  switch (cmd) {
    case 'view-rulers': {
      // keep the picture still while the view shrinks to make room for the rulers
      const shift = viewPrefs.rulers ? 18 : -18;
      toggle('rulers');
      viewport.panX += shift; viewport.panY += shift;
      viewport.changed();
      return;
    }
    case 'view-guides': return toggle('showGuides');
    case 'view-grid': return toggle('showGrid');
    case 'view-smart-guides': return toggle('smartGuides');
    case 'view-snap': return toggle('snap');
    case 'lock-guides': return toggle('lockGuides');
    case 'clear-guides':
      if (!state.guides.length) return flash('There are no guides');
      return layerEdit('Clear Guides', () => { state.guides = []; });
    case 'new-guide': return newGuideDialog();
    case 'new-guide-layout': return guideLayoutDialog();
    case 'guides-from-layer': return guidesFromLayer();
    case 'grid-settings': return gridSettingsDialog();
  }
  if (cmd.startsWith('snap-to-')) {
    const k = cmd.slice(8);
    if (k === 'all' || k === 'none') { for (const key of Object.keys(viewPrefs.snapTo)) viewPrefs.snapTo[key] = k === 'all'; return saveViewPrefs(); }
    if (k in viewPrefs.snapTo) { viewPrefs.snapTo[k] = !viewPrefs.snapTo[k]; return saveViewPrefs(); }
  }
}
const VIEW_COMMAND_SET = new Set(['view-rulers', 'view-guides', 'view-grid', 'view-smart-guides', 'view-snap', 'lock-guides', 'clear-guides',
  'new-guide', 'new-guide-layout', 'guides-from-layer', 'grid-settings']);

/* ---------------------------------------------------------------- */
/* Edit > Fill and Edit > Stroke                                     */
/* ---------------------------------------------------------------- */

const rgbOfHex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) || 0);
const BLEND_OPTIONS = () => BLEND_MODES.slice(0, PASS_THROUGH).map(([, label], i) => `<option value="${i}">${label}</option>`).join('');
let lastFill = { use: 'fg', color: '#808080', mode: 0, opacity: 100, preserve: 0, allLayers: 0 };
let lastStroke = { width: 3, color: null, position: 'center', mode: 0, opacity: 100, preserve: 0 };

// Bind inputs with data-k to `values` (numbers stay numbers, checkboxes 0/1).
function bindValues(box, values, onChange = () => {}) {
  box.querySelectorAll('[data-k]').forEach((i) => {
    const k = i.dataset.k;
    if (i.type === 'checkbox') i.checked = !!values[k]; else i.value = values[k];
    const set = () => {
      values[k] = i.type === 'checkbox' ? (i.checked ? 1 : 0) : i.type === 'number' || i.dataset.num !== undefined ? Number(i.value) : i.value;
      onChange();
    };
    i.addEventListener(i.tagName === 'SELECT' || i.type === 'checkbox' ? 'change' : 'input', set);
  });
}

async function fillCommand() {
  const onMask = editingMask();
  if (!onMask && !requireVisibleLayer()) return;
  const v = await askOrPreset(() => askForm({
    title: 'Fill',
    values: { ...lastFill },
    build: (box, values) => {
      box.innerHTML = `<label class="field choice"><span class="lbl">Contents</span><select data-k="use">
          <option value="fg">Foreground Color</option><option value="bg">Background Color</option><option value="color">Color…</option>
          ${onMask ? '' : '<option value="content">Content-Aware</option>'}
          <option value="gray">50% Gray</option><option value="black">Black</option><option value="white">White</option></select></label>
        <label class="field choice" data-show="color"><span class="lbl">Color</span><input type="color" data-k="color"></label>
        <label class="field choice" data-show="content"><input type="checkbox" data-k="allLayers"> <span>Sample all layers</span></label>
        <div class="form-note" data-show="content">Fills the selection with texture taken from the rest of the image, as if what was there had never been. Select a little around the thing you want gone.</div>
        <label class="field choice" data-show="blend"><span class="lbl">Mode</span><select data-k="mode" data-num>${BLEND_OPTIONS()}</select></label>
        <label class="field choice" data-show="blend"><span class="lbl">Opacity</span><input type="number" data-k="opacity" min="1" max="100" style="width:70px"> %</label>
        <label class="field choice" data-show="blend"><input type="checkbox" data-k="preserve"> <span>Preserve Transparency</span></label>`;
      const sync = () => box.querySelectorAll('[data-show]').forEach((el) => {
        const w = el.dataset.show;
        el.hidden = w === 'blend' ? values.use === 'content' || onMask : values.use !== w;
      });
      bindValues(box, values, sync);
      sync();
    },
  }));
  if (!v) return;
  lastFill = { ...v };
  record({ cmd: 'fill-dialog', values: v });
  if (v.use === 'content') {
    if (!engine.hasSelection) return flash('Select the area to fill first — Content-Aware Fill replaces the selection');
    ensureRaster();
    flash('Filling…');
    await new Promise((r) => setTimeout(r, 30)); // let the message show
    if (v.allLayers) viewport.flush();
    let ok = false;
    pixelEdit('Content-Aware Fill', () => { ok = engine.contentAwareFill(state.active, { allLayers: !!v.allLayers }); });
    return flash(ok ? '' : "There isn't enough of the image around the selection to fill it from");
  }
  const color = { fg: state.fg, bg: state.bg, color: rgbOfHex(v.color ?? '#808080'), gray: [128, 128, 128], black: [0, 0, 0], white: [255, 255, 255] }[v.use] ?? state.fg;
  if (onMask) return pixelEdit('Fill Mask', () => engine.maskFill(state.active, lum(color)));
  ensureRaster();
  pixelEdit('Fill', () => {
    const tmp = engine.scratchLayer();
    try {
      engine.fill(tmp, color); // covers the selection (soft edges included), or everything
      engine.paintFrom(state.active, tmp, Math.max(0.01, (v.opacity ?? 100) / 100), v.mode ?? 0, !!v.preserve, { selection: false });
    } finally {
      engine.destroyLayer(tmp);
    }
  });
}

async function strokeCommand() {
  if (!requireSelection()) return;
  if (editingMask()) return flash('Stroke works on pixels — select the layer thumbnail instead of the mask');
  if (!requireVisibleLayer()) return;
  const v = await askOrPreset(() => askForm({
    title: 'Stroke',
    values: { ...lastStroke, color: lastStroke.color ?? hex(state.fg) },
    build: (box, values) => {
      box.innerHTML = `<label class="field choice"><span class="lbl">Width</span><input type="number" data-k="width" min="1" max="250" style="width:70px"> px</label>
        <label class="field choice"><span class="lbl">Color</span><input type="color" data-k="color"></label>
        <label class="field choice"><span class="lbl">Location</span><select data-k="position"><option value="inside">Inside</option><option value="center">Center</option><option value="outside">Outside</option></select></label>
        <label class="field choice"><span class="lbl">Mode</span><select data-k="mode" data-num>${BLEND_OPTIONS()}</select></label>
        <label class="field choice"><span class="lbl">Opacity</span><input type="number" data-k="opacity" min="1" max="100" style="width:70px"> %</label>
        <label class="field choice"><input type="checkbox" data-k="preserve"> <span>Preserve Transparency</span></label>`;
      bindValues(box, values);
    },
  }));
  if (!v) return;
  lastStroke = { ...v };
  record({ cmd: 'stroke-dialog', values: v });
  ensureRaster();
  pixelEdit('Stroke', () => {
    const tmp = engine.scratchLayer();
    try {
      if (!engine.strokeSelection(tmp, Math.max(1, Math.min(250, v.width || 1)), v.position, rgbOfHex(v.color))) throw new Error('Not enough memory for the stroke');
      engine.paintFrom(state.active, tmp, Math.max(0.01, (v.opacity ?? 100) / 100), v.mode ?? 0, !!v.preserve, { selection: false });
    } finally {
      engine.destroyLayer(tmp);
    }
  });
}

/* ---------------------------------------------------------------- */
/* Right-click menus                                                 */
/* ---------------------------------------------------------------- */

const BRUSH_TOOLS = ['brush', 'eraser', 'blur', 'sharpen', 'smudge', 'dodge', 'burn', 'clone', 'heal', 'spotheal', 'redeye', 'quicksel'];
let styleClip = null; // Copy Layer Style

const cmdItem = (label, cmd, extra = {}) => ({ label, run: () => runCommand(cmd), ...extra });

function undoItems() {
  const u = history.canUndo ? history.entries[history.index - 1].label : null;
  const r = history.canRedo ? history.entries[history.index].label : null;
  return [
    { label: u ? `Undo ${u}` : 'Undo', run: () => runCommand('undo'), kbd: 'Ctrl+Z', disabled: !u },
    { label: r ? `Redo ${r}` : 'Redo', run: () => runCommand('redo'), kbd: 'Ctrl+Shift+Z', disabled: !r },
  ];
}

// Size / hardness sliders for painting tools (Photoshop's brush picker).
function brushPicker(tool) {
  const t = state.tools[tool];
  if (!t || t.size === undefined) return null;
  return {
    custom: (box) => {
      sliderRow(box, { label: 'Size', min: 1, max: 500, value: Math.round(t.size), unit: ' px', onInput: (v) => { t.size = v; renderToolOptions(); updateBrushCursor(); } });
      if (t.hardness !== undefined) sliderRow(box, { label: 'Hardness', min: 0, max: 100, value: Math.round(t.hardness), unit: '%', onInput: (v) => { t.hardness = v; renderToolOptions(); } });
    },
  };
}

function selectionItems() {
  const sel = engine.hasSelection;
  if (!sel) return [cmdItem('Select All', 'select-all', { kbd: 'Ctrl+A' }), cmdItem('Select Subject', 'select-subject')];
  return [
    cmdItem('Deselect', 'deselect', { kbd: 'Ctrl+D' }),
    cmdItem('Select Inverse', 'select-inverse', { kbd: 'Ctrl+Shift+I' }),
    cmdItem('Feather…', 'feather', { kbd: 'Shift+F6' }),
    cmdItem('Refine Edge…', 'refine-edge', { kbd: 'Ctrl+Alt+R' }),
    { sep: true },
    cmdItem('Make Work Path', 'path-from-selection'),
    { sep: true },
    cmdItem('Layer via Copy', 'layer-via-copy', { kbd: 'Ctrl+J' }),
    cmdItem('Layer via Cut', 'layer-via-cut', { kbd: 'Ctrl+Shift+J' }),
    cmdItem('New Layer', 'layer-new', { kbd: 'Ctrl+Shift+N' }),
  ];
}

function editItems() {
  const sel = engine.hasSelection;
  return [
    cmdItem('Free Transform', 'free-transform', { kbd: 'Ctrl+T' }),
    { label: 'Transform', submenu: transformSubmenu() },
    { sep: true },
    cmdItem('Fill…', 'fill-dialog', { kbd: 'Shift+F5' }),
    sel && cmdItem('Stroke…', 'stroke-dialog'),
    { sep: true },
    sel && cmdItem('Cut', 'cut', { kbd: 'Ctrl+X' }),
    sel && cmdItem('Copy', 'copy', { kbd: 'Ctrl+C' }),
    sel && cmdItem('Copy Merged', 'copy-merged', { kbd: 'Ctrl+Shift+C' }),
    cmdItem('Paste', 'paste', { kbd: 'Ctrl+V' }),
  ];
}

function transformSubmenu() {
  return [
    cmdItem('Scale', 'tf-scale'), cmdItem('Rotate', 'tf-rotate'), cmdItem('Skew', 'tf-skew'),
    cmdItem('Distort', 'tf-distort'), cmdItem('Perspective', 'tf-perspective'), cmdItem('Warp', 'tf-warp'),
    { sep: true },
    cmdItem('Rotate 180°', 'tf-rot180'), cmdItem('Rotate 90° Clockwise', 'tf-rot-cw'), cmdItem('Rotate 90° Counter Clockwise', 'tf-rot-ccw'),
    { sep: true },
    cmdItem('Flip Horizontal', 'tf-flip-h'), cmdItem('Flip Vertical', 'tf-flip-v'),
  ];
}

function transformMenu() {
  const ft = tf.ft, warp = ft.mode === 'warp';
  return [
    ...TRANSFORM_MODES.map(([id, name]) => ({
      label: name, checked: ft.sub === id, disabled: warp && id !== 'warp',
      kbd: id === 'free' ? 'Ctrl+T' : '', run: () => setTransformMode(id),
    })),
    warp && { label: 'Warp Style', submenu: WARP_STYLES.map(([id, name]) => ({ label: name, checked: ft.warpStyle === id, run: () => { ft.setWarpStyle(id); renderToolOptions(); viewport.requestDraw(); } })) },
    { sep: true },
    cmdItem('Rotate 180°', 'tf-rot180'), cmdItem('Rotate 90° Clockwise', 'tf-rot-cw'), cmdItem('Rotate 90° Counter Clockwise', 'tf-rot-ccw'),
    { sep: true },
    cmdItem('Flip Horizontal', 'tf-flip-h'), cmdItem('Flip Vertical', 'tf-flip-v'),
    { sep: true },
    { label: 'Apply', kbd: 'Enter', run: () => applyTransform() },
    { label: 'Cancel', kbd: 'Esc', run: () => cancelTransform() },
  ];
}

// Pixel layers that have something visible under a document point, top first (Move tool menu).
function layersAt(p) {
  const x = Math.floor(p.x), y = Math.floor(p.y);
  if (x < 0 || y < 0 || x >= engine.width || y >= engine.height) return [];
  return allLayers().filter((l) => isPixels(l) && l.visible && engine.readRect(l.id, x, y, 1, 1)[3] > 8).reverse();
}

function colorAt(p) {
  const x = Math.floor(p.x), y = Math.floor(p.y);
  if (x < 0 || y < 0 || x >= engine.width || y >= engine.height) return null;
  viewport.flush();
  const i = (y * engine.width + x) * 4, px = engine.outputPixels();
  return px[i + 3] ? [px[i], px[i + 1], px[i + 2]] : null;
}

async function copyText(text) {
  try { await navigator.clipboard.writeText(text); flash(`Copied ${text}`); } catch { flash(`Couldn't copy ${text}`); }
}

function canvasMenu(p) {
  if (tf) return transformMenu();
  const tool = state.tool, items = [];
  const g = guideAt(p);
  if (g) {
    items.push({ header: g.o === 'v' ? 'Vertical guide' : 'Horizontal guide' },
      { label: 'Edit Guide…', run: () => newGuideDialog(g) },
      { label: 'Delete Guide', run: () => layerEdit('Delete Guide', () => { state.guides = state.guides.filter((x) => x !== g); }) },
      { label: 'Clear All Guides', run: () => runCommand('clear-guides') },
      { label: 'Lock Guides', run: () => runCommand('lock-guides') },
      { sep: true });
  }
  if (tool === 'crop' && cropBox) {
    return [{ label: 'Crop', kbd: 'Enter', run: () => applyCrop() },
      { label: 'Cancel', kbd: 'Esc', run: () => { cropBox = null; renderToolOptions(); viewport.requestDraw(); } }];
  }
  if (BRUSH_TOOLS.includes(tool)) {
    const picker = brushPicker(tool);
    if (picker) items.push({ header: TOOLS[tool]?.name ?? 'Brush' }, picker, { sep: true });
  }
  if (tool === 'move') {
    const under = layersAt(p);
    if (under.length) {
      items.push({ header: 'Select layer' });
      for (const l of under.slice(0, 12)) items.push({ label: l.name, checked: l.id === state.active, run: () => setActive(l.id, false) });
      items.push({ sep: true });
    }
  }
  if (tool === 'eyedropper') {
    const c = colorAt(p);
    if (c) {
      const h = hex(c).toUpperCase();
      items.push({ header: `Color ${h}` },
        { label: 'Set as Foreground', swatch: h, run: () => { state.fg = c; updateSwatches(); } },
        { label: 'Set as Background', swatch: h, run: () => { state.bg = c; updateSwatches(); } },
        { label: `Copy ${h}`, run: () => copyText(h) },
        { label: `Copy rgb(${c.join(', ')})`, run: () => copyText(`rgb(${c.join(', ')})`) },
        { sep: true });
    }
  }
  if (tool === 'pen' || tool === 'direct') {
    const has = !!panelPath()?.subpaths.length;
    items.push(
      cmdItem('Make Selection', 'path-select', { kbd: 'Ctrl+Enter', disabled: !has }),
      cmdItem('Fill Path', 'path-fill', { disabled: !has }),
      cmdItem('Stroke Path', 'path-stroke', { disabled: !has }),
      pathSel && { label: 'Delete Anchor Point', kbd: 'Del', run: () => deleteSelectedAnchor() },
      cmdItem('Delete Path', 'path-delete', { disabled: !state.paths.some((x) => x.id === state.activePath) }),
      { sep: true });
  }
  if (tool === 'zoom' || tool === 'hand') {
    items.push(cmdItem('Fit on Screen', 'fit', { kbd: 'Ctrl+0' }), cmdItem('100%', 'actual', { kbd: 'Ctrl+1' }),
      cmdItem('Zoom In', 'zoom-in', { kbd: 'Ctrl++' }), cmdItem('Zoom Out', 'zoom-out', { kbd: 'Ctrl+-' }), { sep: true });
  }
  const a = activeLayer();
  if (tool === 'text' && a?.text) items.push({ label: 'Edit Text', run: () => beginText(null, a) }, cmdItem('Rasterize Type', 'rasterize-type'), { sep: true });
  if (SHAPE_TOOLS.includes(tool) && isShape(a)) items.push(cmdItem('Rasterize Shape', 'rasterize-type'), { sep: true });

  items.push(...undoItems(), { sep: true });
  if (SELECT_TOOLS.includes(tool) || engine.hasSelection) items.push(...selectionItems(), { sep: true });
  items.push(...editItems(), { sep: true });
  if (!SELECT_TOOLS.includes(tool) && !engine.hasSelection) items.push(cmdItem('Select All', 'select-all', { kbd: 'Ctrl+A' }), cmdItem('Select Subject', 'select-subject'), { sep: true });
  items.push(cmdItem('Looks & Effects…', 'gallery', { kbd: 'Ctrl+Shift+F' }));
  return items;
}

function layerMenu(layer, where = 'row') {
  const group = isGroup(layer), pixels = isPixels(layer), m = layer.mask;
  const editable = !!(layer.text || layer.shape);
  return [
    where === 'thumb' && pixels && { label: 'Select Pixels', kbd: 'Ctrl+click', run: () => selectLayerPixels(layer.id, 0) },
    where === 'thumb' && pixels && { label: 'Add Pixels to Selection', run: () => selectLayerPixels(layer.id, 1) },
    where === 'thumb' && pixels && { label: 'Subtract Pixels from Selection', run: () => selectLayerPixels(layer.id, 2) },
    where === 'thumb' && pixels && { label: 'Intersect Pixels with Selection', run: () => selectLayerPixels(layer.id, 3) },
    { sep: true },
    { label: 'Rename Layer…', run: () => renameLayerById(layer.id) },
    pixels && cmdItem('Blending Options…', 'layer-style'),
    { label: layer.visible ? 'Hide Layer' : 'Show Layer', run: () => layerEdit(layer.visible ? 'Hide Layer' : 'Show Layer', () => { findLayer(layer.id).visible = !layer.visible; }) },
    { sep: true },
    cmdItem(group ? 'Duplicate Group' : 'Duplicate Layer', 'layer-dup', { kbd: 'Ctrl+J' }),
    cmdItem(group ? 'Delete Group' : 'Delete Layer', 'layer-del'),
    { sep: true },
    cmdItem('Group from Layers', 'layer-group', { kbd: 'Ctrl+G' }),
    group && cmdItem('Ungroup Layers', 'layer-ungroup', { kbd: 'Ctrl+Shift+G' }),
    { sep: true },
    editable && cmdItem(layer.text ? 'Rasterize Type' : 'Rasterize Shape', 'rasterize-type'),
    layer.text && { label: 'Edit Text', run: () => { selectTool('text'); beginText(null, layer); } },
    { sep: true },
    !m && cmdItem('Add Layer Mask', 'mask-add'),
    !m && engine.hasSelection && cmdItem('Add Mask that Hides Selection', 'mask-hide-sel'),
    m && cmdItem(m.on ? 'Disable Layer Mask' : 'Enable Layer Mask', 'mask-toggle'),
    m && pixels && cmdItem('Apply Layer Mask', 'mask-apply'),
    m && cmdItem('Delete Layer Mask', 'mask-delete'),
    { sep: true },
    pixels && { label: 'Copy Layer Style', disabled: !hasEffects(layer.fx), run: () => { styleClip = structuredClone(layer.fx); flash('Layer style copied'); } },
    pixels && { label: 'Paste Layer Style', disabled: !styleClip, run: () => pasteLayerStyle(layer.id) },
    pixels && cmdItem('Clear Layer Style', 'clear-style', { disabled: !hasEffects(layer.fx) }),
    { sep: true },
    cmdItem('Merge Down', 'merge-down', { kbd: 'Ctrl+E' }),
    cmdItem('Merge Visible', 'merge-visible', { kbd: 'Ctrl+Shift+E' }),
    cmdItem('Flatten Image', 'flatten'),
  ];
}

function maskMenu(layer) {
  const m = layer.mask;
  return [
    cmdItem(m.on ? 'Disable Layer Mask' : 'Enable Layer Mask', 'mask-toggle', { kbd: 'Shift+click' }),
    cmdItem('Delete Layer Mask', 'mask-delete'),
    isPixels(layer) && cmdItem('Apply Layer Mask', 'mask-apply'),
    { sep: true },
    { label: 'View Mask', checked: state.viewMask === layer.id, kbd: 'Alt+click', run: () => toggleViewMask(layer.id) },
    cmdItem('Load Mask as Selection', 'mask-load-sel', { kbd: 'Ctrl+click' }),
    { sep: true },
    cmdItem('Reveal All', 'mask-reveal-all'),
    cmdItem('Hide All', 'mask-hide-all'),
    engine.hasSelection && cmdItem('Reveal Selection', 'mask-reveal-sel'),
    engine.hasSelection && cmdItem('Hide Selection', 'mask-hide-sel'),
  ];
}

function layerPanelMenu() {
  return [
    cmdItem('New Layer', 'layer-new', { kbd: 'Ctrl+Shift+N' }),
    cmdItem('New Group', 'new-group'),
    { sep: true },
    cmdItem('Paste', 'paste', { kbd: 'Ctrl+V' }),
    { sep: true },
    cmdItem('Merge Visible', 'merge-visible', { kbd: 'Ctrl+Shift+E' }),
    cmdItem('Flatten Image', 'flatten'),
  ];
}

function pathMenu(entry) {
  return [
    cmdItem('Make Selection', 'path-select', { kbd: 'Ctrl+click' }),
    cmdItem('Fill Path', 'path-fill'),
    cmdItem('Stroke Path', 'path-stroke'),
    { sep: true },
    { label: entry.work ? 'Save Path…' : 'Rename Path…', run: () => renamePath(entry) },
    cmdItem('Delete Path', 'path-delete'),
  ];
}

// Text fields: Electron has no menu of its own there.
function inputMenu(el) {
  const ro = el.readOnly || el.disabled;
  const sel = typeof el.selectionStart === 'number' && el.selectionStart !== el.selectionEnd;
  const native = (role) => { el.focus(); if (api.editNative) api.editNative(role); else document.execCommand(role === 'selectAll' ? 'selectAll' : role); };
  return [
    { label: 'Undo', kbd: 'Ctrl+Z', disabled: ro, run: () => native('undo') },
    { sep: true },
    { label: 'Cut', kbd: 'Ctrl+X', disabled: ro || !sel, run: () => native('cut') },
    { label: 'Copy', kbd: 'Ctrl+C', disabled: !sel, run: () => native('copy') },
    { label: 'Paste', kbd: 'Ctrl+V', disabled: ro, run: () => native('paste') },
    { sep: true },
    { label: 'Select All', kbd: 'Ctrl+A', run: () => native('selectAll') },
  ];
}

function selectLayerPixels(id, mode = 0) {
  const names = ['Load Selection', 'Add to Selection', 'Subtract from Selection', 'Intersect Selection'];
  pixelEdit(names[mode], () => engine.selectionFromAlpha(id, mode));
  if (!engine.hasSelection) flash('The layer has no visible pixels');
}

function pasteLayerStyle(id) {
  const l = findLayer(id);
  if (!styleClip || !isPixels(l)) return;
  layerEdit('Paste Layer Style', () => { findLayer(id).fx = structuredClone(styleClip); });
}

function renameLayerById(id) {
  const li = $(`#layer-list li[data-id="${id}"]`);
  const l = findLayer(id);
  if (li && l) startRename(li, l);
}

function bindContextMenus() {
  const canvas = viewport.canvas ?? $('#canvas');
  document.addEventListener('contextmenu', (e) => {
    const t = e.target;
    if (t.closest('input[type="text"], input[type="number"], input:not([type]), input[type="search"], textarea')) {
      e.preventDefault();
      return showMenu(e.clientX, e.clientY, inputMenu(t.closest('input, textarea')));
    }
    if (t.closest('.cmenu')) return e.preventDefault();
    e.preventDefault(); // no browser menu anywhere else
    if (dialogOpen() || drag) return;
    if (t === canvas || t.closest('#viewport, .viewport')) {
      if (!engine) return;
      return showMenu(e.clientX, e.clientY, canvasMenu(viewport.toDoc(e.clientX, e.clientY)));
    }
    const li = t.closest('#layer-list li[data-id]');
    if (li) {
      if (tf) return showMenu(e.clientX, e.clientY, transformMenu());
      const layer = findLayer(Number(li.dataset.id));
      if (!layer) return;
      const onMask = !!t.closest('.mask-box') && layer.mask;
      if (state.active !== layer.id || (onMask && !state.maskEdit)) setActive(layer.id, !!onMask);
      const where = t.closest('canvas.thumb, .thumb-box') ? 'thumb' : 'row';
      return showMenu(e.clientX, e.clientY, onMask ? maskMenu(layer) : layerMenu(layer, where));
    }
    if (t.closest('#layer-list, .layers-panel')) return tf ? null : showMenu(e.clientX, e.clientY, layerPanelMenu());
    const pi = t.closest('#path-list li');
    if (pi) {
      const idx = [...pi.parentElement.children].indexOf(pi);
      const l = activeLayer(), offset = isShape(l) ? 1 : 0, entry = state.paths[idx - offset];
      if (!entry) return;
      state.activePath = entry.id;
      renderPaths();
      viewport.requestDraw();
      return showMenu(e.clientX, e.clientY, pathMenu(entry));
    }
  });
}

function bindDragDrop() {
  const hint = $('#drop-hint');
  const hasFiles = (e) => [...(e.dataTransfer?.types ?? [])].includes('Files');
  document.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    hint.hidden = false;
  });
  document.addEventListener('dragleave', (e) => { if (!e.relatedTarget) hint.hidden = true; });
  document.addEventListener('drop', async (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    hint.hidden = true;
    const file = e.dataTransfer.files[0];
    if (!file) return;
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (isProjectFile(file.name, bytes) || e.target.closest?.('#doc-tabs, #home')) {
      openInTab({ name: file.name, path: null, bytes }); // dropped on the tab bar or Home: open as a document
    } else {
      placeImage({ name: file.name, bytes });
    }
  });
}

init().catch((err) => {
  document.body.innerHTML = `<pre style="padding:20px;color:#ff8080">Strata failed to start:\n${err.stack || err}</pre>`;
});
