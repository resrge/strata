// Home screen templates: stream screens, overlays, panels, thumbnails, emotes.
//
// Every template is built from real layers — text layers you can retype, shape layers you can
// recolor, gradient fills — so changing the name, title or colors takes seconds.
//
// A layer spec is one of:
//   { k: 'grad', name, c0, c1, from: [x, y], to: [x, y], radial? }   gradient fill (colors as '#rrggbb')
//   { k: 'fill', name, color }
//   { k: 'shape', name, geo, fill?, stroke?: { color, width }, opacity?, fx? }
//        geo: ['rect', x, y, w, h] | ['round', x, y, w, h, r] | ['ellipse', cx, cy, rx, ry]
//             | ['frame', x, y, w, h, thickness, r]  (a rounded ring: webcam frames)
//             | ['poly', cx, cy, r, sides, inset, rotationDeg]
//   { k: 'text', name?, content, x, y, size, font?, bold?, italic?, align?, color, opacity?, fx? }
//   { k: 'empty', name }                       a blank layer to draw on
//   fx: { shadow?: {...}, glow?: {...}, stroke?: {...}, overlay?: {...} } (partial; colors '#rrggbb')

import { rectPath, roundRectPath, ellipsePath, polygonPath, toPath2D } from './paths.js';

export const TEMPLATE_GROUPS = [
  ['stream', 'Stream screens'],
  ['overlay', 'Overlays & alerts'],
  ['channel', 'Channel art'],
  ['emote', 'Emotes & stickers'],
];

const shadow = (o = {}) => ({ shadow: { on: true, color: '#000000', opacity: 55, angle: 90, distance: 6, spread: 0, size: 18, ...o } });
const outline = (color = '#000000', size = 8, o = {}) => ({ stroke: { on: true, color, opacity: 100, size, position: 'outside' }, ...o });

// A full-screen "scene" card: background gradient, soft shapes, big title, subtitle, handle.
function scene(id, name, { title, titleSize = 168, sub, c0, c1, accent, deco = 'circles' }) {
  const W = 1920, H = 1080;
  const decoLayers = deco === 'circles'
    ? [
      { k: 'shape', name: 'Glow circle', geo: ['ellipse', 1620, 170, 420, 420], fill: accent, opacity: 0.18 },
      { k: 'shape', name: 'Glow circle 2', geo: ['ellipse', 260, 930, 330, 330], fill: accent, opacity: 0.12 },
    ]
    : [
      { k: 'shape', name: 'Stripe', geo: ['poly', 1700, 160, 360, 3, 0, 30], fill: accent, opacity: 0.16 },
      { k: 'shape', name: 'Stripe 2', geo: ['poly', 220, 940, 280, 3, 0, -10], fill: accent, opacity: 0.12 },
    ];
  return {
    id, group: 'stream', name, w: W, h: H,
    layers: [
      { k: 'grad', name: 'Background', c0, c1, from: [0, 0], to: [W, H] },
      ...decoLayers,
      { k: 'shape', name: 'Accent line', geo: ['round', 760, 640, 400, 10, 5], fill: accent },
      { k: 'text', content: title, x: 960, y: 560, size: titleSize, font: 'Impact', align: 'center', color: '#ffffff', fx: shadow() },
      { k: 'text', content: sub, x: 960, y: 730, size: 46, font: 'Segoe UI', align: 'center', color: '#e6defa', opacity: 0.9 },
      { k: 'shape', name: 'Handle pill', geo: ['round', 760, 900, 400, 76, 38], fill: '#000000', opacity: 0.35 },
      { k: 'text', content: '@yourname', x: 960, y: 952, size: 38, font: 'Segoe UI', bold: true, align: 'center', color: '#ffffff' },
    ],
  };
}

