// One-click effects for the Looks & Effects gallery.
//
// Each effect builds its result on a scratch copy of the layer (so the original
// stays untouched until it's blended in with the Intensity slider). Recipes only
// use the engine, so the same code renders the gallery thumbnails on a small
// preview engine and the real thing on the document.

import { FILTER } from './engine.js';
import { makeCube, vibrance, gradientMap, posterizeLuma } from './colorcube.js';

const B = { normal: 0, multiply: 1, screen: 2, overlay: 3, softLight: 9, colorDodge: 6, color: 16, linearDodge: 12 };

const lut1 = (f) => { // per-channel table from f(0..1) -> 0..1
  const t = new Uint8Array(768);
  for (let c = 0; c < 3; c++) for (let i = 0; i < 256; i++) t[c * 256 + i] = Math.round(Math.min(1, Math.max(0, f(i / 255))) * 255);
  return t;
};
const invert = lut1((x) => 1 - x);
const posterize = (levels) => lut1((x) => Math.round(x * (levels - 1)) / (levels - 1));
const levels = (lo, hi, gamma = 1) => lut1((x) => Math.pow(Math.min(1, Math.max(0, (x - lo) / (hi - lo))), 1 / gamma));

// A scratch copy of layer `id` (not in the document's layer list).
function dup(e, id) { return e.scratchCopy(id); }
// Combine `top` onto `base` with a blend mode, then throw `top` away.
function mergeOnto(e, base, top, blend, opacity = 1) {
  e.setBlend(top, blend);
  e.setOpacity(top, opacity);
  e.mergeInto(base, [base, top]);
  e.destroyLayer(top);
}
const sizeOf = (e) => Math.max(e.width, e.height);

