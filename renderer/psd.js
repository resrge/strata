// Photoshop (.psd) import and export, built on ag-psd (vendor/ag-psd.js, MIT).
//
// What carries over: pixel layers (with position), groups, names, visibility,
// opacity, blend modes (including Pass Through), layer masks, text layers (as
// editable Strata text where the font/size/color map), drop shadow / outer glow /
// stroke / color overlay, and Brightness/Contrast, Levels, Curves, Hue/Saturation
// and Invert adjustment layers. Anything else is reported in `notes`.

import { BLEND_MODES, PASS_THROUGH } from './engine.js';

const psdLib = () => {
  if (!window.agPsd) throw new Error('The PSD library failed to load');
  return window.agPsd;
};

export const isPsdFile = (name, bytes) =>
  /\.psd$/i.test(name) || (bytes && bytes[0] === 0x38 && bytes[1] === 0x42 && bytes[2] === 0x50 && bytes[3] === 0x53); // "8BPS"

// Strata blend mode key <-> Photoshop blend mode name
const TO_PSD = {
  normal: 'normal', multiply: 'multiply', screen: 'screen', overlay: 'overlay', darken: 'darken', lighten: 'lighten',
  'color-dodge': 'color dodge', 'color-burn': 'color burn', 'hard-light': 'hard light', 'soft-light': 'soft light',
  difference: 'difference', exclusion: 'exclusion', 'linear-dodge': 'linear dodge', subtract: 'subtract',
  hue: 'hue', saturation: 'saturation', color: 'color', luminosity: 'luminosity', 'pass-through': 'pass through',
};
const FROM_PSD = Object.fromEntries(Object.entries(TO_PSD).map(([k, v]) => [v, k]));
const blendIndex = (key) => Math.max(0, BLEND_MODES.findIndex(([k]) => k === key));

// Photoshop colors come in several shapes; we only need RGB.
function rgbOf(c, fallback = [0, 0, 0]) {
  if (!c) return fallback;
  if ('r' in c) return [c.r, c.g, c.b].map((v) => Math.round(v));
  if ('fr' in c) return [c.fr, c.fg, c.fb].map((v) => Math.round(v * 255));
  return fallback;
}
const unit = (v, d = 0) => (typeof v === 'number' ? v : v?.value ?? d);

// "ArialMT" / "Arial-BoldMT" / "TimesNewRomanPSMT" -> a family name we can render
function fontFamily(ps = 'Arial') {
  const known = { TimesNewRomanPSMT: 'Times New Roman', TimesNewRomanPS: 'Times New Roman', CourierNewPSMT: 'Courier New', ComicSansMS: 'Comic Sans MS', TrebuchetMS: 'Trebuchet MS', SegoeUI: 'Segoe UI' };
  const base = ps.split('-')[0];
  return known[base] ?? known[ps] ?? base.replace(/(PS)?MT$/, '').replace(/([a-z])([A-Z])/g, '$1 $2');
}
const psFontName = (family) => ({ Arial: 'ArialMT', 'Times New Roman': 'TimesNewRomanPSMT', 'Courier New': 'CourierNewPSMT' }[family] ?? family.replace(/\s+/g, ''));

/* ---------------- import ---------------- */

