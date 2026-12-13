// Sky Replacement: find the sky in a photo and paint new ones.
// Pure functions (no DOM except the sky painter, which takes a 2D context).

// Finds the sky in a small copy of the image (w × h RGBA). Returns Uint8Array w*h (255 = sky).
// The sky is what's smooth, bright-ish and joined to the top edge; clouds inside it count too.
export function detectSky(rgba, w, h) {
  const n = w * h, L = new Float32Array(n);
  for (let i = 0; i < n; i++) L[i] = (0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2]) / 255;
  // local detail: Sobel gradient of brightness
  const G = new Float32Array(n);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    const gx = L[i - w + 1] + 2 * L[i + 1] + L[i + w + 1] - L[i - w - 1] - 2 * L[i - 1] - L[i + w - 1];
    const gy = L[i + w - 1] + 2 * L[i + w] + L[i + w + 1] - L[i - w - 1] - 2 * L[i - w] - L[i - w + 1];
    G[i] = Math.hypot(gx, gy);
  }
  // averaged over a small window, so foliage and texture read as busy even where one pixel is flat
  boxMean(G, w, h, Math.max(1, Math.round(Math.max(w, h) / 160)));
  // the sky's colour, from the smooth part of the top rows
  const seeds = [];
  const rows = Math.max(1, Math.round(h * 0.04));
  for (let y = 0; y < rows; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (G[i] < 0.12 && L[i] > 0.18) seeds.push(i);
  }
  const sky = new Uint8Array(n);
  if (seeds.length < w * rows * 0.35) return sky; // the top of the picture isn't sky
  let mr = 0, mg = 0, mb = 0;
  for (const i of seeds) { mr += rgba[i * 4]; mg += rgba[i * 4 + 1]; mb += rgba[i * 4 + 2]; }
  mr /= seeds.length; mg /= seeds.length; mb /= seeds.length;
  const skyLike = (i) => {
    if (G[i] > 0.22 || L[i] < 0.14) return false;
    const r = rgba[i * 4], g = rgba[i * 4 + 1], b = rgba[i * 4 + 2];
    const far = Math.hypot(r - mr, g - mg, b - mb) / 255;
    const bluish = b >= r - 8 && b >= g - 20;
    const greyish = Math.max(r, g, b) - Math.min(r, g, b) < 40 && L[i] > 0.45;
    return far < 0.32 || (bluish && L[i] > 0.3) || greyish;
  };
  const q = new Int32Array(n);
  let qh = 0, qt = 0;
  for (const i of seeds) if (skyLike(i)) { sky[i] = 255; q[qt++] = i; }
  while (qh < qt) {
    const i = q[qh++], x = i % w, y = (i / w) | 0;
    const r = rgba[i * 4], g = rgba[i * 4 + 1], b = rgba[i * 4 + 2];
    for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1]) {
      if (j < 0 || sky[j] || !skyLike(j)) continue;
      if (Math.hypot(rgba[j * 4] - r, rgba[j * 4 + 1] - g, rgba[j * 4 + 2] - b) > 34) continue; // an edge
      sky[j] = 255;
      q[qt++] = j;
    }
  }
  // holes inside the sky (clouds, birds) are sky too: anything not reachable from the
  // bottom or the lower sides without crossing sky
  const reach = new Uint8Array(n);
  qh = qt = 0;
  const lowStart = Math.floor(h * 0.25);
  for (let x = 0; x < w; x++) { const i = (h - 1) * w + x; if (!sky[i]) { reach[i] = 1; q[qt++] = i; } }
  for (let y = lowStart; y < h; y++) for (const x of [0, w - 1]) { const i = y * w + x; if (!sky[i] && !reach[i]) { reach[i] = 1; q[qt++] = i; } }
  while (qh < qt) {
    const i = q[qh++], x = i % w, y = (i / w) | 0;
    for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1]) {
      if (j < 0 || reach[j] || sky[j]) continue;
      reach[j] = 1;
      q[qt++] = j;
    }
  }
  for (let i = 0; i < n; i++) if (!reach[i]) sky[i] = 255;
  return sky;
}

