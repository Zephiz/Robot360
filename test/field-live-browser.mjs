// The live previews in a real browser. Run with `node test/field-live-browser.mjs`.
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { practiceDriver } from '../field/driver.mjs'
import { liveViews, source } from '../field/live.mjs'
import { practiceLidar } from '../field/live-practice.mjs'
import { practiceNavClient } from '../field/nav.mjs'
import { practiceCapture } from '../field/capture.mjs'
import { createRouteRunner, PRACTICE_MAP } from '../field/routes.mjs'
import { serveField } from '../field/server.mjs'
import { createField } from '../field/session.mjs'

const PICTURE = Buffer.from(
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDABsSFBcUERsXFhceHBsgKEIrKCUlKFE6PTBCYFVlZF9VXVtqeJmBanGQc1tdhbWGkJ6jq62rZ4C8ybqmx5moq6T/2wBDARweHigjKE4rK06kbl1upKSkpKSkpKSkpKSkpKSkpKSkpKSkpKSkpKSkpKSkpKSkpKSkpKSkpKSkpKSkpKSkpKT/wAARCAAMABADASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAP/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAABP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AIAHhP/Z',
  'base64',
)
let cameras = true
const open = new Set()
const camera = (name) =>
  source(
    (put, ended) => {
      open.add(name)
      const timer = setInterval(
        () => cameras && put({ about: {}, data: PICTURE, type: 'image/jpeg' }),
        100,
      )
      return () => {
        clearInterval(timer)
        open.delete(name)
        ended()
      }
    },
    { idleMs: 1000 },
  )
