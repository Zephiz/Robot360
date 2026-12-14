// QA report: one HTML page per session (qa/report.html) with the checks, the numbers behind them and pictures.
import { writeFileSync } from 'node:fs';

const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const ICON = { ok: '✔', warn: '!', fail: '✖', info: 'i' };

// Column widths and wrapping. Also put into reports written before 14 Dec when the site viewer serves them
// (fitReport), so old reports read the same: long results wrap instead of squeezing "What it means" into a strip,
// and every table stays inside the page on a desktop and on a phone.
export const LAYOUT_MARK = '/*r360-qa-layout-2*/';
export const LAYOUT_CSS = LAYOUT_MARK + `
body>table{table-layout:auto}td,th{overflow-wrap:break-word}td.num{white-space:normal}code{overflow-wrap:anywhere}
body>table:first-of-type{table-layout:fixed}body>table:first-of-type th:nth-child(1){width:28px}
body>table:first-of-type th:nth-child(2){width:24%}body>table:first-of-type th:nth-child(3){width:38%}
body>table:nth-of-type(2){table-layout:fixed}body>table:nth-of-type(2) th:nth-child(1){width:22%}body>table:nth-of-type(2) th:nth-child(2){width:40%}
.imgs{grid-template-columns:repeat(auto-fill,minmax(min(320px,100%),1fr))}td.none{color:#5b6475;font-style:italic}
@media (max-width:640px){body{margin:12px auto;padding:0 10px}th,td{padding:5px 6px}
body>table:first-of-type,body>table:first-of-type tbody{display:block}body>table:first-of-type tr:first-child{display:none}
body>table:first-of-type tr{display:grid;grid-template-columns:28px 1fr;border-bottom:1px solid #eef1f5}
body>table:first-of-type td{border:0;padding:3px 6px}body>table:first-of-type td.st{grid-row:span 3}
body>table:first-of-type td:nth-child(2){font-weight:600}body>table:first-of-type td:nth-child(4){color:#5b6475}}`;
const VIEWPORT = '<meta name="viewport" content="width=device-width, initial-scale=1">';

// A report written before the layout fix: add the phone viewport and the column rules. Reports that have them pass through.
export function fitReport(html) {
  if (html.includes(LAYOUT_MARK)) return html;
  if (!/<meta name="viewport"/i.test(html)) html = html.replace(/<meta charset="utf-8">/i, m => m + VIEWPORT);
  return html.includes('</style>') ? html.replace('</style>', () => LAYOUT_CSS + '</style>') : html.replace('</head>', () => '<style>' + LAYOUT_CSS + '</style></head>');
}

export function writeReport(file, { title, when, checks, inputs, sections, images }) {
  const worst = checks.some(c => c.status === 'fail') ? 'fail' : checks.some(c => c.status === 'warn') ? 'warn' : 'ok';
  const verdict = { ok: 'All checks passed', warn: 'Usable, with warnings below', fail: 'Something is wrong - see the failed checks' }[worst];
  const html = `<!doctype html><html><head><meta charset="utf-8">${VIEWPORT}<title>QA - ${esc(title)}</title><style>
body{font:14px/1.45 system-ui,Segoe UI,sans-serif;margin:24px auto;max-width:1100px;padding:0 16px;color:#1d2330;background:#fafbfc}
h1{font-size:22px;margin:0 0 4px}h2{font-size:17px;margin:28px 0 8px;border-bottom:1px solid #dde2ea;padding-bottom:4px}
.sub{color:#5b6475}.verdict{display:inline-block;margin:12px 0;padding:6px 12px;border-radius:8px;font-weight:600}
.v-ok{background:#e3f5e8;color:#16632c}.v-warn{background:#fff3d6;color:#7a5200}.v-fail{background:#fde4e4;color:#8f1d1d}
table{border-collapse:collapse;width:100%;background:#fff;border:1px solid #dde2ea}td,th{padding:6px 9px;border-bottom:1px solid #eef1f5;text-align:left;vertical-align:top}
th{background:#f3f5f8;font-weight:600}.st{width:28px;text-align:center;font-weight:700}.s-ok{color:#1f8a3b}.s-warn{color:#b07800}.s-fail{color:#c62828}.s-info{color:#5b6475}
td.num{font-variant-numeric:tabular-nums;white-space:nowrap}.imgs{display:grid;grid-template-columns:repeat(auto-fill,minmax(320px,1fr));gap:12px}
figure{margin:0;background:#fff;border:1px solid #dde2ea;border-radius:8px;padding:8px}figure img{width:100%;display:block;border-radius:4px}
figcaption{color:#5b6475;font-size:12.5px;margin-top:6px}.wide{grid-column:1/-1}code{background:#eef1f5;padding:1px 4px;border-radius:4px}
${LAYOUT_CSS}</style></head><body>
<h1>${esc(title)}</h1><div class="sub">Processed ${esc(when)}</div>
<div class="verdict v-${worst}">${verdict}</div>
<h2>Checks</h2><table><tr><th></th><th>Check</th><th>Result</th><th>What it means</th></tr>
${checks.map(c => `<tr><td class="st s-${c.status}">${ICON[c.status]}</td><td>${esc(c.name)}</td><td class="num">${esc(c.value)}</td><td>${esc(c.note || '')}</td></tr>`).join('\n')}
</table>
<h2>Inputs</h2><table><tr><th>What</th><th>File</th><th>Details</th></tr>
${inputs.map(i => `<tr><td>${esc(i.what)}</td><td><code>${esc(i.file || 'not found')}</code></td><td>${esc(i.details || '')}</td></tr>`).join('\n')}
</table>
${sections.map(s => `<h2>${esc(s.title)}</h2>${s.text ? `<p>${esc(s.text)}</p>` : ''}${s.rows ? `<table><tr>${s.head.map(h => `<th>${esc(h)}</th>`).join('')}</tr>${s.rows.length ? s.rows.map(r => `<tr>${r.map(v => `<td class="num">${esc(v)}</td>`).join('')}</tr>`).join('') : `<tr><td class="none" colspan="${s.head.length}">None in this run.</td></tr>`}</table>` : ''}`).join('\n')}
<h2>Pictures</h2><div class="imgs">
${images.map(im => `<figure class="${im.wide ? 'wide' : ''}"><img src="${esc(im.src)}" loading="lazy"><figcaption>${esc(im.caption)}</figcaption></figure>`).join('\n')}
</div></body></html>`;
  writeFileSync(file, html);
  return worst;
}