export const EFFECTS = [
  { id: 'vignette', name: 'Vignette', group: 'Light', amount: 70,
    build: async (e, id) => { const t = dup(e, id); await e.filterAsync(t, FILTER.vignette, [75, 35, 55]); return t; } },
  { id: 'glow', name: 'Soft Glow', group: 'Light', amount: 70,
    build: async (e, id) => {
      const t = dup(e, id), g = dup(e, id);
      await e.blurAsync(g, Math.max(2, sizeOf(e) * 0.012));
      e.applyLut(g, levels(0.05, 0.9, 1.2));
      mergeOnto(e, t, g, B.screen, 0.55);
      return t;
    } },
  { id: 'dreamy', name: 'Dreamy', group: 'Light', amount: 75,
    build: async (e, id) => {
      const t = dup(e, id), g = dup(e, id);
      await e.blurAsync(g, Math.max(3, sizeOf(e) * 0.02));
      mergeOnto(e, t, g, B.softLight, 0.9);
      e.applyLut3(t, ...cube((r, g2, b) => [r * 1.04 + 0.03, g2 * 1.01 + 0.03, b * 0.97 + 0.04]));
      return t;
    } },
  { id: 'hdr', name: 'HDR Detail', group: 'Light', amount: 70,
    build: async (e, id) => {
      const t = dup(e, id);
      await e.blurAsync(t, Math.max(4, sizeOf(e) * 0.02), 0.6, 0); // big-radius unsharp = local contrast
      e.applyLut3(t, ...cube(vibrance({ vibrance: 35, saturation: 5 })));
      return t;
    } },
  { id: 'tiltshift', name: 'Tilt-Shift', group: 'Blur', amount: 100,
    shape: (e) => ({ band: [e.height * 0.55, e.height * 0.1, e.height * 0.22, 0] }),
    build: async (e, id) => {
      const t = dup(e, id);
      await e.blurAsync(t, Math.max(2, sizeOf(e) * 0.006));
      e.applyLut3(t, ...cube(vibrance({ vibrance: 25, saturation: 10 })));
      return t;
    } },
  { id: 'focus', name: 'Center Focus', group: 'Blur', amount: 100,
    shape: (e) => ({ ellipse: [e.width / 2, e.height / 2, e.width * 0.28, e.height * 0.32, 0.9] }),
    build: async (e, id) => { const t = dup(e, id); await e.blurAsync(t, Math.max(2, sizeOf(e) * 0.008)); return t; } },
  { id: 'zoom', name: 'Zoom Burst', group: 'Blur', amount: 80,
    shape: (e) => ({ ellipse: [e.width / 2, e.height / 2, e.width * 0.12, e.height * 0.12, 1.5] }),
    build: async (e, id) => { const t = dup(e, id); await e.filterAsync(t, FILTER.radial, [35, 1, 0.5, 0.5]); return t; } },
  { id: 'oil', name: 'Oil Painting', group: 'Art', amount: 100,
    build: async (e, id) => {
      const t = dup(e, id);
      await e.filterAsync(t, FILTER.oil, [Math.max(2, Math.round(sizeOf(e) / 300))]);
      e.applyLut3(t, ...cube(vibrance({ vibrance: 20, saturation: 10 })));
      return t;
    } },
  { id: 'watercolor', name: 'Watercolor', group: 'Art', amount: 100,
    build: async (e, id) => {
      const t = dup(e, id);
      await e.filterAsync(t, FILTER.surface, [Math.max(3, Math.round(sizeOf(e) / 160)), 50]);
      await e.filterAsync(t, FILTER.median, [Math.max(1, Math.round(sizeOf(e) / 400))]);
      const edges = dup(e, t);
      await e.filterAsync(edges, FILTER.edges, []);
      e.hueSaturation(edges, 0, -100, 0);
      e.applyLut(edges, levels(0.3, 1));
      mergeOnto(e, t, edges, B.multiply, 0.45);
      e.applyLut3(t, ...cube((r, g, b) => [0.06 + r * 0.92, 0.06 + g * 0.92, 0.05 + b * 0.92]));
      return t;
    } },
  { id: 'cartoon', name: 'Cartoon', group: 'Art', amount: 100,
    build: async (e, id) => {
      const t = dup(e, id);
      const r = Math.max(2, Math.round(sizeOf(e) / 220));
      await e.filterAsync(t, FILTER.surface, [r, 40]);
      e.applyLut3(t, ...cube(posterizeLuma(7), 65)); // flat bands of light, colors kept
      e.applyLut3(t, ...cube(vibrance({ vibrance: 35, saturation: 15 })));
      const ink = dup(e, id); // outlines from the original's edges
      await e.filterAsync(ink, FILTER.surface, [Math.max(1, Math.round(r / 2)), 25]);
      await e.filterAsync(ink, FILTER.edges, []);
      e.hueSaturation(ink, 0, -100, 0);
      e.applyLut(ink, levels(0.62, 0.95));
      mergeOnto(e, t, ink, B.multiply);
      return t;
    } },
  { id: 'sketch', name: 'Pencil Sketch', group: 'Art', amount: 100,
    build: async (e, id) => {
      const t = dup(e, id);
      e.hueSaturation(t, 0, -100, 0);
      const inv = dup(e, t);
      e.applyLut(inv, invert);
      await e.blurAsync(inv, Math.max(1.5, sizeOf(e) * 0.006));
      mergeOnto(e, t, inv, B.colorDodge);
      e.applyLut(t, levels(0.25, 1, 0.8));
      return t;
    } },
  { id: 'colorsketch', name: 'Color Pencil', group: 'Art', amount: 100,
    build: async (e, id) => {
      const t = await EFFECT.sketch.build(e, id);
      const c = dup(e, id);
      e.applyLut3(c, ...cube(vibrance({ vibrance: 40, saturation: 20 })));
      mergeOnto(e, t, c, B.color, 0.85);
      return t;
    } },
  { id: 'popart', name: 'Pop Art', group: 'Art', amount: 100,
    build: async (e, id) => {
      const t = dup(e, id);
      e.hueSaturation(t, 0, 55, 0);
      e.applyLut(t, levels(0.1, 0.85));
      await e.filterAsync(t, FILTER.halftone, [Math.max(3, Math.round(sizeOf(e) / 160)), 108, 162, 90]);
      return t;
    } },
  { id: 'neon', name: 'Neon Edges', group: 'Art', amount: 100,
    build: async (e, id) => {
      const t = dup(e, id);
      await e.blurAsync(t, Math.max(0.8, sizeOf(e) / 1200));
      await e.filterAsync(t, FILTER.edges, []);
      e.applyLut(t, invert);
      e.applyLut(t, levels(0.04, 0.45, 0.8));
      e.hueSaturation(t, 0, 60, 0);
      const g = dup(e, t);
      await e.blurAsync(g, Math.max(2, sizeOf(e) * 0.006));
      mergeOnto(e, t, g, B.screen);
      return t;
    } },
  { id: 'stained', name: 'Stained Glass', group: 'Art', amount: 100,
    build: async (e, id) => {
      const t = dup(e, id);
      await e.filterAsync(t, FILTER.crystal, [Math.max(6, Math.round(sizeOf(e) / 55)), 7]);
      const lines = dup(e, t);
      await e.filterAsync(lines, FILTER.edges, []);
      e.hueSaturation(lines, 0, -100, 0);
      e.applyLut(lines, levels(0.85, 0.97));
      mergeOnto(e, t, lines, B.multiply);
      e.hueSaturation(t, 0, 25, 0);
      return t;
    } },
  { id: 'pixel', name: 'Pixel Art', group: 'Retro', amount: 100,
    build: async (e, id) => {
      const t = dup(e, id);
      await e.filterAsync(t, FILTER.mosaic, [Math.max(3, Math.round(sizeOf(e) / 64))]);
      e.applyLut(t, posterize(10));
      e.hueSaturation(t, 0, 20, 0);
      return t;
    } },
  { id: 'glitch', name: 'Glitch', group: 'Retro', amount: 100,
    build: async (e, id) => {
      const t = dup(e, id);
      await e.filterAsync(t, FILTER.rgbsplit, [Math.max(2, sizeOf(e) * 0.008), 0, 70, 11]);
      return t;
    } },
  { id: 'chroma', name: 'Chromatic', group: 'Retro', amount: 100,
    build: async (e, id) => { const t = dup(e, id); await e.filterAsync(t, FILTER.rgbsplit, [Math.max(1, sizeOf(e) * 0.003), Math.max(1, sizeOf(e) * 0.0015), 0, 0]); return t; } },
  { id: 'grain', name: 'Film Grain', group: 'Retro', amount: 70,
    build: async (e, id) => {
      const t = dup(e, id);
      await e.filterAsync(t, FILTER.noise, [9, 1, 1, 5]);
      e.applyLut(t, levels(-0.04, 1.02));
      return t;
    } },
  { id: 'vhs', name: 'VHS', group: 'Retro', amount: 100,
    build: async (e, id) => {
      const t = dup(e, id);
      await e.filterAsync(t, FILTER.rgbsplit, [Math.max(1, sizeOf(e) * 0.004), 0, 25, 3]);
      await e.blurAsync(t, Math.max(0.5, sizeOf(e) / 1600));
      await e.filterAsync(t, FILTER.noise, [7, 1, 1, 9]);
      e.applyLut3(t, ...cube((r, g, b) => [0.05 + r * 0.9, 0.04 + g * 0.92, 0.08 + b * 0.85]));
      e.hueSaturation(t, 0, 25, 0);
      return t;
    } },
  { id: 'duotone', name: 'Poster Duotone', group: 'Retro', amount: 100,
    build: async (e, id) => {
      const t = dup(e, id);
      e.applyLut(t, levels(0.15, 0.85));
      e.applyLut3(t, ...cube(gradientMap({ from: '#1b1446', to: '#ff6b5e' })));
      return t;
    } },
];
export const EFFECT = Object.fromEntries(EFFECTS.map((x) => [x.id, x]));

function cube(fn, n) { const c = makeCube(fn, n); return [c.lut, c.n]; }

// Run an effect on layer `id`: build the result on a scratch copy, then blend it in.
export async function applyEffect(e, id, fx, amount = fx.amount) {
  const t = await fx.build(e, id);
  try {
    e.blendFrom(id, t, amount / 100, fx.shape?.(e) ?? null);
  } finally {
    e.destroyLayer(t);
  }
}
