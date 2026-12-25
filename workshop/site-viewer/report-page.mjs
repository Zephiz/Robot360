// Run reports as they leave the server: with the Robot360 bar, or as one file that works after the server closes.
import { existsSync, statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'

// The downloaded report must work after this server closes. Only embed images the report owns.
export async function portable(page, id, { state, extract }) {
  let bytes = 0
  // Links to this server go; the pins on the plan still lead to their issue.
  page = page
    .replace(/<div class="bar">.*?<\/div>/g, '')
    .replace(/<a\s(?!href="#)[^>]*>(.*?)<\/a>/gs, '$1')
  const plan = state.planOf(state.runs.get(id).R)
  const urls = new Set([...page.matchAll(/<img [^>]*src="([^"]+)"/g)].map((m) => m[1]))
  for (const url of urls) {
    if (url.startsWith('data:')) continue
    const thumb = /^\/thumb\/([^/]+)\/(\d+)\.jpg$/.exec(url)
    const snap = /^\/run\/([^/]+)\/data\/snapshots\/([\w-]{1,64}\.jpg)$/.exec(url)
    const file =
      url === plan.url
        ? plan.file
        : thumb?.[1] === id
          ? await extract(id, +thumb[2], 480)
          : snap?.[1] === id
            ? state.snapFile(state.runs.get(id), snap[2])
            : null
    if (!file || !existsSync(file)) {
      const issue = snap && /#(\d+)/.exec(page.slice(page.indexOf(url)))
      throw new Error(
        issue
          ? `The picture for issue #${issue[1]} is missing. Restore it, or open the issue in the 360 view and use Edit points to take a new one.`
          : 'A picture in this report is missing. Restore it and try again.',
      )
    }
    bytes += statSync(file).size
    if (bytes > 24 * 1024 * 1024)
      throw new Error('Report exceeds 24 MB of evidence. Print it to PDF instead.')
    page = page.replaceAll(
      'src="' + url + '"',
      `src="data:image/${file === plan.file ? 'png' : 'jpeg'};base64,` +
        (await readFile(file)).toString('base64') +
        '"',
    )
  }
  return page.replace(
    '<head>',
    '<head><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; style-src \'unsafe-inline\'">',
  )
}
// A download that would leave evidence out is refused, with the reason and a way back to the report.
export function notReady(id, error) {
  const text = String(error.message || error).replace(/[&<>]/g, (c) => '&#' + c.charCodeAt(0) + ';')
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Offline report not saved</title></head>
<body style="font:16px/1.5 system-ui,sans-serif;margin:60px auto;max-width:520px;padding:0 20px"><h1 style="font-size:20px">Offline report not saved</h1><p>${text}</p><p><a href="/report/${encodeURIComponent(id)}">Back to the report</a></p></body></html>`
}
// The Robot360 bar (viewer-template/nav.js) on a served run report: ‹ Back · Wizard · Site · 360 · Compare · Report,
// top left like every other page. The saved copy in sites\<site>\reports keeps its own row of links instead.
export function withNav(page, id, state, comments) {
  const R = state.site.runs.find((r) => r.id === id)
  if (!R) return page
  const aligned = state.alignmentOf(state.runs.get(id))
  const same = state.site.runs.filter(
      (r) =>
        r.floor === R.floor &&
        r.route === R.route &&
        state.alignmentOf(state.runs.get(r.id)) === aligned,
    ),
    e = encodeURIComponent
  const shared =
    R.stops.find((q) => same.some((r) => r !== R && r.stops.some((p) => p.n === q.n))) || R.stops[0]
  const links = {
    site: {
      href: `/?floor=${e(R.floor)}&run=${e(R.id)}`,
      tip: `${state.site.name}: every run, compare at the stops, issues across runs`,
    },
    360: { href: `/run/${e(R.id)}/`, tip: `${R.label} in the 360 view` },
    compare:
      same.length > 1 && R.stops.length
        ? {
            href: `/compare.html?run=${e(R.id)}&stop=${shared.n}`,
            tip: `${R.label} side by side with another run, at a common stop when possible`,
          }
        : { off: 'Only one run of this route so far: nothing to compare yet' },
  }
  // a white bar across the top like the wizard's: the Robot360 bar on the left, Print on the right (the report's own
  // Print link, moved there); the report's other links are the bar's places, so they are hidden
  const { count, shown } = comments,
    here = '/report/' + e(id)
  const tick = count
    ? `<label title="Also in the download and the print"><input type="checkbox" autocomplete="off"${shown ? ' checked' : ''} onchange="location.replace(location.pathname + (this.checked ? '?comments=1' : ''))"><span><span>Include </span>${count === 1 ? '1 comment' : count + ' comments'}</span></label>`
    : ''
  page = page.replace(
    '<div class="bar">',
    `<div class="bar">${tick}<a class="download" href="${here}.html?offline=1${shown ? '&amp;comments=1' : ''}" title="Includes inspection photos${count && shown ? ' and comments' : ''}. Share only with authorized recipients.">Download offline report</a>`,
  )
  const js = `<script src="/nav.js"></script><script>(() => { if (!window.R360Nav) return; const top = document.createElement('header'); top.className = 'navrow'; document.body.prepend(top);
  R360Nav.mount(top, { page: 'report', theme: 'light', label: () => ${JSON.stringify(R.label).replace(/</g, '\\u003c')}, links: ${JSON.stringify(links).replace(/</g, '\\u003c')} });
  const bar = document.querySelector('.bar'); if (bar) { const g = document.createElement('span'); g.className = 'grow'; top.append(g, bar); } document.body.classList.add('has-nav'); })();
  window.feedbackContext = () => (${JSON.stringify({ site: state.site.name, run: R.id, where: R.label + ' · run report' }).replace(/</g, '\\u003c')});</script><script src="/feedback.js"></script>`
  const css =
    '<link rel="stylesheet" href="/feedback.css"><link rel="stylesheet" href="/nav.css"><style>.navrow { position: sticky; top: 0; z-index: 5; display: flex; align-items: center; gap: 12px; margin: -32px calc(50% - 50vw) 24px; padding: 10px 14px; background: #fff; border-bottom: 1px solid #dde1e8; } .navrow .grow { flex: 1; } .navrow .bar { margin: 0; } .navrow .bar a[href^="javascript"] { background: #1f7a52; border-color: #1f7a52; color: #fff; font-weight: 600; } .navrow .bar a[href^="javascript"]:hover { background: #196644; } .has-nav .bar a:not([href^="javascript"]):not(.download) { display: none; } .navrow .bar a.download { color:#185573; font-weight:600; } .navrow .bar label { display: inline-flex; align-items: center; gap: 6px; white-space: nowrap; min-height: 30px; margin-right: 4px; cursor: pointer; } .navrow .bar input { width: 16px; height: 16px; margin: 0; accent-color: #1f7a52; } .navrow { flex-wrap:wrap; } @media (max-width: 640px) { .navrow { margin-top: -16px; padding: 8px 14px; gap: 8px 10px; } .navrow .bar { display: contents; } } @media (max-width: 389px) { .navrow label span span { display: none; } } @media print { .navrow { display: none; } }</style>'
  return page.replace('</head>', css + '</head>').replace('</body>', js + '</body>')
}
