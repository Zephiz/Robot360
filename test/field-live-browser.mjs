// The live previews in a real browser. Run with `node test/field-live-browser.mjs`.
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { deflateSync } from 'node:zlib'
import { practiceDriver } from '../field/driver.mjs'
import { liveViews, source } from '../field/live.mjs'
import { practiceLidar, practicePicture } from '../field/live-practice.mjs'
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
let wizard = 0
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
    // Phones older than 2024 do not know it
    await page.addInitScript(() => delete AbortSignal.any)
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
    assert.equal(await page.evaluate(() => document.fullscreenElement?.id), 'liveScreen')
    await snap('full')
    // A picture from before does not come back as a live one, also after a moment only
    await view('front').getByRole('button', { name: 'Smaller' }).click()
    await view('rear').getByText('Waiting for a new picture.').waitFor({ state: 'hidden' })
    await view('front').getByRole('button', { name: 'Full screen' }).click()
    await delay(400)
    cameras = false
    await view('front').getByRole('button', { name: 'Smaller' }).click()
    await view('rear').getByText('Waiting for a new picture.').waitFor()
    assert.match(await view('rear').getAttribute('class'), /late/)
    await page.waitForFunction(() => !document.fullscreenElement)
    cameras = true
    await view('rear').getByText('Waiting for a new picture.').waitFor({ state: 'hidden' })
    assert.doesNotMatch(await view('rear').getAttribute('class'), /late/)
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

    // On a dead line nothing is asked for, whatever somebody taps, so that the browser has a connection left for Stop
    if (width === 390) {
      const all = /\/(live\?|status)/
      await page.route(all, () => {})
      await delay(4500)
      let asked = 0
      const count = (r) => r.url().includes('/live?') && asked++
      page.on('request', count)
      for (let i = 0; i < 6; i++) {
        await choose('Rear camera')
        await delay(200)
      }
      await view('rear').getByText('No connection to the robot. Trying again.').waitFor()
      await page.evaluate(() => {
        for (const hidden of [true, false]) {
          Object.defineProperty(document, 'hidden', { value: hidden, configurable: true })
          document.dispatchEvent(new Event('visibilitychange'))
        }
      })
      await delay(300)
      assert.equal(asked, 0)
      page.off('request', count)
      // Somebody can have started the robot from elsewhere since then, so Stop is there until it answers
      const known = page.locator('#live .stop-now')
      assert.equal(await known.isVisible(), false)
      await known.filter({ hasText: 'Stop robot' }).waitFor({ timeout: 20000 })
      await page.unroute(all)
      await page.locator('.live-view[data-view=rear][data-n]').waitFor({ timeout: 15000 })
      await page.locator('.live-view.late').first().waitFor({ state: 'hidden', timeout: 15000 })
      await known.waitFor({ state: 'hidden' })
    }

    // Closed means closed, and the next time the same previews open
    await choose('LiDAR')
    await page.getByRole('button', { name: 'Done', exact: true }).click()
    await delay(1600)
    assert.equal(open.size, 0)
    wizard = performance.now() // a new recording each time
    await page.getByRole('button', { name: 'Live', exact: true }).click()
    assert.equal(await page.locator('.live-view').count(), 2)
    await view('front')
      .getByText(/The Wizard is recording/)
      .waitFor()
    assert.equal(open.size, 0)
    await view('front').getByRole('button', { name: 'Show anyway' }).click()
    await page.locator('.live-view[data-view=front][data-n]').waitFor()
    assert.deepEqual([...open], ['front'])
    wizard = 0
    await page.getByRole('button', { name: 'Done', exact: true }).click()

    // On a running route, Stop stays on the screen, also above a preview in full screen
    const route = routes.saveRoute({
      name: 'Loop',
      map: PRACTICE_MAP,
      points: [
        { x: 1, y: 1 },
        { x: 9, y: 1 },
        { x: 1, y: 1 },
        { x: 9, y: 1 },
      ],
    })
    await routes.startRoute(route.id, { confirmed: true, acceptOffRoute: true })
    // Opened with the keyboard: the next Enter must not land on Stop
    await page.getByRole('button', { name: 'Live', exact: true }).focus()
    await page.keyboard.press('Enter')
    await page.locator('.live-view[data-view=front][data-n]').waitFor()
    const stop = page.locator('#live .stop-now')
    await stop.waitFor()
    assert.equal(await page.evaluate(() => document.activeElement.id), 'liveDone')
    await page.keyboard.press('Enter')
    await page.locator('#live').waitFor({ state: 'hidden' })
    assert.equal(routes.statusSnapshot().run.status, 'running')
    // Done before the browser has made the screen full: the closed screen must not take the taps after that
    await page.getByRole('button', { name: 'Live', exact: true }).click()
    await page.locator('.live-view[data-view=front][data-n]').waitFor()
    await page.evaluate(() => {
      window.changes = 0
      document.addEventListener('fullscreenchange', () => window.changes++)
      // A busy phone takes a moment
      const { requestFullscreen } = Element.prototype
      Element.prototype.requestFullscreen = async function () {
        Element.prototype.requestFullscreen = requestFullscreen
        await new Promise((done) => setTimeout(done, 400))
        return requestFullscreen.call(this)
      }
    })
    await view('front').getByRole('button', { name: 'Full screen' }).click()
    await page.getByRole('button', { name: 'Done', exact: true }).click()
    await page.waitForFunction(() => window.changes > 1 && !document.fullscreenElement)
    assert.equal(await page.locator('#live').evaluate((d) => d.open), false)
    const free = await page.locator('header .stop-now').evaluate((b) => {
      const { x, y, width, height } = b.getBoundingClientRect()
      return document.elementFromPoint(x + width / 2, y + height / 2) === b
    })
    assert.ok(free, 'Something lies over Stop')
    await page.getByRole('button', { name: 'Live', exact: true }).click()
    await page.locator('.live-view[data-view=front][data-n]').waitFor()
    await view('front').getByRole('button', { name: 'Full screen' }).click()
    await stop.waitFor()
    await snap('stop')
    // Without a connection, the screen says what still stops the robot
    await context.setOffline(true)
    await page.locator('#liveOffline').getByText('To stop it now, use the controller').waitFor()
    await stop.waitFor()
    await snap('offline')
    await context.setOffline(false)
    await page.locator('#liveOffline').waitFor({ state: 'hidden' })
    // A stop that the robot refuses says so here
    const refused = (screen) =>
      page.locator(screen + ' .not-stopped').getByText('Check robot status')
    await page.route(
      (address) => address.pathname === '/routes',
      (r) =>
        r.request().method() === 'POST'
          ? r.fulfill({ status: 409, json: { error: 'Check robot status and refresh.' } })
          : r.fallback(),
    )
    if (width < 900) {
      // One finger looks around on the picture while another one taps Stop
      const cdp = await context.newCDPSession(page)
      const touch = (type, ...touchPoints) =>
        cdp.send('Input.dispatchTouchEvent', { type, touchPoints })
      const middle = async (what, id) => {
        const box = await what.boundingBox()
        return { x: box.x + box.width / 2, y: box.y + box.height / 2, id }
      }
      const finger = await middle(view('front').locator('canvas'), 1)
      const other = await middle(stop, 2)
      await touch('touchStart', finger)
      await touch('touchMove', { ...finger, x: finger.x + 20 })
      await touch('touchStart', other)
      await touch('touchEnd', other)
      await refused('#live').waitFor()
      await touch('touchEnd', finger)
      await page.waitForFunction(() => !document.querySelector('#live .stop-now').disabled)
      let sent = 0
      const count = (r) => r.method() === 'POST' && sent++
      page.on('request', count)
      // Some browsers report both fingers together when they leave the screen at the same moment
      await stop.evaluate((b) => {
        const canvas = document.querySelector('.live-view[data-view=front] canvas')
        const { x, y } = b.getBoundingClientRect()
        const at = { clientX: x + 9, clientY: y + 9 }
        const both = [
          new Touch({ ...at, identifier: 1, target: canvas, clientY: y + 300 }),
          new Touch({ ...at, identifier: 2, target: b }),
        ]
        const say = (type, changedTouches) =>
          b.dispatchEvent(new TouchEvent(type, { changedTouches, bubbles: true, cancelable: true }))
        say('touchstart', both.slice(1))
        say('touchend', both)
      })
      await delay(700)
      assert.equal(sent, 1)
      // One tap on its own is one stop, and a finger that slides over the button and back is none
      await page.touchscreen.tap(other.x, other.y)
      await delay(700)
      assert.equal(sent, 2)
      await touch('touchStart', other)
      for (const y of [30, 60, 30, 0]) await touch('touchMove', { ...other, y: other.y + y })
      await touch('touchEnd')
      await delay(700)
      assert.equal(sent, 2)
      page.off('request', count)
    } else await stop.click()
    await refused('#live').waitFor()
    // It is still there when Live closes, also after an answer got lost
    await page.getByRole('button', { name: 'Done', exact: true }).click()
    await refused('.content').waitFor()
    await context.setOffline(true)
    await page.locator('#offline').waitFor()
    await context.setOffline(false)
    await page.locator('#offline').waitFor({ state: 'hidden' })
    assert.ok(await refused('.content').isVisible())
    await page.getByRole('button', { name: 'Live', exact: true }).click()
    await page.locator('.live-view[data-view=front][data-n]').waitFor()
    await view('front').getByRole('button', { name: 'Full screen' }).click()
    await page.unrouteAll()
    await delay(2200) // until this window asks for pictures again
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
    // The robot takes the stop, and its answer hangs for longer than the button waits. Another tap stays possible.
    if (width === 390)
      await page.route(
        (address) => address.pathname === '/routes',
        async (r) => {
          const response = await r.fetch()
          await delay(3700)
          await r.fulfill({ response })
        },
        { times: 1 },
      )
    await stop.click()
    await delay(1000)
    assert.deepEqual(dropped, Array(2).fill({ asked: 0, failed: true }))
    if (width === 390) {
      await stop.and(page.locator(':enabled')).waitFor()
      const status = page.waitForResponse('**/status')
      await page.evaluate(() => window.dispatchEvent(new Event('field-run-changed')))
      assert.equal((await (await status).json()).stop, '')
      await delay(100)
      assert.equal(await stop.isVisible(), true)
    }
    cameras = true
    await page.waitForFunction(() => document.querySelector('#live .stop-now').hidden)
    assert.equal(await refused('#live').isHidden(), true)
    assert.equal(await refused('.content').isHidden(), true)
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

  // The saved map behind the live points
  const { x, y } = await nav.queryPose()
  let place = [x, y, 0.5]
  const own = source((put, ended) => {
    const { about, data } = practicePicture(3)
    const timer = setInterval(() => {
      const pose = [...place, 0, 0, 0, 1]
      put({ about: { ...about, frame: 'map', pose }, data, type: 'points' })
    }, 100)
    return () => (clearInterval(timer), ended())
  })
  const COUNTS = { siteA: 1234, siteB: 2345 }
  let readable = true
  let reading = false
  let dropped = 0
  const maps = liveViews({
    sources: { lidar: own, front: camera('front') },
    map: async (name, gone) => {
      reading = true
      if (name === 'siteB') await delay(800)
      reading = false
      if (gone.aborted) dropped++
      if (!readable) return { waiting: 'The robot is still preparing another map. Trying again.' }
      const data = deflateSync(Buffer.alloc(COUNTS[name] * 6))
      return { about: { points: COUNTS[name], unit: 0.01, grid: 0.1, middle: [x, y, 0] }, data }
    },
  })
  const second = serveField({ host: '127.0.0.1', port: 0, field, routes, live: maps })
  await once(second, 'listening')
  try {
    const page = await browser.newPage()
    page.setDefaultTimeout(8000)
    page.on('pageerror', (e) => errors.push(e.message))
    await page.addInitScript(() => {
      const { drawArrays } = WebGL2RenderingContext.prototype
      window.drawn = {}
      WebGL2RenderingContext.prototype.drawArrays = function (kind, from, count) {
        window.drawn[count] = performance.now()
        return drawArrays.call(this, kind, from, count)
      }
    })
    let activeMap = 'siteA'
    await page.route('**/status', async (r) => {
      const response = await r.fetch()
      await r.fulfill({ response, json: { ...(await response.json()), activeMap } })
    })
    await page.goto('http://127.0.0.1:' + second.address().port)
    await page.getByRole('button', { name: 'Live', exact: true }).click()
    await page.locator('.live-view[data-n]').waitFor()
    const isDrawn = (count) =>
      page.evaluate((n) => performance.now() - (window.drawn[n] ?? -Infinity) < 300, count)
    const until = async (check, what) => {
      for (const end = performance.now() + 8000; !(await check()); await delay(50))
        assert.ok(performance.now() < end, what)
    }
    assert.equal(await isDrawn(COUNTS.siteA), false)
    await page.getByRole('button', { name: 'Saved map' }).click()
    await until(() => isDrawn(COUNTS.siteA), 'The saved map was not drawn')
    // Another map: the one before goes away first, and stays away when the new one cannot be read
    readable = false
    activeMap = 'siteB'
    place = [x + 1, y + 1, 0.5]
    await page.getByText('still preparing another map').waitFor()
    await delay(400)
    assert.equal(await isDrawn(COUNTS.siteA), false)
    // A preview that opens or closes meanwhile doesn't make the robot begin again
    await page.getByRole('button', { name: 'Front camera' }).click()
    await page.locator('.live-view[data-view=front][data-n]').waitFor()
    readable = true
    await until(() => reading, 'The second map was not asked for')
    await page.getByRole('button', { name: 'Front camera' }).click()
    await until(() => isDrawn(COUNTS.siteB), 'The second map was not drawn')
    assert.equal(dropped, 0)
    // The robot is somewhere else according to its navigation
    place = [x + 50, y, 8.5]
    await page.getByText('does not know where it is on this map').waitFor()
    await delay(400)
    assert.equal(await isDrawn(COUNTS.siteB), false)
    console.log('the saved map passed')
  } finally {
    await maps.close()
    second.closeAllConnections()
    second.close()
  }
  assert.deepEqual(errors, [])
} finally {
  nav.close()
  await browser.close()
  await live.close()
  server.close()
}
