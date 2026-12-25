// A floor that is mapped again without anyone lining the maps up, in the browser: the new visit is on the Site page, says
// what is missing, and is lined up there. The older map is in no library, only in its visit. Made-up building, maps and
// visits (test/building.mjs). Pictures of each step go to R360_SHOTS when it is set.
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { invert, movePoint } from '../workshop/lib/mapframe.mjs'
import { lidar, visit } from './building.mjs'
import { launchBrowser, withServer } from './launch.mjs'

const A = 'demo-L1-20260101-090000',
  B = 'demo-L1-20260201-090000',
  frame = {
    [A]: { theta: 0, tx: 0, ty: 0, dz: -0.58 },
    [B]: { theta: 37, tx: 4.2, ty: -11.5, dz: -0.61 },
  },
  root = mkdtempSync(join(tmpdir(), 'r360-line-up-')),
  library = join(root, 'maps', 'demo', 'L1', 'floor.json'),
  shots = process.env.R360_SHOTS,
  errors = [],
  cloud = lidar({ spacing: 0.05 }),
  stops = [
    [4.5, 3],
    [5.6, 3],
    [11, 3],
  ]
const browser = await launchBrowser()
const make = (id, map, day) =>
  visit(join(root, 'sessions'), { id, map, day, cloud, frame: frame[map], stops })
const shot = (page, name) =>
  shots && page.screenshot({ path: join(shots, name + '.png'), fullPage: true })

try {
  await make('first', A, '2026-01-02')
  await make('second', B, '2026-02-02')
  await withServer(
    { root, home: join(root, 'home') },
    'app.mjs',
    ['--site', 'demo'],
    async (url) => {
      const page = await browser.newPage({
        viewport: { width: 1280, height: 900 },
        deviceScaleFactor: shots ? 2 : 1,
      })
      page.setDefaultTimeout(60000)
      page.on('pageerror', (e) => errors.push(e.message))
      const site = () => page.evaluate(() => fetch('/api/site').then((r) => r.json()))
      await page.goto(url)
      // the newest visit is listed and selected, on its own plan
      await page.getByText('The map of this visit is not lined up with the floor plan').waitFor()
      assert.equal(await page.locator('.run').count(), 2)
      assert.equal(await page.locator('.run .chip', { hasText: 'Map not lined up' }).count(), 1)
      await page.waitForLoadState('networkidle')
      await shot(page, 'line-up-1-listed')
      // the first visit is as it always was
      await page.locator('.run .when').nth(1).click()
      await page.locator('#focus h2', { hasText: '2 Jan' }).waitFor()
      assert.equal(await page.locator('.map-note').count(), 0)
      await page.locator('.run .when').nth(0).click()

      await page.getByRole('button', { name: 'Line up the maps' }).click()
      await page.getByRole('button', { name: 'Cancel' }).click()
      await page.getByRole('button', { name: 'Line up the maps' }).click()
      await page.getByRole('button', { name: 'Start' }).click()
      await page.getByText('Lining up the two floor plans…').waitFor()
      await page.getByText('Is this right?').waitFor()
      await page.waitForFunction(() => document.querySelector('.map-panel img')?.naturalWidth > 0)
      await shot(page, 'line-up-2-result')
      // nothing has changed yet, also after a reload
      assert.ok((await site()).runs[1].apart)
      await page.reload()
      await page.getByRole('button', { name: 'Line up the maps' }).click()
      await page.getByRole('button', { name: /^Accept/ }).click()
      await page.locator('.toast', { hasText: 'The maps are lined up' }).waitFor()
      await page.waitForLoadState('networkidle')
      await shot(page, 'line-up-3-lined-up')
      const lined = await site(),
        [F] = lined.floors
      assert.deepEqual(
        lined.runs.map((r) => !!r.apart),
        [false, false],
      )
      assert.equal(F.routes[0].stops.length, 3)
      // the newer map shows the whole floor, so it is the floor's plan now, and the earlier visit is on it
      assert.equal(F.map, B)
      const spot = [11, 3],
        seen = movePoint(lined.runs[0].toPlan, movePoint(frame[A], spot)),
        off = Math.hypot(...seen.map((v, i) => v - movePoint(frame[B], spot)[i]))
      assert.ok(off < 0.1, `${(off * 100).toFixed(1)} cm off`)

      await together(url, lined.runs)

      // a wrong match can be taken back, and nothing is lost by that
      await page.locator('.run .when').nth(1).click()
      await page.getByText('This visit ran on another map, lined up with the floor plan.').waitFor()
      await page.getByRole('button', { name: 'Check' }).click()
      await page.getByRole('button', { name: 'Not right, take it back' }).click()
      await page.getByText('The map of this visit is not lined up with the floor plan').waitFor()
      const wrong = await site()
      assert.ok(wrong.runs[0].apart)
      assert.equal(await page.locator('.stop').count(), 3)
      // both visits passed the same task points, so each plan still has all three
      assert.equal(wrong.floors[0].routes[0].stops.filter((s) => 'x' in s).length, 3)
      assert.equal(wrong.runs[0].routeStops.length, 3)
      assert.equal(JSON.parse(readFileSync(library, 'utf8')).aligns[0].accepted, false)
      assert.ok(existsSync(join(root, 'sites', 'demo', 'plans', A + '.png')))
      await page.setViewportSize({ width: 390, height: 844 })
      await page.reload()
      await page.getByRole('button', { name: 'Line up the maps' }).waitFor()
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
        ),
        'fits a phone',
      )
      await shot(page, 'line-up-4-phone')
      // a guest reads the same warning, without a button that would be refused
      await page.evaluate('window.__robot360Guest = true; renderFocus()')
      assert.equal(await page.getByRole('button', { name: 'Line up the maps' }).count(), 0)
      await page.close()
    },
  )
  assert.deepEqual(errors, [])
  console.log('Line up browser check passed.')
} finally {
  await browser.close()
  await rm(root, { recursive: true, force: true, maxRetries: 5 })
}

