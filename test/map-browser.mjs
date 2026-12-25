// A floor that is mapped again, in the browser: a crack noted on the first map is on the crack in the next visit's
// picture, lengths survive processing on the new map and are drawn where they were measured, and a visit's own new
// lengths are saved. Made-up building, maps
// and visits (test/building.mjs). Pictures of each step go to R360_SHOTS when it is set.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chain, invert, movePoint, settleFindings } from '../workshop/lib/mapframe.mjs'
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
  // each its own browser, like another device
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

    // the newer map shows the whole floor, so the Site page has its plan, with both visits on it
    const site = await browser.newPage({
      viewport: { width: 1280, height: 800 },
      deviceScaleFactor: shots ? 2 : 1,
    })
    site.on('pageerror', (e) => errors.push('site: ' + e.message))
    await site.goto(url)
    await site.waitForLoadState('networkidle')
    const floor = await site.evaluate(() =>
      fetch('/api/site').then(async (r) => (await r.json()).floors[0]),
    )
    assert.deepEqual([floor.map, floor.planRun, floor.offPlan], [B, 'second', []])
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
    assert.deepEqual(
      [moved.from.map, moved.from.a, moved.from.b],
      [A, original[0].a, original[0].b],
    )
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
    await olderFaults(page, { drawn, original, read, mfile, placed, state, drag })
    await ownFaults(url, join(sessions, 'second', 'viewer'))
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

    // a new cut left the moment of the crack out: the note says why it opens at another picture
    const list = join(root, 'sites', 'demo', 'issues.json'),
      issues = JSON.parse(readFileSync(list, 'utf8')),
      crack = issues.items.find((n) => n.id === 'crack')
    crack.cutAway = { x5: 400, shown: crack.frame }
    writeFileSync(list, JSON.stringify(issues))
    const cut = await open(url, 'first')
    await cut.evaluate(() => window.__notes.jumpTo(window.__notes.doc.items[0], true))
    await cut
      .locator('#noteCard')
      .getByText('The moment of this note was cut out of the video')
      .waitFor()
    await shot(cut, '8-moment-cut-out')
    await cut.close()
    const home = await browser.newPage()
    await home.goto(url)
    await home.getByText('Its moment was cut out of the video').waitFor()
    await home.close()
  })
  assert.deepEqual(errors, [])
  console.log('Maps browser check passed.')
} finally {
  await browser.close()
  await rm(root, { recursive: true, force: true, maxRetries: 5 })
}

