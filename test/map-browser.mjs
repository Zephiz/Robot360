// A floor that is mapped again, in the browser: a crack noted on the first map is on the crack in the next visit's
// picture, lengths survive processing on the new map and are drawn where they were measured, and a visit's own new
// lengths are saved. Made-up building, maps
// and visits (test/building.mjs). Pictures of each step go to R360_SHOTS when it is set.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chain, invert, movePoint } from '../workshop/lib/mapframe.mjs'
import { keepFindings } from '../workshop/process/findings.mjs'
import { CRACK, lidar, visit } from './building.mjs'
import { launchBrowser, withServer } from './launch.mjs'

const A = 'demo-L1-20260101-090000',
  B = 'demo-L1-20260201-090000',
  frame = {
    [A]: { theta: 0, tx: 0, ty: 0, dz: -0.58 },
    [B]: { theta: 37, tx: 4.2, ty: -11.5, dz: -0.61 },
  },
  root = mkdtempSync(join(tmpdir(), 'r360-map-browser-')),
  place = { root, home: join(root, 'home') },
  sessions = join(root, 'sessions'),
  shots = process.env.R360_SHOTS,
  errors = [],
  // the second visit stops a little to the side, as a robot does
  stops = {
    first: [
      [4.5, 3],
      [5.6, 3],
      [11, 3],
    ],
    second: [
      [4.3, 3.2],
      [5.8, 2.9],
      [11.2, 3.1],
    ],
  }
const cloud = lidar({ spacing: 0.025 })
const make = (id, map, day, at = stops[id]) =>
  visit(sessions, { id, map, day, cloud, frame: frame[map], stops: at, W: 2048, H: 1024, hold: 10 })
const browser = await launchBrowser()
const shot = (page, name) => shots && page.screenshot({ path: join(shots, name + '.png') })
async function open(url, id) {
  const page = await browser.newPage({
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: shots ? 2 : 1,
  })
  page.setDefaultTimeout(15000)
  page.on('pageerror', (e) => errors.push(`${id}: ${e.message}`))
  await page.goto(`${url}/run/${id}/`)
  await page.waitForFunction(
    () =>
      window.__viewer?.frameReady() &&
      window.__scene?.cloud &&
      window.__notes?.storage === 'file' &&
      window.__measure?.storage === 'file',
  )
  return page
}
const saved = (page, what, action) =>
  Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/api/' + what) && r.request().method() === 'PUT'),
    action(),
  ]).then(([r]) => r.status())
// Turns the view to a spot in the map's frame and says where on the screen it is.
const face = (page, spot, at) =>
  page.evaluate(
    ([p, f]) => {
      const S = window.__scene
      window.__viewer.seekFrame(f)
      const cam = S.camAt(f)
      window.__viewer.setView(...S.cToDir(S.w2c(cam, p[0] - cam.x, p[1] - cam.y, p[2] - cam.z)), 60)
      return S.project(p)
    },
    [spot, at],
  )
// How much of the picture around a screen point is the made-up crack's red.
async function redAt(page, [x, y]) {
  await page.waitForFunction(() => window.__viewer.frameReady())
  return page.evaluate(
    ([cx, cy]) =>
      new Promise((done) =>
        requestAnimationFrame(() => {
          const V = window.__viewer
          V.draw()
          const gl = V.cv.getContext('webgl2') || V.cv.getContext('webgl'),
            k = V.cv.width / V.cv.clientWidth,
            r = Math.round(12 * k),
            px = new Uint8Array(4 * (2 * r) ** 2)
          gl.readPixels(
            Math.round(cx * k) - r,
            V.cv.height - Math.round(cy * k) - r,
            2 * r,
            2 * r,
            gl.RGBA,
            gl.UNSIGNED_BYTE,
            px,
          )
          let red = 0
          for (let i = 0; i < px.length; i += 4)
            if (px[i] > 90 && px[i + 1] < 70 && px[i + 2] < 70) red++
          done(red)
        }),
      ),
    [x, y],
  )
}
async function measure(page, a, b, at) {
  await page.evaluate(() => window.__measure.start())
  for (const p of [a, b]) {
    const [x, y] = await face(page, p, at)
    await page.waitForFunction(() => window.__viewer.frameReady())
    await page.evaluate(([px, py]) => window.__measure.clickAt(px, py, '360'), [x, y])
  }
  await page.evaluate(() => window.__measure.stop())
}
const onMap = (map, p) => movePoint(frame[map], p)
const lengthsOf = (page) =>
  page.evaluate(() =>
    window.__measure.doc.items.map((m) => +window.__measure.rawParts(m.a, m.b).d.toFixed(2)),
  )

