// QA report: one HTML page per session (qa/report.html) with the checks, the numbers behind them and pictures.
import { writeFileSync } from 'node:fs';

const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const ICON = { ok: '✔', warn: '!', fail: '✖', info: 'i' };

export function writeReport(file, { title, when, checks, inputs, sections, images }) {
  const worst = checks.some(c => c.status === 'fail') ? 'fail' : checks.some(c => c.status === 'warn') ? 'warn' : 'ok';
  const verdict = { ok: 'All checks passed', warn: 'Usable, with warnings below', fail: 'Something is wrong - see the failed checks' }[worst];
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>QA - ${esc(title)}</title><style>
body{font:14px/1.45 system-ui,Segoe UI,sans-serif;margin:24px auto;max-width:1100px;padding:0 16px;color:#1d2330;background:#fafbfc}
h1{font-size:22px;margin:0 0 4px}h2{font-size:17px;margin:28px 0 8px;border-bottom:1px solid #dde2ea;padding-bottom:4px}
.sub{color:#5b6475}.verdict{display:inline-block;margin:12px 0;padding:6px 12px;border-radius:8px;font-weight:600}
.v-ok{background:#e3f5e8;color:#16632c}.v-warn{background:#fff3d6;color:#7a5200}.v-fail{background:#fde4e4;color:#8f1d1d}
table{border-collapse:collapse;width:100%;background:#fff;border:1px solid #dde2ea}td,th{padding:6px 9px;border-bottom:1px solid #eef1f5;text-align:left;vertical-align:top}
th{background:#f3f5f8;font-weight:600}.st{width:28px;text-align:center;font-weight:700}.s-ok{color:#1f8a3b}.s-warn{color:#b07800}.s-fail{color:#c62828}.s-info{color:#5b6475}
td.num{font-variant-numeric:tabular-nums;white-space:nowrap}.imgs{display:grid;grid-template-columns:repeat(auto-fill,minmax(320px,1fr));gap:12px}
figure{margin:0;background:#fff;border:1px solid #dde2ea;border-radius:8px;padding:8px}figure img{width:100%;display:block;border-radius:4px}
figcaption{color:#5b6475;font-size:12.5px;margin-top:6px}.wide{grid-column:1/-1}code{background:#eef1f5;padding:1px 4px;border-radius:4px}
</style></head><body>
<h1>${esc(title)}</h1><div class="sub">Processed ${esc(when)}</div>
<div class="verdict v-${worst}">${verdict}</div>
<h2>Checks</h2><table><tr><th></th><th>Check</th><th>Result</th><th>What it means</th></tr>
${checks.map(c => `<tr><td class="st s-${c.status}">${ICON[c.status]}</td><td>${esc(c.name)}</td><td class="num">${esc(c.value)}</td><td>${esc(c.note || '')}</td></tr>`).join('\n')}
</table>
<h2>Inputs</h2><table><tr><th>What</th><th>File</th><th>Details</th></tr>
${inputs.map(i => `<tr><td>${esc(i.what)}</td><td><code>${esc(i.file || 'not found')}</code></td><td>${esc(i.details || '')}</td></tr>`).join('\n')}
</table>
${sections.map(s => `<h2>${esc(s.title)}</h2>${s.text ? `<p>${esc(s.text)}</p>` : ''}${s.rows ? `<table><tr>${s.head.map(h => `<th>${esc(h)}</th>`).join('')}</tr>${s.rows.map(r => `<tr>${r.map(v => `<td class="num">${esc(v)}</td>`).join('')}</tr>`).join('')}</table>` : ''}`).join('\n')}
<h2>Pictures</h2><div class="imgs">
${images.map(im => `<figure class="${im.wide ? 'wide' : ''}"><img src="${esc(im.src)}" loading="lazy"><figcaption>${esc(im.caption)}</figcaption></figure>`).join('\n')}
</div></body></html>`;
  writeFileSync(file, html);
  return worst;
}