export async function importPsd(bytes) {
  const { readPsd } = psdLib();
  const psd = readPsd(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), { useImageData: true, skipThumbnail: true });
  const notes = new Set();

  const readMask = (l) => {
    if (l.mask?.imageData) {
      const m = l.mask.imageData, n = m.width * m.height, data8 = new Uint8Array(n);
      for (let i = 0; i < n; i++) data8[i] = m.data[i * 4];
      return { left: l.mask.left ?? 0, top: l.mask.top ?? 0, w: m.width, h: m.height, data: data8, fill: l.mask.defaultColor ?? 0, on: !l.mask.disabled };
    }
    if (l.mask) return { left: 0, top: 0, w: 0, h: 0, data: new Uint8Array(0), fill: l.mask.defaultColor ?? 255, on: !l.mask.disabled };
    return null;
  };

  const convert = (children) => {
    const layers = [];
    for (const l of children ?? []) {
      const base = { name: l.name || 'Layer', visible: !l.hidden, opacity: l.opacity ?? 1, left: 0, top: 0, w: 0, h: 0, data: null, mask: readMask(l), text: null, fx: null };
      if (l.children) {
        layers.push({ ...base, kind: 'group', blend: l.blendMode === 'pass through' || !l.blendMode ? PASS_THROUGH : blendIndex(FROM_PSD[l.blendMode] ?? 'normal'), collapsed: !l.opened, children: convert(l.children) });
        continue;
      }
      if (l.adjustment) {
        const adj = adjustmentFromPsd(l.adjustment);
        if (adj) layers.push({ ...base, kind: 'adjust', blend: 0, adj });
        else notes.add(`a "${l.adjustment.type}" adjustment layer was skipped`);
        continue;
      }
      const w = l.imageData?.width ?? 0, ht = l.imageData?.height ?? 0;
      const out = {
        name: l.name || 'Layer',
        visible: !l.hidden,
        opacity: l.opacity ?? 1,
        blend: blendIndex(FROM_PSD[l.blendMode] ?? 'normal'),
        left: l.left ?? 0, top: l.top ?? 0, w, h: ht,
        data: w && ht ? new Uint8ClampedArray(l.imageData.data.buffer, l.imageData.data.byteOffset, w * ht * 4) : null,
        mask: null, text: null, fx: null,
      };
      if (l.blendMode && !FROM_PSD[l.blendMode]) notes.add(`blend mode "${l.blendMode}" became Normal`);
      out.mask = readMask(l);
      if (l.text?.text) {
        const t = l.text, st = t.style ?? {}, tr = t.transform ?? [1, 0, 0, 1, out.left, out.top];
        const scale = Math.hypot(tr[0], tr[1]) || 1;
        const name = st.font?.name ?? 'ArialMT';
        out.text = {
          content: t.text.replace(/\r\n?/g, '\n').replace(/\n$/, ''),
          font: fontFamily(name),
          size: Math.round((st.fontSize ?? 24) * scale * 10) / 10,
          bold: !!st.fauxBold || /bold|black|heavy/i.test(name),
          italic: !!st.fauxItalic || /italic|oblique/i.test(name),
          align: ({ center: 'center', right: 'right' })[t.paragraphStyle?.justification] ?? 'left',
          color: rgbOf(st.fillColor, [0, 0, 0]),
          x: tr[4], y: tr[5],
        };
        if (Math.abs(tr[1]) > 1e-3 || Math.abs(tr[2]) > 1e-3) { out.text = null; notes.add('rotated text was kept as pixels'); }
      }
      const e = l.effects;
      if (e && !e.disabled) {
        const fx = {};
        const ds = e.dropShadow?.[0];
        if (ds) fx.shadow = { on: ds.enabled !== false, color: rgbOf(ds.color), opacity: Math.round((ds.opacity ?? 0.75) * 100), angle: ds.angle ?? 120, distance: unit(ds.distance, 5), spread: unit(ds.choke, 0), size: unit(ds.size, 5) };
        const og = e.outerGlow;
        if (og) fx.glow = { on: og.enabled !== false, color: rgbOf(og.color, [255, 255, 190]), opacity: Math.round((og.opacity ?? 0.75) * 100), spread: unit(og.choke, 0), size: unit(og.size, 5) };
        const sk = e.stroke?.[0];
        if (sk && (sk.fillType ?? 'color') === 'color') fx.stroke = { on: sk.enabled !== false, color: rgbOf(sk.color), opacity: Math.round((sk.opacity ?? 1) * 100), size: unit(sk.size, 3), position: sk.position ?? 'outside' };
        const sf = e.solidFill?.[0];
        if (sf) fx.overlay = { on: sf.enabled !== false, color: rgbOf(sf.color, [255, 0, 0]), opacity: Math.round((sf.opacity ?? 1) * 100) };
        if (Object.keys(fx).length) out.fx = fx;
        if (e.innerShadow || e.innerGlow || e.bevel || e.satin || e.gradientOverlay || e.patternOverlay) notes.add('some layer styles are not supported yet');
      }
      layers.push(out);
    }
    return layers;
  };
  const layers = convert(psd.children);

  if (!layers.length && psd.imageData) { // flat PSD: use the composite image
    const { width: w, height: h } = psd.imageData;
    layers.push({ name: 'Background', visible: true, opacity: 1, blend: 0, left: 0, top: 0, w, h, data: new Uint8ClampedArray(psd.imageData.data.buffer, psd.imageData.data.byteOffset, w * h * 4), mask: null, text: null, fx: null });
  }
  if (psd.bitsPerChannel && psd.bitsPerChannel !== 8) notes.add(`${psd.bitsPerChannel}-bit color was converted to 8-bit`);
  return { width: psd.width, height: psd.height, layers, notes: [...notes] };
}

