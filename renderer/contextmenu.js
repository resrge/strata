// Right-click menus, Photoshop style.
//
// showMenu(x, y, items) opens a menu at client coordinates. An item is one of
//   { label, run, kbd?, disabled?, checked?, hint? }  a command
//   { label, submenu: [items] }                       a submenu (opens on hover or →)
//   { sep: true }                                     a separator
//   { header: 'text' }                                a small heading
//   { custom: (el, close) => void }                   any element (e.g. sliders)
// Falsy entries are skipped, and separators are tidied (no doubles, none at the ends),
// so menus can be built with conditionals inline.
// Keyboard: ↑ ↓ move, → opens a submenu, ← / Esc closes it, Enter runs.

let open = []; // stack of open menu elements (root first)

const CHECK = '<svg viewBox="0 0 16 16"><path d="M3 8.5l3 3 7-7" fill="none" stroke="currentColor" stroke-width="1.8"/></svg>';
const ARROW = '<svg viewBox="0 0 16 16"><path d="M6 3.5l4.5 4.5L6 12.5" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>';

function tidy(items) {
  const out = [];
  for (const it of items) {
    if (!it) continue;
    if (it.sep && (!out.length || out.at(-1).sep)) continue;
    if (it.submenu && !tidy(it.submenu).length) continue;
    out.push(it);
  }
  while (out.length && out.at(-1).sep) out.pop();
  return out;
}

export function closeMenus() {
  for (const m of open) m.remove();
  open = [];
  document.removeEventListener('pointerdown', onOutside, true);
  document.removeEventListener('keydown', onKey, true);
  window.removeEventListener('blur', closeMenus);
  window.removeEventListener('resize', closeMenus);
}

export const menuOpen = () => open.length > 0;

function onOutside(e) {
  if (open.some((m) => m.contains(e.target))) return;
  closeMenus();
}

function buttons(menu) { return [...menu.querySelectorAll(':scope > .cm-item:not(.disabled)')]; }

function focusItem(menu, btn) {
  for (const b of menu.querySelectorAll(':scope > .cm-item')) b.classList.toggle('focus', b === btn);
  menu._focus = btn;
}

function onKey(e) {
  const menu = open.at(-1);
  if (!menu) return;
  const list = buttons(menu), i = list.indexOf(menu._focus);
  const stop = () => { e.preventDefault(); e.stopPropagation(); };
  switch (e.key) {
    case 'ArrowDown': stop(); focusItem(menu, list[(i + 1) % list.length]); break;
    case 'ArrowUp': stop(); focusItem(menu, list[(i - 1 + list.length) % list.length]); break;
    case 'ArrowRight': stop(); if (menu._focus?._sub) openSub(menu, menu._focus, true); break;
    case 'ArrowLeft':
    case 'Escape':
      stop();
      if (open.length > 1) { open.pop().remove(); } else closeMenus();
      break;
    case 'Enter':
    case ' ':
      stop();
      menu._focus?.click();
      break;
    default:
      if (e.key.length === 1 && !e.ctrlKey && !e.metaKey) { // jump to the next item starting with that letter
        const k = e.key.toLowerCase();
        const next = [...list.slice(i + 1), ...list.slice(0, i + 1)].find((b) => b.textContent.trim().toLowerCase().startsWith(k));
        if (next) { stop(); focusItem(menu, next); return; }
      }
      if (!['Shift', 'Control', 'Alt', 'Meta'].includes(e.key) && !e.target.closest?.('.cmenu input')) closeMenus();
  }
}

function place(el, x, y, alt = null) {
  const r = el.getBoundingClientRect(), W = window.innerWidth, H = window.innerHeight;
  let left = x, top = y;
  if (left + r.width > W - 4) left = alt ? alt.x - r.width : W - r.width - 4;
  if (top + r.height > H - 4) top = Math.max(4, H - r.height - 4);
  el.style.left = `${Math.max(4, left)}px`;
  el.style.top = `${Math.max(4, top)}px`;
}

function openSub(menu, btn, focusFirst = false) {
  const depth = open.indexOf(menu);
  while (open.length > depth + 1) open.pop().remove();
  const r = btn.getBoundingClientRect();
  const sub = build(btn._sub, depth + 1);
  place(sub, r.right - 2, r.top - 5, { x: r.left + 2 });
  if (focusFirst) focusItem(sub, buttons(sub)[0]);
}

function build(items, depth) {
  const menu = document.createElement('div');
  menu.className = 'cmenu';
  menu.setAttribute('role', 'menu');
  for (const it of tidy(items)) {
    if (it.sep) { menu.append(Object.assign(document.createElement('div'), { className: 'cm-sep' })); continue; }
    if (it.header) {
      const h = document.createElement('div');
      h.className = 'cm-header';
      h.textContent = it.header;
      menu.append(h);
      continue;
    }
    if (it.custom) {
      const box = document.createElement('div');
      box.className = 'cm-custom';
      it.custom(box, closeMenus);
      menu.append(box);
      continue;
    }
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'cm-item' + (it.disabled ? ' disabled' : '');
    b.setAttribute('role', 'menuitem');
    b.innerHTML = `<i class="cm-check">${it.checked ? CHECK : ''}</i><span class="cm-label"></span>${it.swatch ? `<i class="cm-swatch" style="background:${it.swatch}"></i>` : ''}<kbd>${it.kbd ?? ''}</kbd><i class="cm-arrow">${it.submenu ? ARROW : ''}</i>`;
    b.querySelector('.cm-label').textContent = it.label;
    if (it.hint) b.title = it.hint;
    if (it.submenu) {
      b._sub = it.submenu;
      let timer;
      b.addEventListener('pointerenter', () => { clearTimeout(timer); timer = setTimeout(() => openSub(menu, b), 120); });
      b.addEventListener('pointerleave', () => clearTimeout(timer));
      b.addEventListener('click', () => openSub(menu, b, true));
    } else {
      b.addEventListener('pointerenter', () => {
        const d = open.indexOf(menu);
        while (open.length > d + 1) open.pop().remove(); // leaving a submenu's parent row closes it
      });
      if (!it.disabled) b.addEventListener('click', () => { closeMenus(); it.run?.(); });
    }
    b.addEventListener('pointermove', () => focusItem(menu, it.disabled ? null : b));
    menu.append(b);
  }
  menu.addEventListener('contextmenu', (e) => e.preventDefault());
  document.body.append(menu);
  open[depth] = menu;
  return menu;
}

export function showMenu(x, y, items) {
  closeMenus();
  if (!tidy(items).length) return null;
  const menu = build(items, 0);
  place(menu, x, y);
  menu.tabIndex = -1;
  menu.focus({ preventScroll: true });
  setTimeout(() => document.addEventListener('pointerdown', onOutside, true));
  document.addEventListener('keydown', onKey, true);
  window.addEventListener('blur', closeMenus);
  window.addEventListener('resize', closeMenus);
  return menu;
}

// A labelled slider row for custom menu content (brush size / hardness).
export function sliderRow(box, { label, min, max, value, unit = '', onInput }) {
  const row = document.createElement('label');
  row.className = 'cm-slider';
  row.innerHTML = `<span></span><input type="range"><output></output>`;
  row.firstChild.textContent = label;
  const r = row.querySelector('input'), o = row.querySelector('output');
  Object.assign(r, { min, max, value });
  o.textContent = `${value}${unit}`;
  r.addEventListener('input', () => { o.textContent = `${r.value}${unit}`; onInput(Number(r.value)); });
  box.append(row);
  return r;
}