export const TEMPLATES = [
  scene('starting', 'Starting Soon', { title: 'STARTING SOON', sub: 'grab a drink — we go live in a few minutes', c0: '#1b1035', c1: '#4a1f7a', accent: '#ff4d8d' }),
  scene('brb', 'Be Right Back', { title: 'BE RIGHT BACK', sub: 'stretch, hydrate, don’t go anywhere', c0: '#06262d', c1: '#0f5e66', accent: '#38e0c8', deco: 'tri' }),
  scene('ending', 'Stream Ending', { title: 'THANKS FOR WATCHING', titleSize: 136, sub: 'stream’s over — see you next time', c0: '#2a0f14', c1: '#7a1f2b', accent: '#ffb347' }),
  scene('offline', 'Offline Screen', { title: 'CURRENTLY OFFLINE', sub: 'live Mon · Wed · Fri at 7 PM', c0: '#10131c', c1: '#283149', accent: '#5b8cff', deco: 'tri' }),
  {
    id: 'webcam', group: 'overlay', name: 'Webcam Frame', w: 1280, h: 720, transparent: true,
    layers: [
      { k: 'shape', name: 'Frame', geo: ['frame', 8, 8, 1264, 704, 16, 28], fill: '#a970ff', fx: { glow: { on: true, color: '#a970ff', opacity: 60, spread: 0, size: 22 } } },
      { k: 'shape', name: 'Name tag', geo: ['round', 40, 610, 380, 72, 16], fill: '#18181b', stroke: { color: '#a970ff', width: 4 } },
      { k: 'text', content: 'YOURNAME', x: 230, y: 660, size: 40, font: 'Segoe UI', bold: true, align: 'center', color: '#ffffff' },
    ],
  },
  {
    id: 'alert', group: 'overlay', name: 'Alert Box', w: 900, h: 260, transparent: true,
    layers: [
      { k: 'shape', name: 'Card', geo: ['round', 10, 10, 880, 240, 28], fill: '#18181b', stroke: { color: '#ff4d8d', width: 6 }, fx: shadow({ distance: 8, size: 20 }) },
      { k: 'shape', name: 'Badge', geo: ['ellipse', 130, 130, 76, 76], fill: '#ff4d8d' },
      { k: 'text', content: '♥', x: 130, y: 162, size: 84, font: 'Segoe UI', align: 'center', color: '#ffffff' },
      { k: 'text', content: 'NEW FOLLOWER', x: 240, y: 105, size: 38, font: 'Segoe UI', bold: true, color: '#ff4d8d' },
      { k: 'text', content: 'YourName just followed!', x: 240, y: 185, size: 58, font: 'Segoe UI', bold: true, color: '#ffffff' },
    ],
  },
  {
    id: 'lowerthird', group: 'overlay', name: 'Lower Third', w: 1920, h: 1080, transparent: true,
    layers: [
      { k: 'shape', name: 'Bar', geo: ['round', 80, 850, 900, 130, 20], fill: '#111318', opacity: 0.92, fx: shadow({ distance: 6 }) },
      { k: 'shape', name: 'Accent', geo: ['round', 80, 850, 18, 130, 9], fill: '#38e0c8' },
      { k: 'text', content: 'Your Name', x: 130, y: 912, size: 58, font: 'Segoe UI', bold: true, color: '#ffffff' },
      { k: 'text', content: 'what we’re doing today', x: 132, y: 955, size: 32, font: 'Segoe UI', color: '#9fb3c8' },
    ],
  },
  {
    id: 'panel', group: 'channel', name: 'Twitch Panel', w: 320, h: 100, transparent: true,
    layers: [
      { k: 'shape', name: 'Panel', geo: ['round', 0, 0, 320, 100, 14], fill: '#a970ff' },
      { k: 'shape', name: 'Shine', geo: ['round', 0, 0, 320, 50, 14], fill: '#ffffff', opacity: 0.12 },
      { k: 'text', content: 'ABOUT ME', x: 160, y: 68, size: 48, font: 'Impact', align: 'center', color: '#ffffff', fx: shadow({ distance: 3, size: 6 }) },
    ],
  },
  {
    id: 'thumb', group: 'channel', name: 'YouTube Thumbnail', w: 1280, h: 720,
    layers: [
      { k: 'grad', name: 'Background', c0: '#ff3d3d', c1: '#3d0a52', from: [0, 0], to: [1280, 720] },
      { k: 'empty', name: 'Your photo here' },
      { k: 'shape', name: 'Burst', geo: ['poly', 1040, 360, 330, 14, 0.25, 0], fill: '#ffd400', opacity: 0.9 },
      { k: 'text', content: 'YOUR BIG\nTITLE HERE', x: 60, y: 250, size: 150, font: 'Impact', color: '#ffffff', fx: outline('#000000', 12, shadow({ distance: 10, size: 10, opacity: 70 })) },
      { k: 'text', content: '!!', x: 1040, y: 430, size: 220, font: 'Impact', align: 'center', color: '#e01b24', fx: outline('#000000', 8) },
    ],
  },
  {
    id: 'banner', group: 'channel', name: 'Profile Banner', w: 1200, h: 480,
    layers: [
      { k: 'grad', name: 'Background', c0: '#0f2027', c1: '#2c5364', from: [0, 0], to: [1200, 480] },
      { k: 'shape', name: 'Circle', geo: ['ellipse', 1060, 80, 260, 260], fill: '#38e0c8', opacity: 0.16 },
      { k: 'text', content: 'YOURNAME', x: 600, y: 250, size: 120, font: 'Impact', align: 'center', color: '#ffffff', fx: shadow() },
      { k: 'text', content: 'games · chats · good vibes', x: 600, y: 320, size: 34, font: 'Segoe UI', align: 'center', color: '#c9e7ef' },
    ],
  },
  {
    id: 'square', group: 'channel', name: 'Square Post', w: 1080, h: 1080,
    layers: [
      { k: 'grad', name: 'Background', c0: '#ff9a3d', c1: '#d6246e', from: [0, 0], to: [1080, 1080] },
      { k: 'empty', name: 'Your image here' },
      { k: 'text', content: 'NEW\nVIDEO', x: 540, y: 470, size: 210, font: 'Impact', align: 'center', color: '#ffffff', fx: shadow({ size: 24 }) },
      { k: 'shape', name: 'Button', geo: ['round', 340, 820, 400, 100, 50], fill: '#ffffff' },
      { k: 'text', content: 'link in bio', x: 540, y: 885, size: 44, font: 'Segoe UI', bold: true, align: 'center', color: '#d6246e' },
    ],
  },
  {
    id: 'vertical', group: 'channel', name: 'Clip Cover (9:16)', w: 1080, h: 1920,
    layers: [
      { k: 'grad', name: 'Background', c0: '#141e30', c1: '#243b55', from: [0, 0], to: [0, 1920] },
      { k: 'empty', name: 'Your clip still here' },
      { k: 'text', content: 'WAIT FOR IT…', x: 540, y: 330, size: 150, font: 'Impact', align: 'center', color: '#ffffff', fx: outline('#000000', 10) },
      { k: 'text', content: '@yourname', x: 540, y: 1780, size: 56, font: 'Segoe UI', bold: true, align: 'center', color: '#ffffff', opacity: 0.85 },
    ],
  },
  // Blank emote / sticker canvases (they remember what they're for: Export for Stream picks it)
  { id: 'emote', group: 'emote', name: 'Twitch Emote', w: 448, h: 448, transparent: true, target: 'emote', layers: [{ k: 'empty', name: 'Emote' }] },
  { id: 'animated', group: 'emote', name: 'Animated Emote', w: 224, h: 224, transparent: true, target: 'animated', layers: [{ k: 'empty', name: 'Frame 1' }] },
  { id: 'badge', group: 'emote', name: 'Sub Badge', w: 288, h: 288, transparent: true, target: 'badge', layers: [{ k: 'empty', name: 'Badge' }] },
  { id: 'demoji', group: 'emote', name: 'Discord Emoji', w: 512, h: 512, transparent: true, target: 'dEmoji', layers: [{ k: 'empty', name: 'Emoji' }] },
  { id: 'dsticker', group: 'emote', name: 'Discord Sticker', w: 320, h: 320, transparent: true, target: 'dStickerAnim', layers: [{ k: 'empty', name: 'Frame 1' }] },
];

