// A floor that is mapped again without anyone lining the maps up, in the browser: the new visit is on the Site page, says
// what is missing, and is lined up there. The older map is in no library, only in its visit. Made-up building, maps and
// visits (test/building.mjs). Pictures of each step go to R360_SHOTS when it is set.
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { movePoint } from '../workshop/lib/mapframe.mjs'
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
