// Builds Metrr Studio's app/widgets/strata-subathon.js from Strata's renderer/subathon.js, so a
// Live Subathon in Metrr is drawn by exactly the same generator as in Strata.
//   node tools/build-metrr-subathon.mjs <path to metrr-studio>
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, '..', 'renderer', 'subathon.js'), 'utf8');
const version = JSON.parse(readFileSync(join(here, '..', 'package.json'), 'utf8')).version;
const body = src.replace(/^export (const|function) /gm, '$1 ');

const renderer = `
// Draws a template spec (shapes, text, shadow / glow / stroke) onto a canvas at full size.
function roundRect(ctx, x, y, w, h, r) {
  r = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}
function hexA(h, a = 1) {
  const s = String(h || '#000000').replace('#', '');
  const n = (i) => parseInt(s.slice(i, i + 2), 16) || 0;
  return 'rgba(' + n(0) + ', ' + n(2) + ', ' + n(4) + ', ' + a + ')';
}
function render(spec, canvas) {
  if (canvas.width !== spec.w || canvas.height !== spec.h) { canvas.width = spec.w; canvas.height = spec.h; }
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, spec.w, spec.h);
  for (const L of spec.layers) {
    ctx.save();
    ctx.globalAlpha = L.opacity ?? 1;
    const fx = L.fx || {};
    if (fx.glow && fx.glow.on !== false) { ctx.shadowColor = hexA(fx.glow.color, (fx.glow.opacity ?? 75) / 100); ctx.shadowBlur = fx.glow.size ?? 18; }
    else if (fx.shadow && fx.shadow.on !== false) {
      const a = ((fx.shadow.angle ?? 90) * Math.PI) / 180, d = fx.shadow.distance ?? 6;
      ctx.shadowColor = hexA(fx.shadow.color, (fx.shadow.opacity ?? 55) / 100); ctx.shadowBlur = fx.shadow.size ?? 10;
      ctx.shadowOffsetX = -Math.cos(a) * d; ctx.shadowOffsetY = Math.sin(a) * d;
    }
    if (L.k === 'shape') {
      const g = L.geo;
      if (g[0] === 'round') roundRect(ctx, g[1], g[2], g[3], g[4], g[5] || 0);
      else if (g[0] === 'ellipse') { ctx.beginPath(); ctx.ellipse(g[1], g[2], g[3], g[4], 0, 0, Math.PI * 2); }
      else if (g[0] === 'rect') { ctx.beginPath(); ctx.rect(g[1], g[2], g[3], g[4]); }
      if (L.fill) { ctx.fillStyle = L.fill; ctx.fill(); }
      if (L.stroke) { ctx.shadowColor = 'transparent'; ctx.strokeStyle = L.stroke.color; ctx.lineWidth = L.stroke.width; ctx.stroke(); }
    } else if (L.k === 'text') {
      const fam = L.font === 'system-ui' ? 'system-ui' : '"' + L.font + '", "Segoe UI", system-ui, sans-serif';
      ctx.font = (L.italic ? 'italic ' : '') + (L.bold ? 'bold ' : '') + L.size + 'px ' + fam;
      ctx.textAlign = L.align || 'left';
      ctx.textBaseline = 'alphabetic';
      String(L.content).split('\\n').forEach((line, i) => {
        const y = L.y + i * L.size * 1.2;
        if (fx.stroke && fx.stroke.on !== false) { ctx.lineJoin = 'round'; ctx.strokeStyle = fx.stroke.color; ctx.lineWidth = (fx.stroke.size || 2) * 2; ctx.strokeText(line, L.x, y); ctx.shadowColor = 'transparent'; }
        ctx.fillStyle = L.color;
        ctx.fillText(line, L.x, y);
      });
    }
    ctx.restore();
  }
}
`;

const out = `// GENERATED from Strata ${version} renderer/subathon.js by tools/build-metrr-subathon.mjs — don't edit here.
// Strata's Subathon generator, so a Live Subathon looks exactly like the graphic designed in Strata.
(() => {
${body}
${renderer}
  window.StrataSubathon = { SUB_DEFAULTS, SUB_THEMES, SUB_LAYOUTS, parseGoals, progress, subathonTemplate, render };
})();
`;
const target = join(process.argv[2] || '.', 'app', 'widgets', 'strata-subathon.js');
writeFileSync(target, out);
console.log('wrote', target);