/* ---------------- adjustment layers ---------------- */

const curvePoints = (ch) => (Array.isArray(ch) && ch.length >= 2 ? ch.map((p) => [p.input, p.output]) : [[0, 0], [255, 255]]);

function adjustmentFromPsd(a) {
  switch (a.type) {
    case 'brightness/contrast':
      return { type: 'brightness', values: { brightness: a.brightness ?? 0, contrast: a.contrast ?? 0 } };
    case 'levels': {
      const c = a.rgb ?? { shadowInput: 0, highlightInput: 255, shadowOutput: 0, highlightOutput: 255, midtoneInput: 1 };
      return { type: 'levels', values: { inBlack: c.shadowInput, inWhite: c.highlightInput, gamma: c.midtoneInput || 1, outBlack: c.shadowOutput, outWhite: c.highlightOutput } };
    }
    case 'curves':
      return { type: 'curves', values: { channel: 'rgb', pts: { rgb: curvePoints(a.rgb), r: curvePoints(a.red), g: curvePoints(a.green), b: curvePoints(a.blue) } } };
    case 'hue/saturation': {
      const m = a.master ?? {};
      return { type: 'huesat', values: { hue: m.hue ?? 0, sat: m.saturation ?? 0, light: m.lightness ?? 0 } };
    }
    case 'invert':
      return { type: 'invert', values: {} };
    default:
      return null;
  }
}

function adjustmentToPsd({ type, values: v }) {
  const pts = (p) => p.map(([input, output]) => ({ input, output }));
  switch (type) {
    case 'brightness': return { type: 'brightness/contrast', brightness: v.brightness, contrast: v.contrast, useLegacy: true };
    case 'levels': return { type: 'levels', rgb: { shadowInput: v.inBlack, highlightInput: v.inWhite, shadowOutput: v.outBlack, highlightOutput: v.outWhite, midtoneInput: v.gamma } };
    case 'curves': return { type: 'curves', rgb: pts(v.pts.rgb), red: pts(v.pts.r), green: pts(v.pts.g), blue: pts(v.pts.b) };
    case 'huesat': {
      const ch = (hue, saturation, lightness) => ({ a: 0, b: 0, c: 0, d: 0, hue, saturation, lightness });
      return { type: 'hue/saturation', master: ch(v.hue, v.sat, v.light) };
    }
    case 'invert': return { type: 'invert' };
    case 'vibrance': return { type: 'vibrance', vibrance: v.vibrance, saturation: v.saturation };
    case 'exposure': return { type: 'exposure', exposure: v.exposure, offset: v.offset / 100, gamma: v.gamma };
    case 'threshold': return { type: 'threshold', level: v.level };
    case 'posterize': return { type: 'posterize', levels: v.levels };
    case 'blackwhite': return { type: 'black & white', reds: v.reds, yellows: v.yellows, greens: v.greens, cyans: v.cyans, blues: v.blues, magentas: v.magentas, useTint: !!v.tint };
    default: return null; // Looks, Color Lookup, Color Balance, Photo Filter, Gradient Map aren't written to PSD
  }
}

