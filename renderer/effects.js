// Layer Style dialog: Drop Shadow, Outer Glow, Stroke, Color Overlay.
// Effects are layer properties; the engine re-renders them whenever the
// layer's pixels, mask or style change.

const $ = (s) => document.querySelector(s);

export const DEFAULT_FX = () => ({
  shadow: { on: false, color: [0, 0, 0], opacity: 75, angle: 120, distance: 8, spread: 0, size: 10 },
  glow: { on: false, color: [255, 238, 170], opacity: 75, spread: 0, size: 18 },
  stroke: { on: false, color: [0, 0, 0], opacity: 100, size: 3, position: 'outside' },
  overlay: { on: false, color: [255, 0, 0], opacity: 100 },
});

export const hasEffects = (fx) => !!fx && Object.values(fx).some((e) => e?.on);

const EFFECTS = [
  ['shadow', 'Drop Shadow', [
    ['color', 'Color'], ['opacity', 'Opacity', 0, 100, '%'], ['angle', 'Angle', -180, 180, '°'],
    ['distance', 'Distance', 0, 500, 'px'], ['spread', 'Spread', 0, 100, '%'], ['size', 'Size', 0, 250, 'px'],
  ]],
  ['glow', 'Outer Glow', [
    ['color', 'Color'], ['opacity', 'Opacity', 0, 100, '%'], ['spread', 'Spread', 0, 100, '%'], ['size', 'Size', 0, 250, 'px'],
  ]],
  ['stroke', 'Stroke', [
    ['color', 'Color'], ['opacity', 'Opacity', 0, 100, '%'], ['size', 'Size', 1, 250, 'px'],
    ['position', 'Position', ['outside', 'center', 'inside']],
  ]],
  ['overlay', 'Color Overlay', [['color', 'Color'], ['opacity', 'Opacity', 0, 100, '%']]],
];

const hex = ([r, g, b]) => '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('');
const fromHex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));

/**
 * ctx = { fx (current style or null), onPreview(fx), onDone(ok, fx) }
 */
export function openLayerStyle(ctx) {
  const dlg = $('#fx-dialog');
  const base = DEFAULT_FX();
  const fx = ctx.fx ? Object.fromEntries(Object.keys(base).map((k) => [k, { ...base[k], ...ctx.fx[k] }])) : base;
  let current = EFFECTS.find(([k]) => fx[k].on)?.[0] ?? 'shadow';
  const preview = () => ctx.onPreview(structuredClone(fx));

  const renderList = () => {
    const list = $('#fx-list');
    list.innerHTML = '';
    for (const [key, label] of EFFECTS) {
      const li = document.createElement('li');
      li.className = key === current ? 'on' : '';
      li.innerHTML = `<input type="checkbox" ${fx[key].on ? 'checked' : ''}><span></span>`;
      li.querySelector('span').textContent = label;
      li.querySelector('input').addEventListener('change', (e) => {
        fx[key].on = e.target.checked;
        current = key;
        render();
        preview();
      });
      li.addEventListener('click', (e) => {
        if (e.target.tagName === 'INPUT') return;
        current = key;
        render();
      });
      list.append(li);
    }
  };

  const renderFields = () => {
    const box = $('#fx-fields');
    const [key, label, fields] = EFFECTS.find(([k]) => k === current);
    const e = fx[key];
    box.innerHTML = `<h4>${label}</h4>`;
    for (const [prop, name, a, b, unit] of fields) {
      const row = document.createElement('div');
      row.className = 'field';
      if (prop === 'color') {
        row.innerHTML = `<span class="lbl">${name}</span><input type="color" value="${hex(e.color)}">`;
        row.querySelector('input').addEventListener('input', (ev) => change(prop, fromHex(ev.target.value)));
      } else if (Array.isArray(a)) {
        row.innerHTML = `<span class="lbl">${name}</span><select>${a.map((o) => `<option ${o === e[prop] ? 'selected' : ''} value="${o}">${o[0].toUpperCase() + o.slice(1)}</option>`).join('')}</select>`;
        row.querySelector('select').addEventListener('change', (ev) => change(prop, ev.target.value));
      } else {
        row.innerHTML = `<span class="lbl">${name}${unit ? ` (${unit})` : ''}</span>
          <input type="range" min="${a}" max="${b}" value="${e[prop]}"><input type="number" min="${a}" max="${b}" value="${e[prop]}">`;
        const [range, num] = row.querySelectorAll('input');
        const set = (raw, src) => {
          const v = Math.min(b, Math.max(a, Number(raw)));
          if (Number.isNaN(v)) return;
          if (src !== range) range.value = v;
          if (src !== num) num.value = v;
          change(prop, v);
        };
        range.addEventListener('input', () => set(range.value, range));
        num.addEventListener('input', () => set(num.value, num));
      }
      box.append(row);
    }
  };

  // Touching a setting switches its effect on, like Photoshop.
  const change = (prop, v) => {
    fx[current][prop] = v;
    if (!fx[current].on) {
      fx[current].on = true;
      renderList();
    }
    preview();
  };

  const render = () => { renderList(); renderFields(); };
  render();
  dlg.returnValue = '';
  dlg.showModal();
  dlg.addEventListener('close', function onClose() {
    dlg.removeEventListener('close', onClose);
    ctx.onDone(dlg.returnValue === 'ok', structuredClone(fx));
  });
}
