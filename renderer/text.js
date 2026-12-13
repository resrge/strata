// Text layers: layout, rendering to pixels, and the on-canvas editor.
//
// A text layer keeps its properties ({ content, font, size, bold, italic, align,
// color, x, y }) and its pixels are re-rendered from them whenever they change.
// (x, y) is the anchor: the baseline of the first line, at its left / center /
// right depending on the alignment — like point text in Photoshop.

export const FONTS = [
  'Arial', 'Segoe UI', 'Helvetica', 'Verdana', 'Tahoma', 'Trebuchet MS', 'Calibri',
  'Georgia', 'Times New Roman', 'Garamond', 'Cambria',
  'Courier New', 'Consolas', 'Impact', 'Comic Sans MS', 'system-ui',
];

const LEADING = 1.2;
const family = (f) => (f === 'system-ui' ? 'system-ui' : `"${f}", system-ui, sans-serif`);
export const fontString = (t, scale = 1) =>
  `${t.italic ? 'italic ' : ''}${t.bold ? 'bold ' : ''}${t.size * scale}px ${family(t.font)}`;

let measureCtx = null;
function mctx() {
  measureCtx ??= new OffscreenCanvas(1, 1).getContext('2d');
  return measureCtx;
}

// Layout in document pixels.
export function layoutText(t) {
  const ctx = mctx();
  ctx.font = fontString(t);
  const lines = t.content.split('\n');
  const widths = lines.map((l) => ctx.measureText(l).width);
  const m = ctx.measureText('Hgjy');
  const asc = m.fontBoundingBoxAscent || t.size * 0.8;
  const desc = m.fontBoundingBoxDescent || t.size * 0.25;
  const lh = t.size * LEADING;
  const maxW = Math.max(1, ...widths);
  const left = t.x - (t.align === 'center' ? maxW / 2 : t.align === 'right' ? maxW : 0);
  return { lines, widths, asc, desc, lh, maxW, left, top: t.y - asc, height: (lines.length - 1) * lh + asc + desc };
}

export const textBounds = (t) => {
  const L = layoutText(t);
  return { x: L.left, y: L.top, w: L.maxW, h: L.height };
};

// Render to straight RGBA: { x, y, w, h, data } in document pixels.
export function renderText(t) {
  const L = layoutText(t);
  const pad = Math.ceil(t.size * 0.3) + 2; // room for italic overhang and anti-aliasing
  const x0 = Math.floor(L.left) - pad, y0 = Math.floor(L.top) - pad;
  const fx = L.left - Math.floor(L.left), fy = L.top - Math.floor(L.top);
  const w = Math.ceil(L.maxW + fx) + pad * 2, h = Math.ceil(L.height + fy) + pad * 2;
  const c = new OffscreenCanvas(w, h);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.font = fontString(t);
  ctx.fillStyle = `rgb(${t.color[0]}, ${t.color[1]}, ${t.color[2]})`;
  ctx.textBaseline = 'alphabetic';
  L.lines.forEach((line, i) => {
    const off = t.align === 'center' ? (L.maxW - L.widths[i]) / 2 : t.align === 'right' ? L.maxW - L.widths[i] : 0;
    ctx.fillText(line, pad + fx + off, pad + fy + L.asc + i * L.lh);
  });
  return { x: x0, y: y0, w, h, data: ctx.getImageData(0, 0, w, h).data };
}

export const layerNameFor = (content) => {
  const first = content.split('\n').find((l) => l.trim()) ?? 'Text';
  return first.trim().length > 30 ? `${first.trim().slice(0, 30)}…` : first.trim();
};

/**
 * A textarea laid over the canvas, styled to match the text exactly at the
 * current zoom, so typing looks like typing into the image.
 */
export class TextEditor {
  constructor({ viewport, container, props, onChange, onCommit, onCancel }) {
    this.vp = viewport;
    this.props = props;
    this.onChange = onChange;
    const el = (this.el = document.createElement('textarea'));
    el.className = 'text-editor';
    el.spellcheck = false;
    el.wrap = 'off';
    el.value = props.content;
    el.addEventListener('input', () => {
      this.props.content = el.value;
      this.position();
      onChange?.();
    });
    el.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape') { e.preventDefault(); onCancel(); }
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); onCommit(); }
    });
    container.append(el);
    this.position();
    // Focus after the click that opened us has finished (the canvas would take focus back).
    const focus = () => {
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    };
    focus();
    setTimeout(focus, 0);
  }

  position() {
    const t = this.props, z = this.vp.zoom, el = this.el;
    const L = layoutText({ ...t, content: t.content || ' ' });
    const caret = Math.max(2, t.size * 0.15); // room for the caret after the last character
    const w = (L.maxW + caret) * z, h = L.lines.length * L.lh * z;
    // CSS centers the font's ascent+descent inside each line box; line up the first baseline with y.
    const topDoc = t.y - ((L.lh - (L.asc + L.desc)) / 2 + L.asc);
    const leftDoc = L.left - (t.align === 'center' ? caret / 2 : t.align === 'right' ? caret : 0);
    const s = this.vp.toScreen(leftDoc, topDoc);
    Object.assign(el.style, {
      left: `${s.x}px`,
      top: `${s.y}px`,
      width: `${Math.max(w, 8)}px`,
      height: `${h}px`,
      font: fontString(t, z),
      lineHeight: `${L.lh * z}px`,
      color: `rgb(${t.color[0]}, ${t.color[1]}, ${t.color[2]})`,
      textAlign: t.align,
    });
  }

  destroy() {
    this.el.remove();
  }
}