/* ---------------- export ---------------- */

const pct = (v) => Math.max(0, Math.min(1, v / 100));
const rgb = ([r, g, b]) => ({ r, g, b });

function effectsFor(fx) {
  if (!fx) return undefined;
  const out = {};
  const { shadow: s, glow: g, stroke: k, overlay: o } = fx;
  if (s?.on) out.dropShadow = [{ enabled: true, present: true, showInDialog: true, color: rgb(s.color), opacity: pct(s.opacity), angle: s.angle, useGlobalLight: false, distance: { units: 'Pixels', value: s.distance }, choke: { units: 'Pixels', value: s.spread }, size: { units: 'Pixels', value: s.size }, blendMode: 'multiply' }];
  if (g?.on) out.outerGlow = { enabled: true, present: true, showInDialog: true, color: rgb(g.color), opacity: pct(g.opacity), choke: { units: 'Pixels', value: g.spread }, size: { units: 'Pixels', value: g.size }, blendMode: 'screen' };
  if (k?.on) out.stroke = [{ enabled: true, present: true, showInDialog: true, position: k.position, fillType: 'color', color: rgb(k.color), opacity: pct(k.opacity), size: { units: 'Pixels', value: k.size }, blendMode: 'normal' }];
  if (o?.on) out.solidFill = [{ enabled: true, present: true, showInDialog: true, color: rgb(o.color), opacity: pct(o.opacity), blendMode: 'normal' }];
  return Object.keys(out).length ? out : undefined;
}