// What went wrong with older measurements while they were being changed (regression check of 23 December 2026).
async function olderFaults(page, { drawn, original, read, mfile, placed, state, drag }) {
  const M = (fn, arg) => page.evaluate(fn, arg)
  const planAt = (p) =>
    M(([x, y]) => {
      const V = window.__viewer,
        r = V.mapCv.getBoundingClientRect()
      const at = V.mapPxToScreen ? V.mapPxToScreen(V.msx(x), V.msy(y)) : [V.msx(x), V.msy(y)]
      return [r.left + at[0], r.top + at[1]]
    }, p)
  const mid = (m) => m.a.map((v, i) => (v + m.b[i]) / 2)

  // the first drag on the plan after the page has opened moves the line, and its length stays exactly the same
  await page.reload()
  await page.waitForFunction(
    () => window.__measure?.storage === 'file' && window.__viewer.frameReady(),
  )
  await page.locator('.ms-earlier').nth(1).click()
  await page.waitForTimeout(400)
  const start = await planAt(mid(drawn[1]))
  await drag(start, [12, -9])
  const after = (await placed())[1]
  assert.ok(
    Math.hypot(...after.a.map((v, i) => v - drawn[1].a[i])) > 0.1,
    'the first drag on the plan',
  )
  assert.ok(Math.abs(after.length - drawn[1].length) < 1e-9)
  await page.keyboard.press('Control+z')
  assert.deepEqual(await placed(), drawn)
  await page.waitForTimeout(500)
  const untouched = read()

  // Ctrl+Z or Delete while an end is still held
  const first = () => face(page, mid(drawn[0]), 15)
  const hold = async (key) => {
    await page.mouse.click(...(await first()))
    const end = await M((p) => window.__scene.project(p), drawn[0].a)
    await page.mouse.move(...end)
    await page.mouse.down()
    await page.mouse.move(end[0], end[1] + 50, { steps: 3 })
    await page.keyboard.press(key)
    await page.mouse.up()
  }
  await hold('Control+z')
  assert.deepEqual(await placed(), drawn)
  assert.equal((await state())[1], 0)
  await hold('Delete')
  assert.deepEqual((await state()).slice(0, 2), [1, 0], 'deleted, and it stays deleted')
  await M(() => window.__measure.undo())
  assert.deepEqual(await placed(), drawn)

  // An end is moved and reset. The earlier map's tape correction comes back with it.
  const taped = structuredClone(untouched)
  taped.earlier[0].calib = { on: true, scale: 1.02 }
  // one that has no place on this map, and one with a link to some other map
  const lone = (id, num, more) => ({ map: id, items: [{ ...original[0], id, num }], ...more })
  taped.earlier.push(
    lone('gone', 8),
    lone('astray', 9, { link: { ...taped.earlier[0].link, to: 'third' } }),
  )
  writeFileSync(mfile, JSON.stringify(taped))
  await page.reload()
  await page.waitForFunction(
    () => window.__measure?.storage === 'file' && window.__viewer.frameReady(),
  )
  const longer = await placed()
  assert.deepEqual(
    longer.map((m) => m.num),
    [1, 2],
    'a link to another map places nothing here',
  )
  assert.ok(Math.abs(longer[0].length - drawn[0].length * 1.02) < 1e-9)
  await page.mouse.click(...(await first()))
  await drag(await M((p) => window.__scene.project(p), drawn[0].a), [0, 60])
  assert.deepEqual((await state()).slice(0, 2), [1, 1])
  await page.locator('.ms-reset').click()
  assert.deepEqual(await placed(), longer, 'back under the earlier map, with its length')

  // The row of one that is not drawn: Delete must not take the one selected before.
  await page.mouse.click(...(await first()))
  await page.locator('.ms-item[data-id="gone"]').click()
  assert.equal(await M(() => window.__measure.selected), null)
  await page.keyboard.press('Delete')
  assert.deepEqual(await placed(), longer)

  // On the plan, a finger that passes over an unselected one moves nothing, and a tap selects it.
  const touch = (points) =>
    M((list) => {
      const map = window.__viewer.mapCv
      const send = (type, [x, y]) =>
        map.dispatchEvent(
          new PointerEvent(type, {
            clientX: x,
            clientY: y,
            pointerId: 7,
            pointerType: 'touch',
            bubbles: true,
          }),
        )
      send('pointerdown', list[0])
      for (const p of list) send('pointermove', p)
      send('pointerup', list.at(-1))
    }, points)
  await M(() => window.__measure.select(null))
  const end = await planAt(longer[1].a)
  await touch([end, [end[0] + 20, end[1]], [end[0] + 40, end[1]]])
  assert.deepEqual(await placed(), longer)
  await touch([end])
  assert.equal(await M(() => window.__measure.selected), original[1].id)

  // A name typed after a move survives undoing the move alone, and Reset ends stays while it is still moved.
  await page.reload()
  await page.waitForFunction(
    () => window.__measure?.storage === 'file' && window.__viewer.frameReady(),
  )
  const plan = async (by) => {
    const from = await planAt(mid((await placed())[1]))
    await drag(from, by)
  }
  await M((id) => window.__measure.select(id), original[1].id)
  await plan([12, -12])
  const once = (await placed())[1]
  await plan([12, -12])
  await M(() => window.__measure.undo())
  assert.deepEqual((await placed())[1], once)
  assert.equal(await page.locator('.ms-reset').count(), 1, 'moved once still, so it can be reset')
  await page.locator('.ms-label').pressSequentially('Named later ')
  await page.locator('.ms-label').press('Enter')
  const named = () =>
    M((id) => window.__measure.placed.find((m) => m.id === id).label, original[1].id)
  const text = await named()
  assert.match(text, /^Named later/)
  await page.locator('.ms-reset').click()
  assert.equal(await named(), text)
  assert.deepEqual((await placed())[1].a, longer[1].a)

  // A note's pin on top of an older end still opens.
  await M((world) => {
    window.__measure.select(null)
    const N = window.__notes
    const n = structuredClone(N.doc.items[0])
    Object.assign(n, { id: 'onend', num: 77, world: { ...n.world, c: world, pts: [world] } })
    N.doc.items.push(n)
    N.refresh()
  }, longer[1].a)
  await page.mouse.click(...(await planAt(longer[1].a)))
  await page.locator('#noteCard').getByText('#77').waitFor()
  await page.locator('#noteCard').getByRole('button', { name: 'Cancel' }).click()
  await M(() => {
    const { doc, refresh } = window.__notes
    doc.items = doc.items.filter((n) => n.id !== 'onend')
    refresh()
  })
  await page.waitForTimeout(500)
  writeFileSync(mfile, JSON.stringify(untouched))
  await page.reload()
  await page.waitForFunction(
    () => window.__measure?.storage === 'file' && window.__viewer.frameReady(),
  )
}