// Two visits on two lined-up maps: Compare, Another date and the change from one visit to the other show the same place,
// looking the same way in the building. The pictures of the made-up building tell: the two sides are the same picture.
async function together(url, runs) {
  const tab = await browser.newPage({
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: shots ? 2 : 1,
  })
  tab.setDefaultTimeout(20000)
  tab.on('pageerror', (e) => errors.push('together: ' + e.message))
  // the share of a part of the left half that differs from the same part of the right half
  const differs = async (...box) => {
    const png = await tab.screenshot({ scale: 'css' })
    return tab.evaluate(
      async ([data, [x, y, w, h]]) => {
        const img = await createImageBitmap(await (await fetch(data)).blob()),
          c = new OffscreenCanvas(img.width, img.height).getContext('2d')
        c.drawImage(img, 0, 0)
        const L = c.getImageData(x, y, w, h).data,
          R = c.getImageData(img.width / 2 + x, y, w, h).data
        let off = 0
        for (let i = 0; i < L.length; i += 4)
          if ([0, 1, 2].some((k) => Math.abs(L[i + k] - R[i + k]) > 40)) off++
        return off / (L.length / 4)
      },
      ['data:image/png;base64,' + png.toString('base64'), box],
    )
  }
  const [first, second] = runs,
    q = second.stops[1],
    here = [q.x.toFixed(3), q.y.toFixed(3)]
  assert.equal(first.alignment, second.alignment)
  for (const where of [
    `run=second&a=first&stop=2`,
    `run=second&a=first&x=${here[0]}&y=${here[1]}&az=52`,
    `run=first&a=second&stop=3`,
  ]) {
    await tab.goto(`${url}/compare.html?${where}`)
    await tab.waitForFunction(() => window.__compare?.state().panes.every((p) => p.still))
    await tab.waitForTimeout(400)
    const { panes } = await tab.evaluate(() => window.__compare.state())
    assert.ok(Math.hypot(...panes[0].pos.map((v, i) => v - panes[1].pos[i])) < 0.1, where)
    const off = await differs(0, 150, 640, 350)
    assert.ok(off < 0.05, `${where}: ${(off * 100).toFixed(0)}% of the picture differs`)
    // a link to a visit names the place and the direction on that visit's own map
    const at = await tab.evaluate(() =>
      ['A', 'B'].map((k) => document.querySelector(`#lbl${k} .open`).getAttribute('href')),
    )
    for (const [k, link] of at.entries()) {
      const { run } = panes[k],
        [x, y] = /#at=([-\d.]+),([-\d.]+)/.exec(link).slice(1).map(Number),
        stop = runs.find((r) => r.id === run).stops
      assert.ok(link.startsWith(`run/${run}/`))
      assert.ok(
        stop.some((s) => Math.hypot(s.x - x, s.y - y) < 0.1),
        `${run} at ${x}, ${y}`,
      )
    }
  }
  await shot(tab, 'line-up-5-compare')
  // from the second visit to the first, at the same place and looking the same way
  await tab.goto(`${url}/run/second/#at=${here.join(',')},52,-5,90`)
  const facing = async (map) => {
    await tab.waitForFunction(() => window.__viewer?.frameReady())
    const [x, y, az] = await tab.evaluate(() => {
      const V = window.__viewer,
        f = V.st.frame
      return [V.fx(f), V.fy(f), V.viewMapHeading(f)]
    })
    return [...movePoint(invert(frame[map]), [x, y]), az - frame[map].theta]
  }
  const before = await facing(B)
  await tab.waitForFunction(() => window.__dateSplit?.available)
  await tab.evaluate(() => window.__dateSplit.open())
  await tab.waitForFunction(
    () => window.__dateSplit.frame >= 0 && document.querySelector('#dsVid').readyState >= 2,
  )
  await tab.waitForTimeout(1500)
  await shot(tab, 'line-up-6-another-date')
  // between the viewer's own panels
  const off = await differs(80, 290, 260, 180)
  assert.ok(off < 0.05, `Another date: ${(off * 100).toFixed(0)}% of the picture differs`)
  await Promise.all([tab.waitForURL(/run\/first/), tab.getByTitle(/Open this date/).click()])
  await tab.waitForFunction(() => window.__viewer?.st.frame > 0)
  const after = await facing(A)
  assert.ok(Math.hypot(after[0] - before[0], after[1] - before[1]) < 0.15, `${before} / ${after}`)
  assert.ok(Math.abs(after[2] - before[2]) < 1, `${before} / ${after}`)
  await tab.close()
}
