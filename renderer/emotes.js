// Twitch emotes and badges, Discord emoji and stickers: the platforms' rules, resizing, and the
// checks run before saving.
//
// Rules (Twitch's emote and badge guidelines, Dec 2026):
//   Emote (standard)   PNG, square. Auto-resize: one file 112–4096 px, under 1 MB.
//                      Manual: 112, 56 and 28 px, each under 1 MB.
//   Emote (animated)   GIF, square, at most 60 frames, no more than 3 flashes a second.
//                      Auto-resize: one file 112–4096 px, 1 MB at most. Manual: 112/56/28, each under 512 KB.
//   Badge              PNG 72, 36 and 18 px, each 25 KB at most.
//   Discord emoji      PNG or GIF, 128 px (Discord shrinks bigger ones), under 256 KB. The file name
//                      becomes the emoji's name: 2–32 letters, numbers or underscores.
//   Discord sticker    PNG, or APNG when animated: exactly 320 × 320, under 512 KB, at most 60 fps.
// Limits use decimal units (1 MB = 1,000,000 bytes) so a file never lands just over Twitch's line.

import { isApng } from './apng.js';

export const KB = 1000;
export const MB = 1000 * 1000;

export const PLATFORMS = { twitch: 'Twitch', discord: 'Discord', youtube: 'YouTube', kick: 'Kick', '7tv': '7TV', bttv: 'BetterTTV' };

const single = () => '';

export const TARGETS = {
  emote: {
    platform: 'twitch', name: 'Emote', animated: false, format: 'png', sizes: [112, 56, 28], suffix: (s) => `_${s}`,
    auto: { min: 112, max: 4096, maxBytes: 1 * MB }, manualMaxBytes: 1 * MB,
  },
  animated: {
    platform: 'twitch', name: 'Animated emote', animated: true, format: 'gif', sizes: [112, 56, 28], suffix: (s) => `_${s}`,
    auto: { min: 112, max: 4096, maxBytes: 1 * MB }, manualMaxBytes: 512 * KB, maxFrames: 60, maxFlashesPerSecond: 3,
  },
  badge: {
    platform: 'twitch', name: 'Sub badge', animated: false, format: 'png', sizes: [72, 36, 18], suffix: (s) => `_${s}`,
    auto: null, manualMaxBytes: 25 * KB,
  },
  dEmoji: {
    platform: 'discord', name: 'Emoji', animated: false, format: 'png', sizes: [128], suffix: single,
    auto: null, manualMaxBytes: 256 * KB, nameRule: 'discord',
  },
  dEmojiAnim: {
    platform: 'discord', name: 'Animated emoji', animated: true, format: 'gif', sizes: [128], suffix: single,
    auto: null, manualMaxBytes: 256 * KB, nameRule: 'discord',
  },
  dSticker: {
    platform: 'discord', name: 'Sticker', animated: false, format: 'png', sizes: [320], suffix: single,
    auto: null, manualMaxBytes: 512 * KB, exact: 320,
  },
  dStickerAnim: {
    platform: 'discord', name: 'Animated sticker', animated: true, format: 'apng', sizes: [320], suffix: single,
    auto: null, manualMaxBytes: 512 * KB, exact: 320, maxFps: 60,
  },
  // YouTube channel-membership emoji: JPEG/PNG/GIF under 1 MB, 48 px preferred up to 480 px;
  // GIFs show as a still. Names are 3–10 letters or numbers.
  ytEmoji: {
    platform: 'youtube', name: 'Channel emoji', animated: false, format: 'png', sizes: [480], suffix: single,
    auto: null, manualMaxBytes: 1000 * KB, nameRule: 'youtube',
  },
  // Kick: one square PNG, or GIF when animated, 500 × 500, under 1 MB.
  kick: {
    platform: 'kick', name: 'Emote', animated: false, format: 'png', sizes: [500], suffix: single,
    auto: null, manualMaxBytes: 1000 * KB,
  },
  kickAnim: {
    platform: 'kick', name: 'Animated emote', animated: true, format: 'gif', sizes: [500], suffix: single,
    auto: null, manualMaxBytes: 1000 * KB,
  },
  // 7TV: PNG, APNG, WebP or GIF up to 1000 × 1000 and 7 MB; it makes the chat sizes itself.
  // Animated ones go out as APNG: full color and soft edges, which GIF can't do.
  '7tv': {
    platform: '7tv', name: 'Emote', animated: false, format: 'png', sizes: [512], suffix: single,
    auto: null, manualMaxBytes: 7000 * KB,
  },
  '7tvAnim': {
    platform: '7tv', name: 'Animated emote', animated: true, format: 'apng', sizes: [256], suffix: single,
    auto: null, manualMaxBytes: 7000 * KB,
  },
  // BetterTTV: PNG, or GIF when animated, 112 × 112 (it shows them at 28 px), under 1 MB.
  bttv: {
    platform: 'bttv', name: 'Emote', animated: false, format: 'png', sizes: [112], suffix: single,
    auto: null, manualMaxBytes: 1000 * KB,
  },
  bttvAnim: {
    platform: 'bttv', name: 'Animated emote', animated: true, format: 'gif', sizes: [112], suffix: single,
    auto: null, manualMaxBytes: 1000 * KB,
  },
};