// Undo, saving from two windows, and two points at different heights, on the second visit's own measurements.
async function ownFaults(url, viewer) {
  const page = await open(url, 'second')
  const doc = (p = page) => p.evaluate(() => window.__measure.doc.items)
  const on = (p) => onMap(B, p)
  const stored = async () =>
    (await (await fetch(`${url}/run/second/api/measurements`)).json()).items
  const had = (await doc()).length
  const idle = (p) =>
    p.waitForFunction(() =>
      [...document.querySelectorAll('#msPanel > .ms-origin')].every(
        (e) => e.hidden || /Cloud/.test(e.textContent),
      ),
    )
  await measure(page, on([4.5, 0, 1.2]), on([4.5, 6, 1.2]), 5)
  await measure(page, on([5.5, 0, 1.2]), on([5.5, 6, 1.2]), 5)
  const [one, two] = (await doc()).slice(had)

  // Ctrl+Z takes back the last thing only, a name or a tape length as much as a measurement
  const name = async (m, text) => {
    await page.evaluate((id) => window.__measure.select(id), m.id)
    await page.locator('.ms-label').pressSequentially(text)
    await page.locator('.ms-label').press('Enter')
  }
  const labels = async () => (await doc()).slice(had).map((m) => m.label)
  await name(one, 'Width A')
  await name(two, 'Width B')
  await page.keyboard.press('Control+z')
  assert.deepEqual(await labels(), ['Width A', ''])
  await page.keyboard.press('Control+z')
  assert.deepEqual(await labels(), ['', ''])
  await page.keyboard.press('Control+z')
  assert.deepEqual(await labels(), [''], 'then the newest measurement')
  await page.keyboard.press('Control+y')
  await page.keyboard.press('Control+Shift+z')
  await page.keyboard.press('Control+y')
  assert.deepEqual(await labels(), ['Width A', 'Width B'], 'and all of it again')
  await page.locator('#tcBtn').click()
  await page.locator(`#tcPanel tr[data-id="${one.id}"] .tc-in`).fill('6.01')
  await page.locator(`#tcPanel tr[data-id="${one.id}"] .tc-in`).press('Tab')
  assert.equal((await doc())[had].tape_m, 6.01)
  await page.evaluate(() => window.__measure.undo())
  assert.equal((await doc())[had].tape_m, undefined)
  assert.equal(await page.locator(`#tcPanel tr[data-id="${one.id}"] .tc-in`).inputValue(), '')
  assert.deepEqual(await labels(), ['Width A', 'Width B'])
  await page.locator('#tcBtn').click()
  await idle(page)

  // The same visit on two devices. The second save is refused, says so, and stays in that browser until it is dealt with.
  const colleague = await open(url, 'second')
  const ready = (p) => p.waitForFunction(() => window.__measure?.storage === 'file')
  const rename = (m, text) =>
    colleague.evaluate(
      ([id, label]) => {
        const M = window.__measure
        M.remember('name')
        M.byId(id).label = label
        M.save()
      },
      [m.id, text],
    )
  const saved = async () => (await stored()).slice(had).map((m) => m.label)
  const line = page.locator('#msPanel > .ms-origin').first()
  const again = async () => {
    await page.goto('about:blank')
    await page.goto(`${url}/run/second/`)
    await ready(page)
    await page.waitForTimeout(600)
  }
  await rename(two, 'By a colleague')
  await idle(colleague)
  await name(one, 'My ')
  await line.getByText(/Someone else saved measurements of this visit, so yours are not/).waitFor()
  await name(one, 'Own ')
  assert.deepEqual(await saved(), ['Width A', 'By a colleague'])
  await line.getByText('Show the saved ones').click()
  await line.getByText(/were not saved, because someone else saved first/).waitFor()
  assert.deepEqual(await labels(), ['Width A', 'By a colleague'])
  await name(one, 'Next ') // saving goes on, and the copy is still there at the next opening
  await page.waitForTimeout(600)
  assert.deepEqual(await saved(), ['Next Width A', 'By a colleague'])
  await again()
  await line.getByText('Open the copy').click()
  assert.deepEqual(await labels(), ['Own My Width A', 'Width B'])
  await name(two, 'x')
  await page.waitForTimeout(600)
  await line.getByText('Back to the saved ones').click()
  await line.getByText('Delete it').click()
  await idle(page)
  assert.deepEqual(await labels(), ['Next Width A', 'By a colleague'])
  assert.deepEqual(await saved(), ['Next Width A', 'By a colleague'], 'the copy changes nothing')

  // Nobody else saved: what could not be saved comes back whole at the next opening, and is saved.
  // In the page itself: a request sent while it closes would get past page.route.
  const failing = (what, arrives = false) =>
    page.evaluate(
      ([method, sent]) => {
        const real = window.fetch
        window.fetch = async (at, more = {}) => {
          if (at !== 'api/measurements' || (more.method || 'GET') !== method) return real(at, more)
          if (sent) await real(at, more)
          throw new TypeError('no connection')
        }
      },
      [what, arrives],
    )
  await failing('PUT')
  await measure(page, on([6.5, 0, 1.2]), on([6.5, 6, 1.2]), 5)
  await name(two, 'Late ')
  await page.evaluate((id) => window.__measure.remove(id), one.id)
  await page.getByText(/Not saved yet, trying again/).waitFor()
  await page.goto('about:blank')
  await again()
  await idle(page)
  assert.deepEqual(await saved(), ['Late By a colleague', ''])
  // also when the measurements could not be read once, and work that a version before this one had kept
  await page.route('**/api/measurements', (r) => r.abort())
  await page.reload()
  await page.waitForFunction(() => window.__measure?.storage === 'browser')
  await name(two, 'Offline ')
  await page.goto('about:blank')
  await page.unroute('**/api/measurements')
  await again()
  assert.deepEqual(await saved(), ['Offline Late By a colleague', ''])
  await page.evaluate(async () => {
    const r = await fetch('api/measurements'),
      doc = await r.json()
    doc.items = doc.items.slice(0, -1)
    const key = Object.keys(localStorage).find((k) => /^robot360\.measurements\.v1:/.test(k))
    localStorage.setItem(key + '.pending', JSON.stringify({ doc, revision: r.headers.get('ETag') }))
  })
  await again()
  assert.deepEqual(await saved(), ['Offline Late By a colleague'])

  // The page closed before the answer came, and a colleague corrected it since: the correction stays. What did arrive is
  // not offered either.
  for (const arrives of [true, false]) {
    await failing('PUT', arrives)
    await name(two, 'Mine ')
    await page.getByText(/Not saved yet/).waitFor()
    await page.goto('about:blank')
    await colleague.reload()
    await ready(colleague)
    await rename(two, `Corrected ${arrives}`)
    await idle(colleague)
    await again()
    assert.deepEqual(await saved(), [`Corrected ${arrives}`])
    if (!arrives) await line.getByText('Delete it').click()
    await idle(page)
  }
  await colleague.close()

  // Seen from above, a click on the floor and one part way up a wall: a slope that looks like a width
  await page.reload()
  await page.waitForFunction(
    () => window.__measure?.storage === 'file' && window.__viewer.frameReady(),
  )
  await page.evaluate(() => window.__cloud.show(true))
  await page.waitForFunction(() => window.__cloud.on)
  await page.waitForTimeout(500) // its first picture
  await page.evaluate(() => document.getElementById('msPanel').classList.add('hidden')) // it covers the far end
  await page.keyboard.press('t')
  await page.waitForTimeout(500)
  await page.keyboard.press('d')
  for (const p of [on([10, 2, 0]), on([10, 0, 1.2])]) {
    const at = await page.evaluate((q) => window.__cloud.project(q), p)
    await page.mouse.click(...at)
    await page.waitForTimeout(200)
  }
  await page.getByText(/one end is .* higher than the other\. Across it is /).waitFor()
  await shot(page, '8-heights-apart')
  // on a phone held upright the message stands above the measuring bar
  await page.setViewportSize({ width: 390, height: 844 })
  await page.waitForFunction(() => document.body.classList.contains('phone-p'))
  await page.waitForTimeout(300)
  await shot(page, '9-heights-apart-phone')
  await page
    .locator('#msToast')
    .getByRole('button', { name: 'Make it level' })
    .click({ timeout: 3000 })
  await page.setViewportSize({ width: 1280, height: 800 })
  const level = (await doc()).at(-1)
  assert.equal(level.a[2], level.b[2])
  assert.equal(level.lock, 'level')
  await idle(page)
  // It closes with a length that could not be saved. Meanwhile the visit is processed on another map (as Process
  // leaves the file), so at the next opening that length belongs to the earlier map.
  await failing('PUT')
  await measure(page, on([7.5, 0, 1.2]), on([7.5, 6, 1.2]), 5)
  await page.getByText(/Not saved yet/).waitFor()
  const all = await doc()
  await page.goto('about:blank')
  settleFindings(viewer, B, 'map_next', null, (file, d) => writeFileSync(file, JSON.stringify(d)))
  await page.goto(`${url}/run/second/`)
  await page.waitForFunction(() => window.__measure?.storage === 'file')
  await page.waitForTimeout(600)
  const file = await (await fetch(`${url}/run/second/api/measurements`)).json()
  assert.deepEqual(file.items, [])
  assert.deepEqual(file.earlier[0].items, JSON.parse(JSON.stringify(all)))
  assert.equal(file.earlier[0].map, B)
  await page.close()
}
