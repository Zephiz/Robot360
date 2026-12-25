// Small faults of the 360 viewer that were reported once and must not come back, on a phone, a tablet and a PC: what a
// tap presses, what lies over what, where Top view leads back to, who can open a copied link, and where the outline of
// something new on the site stays. Made-up building (test/building.mjs). Pictures go to R360_SHOTS when it is set.
/* global window, document */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { lidar, visit } from './building.mjs'
import { launchBrowser, withServer } from './launch.mjs'

const root = mkdtempSync(join(tmpdir(), 'r360-viewer-browser-')),
  shots = process.env.R360_SHOTS,
  errors = [],
  FLOOR = -0.58,
  made = await visit(join(root, 'sessions'), {
    id: 'visit',
    map: 'demo-L1-20260101-090000',
    day: '2026-01-02',
    cloud: lidar({ spacing: 0.03 }),
    frame: { theta: 0, tx: 0, ty: 0, dz: FLOOR },
    stops: [
      [4.5, 3],
      [5.6, 3],
      [11, 3],
      [18, 3],
    ],
    hold: 25,
  })
// processed before the edge finder was last corrected: the viewer works the edges out itself
const edges = join(made.data, 'edges.json')
writeFileSync(edges, JSON.stringify({ ...JSON.parse(readFileSync(edges, 'utf8')), version: 2 }))
// a front camera
const tour = { ...made.tour, controller: made.tour.video, ctrlOffset: 0 }
writeFileSync(join(made.data, 'track.js'), 'window.TOUR = ' + JSON.stringify(tour) + ';\n')

const browser = await launchBrowser()
const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }
const ready = () => window.__viewer?.frameReady() && window.__scene?.cloud && window.__notes?.storage === 'file'
async function open(address, options = {}) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, ...options })
  page.setDefaultTimeout(15000)
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto(address)
  if (address.includes('/run/')) await page.waitForFunction(ready)
  return page
}
const shot = (page, name) => shots && page.screenshot({ path: join(shots, 'viewer-' + name + '.png') })
// What can be pressed and is hidden behind the Feedback button. It goes over everything, so it must lie beside them.
async function besideFeedback(page, what) {
  let under
  await page.waitForTimeout(500) // the button looks again up to 0.1 s after a change
  for (let k = 0; k < 20 && (under = await underFeedback(page)).length; k++) await page.waitForTimeout(100)
  assert.deepEqual(under, [], what)
}
const underFeedback = (page) =>
  page.evaluate(() => {
    const own = document.querySelector('#fbBtnBox') || document.querySelector('#fbBtn'),
      a = own.getBoundingClientRect()
    return [...document.querySelectorAll('button, a[href], input, select, textarea')]
      .filter((el) => {
        const b = el.getBoundingClientRect(),
          x = (Math.max(a.left, b.left) + Math.min(a.right, b.right)) / 2,
          y = (Math.max(a.top, b.top) + Math.min(a.bottom, b.bottom)) / 2
        if (el.closest('#fbBtn, #fbBtnBox') || x < b.left || x > b.right || y < b.top || y > b.bottom)
          return false
        const top = document.elementsFromPoint(x, y).find((e) => !own.contains(e))
        return own.contains(document.elementFromPoint(x, y)) && el.contains(top)
      })
      .map((el) => el.textContent || el.placeholder || el.title)
  })