// Platforms that name the emoji after the file (or have their own naming rule).
export const NAME_RULES = {
  discord: { test: (n) => /^\w{2,32}$/.test(n), hint: '2–32 letters, numbers or underscores', why: 'Discord names the emoji after the file' },
  youtube: { test: (n) => /^[A-Za-z0-9]{3,10}$/.test(n), hint: '3–10 letters or numbers', why: 'YouTube emoji names' },
};

// What to pick first on a platform: its animated target for an animation, else its first still one.
export function defaultTarget(platform, moving) {
  const ids = targetsFor(platform);
  return (moving && ids.find((id) => TARGETS[id].animated)) || ids.find((id) => !TARGETS[id].animated) || ids[0];
}

export const targetsFor = (platform) => Object.entries(TARGETS).filter(([, t]) => t.platform === platform).map(([id]) => id);

// The shortest frame time a target allows (ms): its fps limit, and GIF's 0.02 s floor.
export function minDelay(t) {
  const fps = t.maxFps ? Math.ceil(1000 / t.maxFps) : 0;
  return Math.max(fps, t.format === 'gif' ? 20 : 0);
}

// Merge frames that are too quick into the frame before them, so none is shorter than `min` ms.
// The loop keeps its total length; the dropped frames simply aren't shown.
export function limitFps(frames, min) {
  if (!min) return frames;
  const out = [];
  for (const f of frames) {
    const last = out[out.length - 1];
    if (last && last.delay < min) last.delay += f.delay;
    else out.push({ ...f });
  }
  if (out.length > 1 && out[out.length - 1].delay < min) out[out.length - 2].delay += out.pop().delay;
  return out;
}

// Discord takes an emoji's name from its file name.
export const validEmojiName = (name) => NAME_RULES.discord.test(name);

export const formatBytes = (n) => (n >= MB ? `${(n / MB).toFixed(2)} MB` : n >= KB ? `${(n / KB).toFixed(1)} KB` : `${n} bytes`);

// Pad to a square (transparent, centered). Returns the same image when already square.
export function padSquare(img) {
  if (img.w === img.h) return img;
  const s = Math.max(img.w, img.h), out = new Uint8ClampedArray(s * s * 4);
  const ox = (s - img.w) >> 1, oy = (s - img.h) >> 1;
  for (let y = 0; y < img.h; y++) out.set(img.data.subarray(y * img.w * 4, (y + 1) * img.w * 4), ((oy + y) * s + ox) * 4);
  return { w: s, h: s, data: out };
}

