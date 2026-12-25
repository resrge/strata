// Artboards and Export As: sizes, layout, fitting one artboard's design into another size,
// file names, and a small PDF writer. No engine or DOM here (tests run it in Node).

export const ARTBOARD_PRESETS = [
  ['yt-thumb', 'YouTube Thumbnail', 1280, 720],
  ['short', 'Short / Reel / TikTok', 1080, 1920],
  ['square', 'Square Post', 1080, 1080],
  ['portrait', 'Portrait Post 4:5', 1080, 1350],
  ['hd', 'HD Screen', 1920, 1080],
  ['twitch-panel', 'Twitch Panel', 320, 160],
  ['twitch-banner', 'Twitch Banner', 1200, 480],
  ['offline', 'Offline Screen', 1920, 1080],
  ['x-header', 'X / Twitter Header', 1500, 500],
  ['yt-banner', 'YouTube Banner', 2560, 1440],
  ['discord-banner', 'Discord Banner', 960, 540],
  ['story', 'Story 9:16', 1080, 1920],
];

export const ARTBOARD_GAP = 120;

// Where the next artboard goes: to the right of the others, top-aligned.
export function nextArtboardSpot(boards) {
  if (!boards.length) return { x: 0, y: 0 };
  const right = Math.max(...boards.map((b) => b.x + b.w));
  return { x: right + ARTBOARD_GAP, y: Math.min(...boards.map((b) => b.y)) };
}

// The canvas size that holds every artboard.
export function canvasFor(boards, W = 0, H = 0) {
  return {
    w: Math.max(W, ...boards.map((b) => b.x + b.w)),
    h: Math.max(H, ...boards.map((b) => b.y + b.h)),
  };
}

// Forward affine [a, b, c, d, e, f] taking a design on artboard `from` onto artboard `to`.
//   fit:  everything visible (letterboxed)   fill: covers the new size (edges cropped)
//   width: same width share                  keep: same pixel size, centred
export function fitArtboard(from, to, how = 'fit') {
  const kx = to.w / from.w, ky = to.h / from.h;
  const k = how === 'fill' ? Math.max(kx, ky) : how === 'width' ? kx : how === 'keep' ? 1 : Math.min(kx, ky);
  const fcx = from.x + from.w / 2, fcy = from.y + from.h / 2, tcx = to.x + to.w / 2, tcy = to.y + to.h / 2;
  return [k, 0, 0, k, tcx - k * fcx, tcy - k * fcy];
}

export const applyAffine = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

// Safe, unique file names for a batch export.
export function exportNames(items, ext) {
  const seen = new Map();
  return items.map((it) => {
    const base = String(it.name || 'Artboard').replace(/[<>:"/\\|?*\u0000-\u001f]+/g, '-').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Artboard';
    const n = (seen.get(base.toLowerCase()) ?? 0) + 1;
    seen.set(base.toLowerCase(), n);
    return `${n > 1 ? `${base} ${n}` : base}.${ext}`;
  });
}

export const EXPORT_FORMATS = [
  ['png', 'PNG', 'image/png', false],
  ['jpeg', 'JPG', 'image/jpeg', true],
  ['webp', 'WebP', 'image/webp', true],
  ['avif', 'AVIF', 'image/avif', true],
];
export const extFor = (fmt) => (fmt === 'jpeg' ? 'jpg' : fmt);

export function formatBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`;
  return `${(n / 1048576).toFixed(1)} MB`;
}

/* ---------- PDF: one page per image (JPEG, already encoded) ---------- */

// pages: [{ jpeg: Uint8Array, w, h (pixels), ptW, ptH (page size in points) }]
export function buildPdf(pages, { title = 'Strata', author = '' } = {}) {
  const enc = new TextEncoder();
  const chunks = [];
  const offsets = [];
  let pos = 0;
  const push = (b) => { const u = typeof b === 'string' ? enc.encode(b) : b; chunks.push(u); pos += u.length; };
  const obj = (n, body, stream = null) => {
    offsets[n] = pos;
    push(`${n} 0 obj\n${body}\n`);
    if (stream) { push('stream\n'); push(stream); push('\nendstream\n'); }
    push('endobj\n');
  };
  const esc = (s) => String(s).replace(/[\\()]/g, (c) => `\\${c}`).replace(/[^\x20-\x7e]/g, '?');
  push('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
  const n = pages.length;
  // 1 catalog, 2 pages, 3 info; page i: 4+3i page, 5+3i content, 6+3i image
  const kids = pages.map((_, i) => `${4 + i * 3} 0 R`).join(' ');
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(2, `<< /Type /Pages /Kids [${kids}] /Count ${n} >>`);
  obj(3, `<< /Title (${esc(title)}) /Author (${esc(author)}) /Producer (Strata) >>`);
  pages.forEach((p, i) => {
    const pg = 4 + i * 3, ct = pg + 1, im = pg + 2;
    const W = +p.ptW.toFixed(2), H = +p.ptH.toFixed(2);
    obj(pg, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /XObject << /Im${i} ${im} 0 R >> >> /Contents ${ct} 0 R >>`);
    const content = enc.encode(`q ${W} 0 0 ${H} 0 0 cm /Im${i} Do Q`);
    obj(ct, `<< /Length ${content.length} >>`, content);
    obj(im, `<< /Type /XObject /Subtype /Image /Width ${p.w} /Height ${p.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.jpeg.length} >>`, p.jpeg);
  });
  const xref = pos, count = 4 + n * 3;
  let table = `xref\n0 ${count}\n0000000000 65535 f \n`;
  for (let i = 1; i < count; i++) table += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  push(table);
  push(`trailer\n<< /Size ${count} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  const out = new Uint8Array(pos);
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}