// Returns the PSD file as a Uint8Array. Call after compositing (engine.outputPixels is the flattened image).
// extras: { content(l) -> {x,y,w,h,data} incl. pixels outside the canvas,
//           smart(l) -> { png: Uint8Array, w, h, corners: [{x,y}×4] } for Smart Objects }
export function exportPsd(engine, layers, extras = {}) {
  exportPsd.skipped = [];
  const { writePsdUint8Array } = psdLib();
  const W = engine.width, H = engine.height;
  const convert = (l) => {
    if (l.kind === 'group') {
      const g = { name: l.name, hidden: !l.visible, opacity: l.opacity, blendMode: TO_PSD[BLEND_MODES[l.blend][0]] ?? 'pass through', opened: !l.collapsed, children: l.children.map(convert).filter(Boolean) };
      if (l.artboard) {
        const a = l.artboard, c = a.bg && a.bg !== 'transparent' ? a.bg : null;
        g.artboard = { rect: { top: a.y, left: a.x, bottom: a.y + a.h, right: a.x + a.w }, guideIndices: [], presetName: '', color: c ? { r: c[0], g: c[1], b: c[2] } : { r: 255, g: 255, b: 255 }, backgroundType: c ? 1 : 0 };
      } else if (l.mask?.has) g.mask = maskFor(l);
      return g;
    }
    if (l.kind === 'adjust') {
      const adjustment = adjustmentToPsd(l.adj);
      if (!adjustment) { exportPsd.skipped.push(l.name); return null; }
      const a = { name: l.name, hidden: !l.visible, opacity: l.opacity, blendMode: 'normal', adjustment };
      if (l.mask?.has) a.mask = maskFor(l);
      return a;
    }
    const full = extras.content?.(l) ?? null; // includes what's outside the canvas
    const b = full ?? engine.layerBounds(l.id);
    const layer = {
      name: l.name,
      hidden: !l.visible,
      opacity: l.opacity,
      blendMode: TO_PSD[BLEND_MODES[l.blend][0]] ?? 'normal',
      left: b?.x ?? 0,
      top: b?.y ?? 0,
    };
    if (b) layer.imageData = { width: b.w, height: b.h, data: full ? full.data : engine.readRect(l.id, b.x, b.y, b.w, b.h) };
    const so = l.smart && extras.smart?.(l);
    if (so) {
      const id = so.id;
      if (!linked.some((f) => f.id === id)) linked.push({ id, name: `${l.name || 'Smart Object'}.png`, type: 'png ', creator: '8BIM', data: so.png });
      layer.placedLayer = { id: crypto.randomUUID(), placed: id, type: 'raster', width: so.w, height: so.h, transform: so.corners.flatMap((p) => [p.x, p.y]) };
    }
    if (l.mask?.has) layer.mask = maskFor(l);
    const effects = effectsFor(l.fx);
    if (effects) layer.effects = effects;
    // Gradient fills, 3D blocks and text on a path have no Photoshop text equivalent: those stay as their pixels
    if (l.text && !(l.text.fill?.type === 'gradient') && !(l.text.extrude?.depth > 0) && !l.text.onPath) {
      const t = l.text;
      const PS_WARPS = { arc: 'arc', arch: 'arch', bulge: 'bulge', flag: 'flag', wave: 'wave', rise: 'rise', fish: 'fish', squeeze: 'squeeze', inflate: 'inflate' };
      layer.text = {
        text: t.content.replace(/\n/g, '\r'),
        transform: [1, 0, 0, 1, t.x, t.y],
        style: {
          font: { name: psFontName(t.font) }, fontSize: t.size, fauxBold: t.bold, fauxItalic: t.italic, fillColor: rgb(t.color),
          ...(t.tracking ? { tracking: t.tracking } : {}), ...(t.leading ? { autoLeading: false, leading: (t.size * t.leading) / 100 } : {}),
          ...(t.underline ? { underline: true } : {}), ...(t.strike ? { strikethrough: true } : {}), ...(t.caps ? { fontCaps: 2 } : {}),
        },
        paragraphStyle: { justification: t.align },
        ...(t.warp?.style && PS_WARPS[t.warp.style] ? { warp: { style: PS_WARPS[t.warp.style], value: t.warp.bend, perspective: 0, perspectiveOther: 0, rotate: 'horizontal' } } : {}),
      };
    }
    return layer;
  };
  const maskFor = (l) => {
    const plane = engine.readMaskPlane(l.id), data = new Uint8ClampedArray(W * H * 4);
    for (let i = 0; i < W * H; i++) { const v = plane[i]; data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = v; data[i * 4 + 3] = 255; }
    return { left: 0, top: 0, right: W, bottom: H, defaultColor: l.mask.fill, disabled: !l.mask.on, imageData: { width: W, height: H, data } };
  };
  const linked = [];
  const children = layers.map(convert).filter(Boolean);
  const composite = { width: W, height: H, data: new Uint8ClampedArray(engine.outputPixels()) };
  const psd = { width: W, height: H, imageData: composite, children };
  if (linked.length) psd.linkedFiles = linked;
  try {
    return writePsdUint8Array(psd, { generateThumbnail: false });
  } catch (err) {
    if (linked.length) { // Smart Objects are the next most fragile: keep them as pixels
      const unplace = (list) => list.forEach((c) => { delete c.placedLayer; if (c.children) unplace(c.children); });
      unplace(children);
      delete psd.linkedFiles;
      try { return writePsdUint8Array(psd, { generateThumbnail: false }); } catch { /* fall through */ }
    }
    // Text engine data is the most fragile part; fall back to plain pixel layers for text.
    const strip = (list) => list.forEach((c) => { delete c.text; if (c.children) strip(c.children); });
    strip(children);
    return writePsdUint8Array(psd, { generateThumbnail: false });
  }
}
