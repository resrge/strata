// .strata project files.
//
// Layout (the whole file is gzip-compressed):
//   "STRATA01"                8 bytes magic
//   u32 little-endian         length of the JSON header
//   JSON header               { app, version, width, height, tileSize,
//                               layers: [{ name, visible, opacity, blend, tiles: [index…],
//                                          mask?: { on, fill, tiles: [index…] },
//                                          text?: { content, font, size, bold, italic, align, color, x, y },
//                                          fx?: { shadow, glow, stroke, overlay },
//                                          kind?: 'group' | 'adjust', children?: [...], collapsed?, adj? }] }
//   tile data                 for each layer, depth-first in the order the header lists them
//                             (a group before its children): its pixel tiles (tileSize² × 4 bytes RGBA),
//                             then its mask tiles (tileSize² bytes each), then (version 4) its
//                             pixels outside the canvas: off = { x, y, w, h }, w·h·4 bytes RGBA
//
//   smart contents            (version 5) after all layers: for each header.smart entry
//                             { cid, w, h, docLen, … } its w·h·4 bytes RGBA, then docLen bytes
//                             (an embedded .strata document, or nothing)
//
// Version 1 (no masks) and 2 (no groups) files still open.
//
// Empty tiles are simply not stored, so sparse layers stay small.

const MAGIC = 'STRATA01';
const FORMAT_VERSION = 5;