export const QUICK_SIZES = [
  ['HD 1920 × 1080', 1920, 1080], ['4K 3840 × 2160', 3840, 2160], ['720p 1280 × 720', 1280, 720],
  ['Square 1080', 1080, 1080], ['Vertical 1080 × 1920', 1080, 1920], ['Letter 8.5 × 11 in (300 ppi)', 2550, 3300],
];

export const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

export function geoPath(g) {
  const [kind, ...a] = g;
  switch (kind) {
    case 'rect': return rectPath(...a);
    case 'round': return roundRectPath(...a);
    case 'ellipse': return ellipsePath(...a);
    case 'poly': return polygonPath(a[0], a[1], a[2], a[3], a[4] ?? 0, ((a[5] ?? -90) * Math.PI) / 180);
    case 'frame': {
      const [x, y, w, h, t, r] = a;
      const outer = roundRectPath(x, y, w, h, r), inner = roundRectPath(x + t, y + t, w - 2 * t, h - 2 * t, Math.max(0, r - t));
      return { subpaths: [...outer.subpaths, ...inner.subpaths] };
    }
    default: throw new Error(`Unknown shape ${kind}`);
  }
}

// Text layer properties as the editor keeps them.
export const textProps = (L) => ({
  content: L.content, font: L.font ?? 'Arial', size: L.size, bold: !!L.bold, italic: !!L.italic,
  align: L.align ?? 'left', color: rgb(L.color), x: L.x, y: L.y,
});