try {
  await withServer({ root, home: join(root, 'home') }, 'app.mjs', ['--site', 'demo'], async (url) => {
    const run = url + '/run/visit/'

    // A phone: the tap that opens a note must not go on to press what the note's card has on that spot.
    const phone = await open(run, PHONE)
    const target = await phone.evaluate(async () => {
      const N = window.__notes,
        at = new Date().toISOString()
      N.doc.items.push({
        ...{ id: 'mark', num: 1, category: 'Hazard', status: 'Open', severity: 2, notes: 'Ladder' },
        ...{ dirs: [[0, 0]], anchor: 'moment', frame: 0, t: 0, created: at, updated: at },
        ...{ robot: { x: 4.5, y: 3, heading: 0 }, view: { lon: 0, pitch: 0, fov: 60 } },
      })
      N.refresh()
      N.jumpTo(N.doc.items[0], true)
      await new Promise((done) => setTimeout(done, 400))
      const box = document.querySelector('#noteCard textarea').getBoundingClientRect()
      return [box.x + box.width / 2, box.y + box.height / 2]
    })
    await besideFeedback(phone, 'the Feedback button lies beside what the card has')
    await shot(phone, 'phone-card')
    await phone.locator('#noteCard').evaluate((card) => card.scrollTo(0, card.scrollHeight))
    await besideFeedback(phone, 'also at the end of the card, over Post and Done')
    await phone.locator('#noteCard').getByRole('button', { name: 'Cancel' }).click()
    await phone.evaluate(([x, y]) => {
      const N = window.__notes
      N.doc.items[0].dirs = [window.__scene.screenToDir(x, y + 13)]   // the middle of its pin
      N.refresh()
    }, target)
    await phone.waitForTimeout(200)
    await phone.touchscreen.tap(...target)
    await phone.locator('#noteCard textarea').waitFor()
    await phone.waitForTimeout(400)
    assert.equal(await phone.evaluate(() => document.activeElement.tagName), 'BODY', 'one tap only opens the note')
    await phone.touchscreen.tap(...target)
    assert.equal(await phone.evaluate(() => document.activeElement.tagName), 'TEXTAREA', 'the next one is the card’s')
    // The way back from the cloud lies beside the ruler.
    await phone.keyboard.press('Escape')
    await phone.evaluate(() => {
      window.__notes.closeCard?.()
      const C = window.__cloud
      C.show(true)
      C.setView('free')
      C.standAt(18, 1.4)
      C.show(false)
    })
    await phone.getByText('closest point to the spot').waitFor()
    await shot(phone, 'phone-moved')
    await phone.locator('#measureBtn').tap({ trial: true, timeout: 2000 })
    await phone.close()

    // A tablet: Feedback's own bar can be closed.
    for (const path of [run, url + '/']) {
      const tablet = await open(path, { viewport: { width: 820, height: 1180 }, hasTouch: true })
      await tablet.locator('#fbBtn').tap()
      await tablet.locator('.fb-choose .fb-bar').waitFor()
      await besideFeedback(tablet, 'the Feedback button lies beside its own bar')
      await shot(tablet, 'tablet-feedback-' + (path === run ? '360' : 'site'))
      await tablet.locator('.fb-choose .fb-bar button[title*="Close"]').tap()
      await tablet.locator('.fb-ov').waitFor({ state: 'detached' })
      await tablet.close()
    }

    // The outline of a ladder that came after the map was made stays on the ladder, not on the wall behind it.
    const page = await open(run)
    const pinned = await page.evaluate((floor) => {
      const S = window.__scene,
        cam = S.camAt(0),
        outline = (x) => [[x, 2.7, 0], [x, 3.3, 0], [x, 3.2, 1.8], [x, 2.8, 1.8]].map(([a, b, c]) => [a, b, c + floor]),
        pin = async (pts) => (await S.anchor(0, pts.map((p) => S.cToDir(S.w2c(cam, p[0] - cam.x, p[1] - cam.y, p[2] - cam.z))))).world
      return Promise.all([outline(2.2), outline(0)].map(async (pts) => {
        const world = await pin(pts)
        return { off: Math.max(...world.pts.map((p, k) => Math.hypot(...p.map((v, i) => v - pts[k][i])))), stand: !!world.stand }
      }))
    }, FLOOR)
    assert.ok(pinned[0].stand && pinned[0].off < 0.1, 'ladder outline off by ' + pinned[0].off)
    assert.ok(!pinned[1].stand && pinned[1].off < 0.25, 'an outline on the wall stays on the wall: ' + pinned[1].off)

    // What the map has stays on it: a loose outline around a door on a wall 9 m away, and a pipe along a side wall.
    const mapped = await page.evaluate(async (floor) => {
      const S = window.__scene,
        cam = S.camAt(80),
        dir = ([x, y, z]) => S.cToDir(S.w2c(cam, x - cam.x, y - cam.y, z + floor - cam.z)),
        door = [[15, 12, 0], [15.9, 12, 0], [15.9, 12, 2.1], [15, 12, 2.1]].map(dir),
        loose = door.map(([lon, lat], k) => [lon + (k % 3 ? 3 : -3), lat + (k < 2 ? -3 : 3)]),
        pipe = [[19, 0, 0.02], [23.8, 0, 2.4], [23.8, 0, 2.5]]
      const [on, along] = [await S.anchor(80, loose), await S.anchor(80, pipe.map(dir))]
      return [Math.max(...on.world.pts.slice(2).map((q) => Math.abs(q[1] - 12))), Math.max(...along.world.pts.map((q) => Math.abs(q[1])))]
    }, FLOOR)
    assert.ok(mapped[0] < 0.5 && mapped[1] < 0.1, 'off their walls by ' + mapped)

    // Measure: the edges to snap to are worked out beside the page, which would stand still otherwise.
    await page.evaluate(() => (window.R360Edges.build = () => { throw new Error('worked out on the page') }))
    const found = await page.evaluate(async () => [(await window.__edges.load()).lines.length, window.__edges.from])
    assert.ok(found[0] > 20 && found[1] === 'cloud', 'edges: ' + found)

    // A cloud that did not load once is asked for again, and a click does not wait for the worker: it has to snap.
    const late = await browser.newPage()
    await late.addInitScript(() => (window.Worker = class { postMessage() {} terminate() {} }))
    await late.route('**/cloud.bin*', (route) => route.abort())
    await late.goto(run)
    await late.waitForFunction(() => window.__viewer?.frameReady() && window.__edges)
    assert.equal(await late.evaluate(async () => (await window.__edges.load(), window.__edges.from)), 'file')
    await late.unroute('**/cloud.bin*')
    const from = (type) => late.evaluate((type) => (window.__edges.snap(400, 300, '360', { type, pointerType: 'mouse' }), window.__edges.from), type)
    await late.evaluate(() => (void window.__edges.load(), window.__scene.loadCloud()))
    assert.deepEqual([await from('pointermove'), await from('pointerup')], ['file', 'cloud'])
    await late.close()

    // The speed menu opens over the list of measurements, and Escape closes it.
    await page.evaluate(() => {
      const M = window.__measure
      for (let k = 0; k < 4; k++)
        M.doc.items.push({ ...{ id: 'm' + k, num: k + 1, a: [3, 6, 0], b: [3, 6, 1], frame: 0, view: '360', label: '' }, created: new Date().toISOString() })
      M.select('m0')
    })
    await page.locator('#msPanel').waitFor()
    await page.click('#speedBtn')
    await shot(page, 'pc-speed')
    for (const speed of await page.locator('#speedMenu button').all()) await speed.click({ trial: true, timeout: 2000 })
    await page.keyboard.press('Escape')
    await page.locator('#speedMenu').waitFor({ state: 'hidden' })
    await page.evaluate(() => window.__measure.select(null))
    await page.click('#speedBtn')
    await page.evaluate(() => window.__viewer.help(true))
    await page.evaluate(() => (document.querySelector('#bar').style.display = 'none')) // folded away with its menu open
    await page.keyboard.press('Escape')
    assert.ok(await page.evaluate(() => document.querySelector('#helpBox').classList.contains('hidden')), 'Escape closes what is on screen')
    await page.evaluate(() => { document.querySelector('#bar').style.display = ''; document.querySelector('#speedMenu').classList.add('hidden') })

    // Top view and back: the same moment and direction. After looking at another spot there: the moment closest to it,
    // looking down at it as the cloud did, and a way back.
    const at = () => page.evaluate(() => { const V = window.__viewer; return [V.st.frame, Math.round(V.viewMapHeading()), Math.round(V.st.pitch)] })
    const top = (x) => page.evaluate(async (to) => {
      const C = window.__cloud
      C.show(true)
      await new Promise((drawn) => window.requestAnimationFrame(() => window.requestAnimationFrame(drawn)))
      C.overview(89.5)
      if (to) Object.assign(C.cam, { tx: to, ty: 1.4 })
      C.show(false)
    }, x)
    await page.evaluate(() => { const V = window.__viewer; V.seekFrame(30); V.lookAz(40); V.st.pitch = -5 })
    await top()
    assert.deepEqual(await at(), [30, 40, -5], 'Top view leads back to the same picture')
    await top(18)
    const [frame, , pitch] = await at()
    assert.ok(frame >= 75 && pitch < -20, `the moment next to the spot, looking down at it: ${frame}, ${pitch}`)
    await page.getByText('closest point to the spot').waitFor()
    await shot(page, 'pc-moved')
    await page.getByRole('button', { name: 'Back to 0:03' }).click()
    assert.deepEqual(await at(), [30, 40, -5])
    // The spot someone went to in Top view still counts after Free view. The message goes when the video goes on.
    await page.evaluate(() => {
      const C = window.__cloud
      C.show(true)
      C.overview(89.5)
      Object.assign(C.cam, { tx: 18, ty: 1.4 })
      C.setView('free')
      C.show(false)
    })
    assert.ok((await at())[0] >= 75, 'the spot from Top view, looked at in Free view: ' + (await at()))
    await page.getByText('closest point to the spot').waitFor()
    await page.evaluate(() => window.__viewer.seekFrame(50))
    await page.getByText('closest point to the spot').waitFor({ state: 'hidden', timeout: 3000 })
    await page.evaluate(() => { const V = window.__viewer; V.seekFrame(30); V.lookAz(40); V.st.pitch = -5 })

    // Copy link: on the computer itself its own address helps nobody else, so the menu says so. With sharing on, it is
    // the shared link of this moment.
    const copied = async (p, name) => {
      await p.click('#shareBtn')
      await p.getByRole('button', { name, exact: true }).click()
      await p.locator('.tl-link').waitFor()
      const text = await p.locator('.tl-link').innerText(),
        link = await p.locator('.tl-link input').inputValue()
      await shot(p, 'link-' + name.replaceAll(' ', '-'))
      await p.click('#shareBtn')
      return { text, link }
    }
    const alone = await copied(page, 'Copy link for this computer')
    assert.match(alone.text, /Other people cannot open this link[^]*Share with other people/)
    await page.evaluate(() => fetch('/api/share', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"action":"start"}' }))
    const shared = await copied(page, 'Copy link to this view')
    assert.match(shared.link, /\/run\/visit\/\?join=.+#view=3\.00,40\.0,-5\.0/)
    assert.match(shared.text, /same Wi-Fi, until you stop sharing. It opens the other visits too\./)
    const guest = await open(shared.link)
    assert.equal(await guest.evaluate(() => window.__viewer.st.frame), 30)
    assert.match((await copied(guest, 'Copy link to this view')).text, /people who already opened the shared link/)
    await guest.close()
    await page.close()

    // The front camera box also fills when the window is not in front: such a page draws no frames of its own.
    const behind = await browser.newPage()
    await behind.addInitScript(() => {
      const draw = window.requestAnimationFrame.bind(window)
      window.requestAnimationFrame = (f) => (window.__viewer?.drawnFrame >= 0 ? 0 : draw(f))
    })
    await behind.goto(run)
    await behind.waitForFunction(() => window.__viewer?.ctrl.readyState > 1, null, { polling: 100, timeout: 10000 })
    await behind.close()
  })
  assert.deepEqual(errors, [])
  console.log('A tap on a note, the speed menu, Top view, Measure, Copy link, Feedback and new things on the site passed')
} finally {
  await browser.close()
  await rm(root, { recursive: true, force: true, maxRetries: 5 })
}