async function gzip(blob) {
  const stream = blob.stream().pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function gunzip(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export const isProjectFile = (name, bytes) =>
  /\.strata$/i.test(name) || (bytes && bytes[0] === 0x1f && bytes[1] === 0x8b);

export async function encodeProject(engine, layers, { paths = [], guides = [], ppi = 72, anim = null, links = [], subathon = null, smart = null, artboards = null } = {}) {
  const tileCount = engine.tileCount;
  const parts = [];
  const header = {
    app: 'Strata',
    version: FORMAT_VERSION,
    width: engine.width,
    height: engine.height,
    tileSize: engine.tileSize,
    layers: [],
    paths, // Paths panel: [{ id, name, path, work }]
    guides, // [{ o: 'v' | 'h', p }] document pixels
    ppi,    // resolution, for rulers in physical units
    anim,   // frame animation: { frames: [{ delay ms, hidden: [layer ids] }], current } or null
    links,  // Strata Link: graphics sent to Metrr Studio / Cutline [{ id, target, name, mode }]
    subathon, // Subathon generator settings, so File › Update Subathon Graphic can rebuild it
    artboards, // [{ id, name, x, y, w, h, bg }] or null
    smart: [], // Smart Object contents (see the layout above)
  };
  const encode = (l) => {
    const entry = { name: l.name, visible: l.visible, opacity: l.opacity, blend: l.blend, tiles: [] };
    if (l.text) entry.text = l.text;
    if (l.shape) entry.shape = l.shape; // { path, fill, stroke } — see paths.js
    if (l.fx) entry.fx = l.fx;
    if (l.kind) entry.kind = l.kind;
    if (l.adj) entry.adj = l.adj;
    if (l.kind === 'group') entry.collapsed = !!l.collapsed;
    if (l.smart) entry.smart = l.smart;
    if (l.artboard) entry.artboard = l.artboard;
    if (l.abBg) entry.abBg = true;
    for (let t = 0; t < tileCount; t++) {
      const data = engine.readTile(l.id, t);
      if (!data) continue;
      entry.tiles.push(t);
      parts.push(data);
    }
    if (l.mask?.has) {
      entry.mask = { on: l.mask.on, fill: l.mask.fill, tiles: [] };
      for (let t = 0; t < tileCount; t++) {
        const data = engine.readMaskTile(l.id, t);
        if (!data) continue;
        entry.mask.tiles.push(t);
        parts.push(data);
      }
    }
    if (l.off) {
      entry.off = { x: l.off.x, y: l.off.y, w: l.off.w, h: l.off.h };
      parts.push(new Uint8Array(l.off.data.buffer, l.off.data.byteOffset, l.off.data.byteLength));
    }
    if (l.children) entry.children = l.children.map(encode); // after this node's own tiles
    return entry;
  };
  header.layers = layers.map(encode);
  // Smart Object contents used by these layers (smart: Map cid -> contents)
  const used = new Set();
  const walkUsed = (list) => { for (const l of list) { if (l.smart) used.add(l.smart.cid); if (l.children) walkUsed(l.children); } };
  walkUsed(layers);
  for (const cid of used) {
    const c = smart?.get(cid);
    if (!c) continue;
    header.smart.push({ cid, w: c.w, h: c.h, name: c.name ?? '', docLen: c.doc?.length ?? 0, docCrop: c.docCrop ?? null });
    parts.push(new Uint8Array(c.data.buffer, c.data.byteOffset, c.data.byteLength));
    if (c.doc?.length) parts.push(c.doc);
  }
  const json = new TextEncoder().encode(JSON.stringify(header));
  const prefix = new Uint8Array(12);
  prefix.set(new TextEncoder().encode(MAGIC), 0);
  new DataView(prefix.buffer).setUint32(8, json.length, true);
  return gzip(new Blob([prefix, json, ...parts]));
}

// Returns { header, readTile(layerIndex, k) } where k indexes header.layers[i].tiles.
export async function decodeProject(fileBytes) {
  let bytes;
  try {
    bytes = await gunzip(fileBytes);
  } catch {
    throw new Error('This is not a Strata project file (or it is damaged).');
  }
  const magic = new TextDecoder().decode(bytes.subarray(0, 8));
  if (magic !== MAGIC) throw new Error('This is not a Strata project file.');
  const len = new DataView(bytes.buffer, bytes.byteOffset).getUint32(8, true);
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(12, 12 + len)));
  if (header.version > FORMAT_VERSION) throw new Error('This file was made by a newer version of Strata.');
  const tileBytes = header.tileSize * header.tileSize * 4;
  const maskBytes = header.tileSize * header.tileSize;
  const offsets = [], maskOffsets = [], offOffsets = [];
  let pos = 12 + len;
  const walk = (list) => {
    for (const l of list) {
      l._i = offsets.length; // index used by readTile / readMaskTile
      offsets.push(pos);
      pos += l.tiles.length * tileBytes;
      maskOffsets.push(pos);
      pos += (l.mask?.tiles.length ?? 0) * maskBytes;
      offOffsets.push(pos);
      if (l.off) pos += l.off.w * l.off.h * 4;
      if (l.children) walk(l.children);
    }
  };
  walk(header.layers);
  const smart = new Map();
  for (const s of header.smart ?? []) {
    const n = s.w * s.h * 4;
    if (pos + n + s.docLen > bytes.length) break;
    smart.set(s.cid, { w: s.w, h: s.h, name: s.name, docCrop: s.docCrop ?? null,
      data: new Uint8ClampedArray(bytes.slice(pos, pos + n).buffer), doc: s.docLen ? bytes.slice(pos + n, pos + n + s.docLen) : null });
    pos += n + s.docLen;
  }
  if (pos > bytes.length) throw new Error('The project file is incomplete.');
  return {
    header,
    smart,
    tileBytes,
    readTile: (i, k) => bytes.subarray(offsets[i] + k * tileBytes, offsets[i] + (k + 1) * tileBytes),
    readMaskTile: (i, k) => bytes.subarray(maskOffsets[i] + k * maskBytes, maskOffsets[i] + (k + 1) * maskBytes),
    // Pixels outside the canvas for header layer i, or null.
    readOff: (i, off) => (off ? { ...off, data: new Uint8ClampedArray(bytes.slice(offOffsets[i], offOffsets[i] + off.w * off.h * 4).buffer) } : null),
  };
}
