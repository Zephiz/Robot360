import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, readFile, writeFile, mkdir, copyFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { serve } from '../server.mjs'
import { lock, library, ingest } from '../core/store.mjs'
import { mobilePath } from '../workshop/lib/mobile-video.mjs'
import { fixture } from './fixtures.mjs'
import { launchBrowser, withServer } from './launch.mjs'
import { writeReport, LAYOUT_CSS } from '../workshop/lib/qa.mjs'

const root = await mkdtemp(join(tmpdir(), 'robot360-browser-')),
  home = join(root, 'library'),
  inbox = join(root, 'sessions')
const release = await lock(home)
const { server, origin } = await serve(home, inbox)
const browser = await launchBrowser()
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
const errors = []
page.on('pageerror', (e) => {
  errors.push(e.message)
  console.error(e.message)
})
page.setDefaultTimeout(10000)
const click = (name) => page.getByRole('button', { name, exact: true }).click()
const visible = (s) => page.locator(s).waitFor({ state: 'visible' })
const videoReady = () =>
  page.waitForFunction(
    () =>
      document.querySelector('video').readyState >= 2 && !document.querySelector('video').seeking,
  )
// Feedback stays usable over every menu, box and dialog a page opens (Hafiz 13 Dec: with Share open, Feedback could
// not be pressed). The press reaches Feedback (the button, or its copy over whatever covers it), the box opens, and
// the menu is still open while marking (so it is in the picture) and after the box closes.
// R360_SHOTS: a folder to save evidence screenshots in (left out, none are taken)
const shot = (p, name) =>
  process.env.R360_SHOTS
    ? p.screenshot({ path: join(process.env.R360_SHOTS, name + '.png') })
    : Promise.resolve()
// The first spot of the bar is ‹ Back when there is a page to go back to, else the Robot360 name, shrunk to the room
// of ‹ Back so the places never move (Hafiz 14 Dec)
async function firstSpot(p) {
  return p.evaluate(() => {
    const back = document.querySelector('#r360Back'),
      brand = document.querySelector('#r360Brand'),
      shown = !back.classList.contains('r360-ghost')
    return {
      back: shown,
      brand: !brand.hidden,
      same:
        shown ||
        Math.abs(brand.getBoundingClientRect().width - back.getBoundingClientRect().width) < 1,
      fits: brand.hidden || brand.scrollWidth <= brand.clientWidth + 1,
      places: Math.round(
        document.querySelector('#r360nav .r360-places').getBoundingClientRect().left -
          document.querySelector('#r360nav').getBoundingClientRect().left,
      ),
    }
  })
}
async function checkRevealDrag(p, selector) {
  const grip = p.locator(selector)
  await grip.waitFor({ state: 'visible' })
  const line = selector === '#dsHandle' ? p.locator('.ds-div') : grip
  const box = await line.boundingBox()
  const x = box.x + box.width / 2 + 19
  const y = box.y + box.height * 0.62
  const heading = () =>
    p.evaluate(() => window.__compare?.view.az ?? window.__viewer.viewMapHeading())
  const before = await heading()
  const client = await p.context().newCDPSession(p)
  const touch = (type, dx) =>
    client.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: dx === undefined ? [] : [{ x: x + dx, y, id: 1 }],
    })
  try {
    await touch('touchStart', 0)
    await touch('touchMove', 45)
    await touch('touchMove', 78)
    await touch('touchCancel')
    await p.waitForFunction(
      (sel) => Number(document.querySelector(sel).getAttribute('aria-valuenow')) === 70,
      selector,
      { timeout: 3500 },
    )
    assert.equal(await heading(), before, 'wiping keeps the panorama still')
    await touch('touchStart', 78)
    await touch('touchMove', 0)
    await touch('touchEnd')
    await p.waitForFunction(
      (sel) => Number(document.querySelector(sel).getAttribute('aria-valuenow')) === 50,
      selector,
      { timeout: 3500 },
    )
    await grip.press('ArrowLeft')
    assert.equal(await grip.getAttribute('aria-valuenow'), '49')
  } finally {
    await client.detach()
  }
}

async function feedbackOverMenu(p, opener, menu, name) {
  await p.locator(opener).first().click()
  const shown = () => p.locator(menu).first().isVisible()
  await p.locator(menu).first().waitFor()
  await p.waitForFunction(() => {
    const b = document.querySelector('#fbBtnBox') || document.querySelector('#fbBtn'),
      r = b.getBoundingClientRect()
    return b.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))
  })
  const copy = (await p.locator('#fbBtnBox').count()) > 0
  // the copy looks like the plain pill: no outline or glow of its own (Hafiz 14 Dec)
  if (copy) {
    const look = await p.evaluate(() => {
      const c = getComputedStyle(document.querySelector('#fbBtnBox')),
        b = getComputedStyle(document.querySelector('#fbBtn'))
      return ['backgroundColor', 'color', 'border', 'boxShadow', 'opacity'].filter(
        (k) => c[k] !== b[k],
      )
    })
    assert.deepEqual(look, [], 'Feedback copy differs from the Feedback pill')
  }
  if (name) await shot(p, name)
  await p.locator(copy ? '#fbBtnBox' : '#fbBtn').click({ timeout: 3000 })
  await p.locator('.fb-ov').waitFor()
  if (name) await shot(p, name + '-box')
  assert.ok(await shown(), menu + ' closed when Feedback was pressed')
  await p.keyboard.press('Escape')
  await p.locator('.fb-ov').waitFor({ state: 'detached' })
  assert.ok(await shown(), menu + ' closed with the Feedback box')
  // and Feedback can be pressed again with the menu still open (Hafiz 14 Dec: it was greyed out after closing)
  await p.locator(copy ? '#fbBtnBox' : '#fbBtn').click({ timeout: 3000 })
  await p.locator('.fb-ov').waitFor()
  await p.keyboard.press('Escape')
  await p.locator('.fb-ov').waitFor({ state: 'detached' })
  return copy
}
// The run's QA report (Hafiz 14 Dec): every picture loads (a sandboxed page once had them all refused as cross-site),
// long results wrap so "What it means" keeps its room, and no table runs past the page on a desktop or a phone.
// A report written before the fix is served with the same layout.
async function qaReport(url) {
  const qa = join(inbox, 'First', 'qa')
  await mkdir(qa, { recursive: true })
  for (const [name, size] of [
    ['path.png', '240x160'],
    ['align_1.jpg', '640x320'],
  ])
    execFileSync('ffmpeg', [
      '-nostdin',
      '-v',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=' + size,
      '-frames:v',
      '1',
      join(qa, name),
    ])
  const long =
    'turned -0.09 deg (median; rms 1.95, largest 3.64 deg), from 75 of 81 frames with a clear match; with the heading check +1.65 deg in all'
  const report = (file) =>
    writeReport(join(qa, file), {
      title: 'First',
      when: '14/12/2026',
      checks: [
        {
          status: 'ok',
          name: 'Map and path line up',
          value: '100% of keyframes on open floor',
          note: 'The robot path should run through open floor on its own map.',
        },
        {
          status: 'ok',
          name: 'Picture lined up with the building edges',
          value: long,
          note: 'Corners, door frames and wall-floor lines of the lidar map drawn into the video every half second and slid sideways until they sit on the picture.',
        },
      ],
      inputs: [
        {
          what: 'Robot map',
          file: 'C:\\Users\\someone\\My Drive\\Sync_Workspace\\Robot360_Data\\sessions\\2026-12-14_level_3_route_after_lunch\\map\\a_very_long_map_folder_name_without_spaces',
          details: 'floor plan and lidar map',
        },
      ],
      sections: [
        {
          title: 'Biggest robot turns: robot map vs. X5 gyro',
          head: [
            'Robot time (s)',
            'X5 video time (s)',
            'Robot turned (deg)',
            'X5 turned (deg)',
            'Difference',
          ],
          rows: [['12.4-18.9', '15.1-21.6', '-91.2', '-90.4', '0.8']],
        },
        {
          title: 'Front camera match in three parts of the run',
          head: ['Part of the 360 video', 'Offset (frames)', 'Match'],
          rows: [],
        },
      ],
      images: [
        { src: 'path.png', caption: 'Robot path on its own floor plan.' },
        {
          src: 'align_1.jpg',
          wide: true,
          caption: 'Frame at 0:04.3: red = edges of the lidar map.',
        },
      ],
    })
  report('report.html')
  // the same report as written before the fix: no phone viewport, no column rules
  report('old.html')
  const old = await readFile(join(qa, 'old.html'), 'utf8')
  await writeFile(
    join(qa, 'old.html'),
    old.replace(LAYOUT_CSS, '').replace(/<meta name="viewport"[^>]*>/, ''),
  )
  const phone = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  })
  try {
    for (const [p, width] of [
      [page, 1280],
      [phone, 390],
    ]) {
      for (const file of ['report.html', 'old.html']) {
        const bad = []
        p.on('requestfailed', (r) => bad.push(r.url()))
        const res = await p.goto(url + '/run/First/session/qa/' + file)
        assert.equal(res.status(), 200)
        assert.doesNotMatch(res.headers()['content-security-policy'], /sandbox/)
        const seen = await p.evaluate(async () => {
          const imgs = [...document.images]
          for (const i of imgs) i.loading = 'eager'
          await Promise.all(imgs.map((i) => i.decode().catch(() => null)))
          const checks = document.querySelector('body>table')
          const cols = [...checks.rows[1].cells].map((c) => c.getBoundingClientRect().width)
          return {
            loaded: imgs.map((i) => i.naturalWidth),
            page: document.documentElement.scrollWidth,
            view: innerWidth,
            tables: [...document.querySelectorAll('table')].map((t) =>
              Math.round(t.getBoundingClientRect().right),
            ),
            body: Math.round(document.body.getBoundingClientRect().right),
            cols,
            none: document.querySelector('td.none')?.textContent || null,
          }
        })
        assert.deepEqual(bad, [], file)
        assert.ok(
          seen.loaded.length === 2 && seen.loaded.every((w) => w > 0),
          file + ' pictures: ' + seen.loaded,
        )
        assert.ok(
          seen.page <= seen.view,
          `${file} at ${width}: page ${seen.page} wider than ${seen.view}`,
        )
        for (const right of seen.tables)
          assert.ok(
            right <= seen.body + 1,
            `${file} at ${width}: a table ends at ${right}, page at ${seen.body}`,
          )
        if (width > 640)
          assert.ok(
            seen.cols[3] > seen.cols[2] * 0.6,
            `${file}: "What it means" squeezed: ${seen.cols}`,
          )
        if (file === 'report.html') assert.equal(seen.none, 'None in this run.')
        await shot(p, `qa-report-${width}-${file.replace('.html', '')}`)
        if (process.env.R360_SHOTS)
          await p.screenshot({
            path: join(
              process.env.R360_SHOTS,
              `qa-report-${width}-${file.replace('.html', '')}-full.png`,
            ),
            fullPage: true,
          })
        p.removeAllListeners('requestfailed')
      }
    }
  } finally {
    await phone.close()
  }
}