try {
  await make('first', A, '2026-01-02')
  await make('second', B, '2026-02-02')
  const { theta, tx, ty } = chain(invert(frame[A]), frame[B])
  mkdirSync(join(root, 'maps', 'demo', 'L1'), { recursive: true })
  writeFileSync(
    join(root, 'maps', 'demo', 'L1', 'floor.json'),
    JSON.stringify({ aligns: [{ from: A, to: B, theta, tx, ty, rms: 0.03, accepted: true }] }),
  )
  await withServer(place, 'app.mjs', ['--site', 'demo'], async (url) => {
    const page = await open(url, 'first')
    // a crack noted in the first visit, pinned by the viewer's own code
    const spot = await face(page, onMap(A, CRACK), 5)
    assert.ok((await redAt(page, spot)) > 20, 'the first visit shows the crack where it is')
    assert.equal(
      await saved(page, 'notes', () =>
        page.evaluate(async ([x, y]) => {
          const S = window.__scene,
            dirs = [S.screenToDir(x, y)],
            at = new Date().toISOString(),
            { doc, save, refresh } = window.__notes
          doc.items.push({
            ...{
              id: 'crack',
              num: 1,
              category: 'Crack',
              status: 'Open',
              notes: 'Crack in the wall',
              dirs,
              frame: 5,
              t: 0.5,
            },
            ...{
              created: at,
              updated: at,
              robot: { x: S.camAt(5).x, y: S.camAt(5).y, heading: 0 },
            },
            ...(await S.anchor(5, dirs)),
          })
          save()
          refresh()
        }, spot),
      ),
      200,
    )
    await shot(page, '1-first-visit')
    // lengths: a second one is saved after a reload, when the visit already has a saved one
    const door = [onMap(A, [8, 2.55, 1.2]), onMap(A, [8, 3.45, 1.2]), 15]
    await page.evaluate(() => window.__edges.load().then(() => null))
    assert.equal(await saved(page, 'measurements', () => measure(page, ...door)), 200)
    await page.close()
    const again = await open(url, 'first')
    await again.evaluate(() => window.__edges.load().then(() => null))
    const room = [onMap(A, [4.5, 0, 1.2]), onMap(A, [4.5, 6, 1.2]), 5]
    assert.equal(
      await saved(again, 'measurements', () => measure(again, ...room)),
      200,
      'a length is saved after a reload',
    )
    const lengths = await lengthsOf(again)
    assert.ok(
      Math.abs(lengths[0] - 0.9) <= 0.03 && Math.abs(lengths[1] - 6) <= 0.03,
      `lengths ${lengths}`,
    )
    await again.close()

    // the next visit, on the new map: the same crack under the same pin
    const next = await open(url, 'second')
    const note = await next.evaluate(() => window.__notes.doc.items.find((n) => n.id === 'crack'))
    assert.equal(note.anchor, 'world')
    const off = Math.hypot(...note.world.c.map((v, i) => v - onMap(B, CRACK)[i]))
    assert.ok(off < 0.08, `the crack is ${(off * 100).toFixed(1)} cm off on the new map`)
    const pin = await face(next, note.world.c, 5)
    assert.ok((await redAt(next, pin)) > 20, 'the pin is on the crack in the next visit')
    await next.evaluate(() => window.__notes.jumpTo(window.__notes.doc.items[0], true))
    await next.getByText('Placed from the earlier map').waitFor()
    await shot(next, '2-next-visit-new-map')
    await next.close()

    // the floor's page still has the first map's plan, with the second visit's path on it
    const site = await browser.newPage({
      viewport: { width: 1280, height: 800 },
      deviceScaleFactor: shots ? 2 : 1,
    })
    site.on('pageerror', (e) => errors.push('site: ' + e.message))
    await site.goto(url)
    await site.waitForLoadState('networkidle')
    await shot(site, '3-site')
    await site.close()
  })

  // the first visit processed again on the new map: its lengths are drawn where they were measured
  const viewer = join(sessions, 'first', 'viewer'),
    before = readFileSync(join(viewer, 'data', 'track.js'))
  const fresh = await visit(join(root, 'again'), {
    id: 'first',
    map: B,
    day: '2026-01-02',
    cloud,
    frame: frame[B],
    stops: stops.first,
    W: 2048,
    H: 1024,
    hold: 10,
  })
  const mfile = join(viewer, 'data', 'measurements.json'),
    read = () => JSON.parse(readFileSync(mfile, 'utf8')),
    original = read().items
  const finish = keepFindings(
    { id: 'first', viewer, cfg: { site: 'demo', floor: 'L1' }, check: () => {} },
    fresh.tour,
    join(root, 'maps'),
    join(root, 'sites'),
  )
  for (const name of ['track.js', 'cloud.bin', 'edges.json', 'occ_grid.png'])
    writeFileSync(join(viewer, 'data', name), readFileSync(join(fresh.data, name)))
  finish()
  assert.notDeepEqual(readFileSync(join(viewer, 'data', 'track.js')), before)
  const info = join(sessions, 'first', 'session.json')
  writeFileSync(info, readFileSync(info, 'utf8').replaceAll(A, B))
  await withServer(place, 'app.mjs', ['--site', 'demo'], async (url) => {
    const page = await open(url, 'first')
    const placed = () =>
      page.evaluate(() =>
        window.__measure.placed.map((m) => ({
          ...{ num: m.num, a: m.a, b: m.b },
          length: window.__measure.partsOf(m).d,
        })),
      )
    const truth = [
      [
        [8, 2.55, 1.2],
        [8, 3.45, 1.2],
      ],
      [
        [4.5, 0, 1.2],
        [4.5, 6, 1.2],
      ],
    ]
    assert.equal(await page.evaluate(() => window.__measure.doc.items.length), 0)
    const drawn = await placed()
    assert.equal(drawn.length, 2)
    drawn.forEach((m, k) => {
      for (const [end, spot] of [
        [m.a, truth[k][0]],
        [m.b, truth[k][1]],
      ]) {
        const off = Math.hypot(...onMap(B, spot).map((v, i) => v - end[i]))
        assert.ok(off < 0.08, `#${m.num} is drawn ${(off * 100).toFixed(1)} cm off`)
      }
      const was = Math.hypot(...original[k].a.map((v, i) => v - original[k].b[i]))
      assert.ok(Math.abs(m.length - was) < 1e-9, 'the length is the one measured then')
    })
    await page.locator('#msPanel').waitFor()
    const text = await page.locator('#msPanel').innerText()
    assert.match(text, /From the earlier map demo-L1-20260101-090000\. Drawn dashed/)
    assert.match(text, /match to about 3 cm/)
    assert.match(text, /\b(89|90) cm\b[^]*\b(5\.99|6\.0\d) m\b/, text)
    // it is moved, deleted and brought back like any other
    const middle = await face(page, onMap(B, [8, 3, 1.2]), 15)
    await page.waitForFunction(() => window.__viewer.frameReady())
    await page.mouse.move(middle[0], middle[1])
    await page.mouse.down()
    await page.mouse.up()
    assert.equal(await page.evaluate(() => window.__measure.selected), original[0].id)
    await shot(page, '4-door-from-earlier-map')
    const drag = async (from, by) => {
      await page.mouse.move(from[0], from[1])
      await page.mouse.down()
      await page.mouse.move(from[0] + by[0], from[1] + by[1], { steps: 4 })
      await page.mouse.up()
    }
    const state = () =>
      page.evaluate(() => {
        const M = window.__measure
        return [M.placed.length, M.doc.items.length, M.undoDepth]
      })
    // the middle: the whole line goes up, on both maps, and keeps its length
    assert.equal(await saved(page, 'measurements', () => drag(middle, [0, -40])), 200)
    let up = (await placed())[0]
    const raised = up.a[2] - drawn[0].a[2]
    assert.ok(raised > 0.05, `raised by ${raised}`)
    assert.ok(Math.abs(up.length - drawn[0].length) < 1e-9)
    const kept = read().earlier[0].items.find((m) => m.id === original[0].id)
    assert.ok(Math.abs(kept.a[2] - original[0].a[2] - raised) < 1e-9, 'saved on its own map')
    assert.deepEqual(kept.picked.a, original[0].a)
    await page.locator('.ms-reset').click()
    up = (await placed())[0]
    assert.deepEqual([up.a, up.b], [drawn[0].a, drawn[0].b], 'Reset ends')
    await page.evaluate(() => [window.__measure.undo(), window.__measure.undo()])
    assert.deepEqual(await placed(), drawn, 'undone')
    // an end: a new reading on this map, which remembers the first one
    const end = await page.evaluate((p) => window.__scene.project(p), drawn[0].a)
    await drag(end, [0, 60])
    assert.deepEqual(await state(), [1, 1, 1])
    const moved = await page.evaluate(() => window.__measure.doc.items[0])
    assert.deepEqual(moved.from, { map: A, a: original[0].a, b: original[0].b })
    assert.equal(moved.num, original[0].num)
    await page.evaluate(() => window.__measure.undo())
    assert.deepEqual(await placed(), drawn, 'undone')
    // deleted, for good unless it is undone
    assert.equal(await saved(page, 'measurements', () => page.keyboard.press('Delete')), 200)
    assert.deepEqual(await state(), [1, 0, 1])
    assert.deepEqual(read().earlier[0].items, original.slice(1))
    await page.evaluate(() => window.__measure.undo())
    assert.deepEqual(await placed(), drawn, 'undone')
    await page.locator('.ms-earlier').nth(1).click()
    assert.equal(await page.evaluate(() => window.__measure.selected), original[1].id)
    // a new length saved beside them leaves the old ones as they were stored
    await page.evaluate(() => window.__edges.load().then(() => null))
    assert.equal(
      await saved(page, 'measurements', () =>
        measure(page, onMap(B, [4.5, 0, 1.6]), onMap(B, [4.5, 6, 1.6]), 5),
      ),
      200,
    )
    assert.deepEqual([read().items.length, read().items[0].num], [1, 3])
    assert.equal(read().earlier[0].map, A)
    assert.deepEqual(read().earlier[0].items, original)
    await page.evaluate(() => window.__cloud.show(true))
    await page.waitForFunction(() => window.__cloud.on)
    await page.locator('.ms-earlier').first().click()
    await page.waitForTimeout(shots ? 1500 : 0)
    await shot(page, '5-cloud')
    await page.evaluate(() => window.__cloud.show(false))
    const pin = await face(page, onMap(B, CRACK), 5)
    assert.ok((await redAt(page, pin)) > 20)
    const world = await page.evaluate(
      () => window.__notes.doc.items.find((n) => n.id === 'crack').world.c,
    )
    assert.ok(
      Math.hypot(...world.map((v, i) => v - onMap(B, CRACK)[i])) < 0.08,
      'the note moved with the visit',
    )
    await shot(page, '6-first-visit-processed-on-new-map')
    // Process ends by building the site again, and no visit is left on the earlier map then
    const built = await page.evaluate(() =>
      fetch('/api/build', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      }).then((r) => r.status),
    )
    assert.equal(built, 200)
    await page.close()

    // the site's alignment is enough, and so is the one Process stored; without either they are listed, with the reason
    const doc = read(),
      { link } = doc.earlier[0]
    for (const change of [{ link: undefined }, { link, map: 'elsewhere' }]) {
      Object.assign(doc.earlier[0], change)
      writeFileSync(mfile, JSON.stringify(doc))
      const one = await open(url, 'first')
      const ends = await one.evaluate(() => window.__measure.placed.map((m) => m.a))
      assert.equal(ends.length, 2)
      drawn.forEach((m, k) =>
        assert.ok(Math.hypot(...m.a.map((v, i) => v - ends[k][i])) < 0.005, `${ends[k]}`),
      )
      await one.close()
    }
    delete doc.earlier[0].link
    writeFileSync(mfile, JSON.stringify(doc))
    const apart = await open(url, 'first')
    assert.equal(await apart.evaluate(() => window.__measure.placed.length), 0)
    await apart.locator('#msPanel').waitFor()
    assert.match(
      await apart.locator('#msPanel').innerText(),
      /elsewhere\. Not drawn, because that map is not lined up[^]*(89|90) cm/,
    )
    await apart.locator('.ms-earlier').first().click()
    assert.equal(await apart.evaluate(() => window.__viewer.st.frame), original[0].frame)
    await shot(apart, '7-not-lined-up')
    await apart.close()
  })
  assert.deepEqual(errors, [])
  console.log('Maps browser check passed.')
} finally {
  await browser.close()
  await rm(root, { recursive: true, force: true, maxRetries: 5 })
}