function boxMean(a, w, h, r) {
  const S = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) { row += a[y * w + x]; S[(y + 1) * (w + 1) + x + 1] = S[y * (w + 1) + x + 1] + row; }
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const x0 = Math.max(0, x - r), y0 = Math.max(0, y - r), x1 = Math.min(w, x + r + 1), y1 = Math.min(h, y + r + 1);
    a[y * w + x] = (S[y1 * (w + 1) + x1] - S[y0 * (w + 1) + x1] - S[y1 * (w + 1) + x0] + S[y0 * (w + 1) + x0]) / ((x1 - x0) * (y1 - y0));
  }
}

// The lowest row with any sky in it (or -1).
export function skyBottom(mask, w, h) {
  for (let y = h - 1; y >= 0; y--) for (let x = 0; x < w; x++) if (mask[y * w + x]) return y;
  return -1;
}

export const SKIES = [
  { id: 'blue', name: 'Clear Blue', stops: [[0, '#2f6fc4'], [0.6, '#6aa5e3'], [1, '#bcdcf6']], clouds: 0.35, light: '#bcd8f5' },
  { id: 'golden', name: 'Golden Hour', stops: [[0, '#3d6db0'], [0.45, '#e9b77a'], [1, '#ffd79a']], clouds: 0.3, light: '#ffc27a' },
  { id: 'sunset', name: 'Sunset', stops: [[0, '#2b2d6e'], [0.35, '#b2487a'], [0.7, '#f27d4a'], [1, '#ffc46b']], clouds: 0.25, light: '#ff9a5a' },
  { id: 'dusk', name: 'Dusk', stops: [[0, '#0f1637'], [0.55, '#3c3f86'], [1, '#c07c9a']], clouds: 0.1, light: '#7d72b8' },
  { id: 'night', name: 'Night Stars', stops: [[0, '#04060f'], [0.7, '#0d1838'], [1, '#1d2d55']], clouds: 0, stars: true, light: '#30407a' },
  { id: 'overcast', name: 'Overcast', stops: [[0, '#8f979f'], [1, '#d4d8dc']], clouds: 0.8, cloudTone: 0.9, light: '#c4c9ce' },
];

// Paints a procedural sky (w × h) into ctx.
export function paintSky(ctx, w, h, sky, seed = 1) {
  const g = ctx.createLinearGradient(0, 0, 0, h);
  for (const [t, c] of sky.stops) g.addColorStop(t, c);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  let s = seed >>> 0 || 1;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  if (sky.stars) {
    const count = Math.round((w * h) / 1800);
    for (let i = 0; i < count; i++) {
      const x = rnd() * w, y = rnd() * h * 0.9, r = rnd() < 0.08 ? 1.4 : 0.6 + rnd() * 0.5;
      ctx.globalAlpha = 0.35 + rnd() * 0.65 * (1 - y / h);
      ctx.fillStyle = '#fff';
      ctx.beginPath(); ctx.arc(x, y, r * Math.max(1, w / 1600), 0, Math.PI * 2); ctx.fill();
    }
    ctx.globalAlpha = 1;
  }
  if (sky.clouds) {
    // soft clouds: lots of faint blurred ellipses in horizontal bands
    const tone = sky.cloudTone ?? 1, count = Math.round(40 * sky.clouds * Math.max(1, w / 800));
    ctx.save();
    ctx.filter = `blur(${Math.max(4, Math.round(w / 90))}px)`;
    for (let i = 0; i < count; i++) {
      const cy = h * (0.1 + rnd() * 0.75), cx = rnd() * w, rw = w * (0.08 + rnd() * 0.22), rh = rw * (0.12 + rnd() * 0.18);
      const v = Math.round(255 * tone - rnd() * 30);
      ctx.fillStyle = `rgba(${v},${v},${Math.min(255, v + 6)},${0.18 + rnd() * 0.3})`;
      for (let k = 0; k < 4; k++) {
        ctx.beginPath();
        ctx.ellipse(cx + (rnd() - 0.5) * rw, cy + (rnd() - 0.5) * rh, rw * (0.3 + rnd() * 0.4), rh * (0.6 + rnd() * 0.5), 0, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
  }
}

// Cover-fit a source size into a box (like CSS object-fit: cover), anchored at the bottom.
export function coverRect(sw, sh, bw, bh) {
  const k = Math.max(bw / sw, bh / sh), w = sw * k, h = sh * k;
  return { x: (bw - w) / 2, y: bh - h, w, h };
}