// Resize with area averaging on premultiplied color (clean edges on transparent art, exact for
// 4×/2× reductions). Upscaling falls back to bilinear. sharpen 0..1 crisps small sizes.
export function resizeImage(img, W, H, { sharpen = 0 } = {}) {
  const { w, h, data } = img;
  let out;
  if (W <= w && H <= h) {
    out = new Float32Array(W * H * 4);
    const sx = w / W, sy = h / H;
    for (let Y = 0; Y < H; Y++) {
      const y0 = Y * sy, y1 = y0 + sy;
      for (let X = 0; X < W; X++) {
        const x0 = X * sx, x1 = x0 + sx;
        let r = 0, g = 0, b = 0, a = 0, area = 0;
        for (let y = Math.floor(y0); y < Math.min(h, Math.ceil(y1)); y++) {
          const wy = Math.min(y + 1, y1) - Math.max(y, y0);
          for (let x = Math.floor(x0); x < Math.min(w, Math.ceil(x1)); x++) {
            const wx = Math.min(x + 1, x1) - Math.max(x, x0), wt = wx * wy, i = (y * w + x) * 4, al = data[i + 3] / 255;
            r += data[i] * al * wt; g += data[i + 1] * al * wt; b += data[i + 2] * al * wt; a += al * wt; area += wt;
          }
        }
        const o = (Y * W + X) * 4;
        out[o] = r / area; out[o + 1] = g / area; out[o + 2] = b / area; out[o + 3] = a / area;
      }
    }
  } else {
    out = new Float32Array(W * H * 4);
    for (let Y = 0; Y < H; Y++)
      for (let X = 0; X < W; X++) {
        const fx = Math.max(0, Math.min(w - 1, ((X + 0.5) * w) / W - 0.5)), fy = Math.max(0, Math.min(h - 1, ((Y + 0.5) * h) / H - 0.5));
        const x0 = Math.floor(fx), y0 = Math.floor(fy), x1 = Math.min(w - 1, x0 + 1), y1 = Math.min(h - 1, y0 + 1), tx = fx - x0, ty = fy - y0;
        const o = (Y * W + X) * 4;
        for (const [xx, yy, wt] of [[x0, y0, (1 - tx) * (1 - ty)], [x1, y0, tx * (1 - ty)], [x0, y1, (1 - tx) * ty], [x1, y1, tx * ty]]) {
          const i = (yy * w + xx) * 4, al = data[i + 3] / 255;
          out[o] += data[i] * al * wt; out[o + 1] += data[i + 1] * al * wt; out[o + 2] += data[i + 2] * al * wt; out[o + 3] += al * wt;
        }
      }
  }
  if (sharpen > 0) { // 3×3 unsharp on premultiplied values
    const src = out.slice(), k = sharpen;
    for (let Y = 0; Y < H; Y++)
      for (let X = 0; X < W; X++) {
        const o = (Y * W + X) * 4;
        for (let c = 0; c < 4; c++) {
          let s = 0, n = 0;
          for (let dy = -1; dy <= 1; dy++)
            for (let dx = -1; dx <= 1; dx++) {
              if (!dx && !dy) continue;
              const xx = X + dx, yy = Y + dy;
              if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
              s += src[(yy * W + xx) * 4 + c]; n++;
            }
          out[o + c] = src[o + c] + k * (src[o + c] - s / n);
        }
        out[o + 3] = Math.max(0, Math.min(1, out[o + 3]));
        for (let c = 0; c < 3; c++) out[o + c] = Math.max(0, Math.min(255 * out[o + 3], out[o + c]));
      }
  }
  const res = new Uint8ClampedArray(W * H * 4);
  for (let p = 0; p < W * H; p++) {
    const o = p * 4, a = out[o + 3];
    if (a <= 0.5 / 255) continue;
    res[o] = out[o] / a; res[o + 1] = out[o + 1] / a; res[o + 2] = out[o + 2] / a; res[o + 3] = a * 255;
  }
  return { w: W, h: H, data: res };
}

// Keep at most `max` frames, spread evenly over time; the total length stays the same.
export function reduceFrames(frames, max) {
  const n = frames.length;
  if (n <= max) return frames;
  const keep = [];
  for (let i = 0; i < max; i++) keep.push(Math.floor((i * n) / max));
  return keep.map((k, i) => {
    const end = i + 1 < keep.length ? keep[i + 1] : n;
    let delay = 0;
    for (let j = k; j < end; j++) delay += frames[j].delay;
    return { ...frames[k], delay };
  });
}

