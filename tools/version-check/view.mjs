// view.mjs: times opening, jumping, playing and comparing on several versions of Robot360, in turn, on the same visits.
//   node view.mjs --base VERSIONS --data COPY --work SCRATCH --versions old,new --reps 3 --out result.json
//     --run VISIT --previous VISIT_BEFORE_IT --later VISIT_AFTER_IT --master VISIT_WITH_FULL_SIZE_EXPORT
//     [--only viewer|compare] [--port 9400] [--headed] [--channel msedge]
// VERSIONS holds one checkout with node_modules per version. COPY is a copy of a workspace (see prepare.mjs), never the
// team's own. Every run gets a fresh copy of it: videos are linked, everything else is copied.
import { createRequire } from 'node:module'
import { spawn } from 'node:child_process'
import { copyFileSync, existsSync, linkSync, mkdirSync, readdirSync, rmSync, writeFileSync, chmodSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { cpus, totalmem, release } from 'node:os'

const arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i < 0 ? d : process.argv[i + 1] }
const base = resolve(arg('base')), data = resolve(arg('data')), work = resolve(arg('work')), out = resolve(arg('out', 'perf.json'))
const versions = arg('versions', 'prev,cur').split(','), reps = Number(arg('reps', 3)), port0 = Number(arg('port', 9400))
const channel = arg('channel', process.platform === 'win32' ? 'msedge' : 'chrome'), headed = process.argv.includes('--headed')
const playSeconds = Number(arg('play', 8)), jumps = Number(arg('jumps', 24))
const require = createRequire(join(base, versions.at(-1), 'package.json'))
const { chromium } = require('playwright')
const only = arg('only', ''), want = (n) => !only || only.split(',').includes(n)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const RUN = arg('run'), BEFORE = arg('previous'), LATER = arg('later'), MASTER = arg('master')

function copyTree(from, to) {
  mkdirSync(to, { recursive: true })
  for (const e of readdirSync(from, { withFileTypes: true })) {
    const a = join(from, e.name), b = join(to, e.name)
    if (e.isDirectory()) { if (!['x5', 'work', 'robot', 'frontcam', 'rearcam'].includes(e.name)) copyTree(a, b) }
    else if (/\.(insv|lrv|mkv)$/i.test(e.name) || e.name === 'desktop.ini') continue
    else if (/\.mp4$/i.test(e.name)) { try { linkSync(a, b) } catch { copyFileSync(a, b) } }
    else { copyFileSync(a, b); chmodSync(b, 0o666) }
  }
}
async function serve(version, ws, port) {
  rmSync(ws, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); mkdirSync(join(ws, 'home'), { recursive: true }); mkdirSync(join(ws, 'tmp'), { recursive: true })
  copyTree(data, join(ws, 'root')); mkdirSync(join(ws, 'root/feedback'), { recursive: true })
  const t0 = performance.now()
  const child = spawn(process.execPath, ['app.mjs', 'serve', '--port', String(port)], {
    cwd: join(base, version), windowsHide: true,
    env: { ...process.env, R360_PROJECT: join(ws, 'root'), R360_HOME: join(ws, 'home'), R360_FEEDBACK: join(ws, 'root/feedback'), R360_TEMP: join(ws, 'tmp'), R360_OFFLINE: '1', R360_SHARE_TEST: '1' },
  })
  let log = ''; child.stdout.on('data', (b) => (log += b)); child.stderr.on('data', (b) => (log += b))
  const origin = 'http://127.0.0.1:' + port
  while (!log.includes(origin)) { if (performance.now() - t0 > 60000 || child.exitCode !== null) throw new Error(version + ' did not start: ' + log); await sleep(20) }
  return { origin, startMs: performance.now() - t0, stop: () => new Promise((r) => { child.once('exit', r); child.kill() }) }
}
const q = (list, p) => { const s = list.filter(Number.isFinite).sort((a, b) => a - b); return s.length ? Math.round(s[Math.min(s.length - 1, Math.ceil(s.length * p) - 1)] * 10) / 10 : null }
const med = (l) => q(l, 0.5)