const advanced = (file, args, run, env) => withServer({ root, home }, file, args, run, env)
try {
  const { dir, media, t } = await fixture(inbox, 'First', true)
  await page.goto(origin)
  await visible('#empty')
  const request = async (path, opts = {}) => fetch(origin + path, opts)
  const post = (path, value, from = origin) =>
    request(path, {
      method: 'POST',
      headers: { Origin: from, 'Content-Type': 'application/json' },
      body: JSON.stringify(value),
    })
  assert.equal((await post('/api/import', { name: 'First' }, 'http://example.invalid')).status, 403)
  assert.equal((await post('/api/import', { name: '..' })).status, 400)
  assert.equal((await request('/server.mjs')).status, 404)
  assert.equal((await library(home)).captures.length, 0)
  const requests = Promise.all([
    post('/api/import', { name: 'First' }),
    post('/api/import', { name: 'First' }),
  ])
  await page.waitForFunction(async () => (await (await fetch('/api/status')).json()).busy)
  await post('/api/stop', {})
  const results = await requests
  assert.deepEqual(results.map((r) => r.status).sort(), [400, 409])
  assert.equal((await library(home)).captures.length, 0)
  await click('＋ Import run')
  await click('Preview import')
  await visible('#panel strong')
  assert.equal((await library(home)).captures.length, 0)
  await click('Save local copy')
  await videoReady()
  await visible('#primary canvas')
  const {
    captures: [run],
  } = await library(home)
  assert.equal(run.stops, 1)
  const range = await request('/data/' + run.id + '/pano.mp4', {
    headers: { range: 'bytes=100-199' },
  })
  assert.equal(range.status, 206)
  assert.deepEqual(
    Buffer.from(await range.arrayBuffer()),
    (await readFile(media)).subarray(100, 200),
  )
  assert.equal(
    (await request('/data/' + run.id + '/pano.mp4', { headers: { range: 'bytes=99999999-' } }))
      .status,
    416,
  )
  await page.locator('.card').click()
  await page.waitForFunction(() => document.querySelector('#position').textContent.includes('3.00'))
  await videoReady()
  const canvas = page.locator('#primary canvas')
  const initial = await canvas.screenshot()
  await canvas.press('ArrowRight')
  assert.notDeepEqual(await canvas.screenshot(), initial)
  await page.waitForFunction(() => document.querySelector('#bearing').textContent === 'View 350°')
  await click('＋ Add finding')
  await page.locator('textarea').fill('Check window <b>label</b>')
  await click('Save finding')
  await visible('.finding')
  assert.equal(await page.locator('.finding b').count(), 0)
  await click('Resolve')
  await click('Reopen')
  await page.reload()
  await videoReady()
  await click('Findings (1)')
  await click('Show view')
  await page.waitForFunction(() => document.querySelector('#bearing').textContent === 'View 350°')
  assert.match(await page.locator('.finding').innerText(), /Open/)
  await click('Play')
  await page.waitForFunction(() => document.querySelector('video').currentTime > 5.5)
  await click('Pause')
  await click('All runs')
  await click('Archive')
  await visible('#empty')
  await click('All runs')
  await click('Restore')
  await videoReady()
  assert.equal(
    (await post('/api/import', { name: 'First' }).then((r) => r.json())).phase,
    'Already saved',
  )
  assert.equal((await library(home)).captures.length, 1)
  await fixture(inbox, 'Second')
  await ingest(home, join(inbox, 'Second'))
  const gap = join(inbox, 'Gap')
  await mkdir(gap)
  await copyFile(media, join(gap, 'pano.mp4'))
  await writeFile(
    join(gap, 'poses.json'),
    JSON.stringify({
      version: 1,
      poses: [
        [2, 3, 1, 0, 0],
        [3, 4, 1, 0, 0],
      ],
    }),
  )
  await ingest(home, gap)
  const samples = []
  for (let i = 0; i < 5; i++) {
    const t = performance.now()
    await page.reload()
    await videoReady()
    await visible('#missing')
    samples.push(Math.round(performance.now() - t))
  }
  console.log('Reload to playable frame and gap notice (ms)', samples)
  await click('Compare visits')
  await visible('#panel .warn')
  await click('Close')
  await page.selectOption('#runs', { label: 'Second' })
  await page.waitForFunction(() => document.querySelector('#title').textContent === 'Second')
  await videoReady()
  await click('Compare visits')
  await page.locator('#panel button').first().click()
  await page.waitForFunction(() => document.querySelector('#secondary video').readyState >= 2)
  await page.waitForFunction(() =>
    document.querySelector('#otherLabel').innerText.includes('0.00 m apart'),
  )
  await click('End comparison')
  await page.setViewportSize({ width: 390, height: 820 })
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await page.locator('.card').click()
  await videoReady()
  console.log(
    'Local import, range streaming, projection, notes, rollback, gaps, comparison and phone layout passed',
  )
  await page.setViewportSize({ width: 1280, height: 800 })
  // Only the first picture synced. The requested second and its two neighbours are missing.
  const data = join(dir, 'viewer/data')
  const red = await page.evaluate(() => {
    const image = document.createElement('canvas')
    const ctx = image.getContext('2d')
    ctx.fillStyle = 'red'
    ctx.fillRect(0, 0, image.width, image.height)
    return image.toDataURL('image/jpeg').split(',')[1]
  })
  await mkdir(join(data, 'thumbs (1)'))
  await writeFile(join(data, 'thumbs (1)/00000.jpg'), Buffer.from(red, 'base64'))
  t.thumbs = { dir: 'data/thumbs', fps: 1, n: 8 }
  await writeFile(join(data, 'track.js'), 'window.TOUR = ' + JSON.stringify(t) + ';')
  async function checkHover() {
    await page.waitForFunction(() => window.__viewer?.mapImg && window.__viewer.pv.readyState >= 2)
    const timeline = await page.evaluate(() => window.__viewer.timelineXY(4))
    const decoded = page.waitForResponse((r) => r.url().includes('/thumb?s=4') && r.ok())
    await page.mouse.move(timeline.x, timeline.y)
    await decoded
    await page.waitForFunction(() => {
      const ctx = document.querySelector('#tlTip canvas')?.getContext('2d')
      return ctx && new Set(ctx.getImageData(0, 0, 240, 1).data).size > 10
    })
    const point = await page.evaluate(() => window.__viewer.mapXY(0))
    await page.mouse.move(point.x, point.y)
    await page.waitForFunction(() => {
      const ctx = document.querySelector('#mapTip canvas')?.getContext('2d')
      const pixel = ctx?.getImageData(0, 0, 1, 1).data
      return pixel && pixel[0] > 245 && pixel[1] < 10 && pixel[2] < 10
    })
    await page.mouse.move(0, 0)
  }
  await advanced('workshop/viewer-template/serve.mjs', ['--session', dir], async (url) => {
    await page.goto(url)
    await page.waitForFunction(() => window.__viewer?.pv.readyState >= 2 && window.__tools)
    await visible('#pano')
    await checkHover()
    assert.equal((await fetch(url + '/api/notes')).status, 200)
  })
  // The camera panel follows the recordings a visit has. The rear one here starts 2 s into the panorama.
  for (const rear of [null, 'media/rear.mp4']) {
    const run = await fixture(join(root, 'cameras'), rear ? 'Rear' : 'None')
    await copyFile(run.media, join(run.dir, 'viewer/media/rear.mp4'))
    await writeFile(
      join(run.dir, 'viewer/data/viewer.json'),
      JSON.stringify({ width: 512, height: 256, fps: 10, master: 'media/pano_4k.mp4' }),
    )
    await writeFile(
      join(run.dir, 'viewer/data/track.js'),
      'window.TOUR = ' + JSON.stringify({ ...run.t, rear, rearOffset: rear ? -2 : null }) + ';',
    )
    await advanced('workshop/viewer-template/serve.mjs', ['--session', run.dir], async (url) => {
      await page.goto(url)
      await page.waitForFunction(() => window.__viewer?.frameReady() && window.__tools)
      assert.equal(await page.locator('#camPanel').isVisible(), !!rear)
      assert.equal(await page.locator('#ctrlBox').isVisible(), false, 'no empty front camera box')
      await page.click('#dispBtn')
      assert.equal(
        await page.locator('.tl-disp').getByText("Robot's camera (C)").isVisible(),
        !!rear,
      )
      await page.click('#dispBtn')
      if (!rear) return
      await page.locator('#rearNote').getByText('no rear-camera footage at this moment').waitFor()
      await page.evaluate(() => window.__viewer.seekFrame(40))
      await page.waitForFunction(
        () =>
          document.querySelector('#rearNote').textContent === '' &&
          Math.abs(window.__viewer.rearV.currentTime - 2) < 0.1,
      )
      await shot(page, 'viewer-rear-only')
      // A PC that draws slowly must still replace the paused video frame with the full-size export.
      await page.evaluate(() => {
        const frame = window.requestAnimationFrame.bind(window)
        window.requestAnimationFrame = (draw) => setTimeout(() => frame(draw), 700)
      })
      const still = page.waitForResponse((r) => r.url().endsWith('/still?f=60') && r.ok())
      await page.evaluate(() => window.__viewer.seekFrame(60))
      await still
      await page.waitForFunction(
        () => document.querySelector('#badge').textContent === '256p still',
        null,
        { polling: 100 },
      )
    })
  }
  await advanced('app.mjs', ['--site', 'training'], async (url, terminal) => {
    // Keep video blocked until we see the selected visit's prepared thumbnail.
    const opening = await browser.newPage()
    opening.setDefaultTimeout(10000)
    opening.on('pageerror', (e) => errors.push(e.message))
    let releaseVideo
    const gate = new Promise((resolve) => {
      releaseVideo = resolve
    })
    const mediaPattern = '**/media/pano_4k.mp4'
    await opening.route(mediaPattern, async (route) => {
      await gate
      await route.continue()
    })
    try {
      await opening.goto(url + '/run/First/', { waitUntil: 'domcontentloaded' })
      await opening.locator('#msg.preview').waitFor()
      await opening.waitForFunction(() => window.__viewer.playbackStats().firstPreviewMs !== null)
      assert.equal(await opening.evaluate(() => window.__viewer.playbackStats().firstVideoMs), null)
      assert.equal(await opening.evaluate(() => window.__viewer.frameReady()), false)
      await opening.evaluate(() => document.querySelector('#addNote').click())
      assert.equal(await opening.evaluate(() => !!window.__notes.drawing), false)
    } finally {
      releaseVideo()
    }
    await opening.waitForFunction(() => window.__viewer.frameReady())
    assert.equal(await opening.isVisible('#msg'), false)
    await opening.unroute(mediaPattern)
    // The timeline previews during a drag and submits just one final seek.
    const [start, end] = await opening.evaluate(() =>
      [1, 6].map((t) => window.__viewer.timelineXY(t)),
    )
    await opening.mouse.move(start.x, start.y)
    await opening.mouse.down()
    await opening.mouse.move(end.x, end.y, { steps: 5 })
    assert.equal(await opening.evaluate(() => window.__viewer.seekId), 0)
    await opening.mouse.up()
    await opening.waitForFunction(
      () => window.__viewer.frameReady() && window.__viewer.drawnFrame === 60,
    )
    assert.equal(await opening.evaluate(() => window.__viewer.seekId), 1)
    await opening.evaluate(() => {
      const V = window.__viewer
      V.seekFrame(13)
      V.seekFrame(72)
      V.seekFrame(5)
    })
    await opening.waitForFunction(
      () => window.__viewer.frameReady() && window.__viewer.drawnFrame === 5,
    )
    assert.equal(await opening.evaluate(() => Math.floor(window.__viewer.pv.currentTime * 10)), 5)
    const stats = await opening.evaluate(() => window.__viewer.playbackStats())
    assert.ok(stats.firstVideoMs >= stats.firstPreviewMs)
    assert.ok(Number.isFinite(stats.lastSeekMs) && Number.isFinite(stats.seekP95Ms))
    // Cancelling a captured pointer must not commit the intermediate location.
    await opening.evaluate(() => {
      window.__viewer.tl.addEventListener(
        'pointerdown',
        (ev) => {
          window.__viewer.tl.dispatchEvent(
            new PointerEvent('pointercancel', { pointerId: ev.pointerId }),
          )
        },
        { once: true },
      )
    })
    await opening.mouse.move(start.x, start.y)
    await opening.mouse.down()
    await opening.mouse.move(end.x, end.y)
    await opening.mouse.up()
    assert.equal(await opening.evaluate(() => window.__viewer.drawnFrame), 5)
    assert.equal(await opening.evaluate(() => window.__viewer.seekId), 4)
    // Capture the drawn frame at the instant the floor transition starts.
    const fade = await opening.evaluate(
      () =>
        new Promise((resolve) => {
          const layer = document.getElementById('panoFade'),
            V = window.__viewer
          const observer = new MutationObserver(() => {
            if (!layer.classList.contains('fading')) return
            observer.disconnect()
            resolve([V.drawnFrame, V.frameReady(), Math.floor(V.pv.currentTime * V.FPS)])
          })
          observer.observe(layer, { attributes: true, attributeFilter: ['class'] })
          window.__tools.goTo({ x: 2.8, y: 1.5 })
          setTimeout(() => {
            observer.disconnect()
            resolve(null)
          }, 5000)
        }),
    )
    assert.deepEqual(fade, [18, true, 18])
    const fullWidth = await opening.evaluate(() => window.__viewer.cv.width)
    await opening.click('#dispBtn')
    const light = opening.getByRole('checkbox', { name: 'Performance mode' })
    assert.equal(await light.isChecked(), false)
    await light.check()
    await opening.click('#dispBtn')
    await opening.evaluate(() => window.__viewer.pv.play())
    await opening.waitForFunction(
      (w) => window.__viewer.cv.width === Math.round(w * 0.6),
      fullWidth,
    )
    assert.equal(await opening.evaluate(() => window.__tools.viewCanvas().width), fullWidth)
    await opening.mouse.move(end.x, end.y)
    await opening.mouse.down()
    await opening.mouse.move(start.x, start.y)
    assert.equal(
      await opening.evaluate(() => {
        const V = window.__viewer
        V.pv.addEventListener(
          'play',
          () => {
            window.resumedAt = V.drawnFrame
          },
          { once: true },
        )
        return V.pv.paused
      }),
      true,
    )
    await opening.mouse.up()
    await opening.waitForFunction(() => window.resumedAt !== undefined)
    assert.equal(await opening.evaluate(() => window.resumedAt), 10)
    await opening.evaluate(() => window.__viewer.pv.pause())
    await opening.waitForFunction((w) => window.__viewer.cv.width === w, fullWidth)
    assert.equal(await opening.evaluate(() => window.__viewer.pv.videoWidth), 512)
    // Full navigation must start at the requested spot, even with no matching preview.
    for (const [hash, target] of [
      ['at=3,2.7,123.4,-8,82', 20],
      ['view=4,123.4,-8,82,b', 40],
    ]) {
      await opening.goto('about:blank')
      await opening.goto(url + '/run/First/#' + hash)
      await opening.waitForFunction(() => window.__viewer?.frameReady() && window.__runPanel?.run)
      const state = await opening.evaluate(() => {
        const V = window.__viewer
        return [
          V.drawnFrame,
          Math.floor(V.pv.currentTime * V.FPS),
          Math.round(V.viewMapHeading() * 10),
        ]
      })
      assert.deepEqual(state, [target, target, 1234])
    }
    await opening.close()
    await page.goto(url + '/run/First/')
    await checkHover()
    await page.click('#shareBtn')
    assert.equal((await (await page.request.get(url + '/api/share')).json()).lan, false)
    await page.getByText('Share on Wi-Fi or outside', { exact: true }).click()
    const panel = page.locator('.tl-menu .share-panel')
    await panel.locator('[data-phone][aria-pressed=true]').waitFor()
    await panel.locator('svg').waitFor()
    const viewLink = await panel.getByLabel('Phone link').inputValue()
    assert.match(viewLink, /\/run\/First\/\?join=.+#view=/)
    await shot(page, 'viewer-share')
    await panel.locator('[data-outside]').click()
    await panel.getByLabel('Password (optional)').waitFor()
    // Verify active "Outside this network" UI matches "Phone or tablet" layout (QR -> link + Copy link -> Stop button)
    await page.route(url + '/api/outside', (route) =>
      route.fulfill({
        json: {
          phase: 'on',
          url: 'https://demo-share.trycloudflare.com',
          edit: false,
          password: false,
        },
      }),
    )
    await panel.getByText('Share outside this network', { exact: true }).click()
    await panel.getByLabel('Outside link').waitFor()
    const outGeom = await panel.evaluate((el) => {
      const sec = el.querySelector('.r360o'),
        qr = sec.querySelector('.r360o-qr svg')?.getBoundingClientRect()
      const row = sec.querySelector('.phone-link')?.getBoundingClientRect()
      const stop = [...sec.querySelectorAll('button')]
        .find((b) => b.textContent === 'Stop sharing outside')
        ?.getBoundingClientRect()
      const copyText = sec.querySelector('.phone-link button')?.textContent
      return { borderTop: getComputedStyle(sec).borderTopWidth, qr, row, stop, copyText }
    })
    assert.equal(
      outGeom.borderTop,
      '0px',
      'Outside share panel has no extra top divider under tabs',
    )
    assert.equal(outGeom.copyText, 'Copy link', 'Outside share copy button matches Phone or tablet')
    assert.ok(
      outGeom.qr &&
        outGeom.qr.width >= 200 &&
        outGeom.qr.bottom <= outGeom.row.top &&
        outGeom.row.bottom <= outGeom.stop.top,
      'Outside share matches Phone layout order: QR -> link row -> Stop button',
    )
    await page.unroute(url + '/api/outside')
    await panel.locator('[data-phone]').click()
    assert.equal(await panel.getByLabel('Phone link').inputValue(), viewLink)
    await panel.getByText('Stop phone sharing').click()
    await panel.getByText('Show QR code').waitFor()
    await page.click('#shareBack')
    await visible('text=Save picture of the view')
    await page.click('#shareBtn')
    // Feedback a461: with the floating run info popover open in Cloud mode, the rail's 360 button still takes the click.
    if (await page.locator('#hud').evaluate((e) => e.classList.contains('hidden')))
      await page.click('#infoBtn')
    await page.click('#lySwCloud')
    await page.waitForFunction(() => document.body.classList.contains('cloud-on'))
    await page.click('#lySw360', { timeout: 3000 })
    await page.waitForFunction(() => !document.body.classList.contains('cloud-on'))
    if (!(await page.locator('#hud').evaluate((e) => e.classList.contains('hidden'))))
      await page.click('#infoBtn')
    // Feedback a932: an issue picture missing from the site falls back to the run's own copy, else says so.
    const siteDir = join(root, 'sites/training'),
      issuesFile = join(siteDir, 'issues.json'),
      before = await readFile(issuesFile).catch(() => null),
      runSnaps = join(dir, 'viewer/data/snapshots')
    await mkdir(runSnaps, { recursive: true })
    await copyFile(join(dir, 'viewer/data/occ_grid.png'), join(runSnaps, 'pica.jpg'))
    const issue = {
      status: 'Open',
      category: 'Leak',
      floor: 'L1',
      firstRun: 'First',
      observations: [],
    }
    await writeFile(
      issuesFile,
      JSON.stringify({
        version: 1,
        categories: [],
        items: [
          { ...issue, id: 'pica', num: 1, snapshot: 'data/snapshots/pica.jpg' },
          { ...issue, id: 'picb', num: 2, snapshot: 'data/snapshots/picb.jpg' },
          { ...issue, id: 'picc', num: 3 },
        ],
      }),
    )
    await page.goto(url + '/?floor=L1')
    await page.waitForFunction(
      () =>
        document.querySelector('#issues td.pic img')?.naturalWidth > 0 &&
        document.querySelectorAll('#issues td.pic .noimg').length === 2,
    )
    if (before) await writeFile(issuesFile, before)
    else await rm(issuesFile)
    await page.goto(url)
    await page.waitForFunction(() => document.querySelector('#siteFacts').textContent.length > 0)
    assert.equal((await fetch(url + '/api/site').then((r) => r.json())).runs.length, 2)
    await visible('#focus .on')
    // Exercise the two-camera layout using the fixture's own synthetic clip.
    await page.route(
      '**/data/track.js',
      async (route) => {
        const response = await route.fetch()
        const body =
          (await response.text()) +
          '\nObject.assign(window.TOUR, {controller: TOUR.video, rear: TOUR.video, ctrlOffset: 0, rearOffset: 0});'
        await route.fulfill({ response, body })
      },
      { times: 1 },
    )
    await page.click('#focus .on')
    await page.waitForFunction(() => window.__viewer?.pv.readyState >= 2 && window.__runPanel?.run)
    const run = await page.evaluate(() => window.__runPanel.run)
    assert.equal(run.stops.length, 1)
    await page.waitForFunction(() => window.__viewer.mapImg && !window.__viewer.pv.seeking)
    for (const [opener, menu] of [
      ['#shareBtn', '.tl-menu:not(.tl-disp):not(.hidden)'],
      ['#speedBtn', '#speedMenu'],
    ]) {
      await feedbackOverMenu(page, opener, menu)
      await page.click(opener)
    }
    // 4× is in the speed menu for skimming long runs (Hafiz 14 Dec)
    await page.click('#speedBtn')
    await page.click('#speedMenu [data-s="4"]')
    assert.equal(await page.evaluate(() => window.__viewer.pv.playbackRate), 4)
    assert.equal((await page.textContent('#speedBtn')).trim(), '4× ▾')
    await page.click('#speedBtn')
    await shot(page, 'speed_menu_4x')
    await page.click('#speedMenu [data-s="1"]')
    await feedbackOverMenu(page, '#dispBtn', '.tl-disp')
    // Numbered stops are always on the floor plan, with no Display switch (Hafiz 14 Dec)
    assert.equal(await page.getByLabel('Stops on floor plan').count(), 0)
    // sample the disc beside the number, not the number itself
    const stopPixel = await page.evaluate(() => {
      const V = window.__viewer,
        s = window.__runPanel.run.stops[0],
        c = document.querySelector('#map')
      const r = c.getBoundingClientRect(),
        k = c.width / r.width
      return [
        ...c
          .getContext('2d')
          .getImageData(Math.round((V.msx(s.x) - 4) * k), Math.round(V.msy(s.y) * k), 1, 1).data,
      ]
    })
    assert.ok(stopPixel[2] > 200 && stopPixel[0] < 140, 'reached stop drawn in blue: ' + stopPixel)
    await page.click('#dispBtn')
    // Single top row: no top-left run bar (#rpBar) or pill (#lyPill); unified Notes | Inspect drawer & bottom date picker
    assert.equal(await page.locator('#rpBar').count(), 0)
    assert.equal(await page.locator('#lyPill').count(), 0)
    // Open unified drawer directly on Inspect tab (I); no stop picker there (Hafiz 15 Dec)
    await page.keyboard.press('i')
    await visible('#notesPanel')
    assert.equal(await page.locator('#rpStops').count(), 0)
    // Switch to Notes tab inside the same drawer and check site storage message
    await page.click('#npTabNotes')
    await visible('#npShow')
    assert.match(await page.locator('#npStore').innerText(), /site issues/i)
    await page.click('#npClose')
    await page.waitForFunction(() =>
      document.querySelector('#notesPanel').classList.contains('hidden'),
    )
    // Bottom-left Date & Run picker (#44) is detached outside #bar, with Play + Time + Timeline to its right
    await visible('#rpDateWrap')
    const dateBox = await page.locator('#rpDateWrap').boundingBox()
    const barBox = await page.locator('#bar').boundingBox()
    assert.equal(await page.locator('#bar #rpDateWrap').count(), 0, 'date picker is outside #bar')
    assert.ok(
      dateBox.x + dateBox.width <= barBox.x + 1,
      'date picker sits separated to the left of #bar',
    )
    await page.click('#rpDateBtn')
    await visible('#rpDatePop')
    assert.equal(await page.locator('#rpDatePop .rp-runrow').count(), 2)
    await page.keyboard.press('Escape')
    await page.waitForFunction(() =>
      document.querySelector('#rpDatePop').classList.contains('hidden'),
    )
    // Date-jump arrival: stays at nearest spot within 3 m (and keeps exact building look direction with steady on),
    // while a full mismatch (> 3 m away) stays at the start of the run.
    const approxTest = await page.evaluate(() => {
      const V = window.__viewer,
        mid = Math.min(V.N - 1, Math.max(4, Math.floor(V.N * 0.6)))
      const x = V.fx(mid),
        y = V.fy(mid) + 1.2,
        az = 123.4
      V.seekFrame(0)
      location.hash = `#at=${x.toFixed(3)},${y.toFixed(3)},${az},-8.0,82`
      return { mid, x, y, az }
    })
    await page.waitForFunction(
      () =>
        window.__viewer.frameReady() &&
        window.__viewer.drawnFrame > 0 &&
        /nearest spot/i.test(document.getElementById('rpMsg')?.textContent || ''),
    )
    const afterApprox = await page.evaluate(({ az, x, y }) => {
      const V = window.__viewer,
        f = V.st.frame
      const d = Math.hypot(V.fx(f) - x, V.fy(f) - y)
      const err = Math.abs(V.wrap180(V.viewMapHeading(f) - az))
      return {
        f,
        err,
        pitch: V.st.pitch,
        fov: V.st.fov,
        msg: document.getElementById('rpMsg')?.textContent || '',
        d,
      }
    }, approxTest)
    assert.ok(Math.abs(afterApprox.d - 1.2) < 0.01)
    assert.ok(
      afterApprox.f > 0,
      `expected approximate date-jump to seek near mid-run, got frame ${afterApprox.f}`,
    )
    assert.ok(
      afterApprox.err < 1.5,
      `expected building heading match within 1.5 deg, got ${afterApprox.err.toFixed(2)} deg`,
    )
    assert.equal(afterApprox.pitch, -8)
    assert.equal(afterApprox.fov, 82)
    assert.match(afterApprox.msg, /nearest spot/i)
    await page.evaluate(() => {
      location.hash = '#at=999.000,999.000,45.0,-5.0,90'
    })
    await page.waitForFunction(
      () =>
        window.__viewer.frameReady() &&
        window.__viewer.drawnFrame === 0 &&
        /opened at the start/i.test(document.getElementById('rpMsg')?.textContent || ''),
    )
    assert.equal(
      await page.evaluate(() => Math.floor(window.__viewer.pv.currentTime * window.__viewer.FPS)),
      0,
    )
    assert.equal(
      await page.evaluate(() => window.__viewer.st.frame),
      0,
      'full location mismatch keeps view at start of run',
    )
    await page.waitForFunction(() => {
      const t = document.getElementById('timeline')
      return t.width === Math.round(t.clientWidth * devicePixelRatio)
    })
    // Local HTTP caching: shared /_tpl/ viewer assets and per-run data/track.js emit strong ETags and honor 304 Not Modified
    const cacheCheck = await page.evaluate(async (runId) => {
      const check = async (url) => {
        const r1 = await fetch(url, { cache: 'no-store' })
        const etag = r1.headers.get('etag')
        const r2 = etag
          ? await fetch(url, { cache: 'no-store', headers: { 'If-None-Match': etag } })
          : null
        return { s1: r1.status, etag: !!etag, s2: r2 ? r2.status : 0 }
      }
      return {
        tpl: await check('/_tpl/tools.js'),
        track: await check(`/run/${encodeURIComponent(runId)}/data/track.js`),
        sharedScripts: document.querySelectorAll('script[src^="/_tpl/"]').length,
      }
    }, run.id)
    assert.ok(
      cacheCheck.sharedScripts >= 10,
      `expected shared /_tpl/ scripts, got ${cacheCheck.sharedScripts}`,
    )
    assert.deepEqual(
      cacheCheck.tpl,
      { s1: 200, etag: true, s2: 304 },
      'shared /_tpl/ asset supports ETag + 304',
    )
    assert.deepEqual(
      cacheCheck.track,
      { s1: 200, etag: true, s2: 304 },
      'data/track.js supports ETag + 304',
    )
    const bounds = (selector) => page.locator(selector).boundingBox()
    const rail = await bounds('#lyRail')
    const topNav = await bounds('#lyTopL')
    assert.ok(
      rail.y - (topNav.y + topNav.height) <= 14,
      'rail sits directly under the single top bar',
    )
    const timeline = await bounds('#timeline')
    await page.click('#infoBtn')
    await visible('#hud')
    await page.click('#playbackStats summary')
    await page.waitForFunction(() =>
      document.querySelector('#playbackValues').textContent.includes('Dropped frames'),
    )
    await page.click('#playbackStats summary')
    assert.equal(await page.locator('#hud .hud-vtime').isVisible(), false)
    // #45: floating #hud keeps the exact translucent panel background (--bg) and hugs content tightly
    const hudBg = await page.locator('#hud').evaluate((e) => getComputedStyle(e).backgroundColor)
    const barBg = await page.locator('#bar').evaluate((e) => getComputedStyle(e).backgroundColor)
    assert.equal(hudBg, barBg, 'hud matches translucent --bg of other panels')
    assert.deepEqual(await bounds('#lyRail'), rail)
    // Display menu: practical floor width (20-150%), "Robot's camera (C)", and camera height; Settings replaced by Update (& restart) on host rail
    await page.click('#dispBtn')
    assert.equal(await page.locator('#pathWidth').getAttribute('min'), '20')
    assert.equal(await page.locator('#pathWidth').getAttribute('max'), '150')
    assert.equal(
      await page.locator('.tl-disp').getByText("Robot's camera (C)").count(),
      1,
      'Display labels robot camera cleanly',
    )
    assert.equal(
      await page.locator('.tl-disp #camHeight').count(),
      1,
      'camera height lives back inside Display',
    )
    await page.locator('#pathOpacity').fill('60')
    await page.locator('#pathOpacity').dispatchEvent('input')
    await page.locator('#pathWidth').fill('20')
    await page.locator('#pathWidth').dispatchEvent('input')
    assert.equal(await page.evaluate(() => window.__tools.pathStyle.width), 0.2)
    await page.locator('#pathWidth').fill('150')
    await page.locator('#pathWidth').dispatchEvent('input')
    const pStyle = await page.evaluate(() => ({ ...window.__tools.pathStyle }))
    assert.deepEqual(pStyle, { opacity: 0.6, width: 1.5 })
    await page.click('#dispBtn')
    assert.equal(await page.locator('#settingsBtn').count(), 0, 'Settings gear removed')
    await visible('#updateBtn')
    const helpBoxBtn = await bounds('#helpBtn'),
      updBox = await bounds('#updateBtn')
    assert.equal(
      await page.locator('#lyRail #updateBtn').count(),
      0,
      'Update button is off the left navigation rail',
    )
    assert.equal(
      await page.locator('#barTop #updateBtn').count(),
      1,
      'Update button lives in the bottom player bar',
    )
    assert.ok(
      updBox.x > helpBoxBtn.x && Math.abs(updBox.y - helpBoxBtn.y) < 4,
      'Update button sits right next to ?',
    )
    // Unified Split menu: Point cloud, Another date (inline 360 vs 360 + Reveal curtain), and BIM model
    await visible('#lySplit')
    await page.click('#lySplit')
    await visible('#lySpCloud')
    await page.click('#lySpCloud')
    await page.waitForFunction(
      () => document.body.classList.contains('cloud-split') && window.__cloud.split,
    )
    const splitGeom = await page.evaluate(() => {
      const p = document.getElementById('pano').getBoundingClientRect()
      const c = document.getElementById('cloudCv').getBoundingClientRect()
      const t360 = document.querySelector('.cloud-tag-360').getBoundingClientRect()
      const tCl = document.querySelector('.cloud-tag-cloud').getBoundingClientRect()
      const bdg = document.getElementById('badge').getBoundingClientRect()
      return {
        pw: Math.round(p.width),
        cx: Math.round(c.left),
        cw: Math.round(c.width),
        iw: innerWidth,
        lock: document.getElementById('cloudLock')?.textContent,
        mini: !document.getElementById('cloudMini')?.classList.contains('hidden'),
        tagDy: Math.abs(t360.top - tCl.top),
        tagLeft: tCl.left,
        bdgRight: bdg.right,
      }
    })
    assert.ok(
      Math.abs(splitGeom.pw - splitGeom.iw / 2) <= 2,
      `360 pane takes left half (${splitGeom.pw} of ${splitGeom.iw})`,
    )
    assert.ok(
      Math.abs(splitGeom.cx - splitGeom.iw / 2) <= 2 &&
        Math.abs(splitGeom.cw - splitGeom.iw / 2) <= 2,
      `cloud pane takes right half (${splitGeom.cx}+${splitGeom.cw} of ${splitGeom.iw})`,
    )
    assert.ok(
      splitGeom.tagDy <= 2 && splitGeom.tagLeft > splitGeom.iw / 2,
      'Point cloud label sits bottom-left beside 360 label, clear of top badge',
    )
    assert.ok(
      splitGeom.bdgRight <= splitGeom.iw / 2,
      '4K badge stays inside the left 360 pane in Split view',
    )
    assert.match(splitGeom.lock, /Linked/)
    assert.equal(splitGeom.mini, true, 'cloud mini-controls visible in Split view')
    const cloudX = await bounds('#cloudSplitClose')
    assert.ok(
      cloudX && cloudX.x > splitGeom.iw / 2 && cloudX.y <= 20,
      'Point cloud split close × sits top-left of right pane',
    )
    // Verify Point cloud split drag direction matches main 360 (drag right => viewMapHeading grows)
    const cloudDrag = await page.evaluate(async () => {
      const V = window.__viewer,
        cv = document.getElementById('cloudCv'),
        r = cv.getBoundingClientRect()
      const h0 = V.viewMapHeading(),
        x0 = r.left + r.width * 0.4,
        y0 = r.top + r.height * 0.5
      cv.dispatchEvent(
        new PointerEvent('pointerdown', {
          bubbles: true,
          pointerId: 21,
          button: 0,
          pointerType: 'mouse',
          clientX: x0,
          clientY: y0,
        }),
      )
      cv.dispatchEvent(
        new PointerEvent('pointermove', {
          bubbles: true,
          pointerId: 21,
          button: 0,
          pointerType: 'mouse',
          clientX: x0 + 60,
          clientY: y0,
        }),
      )
      const h1 = V.viewMapHeading()
      cv.dispatchEvent(
        new PointerEvent('pointerup', {
          bubbles: true,
          pointerId: 21,
          button: 0,
          pointerType: 'mouse',
          clientX: x0 + 60,
          clientY: y0,
        }),
      )
      return { dh: V.wrap180(h1 - h0) }
    })
    assert.ok(
      cloudDrag.dh > 3,
      `Point cloud drag right turns same direction as 360 (dh=${cloudDrag.dh.toFixed(1)}°)`,
    )
    await page.click('#cloudLock')
    assert.match(await page.locator('#cloudLock').innerText(), /Free/)
    await page.click('#cloudLock')
    assert.match(await page.locator('#cloudLock').innerText(), /Linked/)
    await page.click('#cloudSplitClose')
    await page.waitForFunction(
      () => !document.body.classList.contains('cloud-split') && !window.__cloud.on,
    )
    // Open inline 360 vs 360 (Another date) via Split menu and test Reveal curtain mode + top-left close ×
    await page.click('#lySplit')
    await visible('#lySpDate')
    await page.click('#lySpDate')
    await page.waitForFunction(
      () =>
        document.body.classList.contains('date-split') &&
        window.__dateSplit?.on &&
        !window.__cloud.on,
    )
    const dsGeom = await page.evaluate(() => {
      const p = document.getElementById('pano').getBoundingClientRect()
      const r = document.getElementById('dsCv').getBoundingClientRect()
      const st = document.getElementById('lyStrip').getBoundingClientRect()
      const tl = document.querySelector('.ds-tag-left').getBoundingClientRect()
      return {
        pw: Math.round(p.width),
        rx: Math.round(r.left),
        rw: Math.round(r.width),
        iw: innerWidth,
        opts: document.getElementById('dsSel')?.options.length || 0,
        stripRight: st.right,
        stripBottom: st.bottom,
        tagTop: tl.top,
        tagRight: tl.right,
      }
    })
    assert.ok(
      Math.abs(dsGeom.pw - dsGeom.iw / 2) <= 2 &&
        Math.abs(dsGeom.rx - dsGeom.iw / 2) <= 2 &&
        Math.abs(dsGeom.rw - dsGeom.iw / 2) <= 2,
      'inline 360 vs 360 splits 50/50',
    )
    assert.ok(
      dsGeom.stripRight <= dsGeom.iw / 2 &&
        dsGeom.stripBottom <= dsGeom.tagTop + 1 &&
        dsGeom.tagRight <= dsGeom.iw / 2,
      'Note/Measure/Zoom strip sits above the left date label inside the 360 pane so both labels sit side by side across the divider',
    )
    assert.ok(dsGeom.opts >= 1, 'inline date split lists peer run(s)')
    const dsX = await bounds('#dsClose')
    assert.ok(
      dsX && dsX.x > dsGeom.iw / 2 && dsX.y <= 20,
      'Date split close × sits top-left of right pane',
    )
    // Verify inline Date split right-pane drag matches main 360 (drag right => viewMapHeading grows, not inverted)
    const dsDrag = await page.evaluate(() => {
      const V = window.__viewer,
        cv = document.getElementById('dsCv'),
        r = cv.getBoundingClientRect()
      const h0 = V.viewMapHeading(),
        x0 = r.left + r.width * 0.4,
        y0 = r.top + r.height * 0.5
      cv.dispatchEvent(
        new PointerEvent('pointerdown', {
          bubbles: true,
          pointerId: 22,
          button: 0,
          pointerType: 'mouse',
          clientX: x0,
          clientY: y0,
        }),
      )
      cv.dispatchEvent(
        new PointerEvent('pointermove', {
          bubbles: true,
          pointerId: 22,
          button: 0,
          pointerType: 'mouse',
          clientX: x0 + 60,
          clientY: y0,
        }),
      )
      const h1 = V.viewMapHeading()
      cv.dispatchEvent(
        new PointerEvent('pointerup', {
          bubbles: true,
          pointerId: 22,
          button: 0,
          pointerType: 'mouse',
          clientX: x0 + 60,
          clientY: y0,
        }),
      )
      return { dh: V.wrap180(h1 - h0) }
    })
    assert.ok(
      dsDrag.dh > 3,
      `Date split right-pane drag right turns same direction as 360 (dh=${dsDrag.dh.toFixed(1)}°)`,
    )
    await page.click('#dsReveal')
    await page.waitForFunction(
      () => document.body.classList.contains('date-reveal') && window.__dateSplit.mode === 'reveal',
    )
    const revGeom = await page.evaluate(() => {
      window.__dateSplit.setRevealPos(68)
      const r = document.getElementById('dsCv').getBoundingClientRect()
      return {
        rw: Math.round(r.width),
        iw: innerWidth,
        reveal: window.__dateSplit.reveal,
        handleVis: !document.getElementById('dsHandle').classList.contains('hidden'),
      }
    })
    assert.ok(
      Math.abs(revGeom.rw - revGeom.iw) <= 2,
      'Reveal mode expands right 360 canvas full-width under clip-path curtain',
    )
    assert.equal(revGeom.handleVis, true, 'Reveal drag handle is visible')
    assert.equal(revGeom.reveal, 68, 'Reveal curtain updates cleanly')
    await page.click('#dsClose')
    await page.waitForFunction(
      () =>
        !document.body.classList.contains('date-split') &&
        !document.body.classList.contains('date-reveal') &&
        !window.__dateSplit.on,
    )
    assert.equal(
      await page.evaluate(() => window.__viewer.st.steady),
      true,
      'Steady view is on by default',
    )
    assert.equal(await page.evaluate(() => window.__viewer.look.cap), 0, 'Robot cover is off')
    // #42 & #47: Floor path hover snap + off-path target arrow + single-click jump + fade canvas stays behind UI panels
    assert.equal(await page.locator('#panoFade').count(), 1)
    assert.equal(
      await page.locator('#panoFade').evaluate((e) => getComputedStyle(e).zIndex),
      'auto',
      'panoFade stays behind UI panels like #mapPanel',
    )
    await page.evaluate(() => {
      window.__viewer.pv.pause()
      window.__viewer.seekFrame(0)
      window.__viewer.lookAhead()
      window.__viewer.draw()
    })
    const pathPt = await page.evaluate(() => {
      const pts = window.__tools.pathPoints(),
        z = (window.__viewer.T.camera?.floorZ ?? 0) + 0.015
      for (let k = pts.length - 1; k >= 0; k--) {
        const p = pts[k]
        if (!p || !p.seen || p.i < 8) continue
        const s = window.__scene.project([p.x, p.y, z])
        if (s && s[0] > 200 && s[0] < innerWidth - 200 && s[1] > 100 && s[1] < innerHeight - 120)
          return { x: s[0], y: s[1], i: p.i, wx: p.x, wy: p.y }
      }
      return null
    })
    if (pathPt) {
      const offPt = await page.evaluate(({ wx, wy }) => {
        const z = (window.__viewer.T.camera?.floorZ ?? 0) + 0.015
        for (const dy of [0.58, -0.58]) {
          const s = window.__scene.project([wx, wy + dy, z])
          if (s && s[0] > 120 && s[0] < innerWidth - 120 && s[1] > 80 && s[1] < innerHeight - 120)
            return { x: s[0], y: s[1], wx, wy }
        }
        return null
      }, pathPt)
      if (offPt) {
        await page.mouse.move(offPt.x, offPt.y)
        const offRing = await page.evaluate(() => window.__tools.ring)
        assert.ok(
          offRing &&
            !offRing.onPath &&
            offRing.ok &&
            Array.isArray(offRing.dir) &&
            Number.isFinite(offRing.tx) &&
            Number.isFinite(offRing.ty),
          'off-path floor ring points toward nearest ribbon jump target',
        )
        assert.ok(
          Math.abs(offRing.tx - offPt.wx) < 0.25,
          'off-path target lands perpendicularly on nearest ribbon point (no backward drift)',
        )
        // Single-clicking an off-path floor target jumps straight there without toggling Play
        await page.mouse.click(offPt.x, offPt.y)
        await page.waitForFunction(
          () =>
            window.__viewer.frameReady() &&
            window.__viewer.drawnFrame >= 5 &&
            window.__viewer.pv.paused,
        )
        await page.evaluate(() => {
          window.__viewer.pv.pause()
          window.__viewer.seekFrame(0)
          window.__viewer.lookAhead()
          window.__viewer.draw()
        })
      }
      const farPt = await page.evaluate(({ wx, wy }) => {
        const z = (window.__viewer.T.camera?.floorZ ?? 0) + 0.015
        for (const dy of [1.3, -1.3]) {
          const s = window.__scene.project([wx, wy + dy, z])
          if (s && s[0] > 80 && s[0] < innerWidth - 80 && s[1] > 60 && s[1] < innerHeight - 100)
            return { x: s[0], y: s[1] }
        }
        return null
      }, pathPt)
      if (farPt) {
        await page.mouse.move(farPt.x, farPt.y)
        assert.equal(
          await page.evaluate(() => window.__tools.ring),
          null,
          'far off-path floor (>0.85 m) does not offer a jump ring',
        )
      }
      await page.mouse.move(pathPt.x, pathPt.y)
      const snapped = await page.evaluate(() => !!window.__tools.ring?.onPath)
      assert.equal(snapped, true, 'hovering over floor ribbon snaps target ring to path')
      await page.mouse.click(pathPt.x, pathPt.y)
      await page.waitForFunction(
        () =>
          window.__viewer.frameReady() &&
          window.__viewer.drawnFrame >= 5 &&
          window.__viewer.pv.paused,
      )
    }
    // Minimap & camera minimize buttons fold each panel into a slim bar (remembered across reloads) and expand on click
    assert.equal(await page.locator('#mapIn').count(), 0, '+ button removed from minimap')
    assert.equal(await page.locator('#mapOut').count(), 0, '- button removed from minimap')
    assert.equal(await page.locator('#mapRot').count(), 1, 'Rotate button present on minimap')
    assert.equal(await page.locator('#mapMin').count(), 1, 'Minimize button present on minimap')
    assert.equal(
      await page.locator('#camMin').count(),
      1,
      'Minimize button present on camera panel',
    )
    const mapExpH = (await bounds('#mapPanel')).height
    await page.click('#mapMin')
    assert.equal(
      await page.locator('#mapPanel').evaluate((e) => e.classList.contains('folded')),
      true,
      'minimap folds into bar',
    )
    assert.equal(
      await page.locator('#map').isVisible(),
      false,
      'minimap canvas hidden while folded',
    )
    assert.ok((await bounds('#mapPanel')).height < mapExpH * 0.4, 'folded minimap bar is compact')
    await page.click('#mapMin')
    await visible('#map')
    const camExpH = (await bounds('#camPanel')).height
    await page.click('#camMin')
    assert.equal(
      await page.locator('#camPanel').evaluate((e) => e.classList.contains('folded')),
      true,
      'camera panel folds into bar',
    )
    assert.equal(
      await page.locator('#camViews').isVisible(),
      false,
      'camera video hidden while folded',
    )
    assert.ok((await bounds('#camPanel')).height < camExpH * 0.4, 'folded camera bar is compact')
    await page.click('#camMin')
    await visible('#camViews')
    const fullCrop = await page.evaluate(() => ({
      crop: window.__viewer.crop,
      w: window.__viewer.T.map.w,
      h: window.__viewer.T.map.h,
    }))
    assert.deepEqual(
      fullCrop.crop,
      { x0: 0, x1: fullCrop.w, y0: 0, y1: fullCrop.h },
      'minimap crop covers mapped floor',
    )
    const mapBefore = await bounds('#mapPanel')
    const mapCvBefore = await bounds('#map')
    assert.ok(
      Math.abs(mapBefore.width - mapCvBefore.width) <= 4,
      'map canvas fills panel width initially',
    )
    await page.click('#mapRot')
    assert.equal(
      await page.evaluate(() => window.__viewer.mv.rot),
      90,
      'rotate button turns minimap 90 deg clockwise',
    )
    const mapPreDrag = await bounds('#mapPanel')
    const grip = await bounds('#mapResize')
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2)
    await page.mouse.down()
    await page.mouse.move(grip.x - 80, grip.y + 60, { steps: 4 })
    await page.mouse.up()
    const mapAfter = await bounds('#mapPanel')
    const mapCvAfter = await bounds('#map')
    assert.ok(mapAfter.width > mapPreDrag.width + 40, 'dragging bottom-left corner widens minimap')
    assert.ok(
      Math.abs(mapAfter.width - mapCvAfter.width) <= 4,
      'map canvas fills panel width after resize',
    )
    const badge = await bounds('#badge')
    assert.ok(Math.abs(badge.x + badge.width / 2 - page.viewportSize().width / 2) < 1)
    assert.equal(await page.evaluate(() => window.__viewer.rearV.hasAttribute('src')), false)
    await page.click('[data-cam=both]')
    await page.waitForFunction(() => window.__viewer.rearV.readyState >= 2)
    assert.ok((await bounds('#rearBox')).width < (await bounds('#ctrlBox')).width)
    const inset = page.locator('#camViews .inset .camSwap')
    assert.equal(await inset.innerText(), '')
    await inset.click()
    assert.equal(await inset.innerText(), '')
    assert.ok((await bounds('#ctrlBox')).width < (await bounds('#rearBox')).width)
    assert.deepEqual(await bounds('#timeline'), timeline)
    await page.reload()
    await page.waitForFunction(() => window.__viewer?.mapImg && !window.__viewer.pv.seeking)
    assert.equal(
      await page.evaluate(() => window.__viewer.mv.rot),
      90,
      'minimap rotation persists across reload',
    )
    const mapReloaded = await bounds('#mapPanel')
    assert.ok(
      Math.abs(mapReloaded.width - mapAfter.width) <= 4,
      'minimap custom size persists across reload',
    )
    await page.click('#mapReset')
    assert.equal(
      await page.evaluate(() => window.__viewer.mv.rot),
      0,
      'reset button clears rotation',
    )
    await page.locator('#mapResize').dblclick()
    const mapReset = await bounds('#mapPanel')
    assert.ok(
      Math.abs(mapReset.width - mapBefore.width) < 4,
      'double-clicking resize grip resets minimap size',
    )

    await page.waitForFunction(
      () => window.__notes.storage === 'file' && !window.__viewer.pv.seeking,
    )
    await page
      .locator('#lyRail')
      .getByRole('button', { name: /^Notes/ })
      .click()
    if (!(await page.locator('#npShow').isVisible())) await page.click('#npTabNotes')
    await page.uncheck('#npShow')
    await page
      .locator('#lyRail')
      .getByRole('button', { name: /^Notes/ })
      .click()
    await page.click('#lyNote')
    for (const [x, y] of [
      [460, 300],
      [610, 330],
      [500, 450],
    ])
      await page.mouse.click(x, y)
    await page.keyboard.press('Enter')
    await visible('#noteCard')
    const id = await page.evaluate(() => window.__notes.card.edit.id)
    const saved = page.waitForResponse(
      (r) => r.url().endsWith('/api/notes') && r.request().method() === 'PUT',
    )
    await click('Save note')
    assert.ok((await saved).ok())
    const visibleShape = (id) =>
      window.__notes?.shown.some((s) => s.n.id === id && s.g.kind === 'shape')
    await page.waitForFunction(visibleShape, id)
    const exported = page.waitForEvent('download')
    await page.evaluate(() => window.__notes.exportCsv())
    const csv = await readFile(await (await exported).path(), 'utf8')
    assert.match(
      csv,
      /http:\/\/127\.0\.0\.1:\d+\/run\/[^/]+\/#note=1\b/,
      'the spreadsheet links open this run',
    )
    await page.reload()
    await page.waitForFunction(() => window.__notes?.storage === 'file')
    await page.evaluate(
      (id) =>
        window.__notes.jumpTo(
          window.__notes.doc.items.find((n) => n.id === id),
          false,
        ),
      id,
    )
    await page.waitForFunction(visibleShape, id)
    const mobileCache = join(home, 'cache', 'mobile')
    await mkdir(mobileCache, { recursive: true })
    for (const name of ['First', 'Second']) {
      const source = join(inbox, name, 'viewer', 'media', 'pano_4k.mp4')
      await copyFile(source, mobilePath(home, source))
    }
    // The phone copy can fail before the viewer's scripts run. The full video must still open.
    const early = await browser.newPage({ viewport: { width: 390, height: 844 } })
    try {
      await early.route('**/media/pano_mobile.mp4', (route) => route.abort())
      await early.route('**/data/track.js', async (route) => {
        await new Promise((done) => setTimeout(done, 700))
        await route.continue()
      })
      await early.goto(page.url())
      await early.waitForFunction(
        () =>
          window.__viewer?.frameReady() && window.__viewer.pv.currentSrc.includes('pano_4k.mp4'),
      )
    } finally {
      await early.close()
    }
    const touch = await browser.newPage({ hasTouch: true, viewport: { width: 390, height: 844 } })
    try {
      const panos = []
      touch.on('request', (r) => {
        if (r.url().includes('/media/pano_')) panos.push(r.url())
      })
      await touch.goto(page.url())
      await touch.waitForFunction(() => window.__viewer?.mapImg && window.__dateSplit?.available)
      await touch.evaluate(async () => {
        await window.__dateSplit.open()
        window.__dateSplit.setMode('reveal')
      })
      await touch.waitForFunction(
        () => window.__viewer.frameReady() && document.querySelector('#dsVid').readyState >= 2,
      )
      assert.ok(
        panos.length >= 2 && panos.every((url) => url.includes('pano_mobile.mp4')),
        'both dates open small, without starting a 4K download',
      )
      await checkRevealDrag(touch, '#dsHandle')
      const initial = await touch.evaluate(() => window.__viewer.st.frame)
      for (const file of ['pano_4k.mp4', 'pano_mobile.mp4']) {
        await touch.tap('#dispBtn')
        await touch.getByRole('checkbox', { name: 'Lower resolution' }).waitFor()
        assert.ok(await touch.locator('#performanceModeHint').isVisible())
        await shot(touch, 'display-phone')
        await touch.tap('#dataSaverHint')
        await touch.tap('#dispBtn')
        await touch.waitForFunction(
          (file) =>
            window.__viewer.frameReady() &&
            ['pv', 'dsVid'].every((id) => {
              const video = document.getElementById(id)
              return video.currentSrc.includes(file) && video.readyState >= 2 && !video.seeking
            }),
          file,
        )
        assert.equal(await touch.evaluate(() => window.__viewer.st.frame), initial)
        assert.equal(await touch.locator('#badge').textContent(), '256p')
      }
      await touch.evaluate(() => window.__dateSplit.close())
      // Mobile portrait layout: no Back/brand logo in bottom rail, page menu button matches rail button height, minimap canvas fills panel width
      assert.equal(
        await touch.locator('#lyRail .r360-first').isVisible(),
        false,
        'mobile rail omits Back and Robot360 brand',
      )
      const mMenuBox = await touch.locator('#lyRail .r360-menu').boundingBox()
      const mRailBtn = await touch.locator('#lyRail .ly-btn:visible').first().boundingBox()
      assert.ok(
        mMenuBox && mRailBtn && Math.abs(mMenuBox.height - mRailBtn.height) <= 4,
        'mobile page menu button matches rail button height',
      )
      const mMapPanel = await touch.locator('#mapPanel').boundingBox()
      const mMapCv = await touch.locator('#map').boundingBox()
      assert.ok(
        mMapPanel && mMapCv && Math.abs(mMapPanel.width - mMapCv.width) <= 4,
        'mobile minimap canvas fills #mapPanel width',
      )
      // All visible buttons on mobile portrait bottom rail share the same vertical centre and height
      const mRailBoxes = await touch.locator('#lyRail .ly-btn:visible').evaluateAll((els) =>
        els.map((e) => {
          const r = e.getBoundingClientRect()
          return { y: r.y, h: r.height }
        }),
      )
      assert.ok(
        mRailBoxes.length >= 4 &&
          mRailBoxes.every(
            (b) => Math.abs(b.y - mRailBoxes[0].y) <= 1.5 && Math.abs(b.h - mRailBoxes[0].h) <= 1.5,
          ),
        'mobile bottom rail buttons align on one baseline',
      )
      // Mobile date pill sits top-most left and floor plan sits top-most right (no separate 4K top row)
      const mDate = await touch.locator('#rpDateWrap').boundingBox()
      assert.ok(mDate && mDate.y <= 12 && mDate.x <= 12, 'mobile date pill sits top-most left')
      assert.ok(
        mMapPanel && mMapPanel.y <= 12 && Math.abs(mMapPanel.y - mDate.y) <= 2,
        'mobile floor plan aligns top-most right with date pill',
      )
      // Mobile 4K badge sits under date pill on the left and never overlaps #mapPanel
      const mBadge = await touch.locator('#badge').boundingBox()
      assert.ok(
        mBadge &&
          mBadge.x + mBadge.width <= mMapPanel.x + 1 &&
          mBadge.y >= mDate.y + mDate.height - 1,
        'mobile 4K badge stays clear of #mapPanel',
      )
      // Mobile minimized robot's camera keeps its title visible (not collapsed to 0 px by .camHdrBtns)
      if (await touch.locator('#camPanel').isVisible()) {
        await touch.click('#camMin')
        await touch.waitForFunction(() =>
          document.getElementById('camPanel').classList.contains('folded'),
        )
        const mCamTitle = await touch.locator('#camTitle').boundingBox()
        assert.ok(
          mCamTitle && mCamTitle.width >= 24,
          `mobile minimized camera title is visible (width=${mCamTitle?.width})`,
        )
        // In mobile portrait Split view, #camPanel moves into top 360 pane so .cloud-mini and #dsBar never cover it
        await touch.evaluate(() => window.__cloud.setSplit(true))
        await touch.waitForFunction(() => document.body.classList.contains('cloud-split'))
        const mCamSplit = await touch.locator('#camPanel').boundingBox()
        const mCloudMini = await touch.locator('#cloudMini').boundingBox()
        assert.ok(
          mCamSplit && mCloudMini && mCamSplit.y + mCamSplit.height <= mCloudMini.y,
          'mobile portrait cloud split keeps #camPanel clear of .cloud-mini',
        )
        await touch.evaluate(() => window.__cloud.setSplit(false))
        await touch.evaluate(() => window.__dateSplit.open())
        await touch.waitForFunction(() => document.body.classList.contains('date-split'))
        const mCamDs = await touch.locator('#camPanel').boundingBox()
        const mDsBar = await touch.locator('#dsBar').boundingBox()
        assert.ok(
          mCamDs && mDsBar && mCamDs.y + mCamDs.height <= mDsBar.y,
          'mobile portrait date split keeps #camPanel clear of #dsBar',
        )
        await touch.evaluate(() => window.__dateSplit.close())
        await touch.click('#camMin')
      }
      for (const [width, height] of [
        [390, 844],
        [844, 390],
        [768, 1024],
        [1024, 768],
      ]) {
        await touch.setViewportSize({ width, height })
        await touch.locator('#fbBtn').tap({ trial: true })
        const feedback = await touch.locator('#fbBtn').boundingBox()
        const player = await touch.locator('#bar').boundingBox()
        assert.ok(feedback.x >= width - 70)
        const gap = player.y - feedback.y - feedback.height
        assert.ok(gap >= 0 && gap < 20)
      }
      const icon = await touch.locator('#fbBtn svg').boundingBox()
      await touch.tap('#fbBtn')
      await touch.waitForSelector('#fbBtnBox')
      assert.deepEqual(await touch.locator('#fbBtnBox svg').boundingBox(), icon)
      await touch.keyboard.press('Escape')
      await touch.waitForSelector('.fb-ov', { state: 'hidden' })
      // on a phone the open menu covers the Feedback bubble: its copy sits on top
      await touch.setViewportSize({ width: 390, height: 844 })
      const legacy = {
        id: 'fb-20250101-000000-0001',
        created: '2025-01-01',
        note: 'Check the map.',
      }
      await mkdir(join(root, 'feedback'), { recursive: true })
      await writeFile(join(root, 'feedback', legacy.id + '.json'), JSON.stringify(legacy))
      await touch.tap('#fbBtn')
      await touch.tap('.fb-earlier')
      assert.equal(await touch.locator('.fb-item .fb-number').innerText(), '#1')
      await shot(touch, 'feedback-phone')
      await touch.keyboard.press('Escape')
      await touch.waitForSelector('.fb-ov', { state: 'hidden' })
      assert.ok(await feedbackOverMenu(touch, '#dispBtn', '.tl-disp'))
      await touch.setViewportSize({ width: 390, height: 844 })
      await touch.goto(url + '/compare.html?run=Second&stop=1&mode=reveal')
      await touch.waitForFunction(() => window.__compare?.panes.every((p) => p.ready))
      await checkRevealDrag(touch, '#revealBar')
      assert.ok(
        await touch.evaluate(() =>
          window.__compare.panes.every((p) => p.video.currentSrc.includes('pano_mobile.mp4')),
        ),
      )
    } finally {
      await touch.close()
    }
    const siteReady = Promise.withResolvers()
    await page.route(
      url + '/api/site',
      async (route) => {
        await siteReady.promise
        await route.continue()
      },
      { times: 1 },
    )
    try {
      await page.goto(url + '/compare.html?run=Second&stop=1')
      const pending = await page.evaluate(() => window.feedbackContext().compare.panes)
      assert.ok(pending.every((p) => !p.still && p.rate === 1))
    } finally {
      siteReady.resolve()
    }
    await page.waitForFunction(() => window.__compare?.state().panes.every((p) => p.still))
    // Seeking a pane within the same run must keep a texture visible instead of flashing black mid-seek
    const noBlackFlash = await page.evaluate(() => {
      const c = window.__compare
      const p = c.panes[0]
      const target = p.frame > 10 ? 0 : 15
      c.seekPane(p, target)
      return !!c.shown(p)
    })
    assert.equal(noBlackFlash, true)
    // Feedback 8976: the side labels say how far from the stop, not where the picture came from (that is the tooltip).
    assert.doesNotMatch(await page.locator('#lblA .s').innerText(), /export|video/)
    await page.click('#mReveal')
    await visible('#revealBar')
    await feedbackOverMenu(page, '#helpBtn', '.cp-help')
    // B missed A's opening stop and reaches its last frame while A is still running.
    // No `times` here: when the last limited route expires while another is still in route.fetch(), Playwright turns
    // interception off and continues that request itself, so its fulfill throws "Route is already handled!" (CI on
    // Node 22). Unroute both once the panes show instead; unroute waits for handlers still running.
    const missedSite = async (route) => {
      const site = await (await route.fetch()).json()
      site.runs.find((run) => run.id === 'Second').stops = []
      const first = site.runs.find((run) => run.id === 'First')
      Object.assign(first.stops[0], { frame: 0, from: 0, to: 1.5 })
      await route.fulfill({ json: site })
    }
    const missedTrack = async (route) => {
      const t = await (await route.fetch()).json()
      for (let f = 0; f < t.frames; f++) {
        t.rows[4 * f] =
          t.run === 'First' ? Math.min(600, Math.max(100, f * 10)) : 100 + (500 * f) / 79
      }
      await route.fulfill({ json: t })
    }
    await page.route(url + '/api/site', missedSite)
    await page.route(url + '/api/track?*', missedTrack)
    await page.goto(url + '/compare.html?a=First&run=Second&stop=1')
    await page.waitForFunction(() =>
      window.__compare?.panes.every((p) => window.__compare.shown(p)),
    )
    await page.unroute(url + '/api/site', missedSite)
    await page.unroute(url + '/api/track?*', missedTrack)
    assert.match(await page.locator('#msgB').innerText(), /missed.*First frame/)
    await page.click('#playAll')
    await page.waitForFunction(() => window.__compare.panes[0].frame > 1)
    assert.ok(
      await page.evaluate(() => {
        const b = window.__compare.panes[1]
        return b.frame === 0 && b.video.paused && !window.__compare.panes[0].video.paused
      }),
    )
    await page.waitForFunction(() =>
      window.__compare.state().panes.every((p) => p.playing && p.frame > 0),
    )
    await page.evaluate(() => {
      const [a, b] = window.__compare.panes
      b.video.onseeking = () => {
        if (a.frame > 50 && b.video.currentTime < 1) b.rewound = true
      }
    })
    await page.waitForFunction(() => window.__compare.panes[0].video.ended)
    assert.ok(
      await page.evaluate(() => {
        const b = window.__compare.panes[1]
        return b.frame === 79 && b.video.paused && b.video.currentTime > 7.8 && !b.rewound
      }),
    )
    await page.click('#playAll')
    await page.waitForFunction(() => window.__compare.panes.every((p) => p.frame < 15))
    await page.click('#playAll')
    // After a jump each side draws the picture of the moment it names, not the one from before the jump.
    for (const frame of [60, 22, 71, 35, 48, 12, 66, 29]) {
      const off = await page.evaluate(async (frame) => {
        const c = window.__compare,
          gl = document.getElementById('cv').getContext('webgl2')
        const settled = (p) => !p.video.seeking && p.pendingSeek === null && p.vFrame === p.frame
        c.seekPane(c.panes[0], frame)
        while (!c.panes.every(settled)) await new Promise(requestAnimationFrame)
        return c.panes.map((p) => {
          const { videoWidth: w, videoHeight: h } = p.video
          const drawn = new Uint8Array(w * h * 4),
            fb = gl.createFramebuffer()
          gl.bindFramebuffer(gl.FRAMEBUFFER, fb)
          gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, p.vtex, 0)
          gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, drawn)
          gl.bindFramebuffer(gl.FRAMEBUFFER, null)
          gl.deleteFramebuffer(fb)
          const x = new OffscreenCanvas(w, h).getContext('2d')
          x.drawImage(p.video, 0, 0)
          const want = x.getImageData(0, 0, w, h).data
          let differ = 0
          for (let i = 0; i < want.length; i += 4) if (Math.abs(want[i] - drawn[i]) > 24) differ++
          return differ / (w * h)
        })
      }, frame)
      assert.ok(
        off.every((d) => d < 0.002),
        `the picture belongs to frame ${frame}, ${off} of its pixels differ`,
      )
    }
    // Half-runs on a multi-floor site: Site Inspections filters by floor & route, groups strictly by calendar day,
    // puts route names in bold, hides Stops 0/0, and Compare never pairs two different half-routes.
    const halfPage = await browser.newPage({ viewport: { width: 1280, height: 800 } })
    halfPage.on('pageerror', (e) => errors.push(e.message))
    try {
      const baseSite = await fetch(url + '/api/site').then((r) => r.json())
      const baseRun = baseSite.runs[0]
      const baseFloor = baseSite.floors[0]
      const mockSite = {
        ...baseSite,
        floors: [
          {
            ...baseFloor,
            id: 'L2',
            name: 'Level 2',
            openIssues: 0,
            routes: [
              { id: 'l2-half-loop', name: 'l2-half-loop', stops: [] },
              { id: 'l2-half-loop-2', name: 'l2-half-loop-2', stops: [] },
            ],
          },
          {
            ...baseFloor,
            id: 'L3',
            name: 'Level 3',
            openIssues: 0,
            routes: [{ id: 'l3-loop', name: 'l3-loop', stops: baseFloor.routes[0].stops }],
          },
        ],
        runs: [
          {
            ...baseRun,
            id: 'First',
            label: '14 Dec 10:33',
            start: '2026-12-14T10:33:00',
            end: '2026-12-14T10:34:27',
            duration: 87,
            floor: 'L3',
            route: 'l3-loop',
            stopsReached: 0,
            stopsTotal: 2,
          },
          {
            ...baseRun,
            id: 'Second',
            label: '14 Dec 14:55',
            start: '2026-12-14T14:55:00',
            end: '2026-12-14T14:55:51',
            duration: 51,
            floor: 'L2',
            route: 'l2-half-loop',
            stops: [],
            stopsReached: 0,
            stopsTotal: 0,
          },
          {
            ...baseRun,
            id: 'Third',
            label: '14 Dec 16:54',
            start: '2026-12-14T16:54:00',
            end: '2026-12-14T16:55:04',
            duration: 64,
            floor: 'L2',
            route: 'l2-half-loop-2',
            stops: [],
            stopsReached: 0,
            stopsTotal: 0,
          },
        ],
      }
      await halfPage.route(url + '/api/site', (route) => route.fulfill({ json: mockSite }))
      // Inspections (Hafiz 14 Dec): one box per day, then each floor, then its runs, newest first
      await halfPage.goto(url + '/site.html')
      await halfPage.locator('#visits .visit h4').first().waitFor()
      assert.deepEqual(
        await halfPage.evaluate(() =>
          [...document.querySelectorAll('#visits .visit')].map((v) => ({
            day: v.querySelector('h3').textContent,
            rows: [...v.querySelectorAll('h4, .run .when')].map((e) => e.textContent),
          })),
        ),
        [{ day: 'Mon 14 Dec 2026', rows: ['Level 2', '16:54', '14:55', 'Level 3', '10:33'] }],
      )
      await shot(halfPage, 'inspections-by-day')
      await halfPage.route(url + '/api/spot*', (route) =>
        route.fulfill({
          json: {
            items: [
              { run: 'Second', frame: 5, dist: 0.1, K: 0, heading: 0 },
              { run: 'Third', frame: -1, dist: 9.5, K: 0, heading: 0 },
            ],
          },
        }),
      )
      // Compare in spot mode refuses to pair non-overlapping half-runs
      await halfPage.goto(url + '/compare.html?run=Second&x=1&y=1')
      await halfPage.waitForFunction(() =>
        /No other run of l2-half-loop/.test(document.querySelector('#msgA').textContent),
      )
      // When a floor has 2 comparable routes (each with 2 runs, 0 stops), #routeSel switches between them without mixing
      const mockTwoRoutes = {
        ...mockSite,
        runs: [
          { ...mockSite.runs[1], id: 'First', label: '13 Dec 14:55', start: '2026-12-13T14:55:00' },
          {
            ...mockSite.runs[1],
            id: 'Second',
            label: '14 Dec 14:55',
            start: '2026-12-14T14:55:00',
          },
          {
            ...mockSite.runs[2],
            id: 'First2',
            label: '13 Dec 16:54',
            start: '2026-12-13T16:54:00',
          },
          {
            ...mockSite.runs[2],
            id: 'Second2',
            label: '14 Dec 16:54',
            start: '2026-12-14T16:54:00',
          },
        ],
      }
      await halfPage.unroute(url + '/api/site')
      await halfPage.route(url + '/api/site', (route) => route.fulfill({ json: mockTwoRoutes }))
      await halfPage.route(url + '/api/track?*', async (route) => {
        const res = await fetch(url + '/api/track?run=First')
        const t = await res.json()
        const reqRun = new URL(route.request().url()).searchParams.get('run')
        await route.fulfill({ json: { ...t, run: reqRun } })
      })
      await halfPage.goto(url + '/compare.html?run=Second')
      await halfPage.waitForFunction(
        () =>
          !document.querySelector('#routeSel').hidden && window.__compare?.runsHere.length === 2,
      )
      assert.deepEqual(
        await halfPage.evaluate(() => window.__compare.runsHere.map((r) => r.route)),
        ['l2-half-loop', 'l2-half-loop'],
      )
      await halfPage.selectOption('#routeSel', 'l2-half-loop-2')
      await halfPage.waitForFunction(() =>
        window.__compare?.runsHere.every((r) => r.route === 'l2-half-loop-2'),
      )
      // A run that reached no stop still compares with the route's other runs (Hafiz 14 Dec): Compare in its row and in
      // the bar, opening along the route instead of at a stop it never stood at
      const mockMissedStops = {
        ...mockSite,
        runs: [
          {
            ...mockSite.runs[0],
            id: 'Older',
            label: '10 Dec 16:54',
            start: '2026-12-10T16:54:00',
            stopsReached: 1,
          },
          { ...mockSite.runs[0], stops: [] },
        ],
      }
      await halfPage.unroute(url + '/api/site')
      await halfPage.route(url + '/api/site', (route) => route.fulfill({ json: mockMissedStops }))
      await halfPage.goto(url + '/site.html?floor=L3&run=First')
      await halfPage.locator('#visits .run.selected').waitFor()
      assert.equal(
        await halfPage
          .locator('#visits .run.selected a', { hasText: 'Compare' })
          .getAttribute('href'),
        'compare.html?run=First',
      )
      assert.equal(
        await halfPage
          .locator('#r360nav [data-place=compare]:visible')
          .getAttribute('aria-disabled'),
        null,
      )
      await shot(halfPage, 'compare-no-stops')
      await halfPage.goto(url + '/compare.html?run=First')
      await halfPage.waitForFunction(
        () => window.__compare?.runsHere.length === 2 && window.__compare.view.where === 'route',
      )
      assert.equal(await halfPage.locator('#stopSel').inputValue(), 'route')
    } finally {
      await halfPage.unrouteAll({ behavior: 'wait' })
      await halfPage.close()
    }
    const action = { 'X-Robot360-Action': 'capture' }
    for (const headers of [action, { Origin: url }, { ...action, Origin: 'https://example.org' }]) {
      const response = await fetch(url + '/api/capture/quit', { method: 'POST', headers })
      assert.equal(response.status, 403)
    }
    await page.goto(url + '/wizard.html')
    await visible('#sName')
    const opened = await firstSpot(page)
    assert.deepEqual(
      { ...opened, places: 0 },
      { back: false, brand: true, same: true, fits: true, places: 0 },
    )
    await shot(page, 'wizard-brand')
    await page.click('#fbBtn')
    await page.click('.fb-whole')
    await page.fill('.fb-note', 'Please check the map labels.')
    await page.click('.fb-send')
    assert.equal(await page.locator('.fb-thanks').innerText(), 'Feedback #2 saved.')
    await page.locator('.fb-foot .fb-link').click()
    await page.locator('.fb-item .fb-number').first().waitFor()
    assert.deepEqual(await page.locator('.fb-item .fb-number').allInnerTexts(), ['#2', '#1'])
    // #46: long page title truncates cleanly so "Open ›" never wraps onto a second line
    const fbTopCheck = await page.evaluate(() => {
      const itop = document.querySelector('.fb-item .fb-itop')
      const dim = itop.querySelector('.fb-dimtext')
      const orig = dim.textContent
      dim.textContent =
        'Dec 14, 09:26 PM · office · Level 3 · 8 Dec 15:04 - very long run report title that would wrap'
      const nr = itop.querySelector('.fb-number').getBoundingClientRect()
      const or = itop.querySelector('.fb-openhint').getBoundingClientRect()
      const ok = Math.abs(or.top - nr.top) < 6 && dim.scrollWidth > dim.clientWidth
      dim.textContent = orig
      return ok
    })
    assert.equal(
      fbTopCheck,
      true,
      'long feedback header metadata truncates without wrapping Open ›',
    )
    await shot(page, 'feedback-number')
    await page.locator('.fb-item .fb-number').first().click()
    assert.equal(await page.locator('.fb-detail .fb-number').innerText(), '#2')
    await page.click('.fb-foot .fb-prim')
    await page.locator('.fb-ov').waitFor({ state: 'detached' })
    await page.getByText('Map a floor', { exact: true }).first().click()
    await page.getByRole('heading', { name: 'Which floor?' }).waitFor()
    assert.ok(await page.locator('#sessionList').isDisabled())
    assert.equal(await page.locator('#sessionList option').innerText(), 'No mapping sessions yet')
    const mapSteps = await page.locator('#nav button').allInnerTexts()
    assert.deepEqual(
      mapSteps.map((t) => t.replace(/^\d+\s*/, '').trim()),
      ['Which floor?', 'Map the floor', 'Collect the map', 'Save the map'],
    )
    await page.locator('#nav button', { hasText: 'Map the floor' }).click()
    await page.getByRole('heading', { name: '2. Map the floor' }).waitFor()
    assert.equal(await page.getByRole('button', { name: 'Check robot' }).count(), 1)
    assert.equal(await page.getByRole('button', { name: 'Check X5' }).count(), 0)
    assert.equal(await page.getByRole('button', { name: 'Start all recording' }).count(), 0)
    assert.ok(await page.getByRole('button', { name: 'Start mapping', exact: true }).isDisabled())
    const mapping = await browser.newPage()
    mapping.on('pageerror', (e) => errors.push(e.message))
    try {
      let phase = 'idle'
      const state = () => ({
        phase,
        prefix: 'demo-l1',
        session: 'demo',
        message: phase === 'building' ? 'Building map. Walk the route with the controller.' : phase,
      })
      await mapping.route('**/api/capture/status', async (route) => {
        const status = await (await route.fetch()).json()
        status.sessions.unshift(
          { name: 'walk', site: 'demo', floor: 'L1', route: 'l1-loop', maps: [] },
          { name: 'demo', site: 'demo', floor: 'L1', route: 'l1-mapping', maps: [] },
        )
        await route.fulfill({ json: { ...status, devices: true, mapping: state() } })
      })
      const commands = []
      await mapping.route('**/api/capture/mapping', async (route) => {
        const { op, session, confirmed } = route.request().postDataJSON()
        commands.push([op, session, confirmed])
        phase = { connect: 'connected', start: 'building', stop: 'finished' }[op]
        await route.fulfill({ json: { ok: true, mapping: state() } })
      })
      await mapping.goto(url + '/wizard.html')
      const picker = mapping.locator('#sessionList')
      const choices = () => picker.locator('option:not([disabled])').allTextContents()
      const recent = () => mapping.locator('#sessList .sess b').allTextContents()
      await picker.selectOption('walk')
      assert.ok(!(await choices()).includes('demo'))
      assert.ok(!(await recent()).includes('demo'))
      await mapping.click('[data-tab=map]')
      assert.deepEqual(await choices(), ['demo'])
      assert.deepEqual(await recent(), ['demo'])
      await picker.selectOption('demo')
      await mapping.click('[data-tab=route]')
      assert.equal(await picker.inputValue(), 'walk')
      await mapping.click('[data-tab=map]')
      assert.equal(await picker.inputValue(), 'demo')
      await mapping.reload()
      await mapping.locator('#sessList .sess.sel').waitFor()
      assert.equal(await picker.inputValue(), 'demo')
      assert.deepEqual(await choices(), ['demo'])
      await mapping.locator('#nav button', { hasText: 'Map the floor' }).click()
      const control = (name) =>
        mapping.locator('#mappingControls').getByRole('button', { name, exact: true })
      await control('Connect').click()
      mapping.once('dialog', (d) => d.dismiss())
      await control('Start mapping').click()
      assert.equal(commands.length, 1)
      mapping.once('dialog', (d) => d.accept())
      await control('Start mapping').click()
      await mapping.locator('#mappingControls [role=status]', { hasText: 'Building map' }).waitFor()
      assert.ok(await mapping.locator('#card .foot .primary').isDisabled())
      await shot(mapping, 'mapping')
      mapping.once('dialog', (d) => d.accept())
      await control('Stop mapping').click()
      await mapping.locator('#mappingControls [role=status]', { hasText: 'finished' }).waitFor()
      assert.ok(await mapping.locator('#card .foot .primary').isEnabled())
      assert.deepEqual(commands, [
        ['connect', 'demo', false],
        ['start', 'demo', true],
        ['stop', 'demo', true],
      ])
    } finally {
      await mapping.unrouteAll({ behavior: 'wait' })
      await mapping.close()
    }
    await page.getByText('Route capture', { exact: true }).first().click()
    const routeSteps = await page.locator('#nav button').allInnerTexts()
    assert.ok(routeSteps.some((t) => /Stitch the 360 video/.test(t)))
    assert.ok(routeSteps.some((t) => /Process and view/.test(t)))
    // Route capture → Record the run → Map on robot: list maps, pick another map, confirm and call loadMap
    await page.route(url + '/api/capture/status', async (route) => {
      const resp = await route.fetch()
      const data = await resp.json()
      await route.fulfill({ response: resp, json: { ...data, devices: true } })
    })
    await page.evaluate(() => window.refresh())
    await page.locator('#nav button', { hasText: 'Record the run' }).click()
    await visible('#loadMapBox')
    let loadedReq = null
    await page.route(url + '/api/capture/robotMaps', (route) =>
      route.fulfill({
        json: {
          ok: true,
          active: 'office-l2-2026',
          names: ['office-l3-2026', 'office-l2-2026'],
          out: '',
        },
      }),
    )
    await page.route(url + '/api/capture/loadMap', async (route) => {
      loadedReq = route.request().postDataJSON()
      await route.fulfill({
        json: {
          ok: true,
          name: loadedReq.name,
          active: loadedReq.name,
          out: `Active map confirmed: ${loadedReq.name}`,
        },
      })
    })
    await page.click('#loadMapRefresh')
    await page.waitForFunction(() => document.querySelectorAll('#loadMapSel option').length === 2)
    await page.selectOption('#loadMapSel', 'office-l3-2026')
    assert.equal(await page.locator('#loadMapBtn').isDisabled(), false)
    page.once('dialog', (d) => d.accept())
    await page.click('#loadMapBtn')
    await page.waitForFunction(() => /Map office-l3-2026 loaded/.test(document.body.innerText))
    assert.deepEqual(loadedReq, { name: 'office-l3-2026', confirmed: true })
    assert.equal(
      await page.locator('#loadMapBtn').isDisabled(),
      true,
      'Load map disables once selected map is active',
    )
    await page.unroute(url + '/api/capture/robotMaps')
    await page.unroute(url + '/api/capture/loadMap')
    await page.unroute(url + '/api/capture/status')
    await page.locator('#nav button', { hasText: 'Which run?' }).click()
    // Collect UI: active X5 Bluetooth wake / Wi-Fi download renders live stages & spinner instead of red missing: or 0% of 0.0 GB
    const collectUi = await page.evaluate(() => {
      const box = document.createElement('div')
      document.body.appendChild(box)
      try {
        box.innerHTML =
          window.statusTable({
            rows: [
              { name: 'robot\\ map', ok: true, detail: 'map-1', need: true },
              {
                name: 'x5\\ 360 original',
                ok: false,
                active: true,
                detail: 'Waking X5 Wi-Fi over Bluetooth…',
                need: true,
              },
              {
                name: 'x5\\ .lrv',
                ok: false,
                active: true,
                detail: 'Waking X5 Wi-Fi over Bluetooth… (copied together with the 360 original)',
                need: true,
              },
            ],
          }) +
          window.jobHtml({
            state: 'copying',
            what: 'x5',
            session: '2026-12-14_office_l3_route',
            stage: 'Waking X5 Wi-Fi over Bluetooth…',
            files: ['VID_20261214_100000_00_001.insv', 'LRV_20261214_100000_01_001.lrv'],
            done: 0,
            total: 0,
            pct: 0,
            secs: 7,
            out: 'over the X5 Wi-Fi\nWaking X5 Wi-Fi over Bluetooth…\n',
          })
        const wake = {
          text: box.innerText,
          redCount: box.querySelectorAll('td.mk.no').length,
          busySpinCount: box.querySelectorAll('td.mk.busy .spin').length,
          indetBar: box.querySelectorAll('.bar.indet').length,
        }
        box.innerHTML = window.jobHtml({
          state: 'copying',
          what: 'x5',
          session: '2026-12-14_office_l3_route',
          stage: 'Downloading VID_20261214_100000_00_001.insv…',
          files: ['VID_20261214_100000_00_001.insv', 'LRV_20261214_100000_01_001.lrv'],
          done: 1_200_000_000,
          total: 2_400_000_000,
          pct: 50,
          secs: 32,
          out: '',
        })
        const progress = {
          text: box.innerText,
          indetBar: box.querySelectorAll('.bar.indet').length,
          barWidth: box.querySelector('.bar > div')?.style.width,
        }
        box.innerHTML =
          window.statusTable({
            rows: [
              {
                name: 'x5\\ 360 original',
                ok: false,
                detail:
                  'missing: VID_20261214_100000_00_001.insv downloads over the X5 Wi-Fi (or copy it from the card)',
                need: true,
              },
            ],
          }) +
          window.jobHtml({
            state: 'failed',
            what: 'x5',
            session: '2026-12-14_office_l3_route',
            stage: 'Download failed',
            files: ['VID_20261214_100000_00_001.insv'],
            done: 0,
            total: 0,
            pct: 0,
            secs: 18,
            out: 'FAILED: Could not join "X5": is the X5 on with Wi-Fi switched on?',
          })
        const failed = {
          text: box.innerText,
          redCount: box.querySelectorAll('td.mk.no').length,
          fixCount: box.querySelectorAll('.fix').length,
        }
        return { wake, progress, failed }
      } finally {
        box.remove()
      }
    })
    assert.equal(collectUi.wake.redCount, 0)
    assert.equal(collectUi.wake.busySpinCount, 2)
    assert.equal(collectUi.wake.indetBar, 1)
    assert.match(collectUi.wake.text, /Waking X5 Wi-Fi over Bluetooth… · 7 s/)
    assert.doesNotMatch(collectUi.wake.text, /0% of 0\.0 GB/)
    assert.doesNotMatch(collectUi.wake.text, /missing:/i)
    assert.equal(collectUi.progress.indetBar, 0)
    assert.equal(collectUi.progress.barWidth, '50%')
    assert.match(
      collectUi.progress.text,
      /50% of 2\.4 GB · Downloading VID_20261214_100000_00_001\.insv…, 32 s/,
    )
    assert.equal(collectUi.failed.redCount, 1)
    assert.equal(collectUi.failed.fixCount, 1)
    assert.match(collectUi.failed.text, /missing: VID_20261214_100000_00_001\.insv/)
    // A disposable run already has every source except its companion LRV. No device search is needed.
    const collectDir = join(inbox, 'Collection')
    for (const [folder, file] of [
      ['robot/map', 'occ_grid.yaml'],
      ['robot/bag', 'path.db3'],
      ['x5', 'clip.insv'],
      ['frontcam', 'front.mkv'],
      ['extras', 'desktop.ini'],
    ]) {
      await mkdir(join(collectDir, folder), { recursive: true })
      await writeFile(join(collectDir, folder, file), 'fixture')
    }
    const collection = await browser.newPage()
    try {
      await collection.goto(url + '/wizard.html')
      await collection.selectOption('#sessionList', 'Collection')
      await collection.locator('#nav button', { hasText: 'Collect the files' }).click()
      await collection.click('#collectBox button')
      const log = collection.locator('#collectBox > pre.out')
      await log.waitFor({ state: 'visible', timeout: 8000 })
      assert.match(await log.innerText(), /Found in session: .*360 original/)
      assert.match(await log.innerText(), /Still needed: \.lrv/)
      assert.match(terminal(), /\[Collect Collection\].*Still needed: \.lrv/)
      assert.doesNotMatch(
        await collection.locator('#collectBox').innerText(),
        /desktop\.ini|notes\.txt/,
      )
      await log.scrollIntoViewIfNeeded()
      await shot(collection, 'collection-log')
      await writeFile(join(collectDir, 'x5', 'clip.lrv'), 'fixture')
      await collection.evaluate(() => window.collectPass())
      await collection.getByText('All files of the run are in the session').waitFor()
      // A typed path that is missing pauses collection until the operator chooses.
      const choiceFile = join(collectDir, 'session.json')
      await writeFile(choiceFile, JSON.stringify({ inputs: { frontcam: 'elsewhere/front.mp4' } }))
      await collection.evaluate(() => window.startCollect())
      await collection.getByText('Your choice is needed').waitFor()
      assert.match(await collection.locator('#jobPill').innerText(), /Collect needs your choice/)
      await shot(collection, 'collection-choice')
      await collection.getByRole('button', { name: 'Collect everything else' }).click()
      await collection.getByText('Everything else is in the session').waitFor()
      assert.match(
        await collection.locator('#collectBox').innerText(),
        /Process still needs this file/,
      )
      await writeFile(choiceFile, '{}')
      await collection.getByRole('button', { name: 'Check again' }).click()
      await collection.getByText('All files of the run are in the session').waitFor()
    } finally {
      await collection.close()
    }
    // What's new dims the whole page: Feedback's copy sits over it
    assert.ok(await feedbackOverMenu(page, '#newsPill', '#newsBox', 'whatsnew-feedback'))
    const history = await page.locator('#newsBox').innerText()
    assert.match(history, /Original version/)
    assert.match(history, /8 Dec 2026/)
    assert.match(history, /Point cloud opens in robot view/)
    assert.ok(await page.locator('#newsBox li strong').count())
    assert.ok(await page.locator('#newsBox li code').count())
    assert.equal(
      await page.evaluate(() => window.newsText('**Map** `<file>` *change* <img>')),
      '<strong>Map</strong> <code>&lt;file&gt;</code> <em>change</em> &lt;img&gt;',
    )
    await page.keyboard.press('Escape')
    await page.click('#r360nav [data-place=site]:visible')
    await visible('#focus .on')
    assert.deepEqual(await firstSpot(page), { ...opened, back: true, brand: false })
    await shot(page, 'site-back')
    // ‹ Back goes back, it does not loop: Wizard → Site → Wizard, then Back, Back ends on the Wizard as it was opened,
    // with the name and no Back (Hafiz 14 Dec: "it loops back to back to back")
    await page.click('#r360nav [data-place=wizard]:visible')
    await visible('#sName')
    assert.equal((await firstSpot(page)).back, true)
    await page.click('#r360Back')
    await visible('#focus .on')
    assert.equal((await firstSpot(page)).back, true)
    await page.click('#r360Back')
    await visible('#sName')
    assert.deepEqual(await firstSpot(page), opened)
    await page.reload()
    await visible('#sName')
    assert.deepEqual(await firstSpot(page), opened)
    await page.click('#r360nav [data-place=site]:visible')
    await visible('#focus .on')
    // Share is a modal dialog (nothing outside it takes a press): Feedback's copy and box open inside it
    assert.ok(await feedbackOverMenu(page, '#siteShare', '#shareDialog'))
    await visible('#shareDialog [data-phone][aria-pressed="true"]')
    await visible('#shareDialog .tl-phone svg')
    const phoneLink = page.locator('[aria-label="Phone link"]')
    const phone = await phoneLink.inputValue()
    await page.evaluate(() =>
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async (link) => {
            window.copiedPhone = link
          },
        },
      }),
    )
    await page.locator('#shareDialog .phone-link button').click()
    assert.equal(await page.evaluate(() => window.copiedPhone), phone)
    await page.evaluate(() => {
      delete navigator.clipboard
    })
    assert.equal(
      await page.locator('#shareDialog').evaluate((d) => d.scrollWidth <= d.clientWidth),
      true,
    )
    await shot(page, 'site-share')
    await page.click('[aria-label="Close sharing"]')
    await page.click('#siteShare')
    assert.equal(await phoneLink.inputValue(), phone)
    const guest = await browser.newPage({ viewport: { width: 390, height: 844 } })
    try {
      await guest.goto(phone)
      await guest.waitForSelector('#focus .on')
      await guest.waitForSelector('#fbBtn')
      assert.ok((await guest.request.get(new URL('/run/First/thumb?s=4', phone).href)).ok())
      assert.equal(
        (await (await guest.request.get(new URL('/api/share', phone).href)).json()).edit,
        false,
      )
      for (const path of [
        '/api/feedback',
        '/wizard.html',
        '/api/station',
        '/api/capture/status',
        '/api/capture/findWorkspaces',
        '/api/capture/pickWorkspace',
        '/viewer/id',
      ]) {
        assert.equal((await guest.request.get(new URL(path, phone).href)).status(), 403)
      }
      assert.equal((await guest.request.post(new URL('/api/build', phone).href)).status(), 403)
      assert.equal(
        (
          await guest.request.post(new URL('/api/capture/mapping', phone).href, {
            headers: { Origin: new URL(phone).origin, 'X-Robot360-Action': 'capture' },
            data: { op: 'connect' },
          })
        ).status(),
        403,
      )
      // In 360 on a view-only link, every note, comment and room says it was not saved, and a reload claims nothing.
      const onPc = async () =>
        (await (await page.request.get(url + '/run/First/api/notes')).json()).items.length
      const before = await onPc()
      const loaded = () =>
        guest.waitForFunction(
          () => window.__notes?.storage !== 'loading' && window.__viewer.frameReady(),
        )
      const said = guest.locator('#noteToast.on')
      const refused = async (what) => {
        await said.filter({ hasText: 'This link is view only, so ' + what }).waitFor()
        const box = await said.boundingBox()
        assert.ok(box.x >= 0 && box.x + box.width <= 390, 'the message fits the phone')
        await guest.evaluate(() => {
          document.getElementById('noteToast').classList.remove('on')
          document.getElementById('noteToast').textContent = ''
        })
      }
      await guest.goto(new URL('/run/First/', phone).href)
      await loaded()
      for (const text of ['First try', 'Second try']) {
        await guest.evaluate(async () => {
          window.__notes.startDrawing()
          window.__notes.addVertex(190, 300)
          await window.__notes.finishDrawing()
        })
        await guest.locator('#noteCard textarea').first().fill(text)
        await guest.locator('#noteCard').getByRole('button', { name: 'Save note' }).click()
        await refused('your changes to the notes are not saved')
      }
      await guest.evaluate(() => window.__notes.openCard(window.__notes.doc.items[0]))
      await guest.locator('.nc-cby').fill('Guest')
      await guest.locator('.nc-ctxt').fill('Made-up comment')
      await guest.locator('.nc-ctxt').press('Enter')
      await refused('your comment is not saved')
      await guest.evaluate(() => window.__notes.toggleList(true, 'notes'))
      assert.match(await guest.locator('#npStore').textContent(), /^This link is view only/)
      await guest.reload()
      await loaded()
      await refused('your changes to the notes are not saved')
      for (let i = 0; i < 2; i++) {
        await guest.evaluate(() => {
          window.__rooms.setMode(true)
          const map = document.getElementById('map').getBoundingClientRect()
          for (const [x, y] of [
            [0.3, 0.3],
            [0.6, 0.3],
            [0.6, 0.6],
          ])
            window.__viewer.hooks.mapClick({
              clientX: map.x + map.width * x,
              clientY: map.y + map.height * y,
            })
          window.__rooms.finish()
          document.querySelector('.rm-bar .primary').click()
        })
        await refused('your change to the rooms is not saved')
      }
      assert.equal(await onPc(), before)
    } finally {
      await guest.close()
    }
    // Allowing editing makes another link. The view-only one stops.
    await page.getByRole('radio', { name: 'Can edit notes' }).check()
    await visible('text=The previous link has stopped')
    const editLink = await phoneLink.inputValue()
    assert.notEqual(editLink, phone)
    const editor = await browser.newPage({ viewport: { width: 390, height: 844 } })
    try {
      await assert.rejects(editor.request.get(phone))
      await editor.goto(editLink)
      assert.equal(
        (await (await editor.request.get(new URL('/api/share', editLink).href)).json()).edit,
        true,
      )
      // A guest writes and sends feedback. The team's list is not offered.
      const sent = editor.waitForResponse(
        (r) => r.url().endsWith('/api/feedback') && r.request().method() === 'POST',
      )
      await editor.waitForSelector('#fbBtn')
      await editor.evaluate(() => window.R360Feedback.start())
      await editor.waitForSelector('.fb-ov')
      assert.equal(
        await editor
          .locator('.fb-ov')
          .getByRole('button', { name: /Team feedback/ })
          .count(),
        0,
      )
      await editor.locator('.fb-ov').locator('.fb-plain').click()
      await editor.locator('.fb-card textarea').fill('Made-up guest remark')
      await editor.locator('.fb-send').click()
      assert.deepEqual(Object.keys(await (await sent).json()).sort(), ['id', 'number', 'ok'])
      await editor.getByText('Sent to the team.').waitFor()
      assert.equal(
        await editor
          .locator('.fb-card')
          .getByText('Team feedback')
          .filter({ visible: true })
          .count(),
        0,
      )
      await shot(editor, 'guest-feedback')
    } finally {
      await editor.close()
    }
    await shot(page, 'site-share-edit')
    await page.getByText('Stop phone sharing', { exact: true }).click()
    await visible('text=Show QR code')
    await page.click('#shareDialog [data-outside]')
    await visible('#shareDialog .r360o')
    const password = page.getByLabel('Password (optional)')
    await password.fill('example')
    await page.getByRole('radio', { name: 'Can edit notes' }).check()
    const required = page.getByLabel('Password (required)')
    assert.equal(await required.inputValue(), 'example')
    for (const short of ['', '1234567']) {
      await required.fill('')
      await required.pressSequentially(short)
      assert.equal(await required.evaluate((input) => input.checkValidity()), false)
    }
    assert.equal(
      await required.evaluate((input) => input.offsetWidth === input.parentElement.clientWidth),
      true,
    )
    await shot(page, 'outside-access')
    await page.click('#shareDialog [data-phone]')
    await visible('text=Show QR code')
    assert.equal((await (await page.request.get(url + '/api/share')).json()).lan, false)
    await page.goto(url + '/prepare.html')
    await page.waitForFunction(() => document.querySelectorAll('#ready .station-run').length === 2)
    await visible('#chooseFolder')
    await visible('#findDrive')
    await page.click('#findDrive')
    await page.waitForFunction(() =>
      Boolean(document.querySelector('#folderStatus')?.textContent?.trim()),
    )
    const badRoot = await page.evaluate(async () => {
      const r = await fetch('/api/capture/setDataRoot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Robot360-Action': 'capture' },
        body: JSON.stringify({ path: 'C:\\Temp\\Legacy\\Robot360_Data' }),
      })
      return { status: r.status, body: await r.json() }
    })
    assert.equal(badRoot.status, 400)
    assert.match(badRoot.body.error, /original app/i)
    await page.getByText('Check timing', { exact: true }).first().click()
    await visible('text=Aligned frame counts')
    await page.getByText('Save stop files', { exact: true }).first().click()
    await visible('text=1 picture')
    const firstRun = await page
      .locator('#ready .station-run')
      .first()
      .locator('a')
      .first()
      .getAttribute('href')
    const folder = join(inbox, firstRun.split('/')[2])
    const index = JSON.parse(await readFile(join(folder, 'stops.json'), 'utf8'))
    assert.equal(index.stops.length, 1)
    assert.equal(index.stops[0].reached, true)
    assert.ok((await readFile(join(folder, index.stops[0].image))).length > 100)
    const measurements = url + '/run/First/api/measurements'
    const revision = (await fetch(measurements)).headers.get('etag')
    assert.ok(revision)
    const save = (z) =>
      fetch(measurements, {
        method: 'PUT',
        headers: { 'If-Match': revision, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          items: [{ num: 1, a: [0, 0, 0], b: [0, 0, z], ea: 0.03, eb: 0.04 }],
        }),
      })
    assert.equal((await save(2)).status, 200)
    assert.equal((await save(2)).status, 200, 'sent again after a lost answer')
    assert.equal((await save(3)).status, 412, 'another change on the old version')
    const html = await (await fetch(url + '/report/First.html?offline=1')).text()
    assert.match(html, /data:image\/jpeg;base64,/)
    assert.match(html, /2\.00 m/)
    assert.match(html, /±5 cm/)
    assert.doesNotMatch(html, /src="\/|href=/)
    assert.equal(
      (
        await fetch(url + '/api/station', {
          method: 'POST',
          headers: { origin: 'https://example.invalid' },
        })
      ).status,
      403,
    )
    assert.equal((await fetch(url + '/report/First.html')).status, 200)
    await qaReport(url)
    // a narrow window folds the page buttons into a menu; Feedback leaves it open
    await page.setViewportSize({ width: 700, height: 800 })
    await page.goto(url + '/report/First.html')
    await feedbackOverMenu(page, '.r360-menu', '.r360-drop')
    await page.setViewportSize({ width: 1280, height: 800 })
  })
  assert.deepEqual(errors, [])
  const missing = join(root, 'moved')
  await advanced(
    'app.mjs',
    [],
    async (url) => {
      await page.goto(url + '/wizard.html')
      await page.getByRole('heading', { name: 'Shared folder unavailable' }).waitFor()
      const write = await fetch(url + '/api/capture/newSession', {
        method: 'POST',
        headers: { Origin: url, 'X-Robot360-Action': 'capture' },
        body: JSON.stringify({ name: 'Example' }),
      })
      assert.equal(write.status, 503)
      await mkdir(missing)
      await mkdir(join(missing, 'sessions'))
      await click('Try again')
      await visible('#sName')
      assert.equal(await page.locator('#rootKind').textContent(), 'Shared workspace')
    },
    { R360_PROJECT: missing, R360_SHARED: '1' },
  )
  console.log('Advanced viewer, site, run report and workspace recovery passed')
} finally {
  await browser.close()
  server.closeAllConnections()
  server.close()
  release()
  await rm(root, { force: true, recursive: true, maxRetries: 5 })
}