// Relative luminance of an RGBA pixel over a background color (0..1).
function lum(d, i, bg) {
  const a = d[i + 3] / 255;
  const lin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  const r = d[i] * a + bg[0] * (1 - a), g = d[i + 1] * a + bg[1] * (1 - a), b = d[i + 2] * a + bg[2] * (1 - a);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/*
 * Flashes per second, after the WCAG general-flash idea: a flash is a pair of opposing
 * brightness changes of at least 10% (with the darker state under 80%) across a large part of
 * the image (here a quarter of it, since an emote is small and seen whole). Measured over
 * Twitch's dark and light chat backgrounds; returns the worst 1-second window.
 */
export function flashesPerSecond(frames, w, h) {
  if (frames.length < 3) return 0;
  let worst = 0;
  for (const bg of [[24, 24, 27], [255, 255, 255]]) {
    const L = frames.map((f) => { const out = new Float32Array(w * h); for (let p = 0; p < w * h; p++) out[p] = lum(f.data, p * 4, bg); return out; });
    const events = []; // { t, dir }
    let t = 0;
    const n = frames.length, loops = 2; // look across the loop point too
    for (let k = 1; k < n * loops; k++) {
      t += frames[(k - 1) % n].delay;
      const a = L[(k - 1) % n], b = L[k % n];
      let up = 0, down = 0;
      for (let p = 0; p < w * h; p++) {
        const d = b[p] - a[p];
        if (Math.abs(d) >= 0.1 && Math.min(a[p], b[p]) < 0.8) { if (d > 0) up++; else down++; }
      }
      const area = w * h * 0.25;
      if (up >= area) events.push({ t, dir: 1 });
      else if (down >= area) events.push({ t, dir: -1 });
    }
    for (let i = 0; i < events.length; i++) {
      let transitions = 0, last = 0; // consecutive changes the same way count once
      for (let j = i; j < events.length && events[j].t - events[i].t < 1000; j++) {
        if (events[j].dir !== last) transitions++;
        last = events[j].dir;
      }
      worst = Math.max(worst, Math.floor(transitions / 2)); // a flash is a pair of opposing changes
    }
  }
  return worst;
}

/*
 * The checks for an export. files: [{ name, size (px), w, h, bytes: Uint8Array }]
 * anim: { frames: [{ delay }], flashes } for animated targets. Returns
 * [{ level: 'ok' | 'warn' | 'fail', text }].
 */
export function checkExport(targetId, mode, files, anim = null) {
  const t = TARGETS[targetId], out = [];
  const add = (level, text) => out.push({ level, text });
  const auto = mode === 'auto' && t.auto;
  for (const f of files) {
    const label = files.length > 1 ? `${f.size} px: ` : '';
    if (f.w !== f.h) add('fail', `${label}not square (${f.w} × ${f.h})`);
    else if (t.exact && f.w !== t.exact) add('fail', `${label}must be exactly ${t.exact} × ${t.exact} (this is ${f.w} × ${f.h})`);
    if (auto && (f.w < t.auto.min || f.w > t.auto.max)) add('fail', `${label}${f.w} px is outside Twitch's ${t.auto.min}–${t.auto.max} px range`);
    const limit = auto ? t.auto.maxBytes : t.manualMaxBytes;
    if (f.bytes.length > limit) add('fail', `${label}${formatBytes(f.bytes.length)} is over the ${formatBytes(limit)} limit`);
    else add('ok', `${label}${formatBytes(f.bytes.length)} of ${formatBytes(limit)}`);
  }
  const fmt = t.format.toUpperCase(), who = PLATFORMS[t.platform];
  const bad = files.filter((f) => !isFormat(f.bytes, t.format));
  if (bad.length) add('fail', `Not saved as ${fmt}`);
  else add('ok', `${fmt}, ${auto ? 'one file for auto-resize' : files.length > 1 ? `${files.length} sizes (${t.sizes.join(', ')})` : `${t.sizes[0]} × ${t.sizes[0]}`}`);
  const rule = NAME_RULES[t.nameRule];
  if (rule && files[0]) {
    const base = files[0].name.replace(/\.[^.]+$/, '');
    if (!rule.test(base)) add('warn', `${rule.why}: "${base}" needs ${rule.hint}`);
    else add('ok', `Emoji name: :${base}:`);
  }
  if (t.animated) {
    const frames = anim?.frames ?? [];
    if (frames.length < 2) add('warn', `Only one frame: this will look like a still ${t.name.toLowerCase().replace('animated ', '')}`);
    if (t.maxFrames) {
      if (frames.length > t.maxFrames) add('fail', `${frames.length} frames — ${who} allows ${t.maxFrames}. Use "Reduce to ${t.maxFrames} frames".`);
      else add('ok', `${frames.length} frame${frames.length === 1 ? '' : 's'} (${t.maxFrames} max)`);
    }
    if (t.maxFps) {
      const fast = frames.filter((f) => f.delay < Math.ceil(1000 / t.maxFps)).length;
      if (fast) add('fail', `${fast} frame${fast === 1 ? ' is' : 's are'} faster than ${t.maxFps} fps — ${who}'s limit. Turn on "Limit to ${t.maxFps} fps".`);
    }
    if (t.format === 'gif') {
      const fast = frames.filter((f) => f.delay < 20).length;
      if (fast) add('fail', `${fast} frame${fast === 1 ? ' is' : 's are'} shorter than 0.02 s — browsers slow those to 0.1 s, so the timing would be wrong`);
      const odd = frames.filter((f) => f.delay >= 20 && f.delay % 10).length;
      if (odd) add('warn', `GIF timing is in 0.01 s steps, so ${odd} frame time${odd === 1 ? ' is' : 's are'} rounded`);
    }
    const total = frames.reduce((s, f) => s + f.delay, 0);
    const peak = frames.length > 1 ? Math.round(1000 / Math.max(1, Math.min(...frames.map((f) => f.delay)))) : 0;
    if (frames.length > 1) add('ok', `${(total / 1000).toFixed(2)} s loop, about ${Math.round((frames.length * 1000) / Math.max(1, total))} fps${peak > Math.round((frames.length * 1000) / Math.max(1, total)) + 1 ? ` (fastest frame ${peak} fps)` : ''}`);
    if (t.maxFlashesPerSecond) {
      if (anim?.flashes > t.maxFlashesPerSecond) add('fail', `Flashes about ${anim.flashes} times a second — ${who} allows ${t.maxFlashesPerSecond}`);
      else if (frames.length > 2) add('ok', 'No rapid flashing');
    }
  }
  const opaque = files.some((f) => f.opaqueCorners);
  if (opaque) add('warn', `The corners are solid: ${t.name.toLowerCase().includes('sticker') ? 'stickers' : t.platform === 'discord' ? 'emoji' : 'emotes'} usually have a transparent background so they sit on any chat color`);
  return out;
}

export function isFormat(bytes, format) {
  if (format === 'png') return bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  if (format === 'gif') return bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46;
  if (format === 'apng') return isApng(bytes);
  return false;
}

// Are all four corner pixels fully opaque? (a hint that the background wasn't removed)
export function opaqueCorners(img) {
  const { w, h, data } = img;
  return [0, w - 1, (h - 1) * w, h * w - 1].every((p) => data[p * 4 + 3] === 255);
}

// File names for a pack: prefix_name_112.png ...
export function fileNameFor(base, targetId, size, mode) {
  const t = TARGETS[targetId];
  const bad = t.platform === 'discord' ? /[^\w]+/g : /[^\w-]+/g; // Discord emoji names: no dashes
  const clean = t.nameRule === 'youtube'
    ? (base || 'emoji').replace(/[^A-Za-z0-9]+/g, '').slice(0, 10) || 'emoji' // YouTube: letters and numbers only
    : (base || 'emote').replace(bad, '_').replace(/^_+|_+$/g, '') || 'emote';
  const ext = t.format === 'apng' ? 'png' : t.format;
  return mode === 'auto' && t.auto ? `${clean}.${ext}` : `${clean}${t.suffix(size)}.${ext}`;
}

// The rectangle Trim to Content crops to. shape: 'square' | 'tight' | a ratio like '16:9'.
export function trimRect(b, shape = 'square', pad = 0) {
  let w = b.w + 2 * pad, h = b.h + 2 * pad;
  if (shape !== 'tight') {
    const [p, q] = shape === 'square' ? [1, 1] : shape.split(':').map(Number);
    const a = p / q;
    if (w / h > a) h = w / a; else w = h * a;
  }
  w = Math.max(1, Math.round(w)); h = Math.max(1, Math.round(h));
  const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
  return { x: Math.round(cx - w / 2), y: Math.round(cy - h / 2), w, h };
}