let wizard = false
const live = liveViews({
  sources: { lidar: practiceLidar(), front: camera('front'), rear: camera('rear') },
  wizard: () => wizard,
})
const store = { read: () => null, write: () => {} }
const field = createField({ connect: practiceDriver, practice: true, store })
const nav = practiceNavClient({ speedMps: 1, tickMs: 60 })
const routes = createRouteRunner({
  ...{ practice: true, nav, field, capture: practiceCapture({}), pollMs: 120, watchMs: 300 },
})
const server = serveField({ host: '127.0.0.1', port: 0, field, routes, live })
await once(server, 'listening')
const url = 'http://127.0.0.1:' + server.address().port
const browser = await chromium.launch({
  ...(process.env.BROWSER_PATH
    ? { executablePath: process.env.BROWSER_PATH }
    : { channel: process.platform === 'win32' ? 'msedge' : undefined }),
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
})
const errors = []
try {
  for (const [width, height] of [
    [390, 844],
    [844, 390],
    [1366, 768],
  ]) {
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: width < 900 })
    const page = await context.newPage()
    page.setDefaultTimeout(8000)
    page.on('pageerror', (e) => errors.push(e.message))
    const snap = async (step) => {
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      if (process.env.R360_SHOTS)
        await page.screenshot({ path: join(tmpdir(), `live-${width}-${step}.png`) })
    }
    const view = (name) => page.locator(`.live-view[data-view=${name}]`)
    const choose = (name) =>
      page.locator('#liveChoice').getByRole('button', { name, exact: true }).click()
    const count = (name) => view(name).getAttribute('data-n').then(Number)
    const goesOn = async (name) => {
      const before = await count(name)
      await delay(700)
      return (await count(name)) > before
    }
    await page.goto(url)
    await page.getByRole('button', { name: 'Live', exact: true }).click()
    // The LiDAR first, and each preview on its own
    await page.locator('.live-view[data-view=lidar][data-n]').waitFor()
    assert.equal(await page.locator('.live-view').count(), 1)
    assert.equal(open.size, 0)
    await choose('Front camera')
    await choose('Rear camera')
    for (const name of ['front', 'rear'])
      await page.locator(`.live-view[data-view=${name}][data-n]`).waitFor()
    assert.deepEqual(
      await page.locator('.live-view').evaluateAll((all) => all.map((v) => v.dataset.view)),
      ['lidar', 'front', 'rear'],
    )
    for (const box of await page.locator('.live-view').all()) {
      const { x, y, width: w, height: h } = await box.boundingBox()
      assert.ok(
        x >= 0 && y >= 0 && x + w <= width && y + h <= height && h > 80,
        `${x} ${y} ${w} ${h}`,
      )
    }
    await snap('three')
    await choose('LiDAR')
    assert.equal(await page.locator('.live-view').count(), 2)
    await choose('LiDAR')

    // The large preview: the others wait behind it, and it goes back the same way
    await page.locator('.live-view[data-view=lidar][data-n]').waitFor()
    await view('front').getByRole('button', { name: 'Full screen' }).click()
    await view('lidar').waitFor({ state: 'hidden' })
    await delay(400)
    assert.equal(await goesOn('front'), true)
    assert.equal(await goesOn('rear'), false)
    await snap('full')
    await view('front').getByRole('button', { name: 'Smaller' }).click()
    await view('lidar').waitFor()
    assert.equal(await goesOn('rear'), true)

    // Looking around, and the viewer's choices
    const canvas = view('lidar').locator('canvas')
    const picture = async () => (await canvas.screenshot()).toString('base64')
    const at = await canvas.boundingBox()
    for (const look of ['Top', 'Free', 'Robot']) {
      const b = view('lidar').getByRole('button', { name: look, exact: true })
      await b.click()
      assert.equal(await b.getAttribute('aria-pressed'), 'true')
    }
    const before = await picture()
    await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2)
    await page.mouse.down()
    await page.mouse.move(at.x + at.width / 4, at.y + at.height / 2, { steps: 4 })
    await page.mouse.up()
    assert.notEqual(await picture(), before)

    // An old picture says that it is old
    cameras = false
    await view('front')
      .getByText(/No new picture for/)
      .waitFor()
    assert.match(await view('front').getAttribute('class'), /late/)
    cameras = true
    await view('front')
      .getByText(/No new picture for/)
      .waitFor({ state: 'hidden' })

    // Closed means closed, and the next time the same previews open
    await choose('LiDAR')
    await page.getByRole('button', { name: 'Done', exact: true }).click()
    await delay(1600)
    assert.equal(open.size, 0)
    wizard = true
    await page.getByRole('button', { name: 'Live', exact: true }).click()
    assert.equal(await page.locator('.live-view').count(), 2)
    await view('front')
      .getByText(/The Wizard is recording/)
      .waitFor()
    assert.equal(open.size, 0)
    await view('front').getByRole('button', { name: 'Show anyway' }).click()
    await page.locator('.live-view[data-view=front][data-n]').waitFor()
    assert.deepEqual([...open], ['front'])
    wizard = false
    await page.getByRole('button', { name: 'Done', exact: true }).click()

    // On a running route, Stop stays on the screen, also above a preview in full screen
    const route = routes.saveRoute({
      name: 'Loop',
      map: PRACTICE_MAP,
      points: [
        { x: 1, y: 1 },
        { x: 9, y: 1 },
      ],
    })
    await routes.startRoute(route.id, { confirmed: true, acceptOffRoute: true })
    await page.getByRole('button', { name: 'Live', exact: true }).click()
    await page.locator('.live-view[data-view=front][data-n]').waitFor()
    await view('front').getByRole('button', { name: 'Full screen' }).click()
    const stop = page.locator('#live .stop-now')
    await stop.waitFor()
    await snap('stop')
    // A second window of the same browser waits for pictures that do not come. The stop makes both let go.
    const other = await context.newPage()
    await other.goto(url)
    await other.getByRole('button', { name: 'Live', exact: true }).click()
    await other.locator('.live-view[data-view=front][data-n]').waitFor()
    cameras = false
    await delay(300)
    const dropped = [page, other].map((p) => {
      const seen = { asked: 0 }
      p.on('requestfailed', (r) => r.url().includes('/live?') && (seen.failed = true))
      p.on('request', (r) => r.url().includes('/live?') && seen.failed && seen.asked++)
      return seen
    })
    await stop.click()
    await delay(1000)
    assert.deepEqual(dropped, Array(2).fill({ asked: 0, failed: true }))
    cameras = true
    await page.waitForFunction(() => document.querySelector('#live .stop-now').hidden)
    assert.equal(routes.statusSnapshot().run.status, 'stopped')
    assert.equal(await goesOn('front').then((on) => on || goesOn('front')), true)
    await other.close()
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => !document.querySelector('#live').classList.contains('full'))
    assert.equal(await page.locator('#live').evaluate((d) => d.open), true)
    await routes.settled()
    routes.clearHistory()
    await context.close()
    await delay(1600) // until the cameras are closed again
    console.log(width, height, 'live previews, full screen, old pictures and Stop passed')
  }
  assert.deepEqual(errors, [])
} finally {
  nav.close()
  await browser.close()
  await live.close()
  server.close()
}