// Layer style in the editor's form (colors as [r, g, b]), merged over the defaults.
export function fxFrom(fx, defaults) {
  if (!fx) return null;
  const out = defaults();
  for (const [k, v] of Object.entries(fx)) out[k] = { ...out[k], ...v, ...(v.color ? { color: rgb(v.color) } : {}) };
  return out;
}

/* ---------- Thumbnails (drawn with Canvas 2D; close to, not exactly, the real render) ---------- */

const css = (hex, a = 1) => { const [r, g, b] = rgb(hex); return `rgba(${r},${g},${b},${a})`; };
const fontOf = (L, k) => `${L.italic ? 'italic ' : ''}${L.bold ? 'bold ' : ''}${L.size * k}px "${L.font ?? 'Arial'}", system-ui, sans-serif`;

export function drawTemplatePreview(t, canvas) {
  const k = Math.min(canvas.width / t.w, canvas.height / t.h);
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.save();
  ctx.translate((canvas.width - t.w * k) / 2, (canvas.height - t.h * k) / 2);
  if (t.transparent) { // checkerboard
    const s = 6;
    for (let y = 0; y < t.h * k; y += s) for (let x = 0; x < t.w * k; x += s) {
      ctx.fillStyle = ((x / s + y / s) & 1) ? '#3a3a40' : '#2e2e33';
      ctx.fillRect(x, y, s, s);
    }
  }
  for (const L of t.layers) {
    ctx.save();
    ctx.globalAlpha = L.opacity ?? 1;
    const fx = L.fx ?? {};
    if (fx.shadow) {
      const a = ((fx.shadow.angle ?? 90) * Math.PI) / 180, d = (fx.shadow.distance ?? 6) * k;
      ctx.shadowColor = css(fx.shadow.color ?? '#000000', (fx.shadow.opacity ?? 55) / 100);
      ctx.shadowBlur = (fx.shadow.size ?? 10) * k;
      ctx.shadowOffsetX = -Math.cos(a) * d;
      ctx.shadowOffsetY = Math.sin(a) * d;
    } else if (fx.glow) {
      ctx.shadowColor = css(fx.glow.color, (fx.glow.opacity ?? 75) / 100);
      ctx.shadowBlur = (fx.glow.size ?? 18) * k;
    }
    if (L.k === 'grad') {
      const g = ctx.createLinearGradient(L.from[0] * k, L.from[1] * k, L.to[0] * k, L.to[1] * k);
      g.addColorStop(0, L.c0);
      g.addColorStop(1, L.c1);
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, t.w * k, t.h * k);
    } else if (L.k === 'fill') {
      ctx.fillStyle = L.color;
      ctx.fillRect(0, 0, t.w * k, t.h * k);
    } else if (L.k === 'shape') {
      const p = toPath2D(geoPath(L.geo), (x, y) => [x * k, y * k]);
      if (L.fill) { ctx.fillStyle = L.fill; ctx.fill(p, 'evenodd'); }
      if (L.stroke) { ctx.shadowColor = 'transparent'; ctx.strokeStyle = L.stroke.color; ctx.lineWidth = L.stroke.width * k; ctx.stroke(p); }
    } else if (L.k === 'text') {
      ctx.font = fontOf(L, k);
      ctx.textAlign = L.align ?? 'left';
      ctx.textBaseline = 'alphabetic';
      L.content.split('\n').forEach((line, i) => {
        const y = (L.y + i * L.size * 1.2) * k;
        if (fx.stroke) {
          ctx.lineJoin = 'round';
          ctx.strokeStyle = fx.stroke.color;
          ctx.lineWidth = fx.stroke.size * 2 * k;
          ctx.strokeText(line, L.x * k, y);
          ctx.shadowColor = 'transparent';
        }
        ctx.fillStyle = L.color;
        ctx.fillText(line, L.x * k, y);
      });
    }
    ctx.restore();
  }
  ctx.restore();
}