async function watchNet(page, box) {
  const c = await page.context().newCDPSession(page); await c.send('Network.enable')
  c.on('Network.loadingFinished', (e) => { box.bytes += e.encodedDataLength; box.requests++ })
  return c
}
async function one(browser, version, port) {
  const m = {}, s = await serve(version, join(work, 'ws-' + version), port)
  m['server start'] = s.startMs
  try {
    // ---- server answers
    for (const [name, url] of [['answer: site data', '/api/site'], ['answer: track', `/run/${RUN}/data/track.js`], ['answer: point cloud', `/run/${RUN}/data/cloud.bin`], ['answer: report', `/report/${RUN}`]]) {
      const t = []; for (let i = 0; i < 12; i++) { const a = performance.now(); const r = await fetch(s.origin + url); await r.arrayBuffer(); if (!r.ok) throw new Error(url + ' ' + r.status); t.push(performance.now() - a) }
      m[name] = med(t)
    }
    { const t = []; for (let i = 0; i < 4; i++) { const a = performance.now(); const r = await fetch(`${s.origin}/run/${MASTER}/still?f=${200 + i * 210}`); await r.arrayBuffer(); if (r.ok) t.push(performance.now() - a) } m['answer: full-size still, first time'] = med(t) }
    const ctx = await browser.newContext({ viewport: { width: 1600, height: 900 } })
    await ctx.addInitScript(() => { window.__long = 0; try { new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__long += Math.max(0, e.duration - 50) }).observe({ type: 'longtask', buffered: true }) } catch {} })
    const newPage = async () => { const p = await ctx.newPage(); p.setDefaultTimeout(45000); return p }
    // ---- Site page
    { const p = await newPage(), box = { bytes: 0, requests: 0 }; await watchNet(p, box); const a = performance.now()
      await p.goto(s.origin + '/'); await p.getByRole('link', { name: 'Open 360' }).first().waitFor(); m['Site opens'] = performance.now() - a
      await p.waitForLoadState('networkidle'); m['Site: downloaded KB'] = box.bytes / 1024; await p.close() }
    if (want('viewer')) {
    // ---- 360 opens, cold then warm
    let p
    for (const kind of ['first time', 'again']) {
      p = await newPage(); const box = { bytes: 0, requests: 0 }; if (kind === 'first time') await watchNet(p, box)
      await p.goto(`${s.origin}/run/${RUN}/`); await p.waitForFunction(() => window.__viewer?.playbackStats().firstVideoMs !== null && window.__viewer.frameReady())
      const st = await p.evaluate(() => ({ ...window.__viewer.playbackStats(), long: window.__long }))
      m[`360 opens ${kind}: preview`] = st.firstPreviewMs; m[`360 opens ${kind}: video`] = st.firstVideoMs; m[`360 opens ${kind}: page frozen`] = st.long
      if (kind === 'first time') { m['360: requests to open'] = box.requests; await p.close() }
    }
    { const link = await newPage(), a = performance.now(); await link.goto(`${s.origin}/run/${LATER}/#at=0,-10,90,0,90`); await link.waitForFunction(() => window.__viewer?.frameReady()); m['360 opens at a shared place'] = performance.now() - a; await link.close() }
    await sleep(600)
    // ---- jumps: the time until the asked frame is drawn
    const jump = await p.evaluate(async (n) => {
      const V = window.__viewer, t = [], bad = []; let x = 7
      for (let i = 0; i < n; i++) {
        x = (x * 16807) % 2147483647; const f = x % (V.N - 2), a = performance.now()
        V.seekFrame(f); while (!(V.frameReady() && V.drawnFrame === f)) { if (performance.now() - a > 15000) { bad.push(f); break } await new Promise((r) => setTimeout(r, 2)) }
        t.push(performance.now() - a); await new Promise((r) => setTimeout(r, 60))
      }
      return { t, bad }
    }, jumps)
    m['360 jump: typical'] = med(jump.t); m['360 jump: slow ones (p95)'] = q(jump.t, 0.95); m['360 jumps that never arrived'] = jump.bad.length
    // ---- play with the plan and cameras shown, turning the view meanwhile
    const play = (rate, turn) => p.evaluate(async ([ms, rate, turn]) => {
      const V = window.__viewer; V.seekFrame(60, { resume: false }); while (!V.frameReady()) await new Promise((r) => setTimeout(r, 5))
      const q0 = V.pv.getVideoPlaybackQuality(); V.setSpeed(rate); window.__long = 0; await V.pv.play()
      await new Promise((r) => setTimeout(r, 500)); const seen = [], t0 = performance.now(), v0 = V.pv.currentTime; let last = -1, lastT = 0, raf = 0, stop = false
      const c = document.querySelector('#pano'), b = c.getBoundingClientRect(); let k = 0
      const ev = (type, x) => c.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 9, button: 0, buttons: 1, pointerType: 'mouse', clientX: x, clientY: b.top + b.height / 2 }))
      if (turn) ev('pointerdown', b.left + b.width / 2)
      await new Promise((done) => { const tick = () => { const now = performance.now(); raf++; if (turn) ev('pointermove', b.left + b.width / 2 + 200 * Math.sin(k++ / 25)); if (V.drawnFrame !== last) { if (last >= 0) seen.push(now - lastT); last = V.drawnFrame; lastT = now } if (now - t0 < ms) requestAnimationFrame(tick); else done() }; requestAnimationFrame(tick) })
      if (turn) ev('pointerup', b.left + b.width / 2)
      const el = (performance.now() - t0) / 1000, q1 = V.pv.getVideoPlaybackQuality(), run = V.pv.currentTime - v0; V.pv.pause(); V.setSpeed(1)
      return { pictures: seen.length / el, gaps: seen, dropped: q1.droppedVideoFrames - q0.droppedVideoFrames, screen: raf / el, speed: run / el, long: window.__long }
    }, [playSeconds * 1000, rate, turn])
    for (const [name, rate, turn] of [['play 1x', 1, false], ['play 1x while turning', 1, true], ['play 4x', 4, false]]) {
      const r = await play(rate, turn)
      m[`360 ${name}: new pictures per second`] = r.pictures; m[`360 ${name}: longest wait for a picture`] = Math.max(...r.gaps, 0); m[`360 ${name}: slow waits (p95)`] = q(r.gaps, 0.95); m[`360 ${name}: speed reached`] = r.speed; m[`360 ${name}: frames dropped by the browser`] = r.dropped; m[`360 ${name}: screen updates per second`] = r.screen
    }
    // ---- point cloud, beside 360 and alone
    { const r = await p.evaluate(async () => { const C = window.__cloud, a = performance.now(); C.setSplit(true); while (!C.points) await new Promise((r) => setTimeout(r, 5)); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); const open = performance.now() - a; const t = []; for (let i = 0; i < 40; i++) { window.__viewer.setView({ az: (i * 4) % 360 }); const b = performance.now(); C.drawNow(); t.push(performance.now() - b) } C.setSplit(false); return { open, t } }).catch((e) => ({ err: e.message }))
      if (r.err) m.notes = (m.notes || '') + 'cloud: ' + r.err; else { m['Cloud beside 360 opens'] = r.open; m['Cloud: draw call'] = med(r.t) } }
    // ---- another date (beside 360: did not exist on 15 December)
    if (await p.locator('#lySplit').count()) { const a = performance.now(); await p.evaluate(() => { document.getElementById('lySplit').click() }); await p.click('#lySpDate'); await p.waitForFunction(() => window.__dateSplit?.on); await p.waitForFunction(() => { const c = document.getElementById('dsCv'); if (!c || !c.width) return false; const v = [...document.querySelectorAll('video')].filter((x) => x.readyState >= 2 && !x.seeking && /pano/.test(x.currentSrc)); return v.length >= 2 }); m['Another date opens'] = performance.now() - a
      const r = await p.evaluate(async (ms) => { const V = window.__viewer, vs = [...document.querySelectorAll('video')].filter((x) => /pano/.test(x.currentSrc)), o = vs.find((v) => v !== V.pv); let seeks = 0; const on = () => seeks++; o.addEventListener('seeking', on); V.togglePlay(); await new Promise((r) => setTimeout(r, 1000)); const q0 = o.getVideoPlaybackQuality(), q1 = V.pv.getVideoPlaybackQuality(), t0 = performance.now(), a0 = V.pv.currentTime; let long = window.__long = 0; await new Promise((r) => setTimeout(r, ms)); const el = (performance.now() - t0) / 1000, e0 = o.getVideoPlaybackQuality(), e1 = V.pv.getVideoPlaybackQuality(); V.pv.pause(); o.removeEventListener('seeking', on); return { seeks, other: (e0.totalVideoFrames - e0.droppedVideoFrames - q0.totalVideoFrames + q0.droppedVideoFrames) / el, main: (e1.totalVideoFrames - e1.droppedVideoFrames - q1.totalVideoFrames + q1.droppedVideoFrames) / el, speed: (V.pv.currentTime - a0) / el } }, playSeconds * 1000)
      m['Another date plays: main pictures per second'] = r.main; m['Another date plays: other pictures per second'] = r.other; m['Another date plays: catch-up jumps'] = r.seeks; m['Another date plays: speed reached'] = r.speed
      await p.click('#dsClose').catch(() => {}) }
    // ---- next date
    { await p.bringToFront(); const a = performance.now(); const nav = p.waitForEvent('framenavigated').catch(() => null); await p.click('#rpPrev'); await nav; await p.waitForFunction((id) => location.pathname.includes(id) && window.__viewer?.frameReady?.(), BEFORE); m['360 date switch'] = performance.now() - a; await p.close() }
    }
    // ---- Compare
    if (want('compare')) { const c = await newPage(), a = performance.now(); await c.goto(`${s.origin}/compare.html?run=${RUN}&stop=2`); await c.waitForFunction(() => { const C = window.__compare; return C && C.panes.every((x) => x.run && x.frame >= 0 && x.ready && !x.video.seeking) }); m['Compare opens'] = performance.now() - a
      const r = await c.evaluate(async ([ms, n]) => {
        const C = window.__compare, st = () => C.state().panes, nap = (t) => new Promise((r) => setTimeout(r, t)), late = []
        const settled = () => C.panes.every((x) => x.video.readyState >= 2 && !x.video.seeking && x.pendingSeek === null && x.vFrame === x.frame)
        // ask the left side for a frame; done when both sides show their own picture of that place
        const go = async (f) => { const L = C.panes[C.view.leader], a = performance.now(); C.view.where = 'route'; C.seekPane(L, f); await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame); while (!settled()) { if (performance.now() - a > 15000) { late.push(f); break } await nap(2) } return performance.now() - a }
        C.setLock(true); C.view.leader = 0
        C.seekPane(C.panes[0], 1e9); const N = C.panes[0].frame, j = []; let x = 11   // it stops at the last frame
        for (let i = 0; i < n; i++) { x = (x * 16807) % 2147483647; j.push(await go(x % N)); await nap(120) }
        await go(150); await nap(500)
        const seeks = [0, 0]; C.panes.forEach((p, i) => p.video.addEventListener('seeking', () => seeks[i]++)); C.togglePlay(); await nap(1500)
        const Q = () => C.panes.map((p) => { const q = p.video.getVideoPlaybackQuality(); return q.totalVideoFrames - q.droppedVideoFrames }), q0 = Q(), t0 = performance.now(), v0 = C.panes.map((p) => p.video.currentTime), gap = [], base = [...seeks]
        while (performance.now() - t0 < ms) { await nap(100); const p = st(); if (p[0].pos && p[1].pos) gap.push(Math.hypot(p[0].pos[0] - p[1].pos[0], p[0].pos[1] - p[1].pos[1])) }
        const el = (performance.now() - t0) / 1000, q1 = Q(), v1 = C.panes.map((p) => p.video.currentTime); C.togglePlay()
        return { j, late: late.length, seeks: seeks.map((v, i) => v - base[i]), fps: q1.map((v, i) => (v - q0[i]) / el), speed: v1.map((v, i) => (v - v0[i]) / el), gap }
      }, [playSeconds * 1000, 12])
      m['Compare jump: typical'] = med(r.j); m['Compare jump: slow ones (p95)'] = q(r.j, 0.95); m['Compare jumps that never arrived'] = r.late; m['Compare plays: left pictures per second'] = r.fps[0]; m['Compare plays: right pictures per second'] = r.fps[1]; m['Compare plays: catch-up jumps'] = r.seeks[0] + r.seeks[1]; m['Compare plays: speed reached'] = r.speed[0]; m['Compare plays: distance between the places, cm (median)'] = med(r.gap.map((g) => g * 100)); m['Compare plays: distance between the places, cm (p95)'] = q(r.gap.map((g) => g * 100), 0.95)
      await c.close() }
    { const r = await newPage(), a = performance.now(); await r.goto(`${s.origin}/report/${RUN}`); await r.waitForLoadState('load'); m['Report opens'] = performance.now() - a; await r.close() }
    await ctx.close()
  } finally { await s.stop() }
  return m
}
const args = process.platform === 'win32' ? ['--autoplay-policy=no-user-gesture-required', '--use-angle=d3d11', '--ignore-gpu-blocklist'] : ['--enable-unsafe-swiftshader', '--autoplay-policy=no-user-gesture-required']
const result = { at: new Date().toISOString(), cpu: cpus()[0].model, cores: cpus().length, memGB: Math.round(totalmem() / 2 ** 30), os: process.platform + ' ' + release(), node: process.version, runs: [] }
const save = () => writeFileSync(out, JSON.stringify(result, null, 1))
for (let r = 0; r < reps; r++) {
  const order = versions.map((_, i) => versions[(i + r) % versions.length]) // each version gets each place in the order
  for (const v of order) {
    const browser = await chromium.launch({ channel, headless: !headed, args })
    if (!result.browser) { result.browser = browser.version(); const p = await browser.newPage(); result.gpu = await p.evaluate(() => { const g = document.createElement('canvas').getContext('webgl2'), e = g?.getExtension('WEBGL_debug_renderer_info'); return e ? g.getParameter(e.UNMASKED_RENDERER_WEBGL) : 'unknown' }); await p.close(); console.log(result.browser, result.gpu) }
    const a = Date.now()
    try { result.runs.push({ version: v, rep: r + 1, m: await one(browser, v, port0 + versions.indexOf(v)) }); console.log(v, 'run', r + 1, Math.round((Date.now() - a) / 1000) + ' s') }
    catch (e) { result.runs.push({ version: v, rep: r + 1, error: String(e.stack || e) }); console.log(v, 'run', r + 1, 'FAILED', e.message) }
    await browser.close(); save()
  }
}
const names = [...new Set(result.runs.flatMap((r) => Object.keys(r.m || {})))].filter((n) => n !== 'notes')
result.table = names.map((n) => [n, ...versions.map((v) => { const l = result.runs.filter((r) => r.version === v && r.m).map((r) => r.m[n]).filter(Number.isFinite); return l.length ? { median: med(l), low: q(l, 0.0001), high: q(l, 1) } : null })])
save()
const w = Math.max(...names.map((n) => n.length))
console.log('\n' + 'middle value (lowest to highest)'.padEnd(w), ...versions.map((v) => v.padStart(24)))
for (const [n, ...c] of result.table) console.log(n.padEnd(w), ...c.map((x) => (x ? `${x.median} (${x.low} to ${x.high})` : '-').padStart(24)))
