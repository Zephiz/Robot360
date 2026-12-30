// Start on one device, cut its connection, finish on another, and end with one run.
// Live sign-in over HTTPS, with a simulated robot behind it. Run with `node test/field-devices.mjs`.
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { serveField } from '../field/server.mjs'
import { createField } from '../field/session.mjs'
import { practiceDriver } from '../field/driver.mjs'
import { createRouteRunner, PRACTICE_MAP } from '../field/routes.mjs'
import { FieldError } from '../field/storage.mjs'
import { practiceNavClient } from '../field/nav.mjs'
import { practiceCapture } from '../field/capture.mjs'
import { practiceX5, x5Camera } from '../field/x5.mjs'

const dir = mkdtempSync(join(tmpdir(), 'field-devices-'))
const gitSsl = 'C:/Program Files/Git/usr/bin/openssl.exe'
execFileSync(
  process.platform === 'win32' && existsSync(gitSsl) ? gitSsl : 'openssl',
  (
    'req -new -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 1 ' +
    '-keyout key.pem -out cert.pem -subj /CN=localhost -addext subjectAltName=IP:127.0.0.1'
  ).split(' '),
  { cwd: dir, windowsHide: true, stdio: 'pipe' },
)
const field = createField({
  connect: practiceDriver,
  store: { read: () => null, write: () => {} },
})
const nav = practiceNavClient({ speedMps: 1.2, tickMs: 60 })
const routes = createRouteRunner({
  practice: true,
  nav,
  field,
  capture: practiceCapture({ x5: x5Camera(practiceX5(), { staleMs: 300, settleMs: 50 }) }),
  pollMs: 120,
  watchMs: 300,
  lateStopMs: 1000,
})
const code = 'test-only'
const server = serveField({
  host: '127.0.0.1',
  port: 0,
  field,
  routes,
  code,
  mapRoot: dir,
  tls: { key: readFileSync(join(dir, 'key.pem')), cert: readFileSync(join(dir, 'cert.pem')) },
})
await once(server, 'listening')
const url = 'https://127.0.0.1:' + server.address().port
const browser = await chromium.launch({
  ...(process.env.BROWSER_PATH
    ? { executablePath: process.env.BROWSER_PATH }
    : { channel: process.platform === 'win32' ? 'msedge' : undefined }),
})
const errors = []

// Nothing on screen may start, stop, move or change anything
async function onlyWatches(page) {
  const visible = await page
    .locator(':is(#body, #panelWatching) :is(button, select, input):visible')
    .allInnerTexts()
  const reads =
    /^(Take control|Done|‹ Back|View run|Run details|Runs|X5 clips|Refresh|Live view|Live map|Open route|Open|−|Fit|\+|[^]*pts ·[^]*)$/
  assert.deepEqual(
    visible.filter((text) => !reads.test(text.trim())),
    [],
  )
}

async function device(width, height) {
  const context = await browser.newContext({
    ignoreHTTPSErrors: true,
    viewport: { width, height },
    isMobile: true,
    hasTouch: true,
  })
  const page = await context.newPage()
  page.setDefaultTimeout(20000)
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto(url)
  return {
    page,
    offline: (off) => context.setOffline(off),
    tap: (name) => page.getByRole('button', { name, exact: true }).tap(),
    // The Stop at the top of the screen that is open
    stop: (screen = '#panel') => page.locator(screen + ' .stop-now'),
    text: (text) => page.getByText(text).first().waitFor(),
    async signIn() {
      await page.locator('#code').fill(code)
      await page.getByRole('button', { name: 'Pair device', exact: true }).tap()
      await page.locator('#tools').waitFor()
    },
    async snap(step) {
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      if (process.env.R360_SHOTS)
        await page.screenshot({ path: join(tmpdir(), `field-devices-${width}-${step}.png`) })
    },
    close: () => context.close(),
  }
}

try {
  for (const withRoute of [false, true]) {
    const controller = await device(960, 600)
    await controller.signIn()
    assert.equal(await controller.page.locator('#current').isVisible(), false)
    await controller.tap('Capture')
    if (withRoute) {
      await controller.page
        .getByLabel('Route', { exact: true })
        .selectOption({ label: 'Route: Example Patrol Loop' })
      await controller.tap('Review route')
      await nav.initLocation({ x: -1.8, y: -1.2 })
      await controller.tap('Start route')
      await controller.tap('Start route now')
      await controller.page.locator('.route-card.running').waitFor()
    } else {
      await controller.page.getByLabel('Name (optional)').fill('Handover check')
      await controller.tap('Start recording')
      await controller.page.locator('.recorders .on').first().waitFor()
    }
    const { runId, routeName } = routes.statusSnapshot().run

    // The connection drops. The screen stays, says how old it is, and comes back by itself.
    await controller.offline(true)
    await controller.text(
      withRoute
        ? /Stop on this screen may not reach it.*Last answer at .* s ago/
        : /No connection to the robot.*Last answer at .* s ago/,
    )
    assert.ok(await controller.page.locator('.route-card.running').isVisible())
    await controller.snap(withRoute ? 'route-offline' : 'offline')
    await controller.offline(false)
    await controller.page.locator('#panelOffline').waitFor({ state: 'hidden' })
    assert.ok(await controller.page.locator('.route-card.running').isVisible())
    await controller.offline(true)

    await controller.page.locator('#panel #dismiss').tap()
    await controller.text(/Last answer at .*: (recording|running route) “/)

    // The phone signs in, sees the run before anything else, and can only watch
    const phone = await device(390, 844)
    await phone.signIn()
    await phone.text(withRoute ? '● Route running now' : '● Recording now')
    assert.equal(await phone.page.locator('#currentName').textContent(), routeName)
    assert.equal(await phone.page.locator('#setup').isVisible(), false)
    await phone.snap(withRoute ? 'route-running' : 'running')
    const { page } = phone
    const stop = phone.stop()
    await phone.tap('Open')
    await page.locator('.route-card.running').waitFor()
    await onlyWatches(page)
    // It can stop the robot without taking control, but not a recording that somebody makes while driving
    assert.equal(await stop.isVisible(), withRoute)
    await phone.snap(withRoute ? 'route-watching' : 'watching')

    // Taking control needs a second tap, and Cancel changes nothing
    await page.locator('#panelTake').tap()
    await phone.text(withRoute ? /is walking the route/ : /is recording\. It goes on/)
    await phone.snap(withRoute ? 'route-take' : 'take')
    await phone.tap('Cancel')
    assert.equal(await page.locator('#panelWatching').isVisible(), true)
    await page.locator('#panelTake').tap()
    await page.locator('#ask #confirm').tap()
    await page.locator('#panelWatching').waitFor({ state: 'hidden' })
    assert.equal(routes.active(), true)
    assert.equal(await stop.innerText(), withRoute ? 'Stop route' : 'Stop recording')
    await stop.tap()
    await phone.page.locator('button:enabled').getByText('Continue', { exact: true }).waitFor()

    // The controller returns: it says what happened, and now it only watches
    await controller.offline(false)
    await controller.text(/Another device took control at .* That did not stop anything/)
    await controller.snap('taken-over')
    for (const name of ['Capture', 'Routes']) {
      await controller.tap(name)
      await controller.page.locator('#body .route-card').waitFor()
      await onlyWatches(controller.page)
      await controller.snap('watching-' + name.toLowerCase())
      if (name === 'Routes') {
        await controller.page.getByRole('button', { name: /Example Patrol Loop.*pts/ }).tap()
        await controller.page.locator('.wp-list').waitFor()
        await onlyWatches(controller.page)
        await controller.snap('watching-route')
      }
      await controller.page.locator('#panel #dismiss').tap()
    }
    await controller.close()

    // An unfinished run is offered before a second one is started
    await phone.page.locator('#panel #dismiss').tap()
    await phone.text('Not finished')
    await phone.tap('Open')
    await phone.tap('Start recording')
    await phone.text(/is not finished\. Continue it to keep one run/)
    await phone.snap(withRoute ? 'route-unfinished' : 'unfinished')
    assert.equal(routes.active(), false)
    await phone.tap('Continue the unfinished run')
    await phone.tap(withRoute ? 'Continue run' : 'Continue recording')
    await phone.page.locator('.route-card.running').waitFor()
    if (withRoute) await phone.text('Completed')
    else {
      await phone.stop().tap()
      await phone.page.locator('button:enabled').getByText('Finish', { exact: true }).tap()
      await phone.page.locator('.route-card').waitFor({ state: 'detached' })
    }
    await routes.settled()
    const runs = routes.listRuns().filter((r) => r.routeName === routeName)
    assert.deepEqual(
      runs.map((r) => [r.runId, r.parts, r.status]),
      [[runId, 2, 'completed']],
    )
    await phone.page.locator('#panel #dismiss').tap()
    await phone.tap('Unpair')
    await phone.page.locator('#ask #confirm').tap()
    await phone.page.locator('#pair').waitFor()
    await phone.close()
    if (withRoute) await routes.clearHistory()
    console.log(withRoute ? 'with a route' : 'without a route', 'handed over as one run')
  }

  // The network fails right as someone starts a route. `hold` decides what happens to each step of the start.
  const { id: longWalk } = routes.saveRoute({
    name: 'Long walk',
    map: PRACTICE_MAP,
    points: Array.from({ length: 12 }, (_, i) => ({ x: i % 2 ? 3 : -3, y: 1 })),
  })
  const phone = await device(390, 844)
  await phone.signIn()
  let hold = () => null
  let held = null
  await phone.page.route('**/routes', async (request) => {
    const body = request.request().postDataJSON()
    const done = hold(body?.op, request)
    if (done === null) return request.continue()
    held = body
    await done
  })
  const never = new Promise(() => {})
  const begin = async ({ page, tap } = phone) => {
    await nav.initLocation({ x: -3, y: 1 })
    await tap('Routes')
    await page.locator('.item', { hasText: 'Long walk' }).tap()
    await tap('Start route')
    await tap('Start route now')
  }
  const start = async () => {
    held = null
    await begin()
    await phone.text('Starting on robot…')
    while (!held) await delay(20)
  }
  const leave = ({ page } = phone) => page.locator('#panel #dismiss').tap()

  // Nothing was sent yet, so Cancel is the end of it
  hold = (op) => (op === 'ready' ? never : null)
  await start()
  await phone.tap('Cancel')
  await phone.text('Cancelled. The robot was not started.')
  await leave()

  // The start is stuck in the network. Cancel tells the robot to stop, and the start is refused when it arrives.
  hold = (op) => (op === 'start' ? never : null)
  await start()
  await phone.tap('Cancel')
  await phone.text('Stopped. “Long walk” is not running.')
  const stuck = JSON.stringify(held)
  hold = () => null
  const late = await phone.page.evaluate(
    (body) =>
      fetch('/routes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Field': 'mapping' },
        body,
      }).then((r) => r.json()),
    stuck,
  )
  assert.match(late.error, /too late/)
  assert.equal(routes.active(), false)
  await leave()

  // No answer at all: Stop is on the screen, and it works once the robot can be reached
  let cut = true
  hold = (op, request) =>
    !cut || op === 'ready' ? null : op === 'start' ? request.fetch().then(() => never) : never
  await start()
  await phone.offline(true)
  await phone.text(/“Long walk” may have started/)
  await phone.snap('start-lost')
  assert.equal(routes.active(), true)
  // The one at the top is there too, because nobody knows what the robot does
  await phone.page.locator('#body').getByRole('button', { name: 'Stop robot' }).tap()
  await phone.text(/Field keeps sending it\. To stop the robot now, use the controller/)
  await phone.snap('start-stopping')
  assert.equal(routes.active(), true)
  cut = false
  await phone.offline(false)
  await phone.text('Stopped. “Long walk” is not running.')
  assert.equal(routes.statusSnapshot().run.status, 'stopped')

  // Stop tapped without a connection reaches the robot once the connection is back, also with the screen closed
  await leave()
  hold = () => null
  for (const [button, back] of [
    ['Stop route', false],
    ['Soft E-stop', true],
  ]) {
    await begin()
    await phone.page.locator('.route-card.running').waitFor()
    await phone.offline(true)
    const waiting = phone.page.locator('#panel .stop-waiting')
    const stop = phone.page.locator('#panel').getByRole('button', { name: button, exact: true })
    await stop.tap()
    const { y } = await stop.boundingBox()
    await waiting.locator('p').waitFor()
    assert.ok((await stop.boundingBox()).y <= y, 'The message must not push the stop buttons down')
    await phone.page
      .locator('#panel')
      .getByRole('button', { name: button, exact: true, disabled: false })
      .waitFor()
    await phone.snap(back ? 'estop-waiting' : 'stop-waiting')
    if (back) {
      await leave()
      await phone.page.locator('main .stop-waiting p').waitFor()
      await phone.snap('stop-waiting-home')
      await delay(4000)
    }
    assert.equal(routes.active(), true)
    await phone.offline(false)
    for (const box of await phone.page.locator('.stop-waiting p').all())
      await box.waitFor({ state: 'hidden' })
    const { status, unconfirmed } = routes.statusSnapshot().run
    assert.deepEqual([status, unconfirmed], ['stopped', ''])
    assert.equal(
      !!(await routes.runDetail(routes.statusSnapshot().run.runId)).run.parts[0].softStop,
      false,
    )
    if (!back) await leave()
  }
  await phone.page.unrouteAll({ behavior: 'ignoreErrors' })
  console.log('a start that the network holds back does not move the robot later')

  // Stop is on every screen of every device, whatever is open
  const watcher = await device(320, 568)
  await watcher.signIn()
  const running = async () => {
    await routes.settled()
    await begin()
    await phone.page.locator('.route-card.running').waitFor()
  }
  const stopped = async (from, screen) => {
    const before = await from.stop(screen).boundingBox()
    // A question lies in the middle of the screen, with Stop at its own top
    if (screen !== '#ask') assert.ok(before.y >= 0 && before.y + before.height < 90, screen)
    await from.stop(screen).tap()
    await from.stop(screen).waitFor({ state: 'hidden' })
    assert.equal(routes.statusSnapshot().run.status, 'stopped')
    assert.equal(routes.statusSnapshot().run.unconfirmed, '')
  }
  await running()
  await watcher.stop('header').waitFor()
  await watcher.snap('watcher-home')
  await stopped(watcher, 'header')
  await phone.text('Stop requested on a device that was not in control.')
  await phone.snap('stopped-elsewhere')
  await leave()
  for (const open of [
    ...['Runs', 'Capture', 'alert', '+ New route'],
    ...['description', 'details', 'map', 'question'],
  ]) {
    await running()
    await leave()
    const { page } = phone
    let screen = '#panel'
    if (open === 'alert')
      await page.route('**/routes?op=status', async (request) => {
        const response = await request.fetch()
        const json = await response.json()
        json.run.live = [{ id: 'front', ok: false, text: 'Not recording.' }]
        await request.fulfill({ response, json })
      })
    if (['Capture', 'alert', 'description'].includes(open))
      await page.locator('#captureButton').tap()
    else if (open === 'map') {
      // This robot has no map to expand, so the screen opens empty
      await page.evaluate(() => document.getElementById('viewer').showModal())
      screen = '#viewer'
    } else if (open === 'question') {
      await phone.tap('Unpair')
      screen = '#ask'
    } else {
      await page.locator('#routesButton').tap()
      await phone.tap(open === 'details' ? 'Runs' : open)
      if (open === 'details') await page.locator('#body .item').first().tap()
    }
    if (open === 'description') {
      await phone.tap('Mark location')
      await phone.tap('Add a description')
      await page.getByLabel('Description').fill('Water on the floor')
    }
    await page.locator(screen).waitFor()
    if (open === 'alert') {
      // It stays in sight below the bar, where it cannot take the tap
      await page.locator('.recorder-alert').waitFor()
      await page.setViewportSize({ width: 390, height: 500 })
      const scrolled = await page.locator('#panel').evaluate((panel) => (panel.scrollTop = 200))
      assert.ok(scrolled > 0 && (await page.locator('.recorder-alert').isVisible()))
      const { x, y, width, height } = await phone.stop().boundingBox()
      const top = await page.evaluate(
        (at) => document.elementFromPoint(...at).className,
        [x + width / 2, y + height / 2],
      )
      assert.equal(top, 'stop-now')
    }
    await phone.snap('stop-' + open.replace(/\W/g, ''))
    await stopped(phone, screen)
    if (open === 'alert') {
      await page.setViewportSize({ width: 390, height: 844 })
      await page.unrouteAll({ behavior: 'ignoreErrors' })
    }
    if (open === 'question') await phone.tap('Cancel')
    else if (screen === '#viewer') await phone.tap('Done')
    else await leave()
  }

  // Unpairing during a route: Stop stays on the sign-in screen and needs no password
  await running()
  await leave()
  await phone.tap('Unpair')
  await phone.text(/Stop route stays on this screen/)
  await phone.page.locator('#ask #confirm').tap()
  await phone.page.locator('#pair').waitFor()
  await phone.text('You can stop the robot here without signing in.')
  await phone.snap('unpaired')
  await stopped(phone, 'header')
  await phone.page.locator('#stopNote').waitFor({ state: 'hidden' })

  // The time of day on a phone can jump while its stop waits for the connection
  await phone.signIn()
  await watcher.text('Another device controls the robot.')
  await watcher.page.locator('#takeControl').tap()
  await watcher.page.locator('#ask #confirm').tap()
  await watcher.page.locator('#watching').waitFor({ state: 'hidden' })
  await routes.settled()
  await begin(watcher)
  await phone.stop('header').waitFor()
  await phone.offline(true)
  await phone.stop('header').tap()
  await phone.page.evaluate(() => {
    const { now } = Date
    Date.now = () => now() + 3600000
  })
  await delay(500)
  await phone.offline(false)
  await phone.stop('header').waitFor({ state: 'hidden' })
  assert.equal(routes.statusSnapshot().run.status, 'stopped')

  // A stop that was meant for an earlier run says so beside Stop until somebody taps again
  await routes.settled()
  await leave(watcher)
  await begin(watcher)
  await phone.stop('header').waitFor()
  await phone.offline(true)
  await phone.stop('header').tap()
  await delay(1500)
  await routes.stopRoute()
  await routes.settled()
  await nav.initLocation({ x: -3, y: 1 })
  await routes.startRoute(longWalk, { confirmed: true })
  await phone.offline(false)
  const refused = (screen) => phone.page.locator(screen + ' .not-stopped')
  await refused('.content').waitFor()
  await phone.snap('late-stop')
  await phone.page.locator('#routesButton').tap()
  await delay(3000)
  assert.match(await refused('#panel').innerText(), /Tap Stop again to stop it/)
  await phone.snap('late-stop-routes')
  assert.equal(routes.active(), true)
  await phone.stop().tap()
  await phone.stop().waitFor({ state: 'hidden' })
  assert.equal(await refused('#panel').isVisible(), false)
  await leave()

  // On an enlarged page, a finger that begins on Stop and moves the page stops nothing. A tap there stops.
  await routes.settled()
  await leave(watcher)
  await begin(watcher)
  await phone.stop('header').waitFor()
  const cdp = await phone.page.context().newCDPSession(phone.page)
  await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 2 })
  const seen = () =>
    phone.stop('header').evaluate((b) => {
      const { offsetLeft, offsetTop, scale } = visualViewport
      const { x, y, width, height } = b.getBoundingClientRect()
      return {
        left: offsetLeft,
        scale,
        x: x + width / 2 - offsetLeft,
        y: y + height / 2 - offsetTop,
      }
    })
  // The place is in px of the page, so a step on the glass counts half
  const drag = async ({ x, y }, by) => {
    const touch = (type, ...touchPoints) =>
      cdp.send('Input.dispatchTouchEvent', { type, touchPoints })
    await touch('touchStart', { x, y })
    for (let i = 1; i <= 40; i++) {
      await touch('touchMove', { x: x + (by * i) / 40, y })
      await delay(20)
    }
    await delay(80)
    await touch('touchEnd')
    await delay(500)
  }
  await drag({ x: 180, y: 200 }, -170)
  const before = await seen()
  assert.ok(before.scale === 2 && before.x < 190, JSON.stringify(before))
  let sent = 0
  const count = (r) => r.method() === 'POST' && r.url().endsWith('/routes') && sent++
  phone.page.on('request', count)
  await drag({ x: before.x - 20, y: before.y }, 60)
  const after = await seen()
  assert.ok(before.left - after.left > 30, 'The page did not move')
  assert.equal(sent, 0)
  await drag(before, 0)
  await phone.stop('header').waitFor({ state: 'hidden' })
  assert.equal(sent, 1)
  phone.page.off('request', count)
  await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1 })

  // A stop that arrives after the run, and the robot does not confirm it. It stays open on every device.
  await routes.settled()
  await leave(watcher)
  await begin(watcher)
  await leave(watcher)
  await watcher.stop('header').waitFor()
  await watcher.offline(true)
  await watcher.stop('header').tap()
  await routes.stopRoute()
  await routes.settled()
  const { queryPose: whereItIs } = nav
  nav.queryPose = () => Promise.reject(Error('No answer'))
  await watcher.offline(false)
  const open = watcher.page.locator('.not-stopped').getByText('did not confirm the stop')
  const [here, inPanel] = ['.content', '#panel'].map((at) => watcher.page.locator(at).locator(open))
  await here.waitFor()
  for (const { stop } of [phone, watcher])
    await stop('header').filter({ hasText: 'Stop robot' }).waitFor()
  await phone.text('The robot is walking or may still be walking')
  await phone.snap('open-stop-other')
  // A recording says nothing about it, and time does not either
  await watcher.tap('Capture')
  await watcher.page.getByLabel('Route', { exact: true }).selectOption({ index: 0 })
  await watcher.tap('Start recording')
  await watcher.tap('Start a new run')
  await watcher.stop().filter({ hasText: 'Stop all' }).waitFor()
  await delay(1500)
  assert.ok(await inPanel.isVisible())
  await routes.endRecording()
  await watcher.stop().filter({ hasText: 'Stop robot' }).waitFor()
  await leave(watcher)
  await watcher.page.evaluate(() => {
    const { now } = performance
    performance.now = () => now.call(performance) + 60000
  })
  await delay(1500)
  assert.ok(await here.isVisible())
  // The message is under the bar while the page scrolls, and covers nothing before that
  await watcher.page.setViewportSize({ width: 844, height: 390 })
  const placeOf = () =>
    watcher.page.locator('.content > .not-stopped').evaluate((note) => {
      let next = note.nextElementSibling
      while (!next.getClientRects().length) next = next.nextElementSibling
      const [{ top, bottom }, after] = [note, next].map((e) => e.getBoundingClientRect())
      return { top, gap: after.top - bottom }
    })
  await watcher.page.evaluate(() => scrollTo(0, 0))
  assert.ok((await placeOf()).gap >= 0)
  await watcher.snap('open-stop-wide')
  await watcher.page.evaluate(() => scrollTo(0, 200))
  assert.equal(Math.round((await placeOf()).top), 82)
  // No answer to a stop says the same and more, so one message lies there and not two
  const silent = watcher.page.locator('.content > .stop-waiting')
  await watcher.offline(true)
  await watcher.stop('header').tap()
  await silent.waitFor()
  assert.equal(await here.isVisible(), false)
  await watcher.snap('open-stop-silent')
  await watcher.offline(false)
  await silent.waitFor({ state: 'hidden' })
  await here.waitFor()
  await watcher.page.setViewportSize({ width: 390, height: 844 })
  // Without a connection, the last thing known is that it may be walking
  for (const { page, offline, snap } of [phone, watcher]) {
    await offline(true)
    await page.locator('#lastKnown').getByText('may still have been walking').waitFor()
    assert.ok(await page.locator('.content > .not-stopped').isVisible())
    await snap('open-stop-offline')
    await offline(false)
    await page.locator('#offline').waitFor({ state: 'hidden' })
  }
  assert.ok(await here.isVisible())
  nav.queryPose = whereItIs
  await watcher.stop('header').tap()
  for (const { stop } of [phone, watcher]) await stop('header').waitFor({ state: 'hidden' })
  await open.first().waitFor({ state: 'hidden' })

  // An old refusal never takes the place of the warning that the robot may be walking
  let answers = true
  await phone.page.route('**/routes', async (request) => {
    if (request.request().postDataJSON()?.op !== 'stop') return request.fallback()
    if (answers === 'late') {
      await delay(2200)
      offers = 'robot'
      const json = { error: 'The robot did not confirm the stop.', open: true }
      return request.fulfill({ status: 409, json })
    }
    const json = { error: 'Your tap was for the run before.', late: true }
    if (answers === 'before') return request.fulfill({ status: 409, json })
    if (answers)
      return request.fulfill({ status: 409, json: { error: 'Only the device in control can.' } })
  })
  let offers = 'recording'
  await phone.page.route('**/status', async (request) => {
    const answer = await request.fetch()
    await request.fulfill({ response: answer, json: { ...(await answer.json()), stop: offers } })
  })
  const old = refused('#panel').getByText('Only the device in control can.')
  await phone.page.locator('#routesButton').tap()
  for (const next of ['all', '']) {
    offers = 'recording'
    await phone.stop().filter({ hasText: 'Stop recording' }).waitFor()
    await phone.stop().tap()
    await old.waitFor()
    await delay(1500)
    assert.ok(await old.isVisible())
    offers = next
    await old.waitFor({ state: 'hidden' })
    assert.equal(await refused('#panel').isVisible(), !!next)
  }
  // A stop of a recording without an answer names the controller as soon as the robot may be walking
  offers = 'recording'
  answers = false
  await phone.stop().filter({ hasText: 'Stop recording' }).waitFor()
  await phone.stop().tap()
  const unanswered = phone.page.locator('#panel .stop-waiting').getByText('No answer yet.')
  await unanswered.waitFor()
  assert.doesNotMatch(await unanswered.textContent(), /controller/)
  offers = 'all'
  await unanswered.getByText('use the controller or the physical E-stop').waitFor()
  answers = true
  await unanswered.waitFor({ state: 'hidden' })
  // That message lies over the red one, and no button moves under a finger
  offers = 'robot'
  await phone.stop().filter({ hasText: 'Stop robot' }).waitFor()
  await refused('#panel').getByText('may still be walking').waitFor()
  answers = false
  await phone.stop().tap()
  const below = () =>
    refused('#panel').evaluate((note) => {
      let next = note.nextElementSibling
      while (!next.getClientRects().length) next = next.nextElementSibling
      return next.getBoundingClientRect().top
    })
  const topBefore = await below()
  await unanswered.waitFor()
  assert.deepEqual([await below(), await refused('#panel').isVisible()], [topBefore, false])
  answers = true
  await unanswered.waitFor({ state: 'hidden' })
  // The route ends in the moment of the tap. The button stays until that stop has its answer, and after an open one.
  offers = 'route'
  await phone.stop().filter({ hasText: 'Stop route' }).waitFor()
  answers = 'late'
  await phone.stop().tap()
  offers = ''
  const showed = await phone.stop().evaluate(async (button) => {
    const all = new Set()
    for (const end = performance.now() + 3500; performance.now() < end;) {
      all.add(button.hidden ? 'hidden' : button.textContent)
      await new Promise((done) => setTimeout(done, 50))
    }
    return [...all]
  })
  assert.deepEqual(showed, ['Stopping…', 'Stop robot'])
  // A tap that came too late for its run is said as long as the next one goes on, and never beside a walking robot
  answers = 'before'
  offers = 'route'
  await phone.stop().filter({ hasText: 'Stop route' }).waitFor()
  const tooLate = refused('#panel').getByText('for the run before')
  await phone.stop().tap()
  await tooLate.waitFor()
  offers = 'recording'
  await phone.stop().filter({ hasText: 'Stop recording' }).waitFor()
  await delay(2500)
  assert.ok(await tooLate.isVisible())
  offers = 'robot'
  await refused('#panel').getByText('may still be walking').waitFor()
  await phone.page.unroute('**/status')
  await leave()
  await phone.tap('Unpair')
  await phone.page.locator('#ask #confirm').tap()
  await phone.page.locator('#pair').waitFor()

  // The robot goes silent: the screen says so, and a stop that it does not confirm looks like an alarm
  await routes.settled()
  const { queryPose, cancelTask, issuePoint } = nav
  // This point takes longer than the test
  const walking = new Promise((sent) => {
    nav.issuePoint = (point, value, { signal }) =>
      new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(Error()))
        sent()
      })
  })
  await begin(watcher)
  await walking
  nav.queryPose = () => Promise.reject(Error('No answer'))
  await watcher.text(/No answer from the robot for \d+ s\. It was last at/)
  await watcher.snap('silent')
  nav.cancelTask = async () => ({ ok: false, timedOut: true })
  await watcher.stop().tap()
  await watcher.page.locator('.route-card.unconfirmed').waitFor()
  assert.equal(await watcher.stop().innerText(), 'Stop robot')
  await watcher.snap('unconfirmed')
  await watcher.tap('End run')
  await watcher.page.getByRole('button', { name: 'I checked: the robot stands still' }).waitFor()
  await watcher.snap('unconfirmed-end')
  await watcher.page.locator('#panel #dismiss').tap()
  await watcher.page.locator('#current.alarm').waitFor()
  await watcher.snap('unconfirmed-home')
  // Every other screen says it too, but not twice
  const strip = watcher.page.locator('#panel .not-stopped')
  const failed = watcher.page.locator('#panelError')
  await watcher.tap('Routes')
  await watcher.page.locator('.route-card.unconfirmed').waitFor()
  for (const screen of ['routes', 'runs']) {
    if (screen === 'runs') await watcher.tap('Runs')
    assert.equal(await strip.isVisible(), screen === 'runs')
    await watcher.stop().tap()
    await watcher.page.locator('#panel .stop-now:enabled').waitFor()
    assert.equal(await failed.isVisible(), false)
    await watcher.snap('unconfirmed-' + screen)
  }
  await leave(watcher)
  // The large map covers that, and the sign-in screen has no run, so both say it themselves
  const notStopped = [
    watcher.page.locator('#viewer .not-stopped'),
    phone.page.locator('.content .not-stopped'),
  ]
  await watcher.page.evaluate(() => document.getElementById('viewer').showModal())
  await phone.stop('header').tap()
  await phone.page.locator('#stopNote').waitFor()
  await delay(4000)
  for (const note of notStopped) assert.ok(await note.isVisible())
  await watcher.snap('unconfirmed-map')
  await phone.snap('unconfirmed-sign-in')
  // With the keyboard open on a phone held sideways, the message leaves the code field free
  await phone.page.setViewportSize({ width: 844, height: 190 })
  const pairing = phone.page.locator('#code')
  await pairing.focus()
  await pairing.evaluate((input) => scrollBy(0, input.getBoundingClientRect().top - 90))
  const { x: left, y: over, height: tall } = await pairing.boundingBox()
  const under = (at) => document.elementFromPoint(...at)?.id
  assert.equal(await phone.page.evaluate(under, [left + 20, over + tall / 2]), 'code')
  await phone.snap('unconfirmed-sign-in-keyboard')
  await phone.page.setViewportSize({ width: 390, height: 844 })
  Object.assign(nav, { queryPose, cancelTask, issuePoint })
  for (const note of notStopped) await note.waitFor({ state: 'hidden' })
  await watcher.tap('Done')
  await watcher.stop('header').waitFor({ state: 'hidden' })

  // Continue: the map takes long, so the warning must not wait for it. A tap right after the button came does nothing.
  await routes.settled()
  await nav.initLocation({ x: -3, y: 3.5 })
  let showMap
  await watcher.page.route('**/routes?op=grid**', async (request) => {
    await new Promise((resolve) => (showMap = resolve))
    await request.continue()
  })
  await watcher.page.locator('#openCurrent').tap()
  await watcher.tap('Continue')
  const go = watcher.page.getByRole('button', { name: 'Continue anyway' })
  await go.waitFor()
  await watcher.text(/The robot is 2\.5 m from the unfinished part of the route/)
  await watcher.snap('continue-warning')
  await go.scrollIntoViewIfNeeded()
  const { x, y, width, height } = await go.boundingBox()
  await watcher.page.touchscreen.tap(x + width / 2, y + height / 2)
  await delay(300)
  assert.equal(await go.isVisible(), true)
  await go.and(watcher.page.locator(':enabled')).waitFor()
  assert.equal(routes.active(), false)
  // Another program sends the robot somewhere. Two quick taps on Stop only stop it.
  const { queryNavState } = nav
  let stops = 0
  nav.queryNavState = async () => ({ status: stops ? 0 : 3 })
  nav.cancelTask = async () => ({ ok: !!++stops })
  await watcher.page.route('**/status', async (request) => {
    const answer = await request.fetch()
    const moving = stops ? {} : { stray: true, stop: 'robot' }
    await request.fulfill({ response: answer, json: { ...(await answer.json()), ...moving } })
  })
  await watcher.text(/still moving to a point/)
  await watcher.stop().waitFor()
  await watcher.snap('continue-moving')
  const top = await watcher.stop().boundingBox()
  for (let i = 0; i < 2; i++) {
    await watcher.page.touchscreen.tap(top.x + top.width / 2, top.y + top.height / 2)
    await delay(150)
  }
  await watcher.stop().waitFor({ state: 'hidden' })
  assert.ok(stops > 0)
  showMap()
  await go.and(watcher.page.locator(':enabled')).waitFor()
  assert.equal(routes.active(), false)
  stops = 0
  await leave(watcher)
  await watcher.text('The robot is walking or may still be walking, but not for a run in Field.')
  await watcher.snap('stray')
  Object.assign(nav, { queryNavState, cancelTask })
  await watcher.page.unrouteAll({ behavior: 'ignoreErrors' })
  await watcher.page.locator('#stray').waitFor({ state: 'hidden' })

  // Field has forgotten this device, so its Stop would do nothing
  await begin(watcher)
  await phone.stop('header').waitFor()
  await phone.page.route('**/status', (request) =>
    request.fulfill({ status: 401, json: { error: 'Pair this device to continue.' } }),
  )
  await phone.stop('header').waitFor({ state: 'hidden' })
  await phone.text(/This device cannot stop the robot any more/)
  await phone.snap('forgotten')
  await watcher.stop().tap()
  await watcher.stop().waitFor({ state: 'hidden' })
  await phone.page.unrouteAll({ behavior: 'ignoreErrors' })
  await watcher.close()
  console.log('Stop works from every screen, on a watching device and after unpairing')

  // Marks tapped without a connection wait on the phone. The robot saves them with the right time and place.
  await routes.settled()
  await phone.signIn()
  await phone.page.locator('#watching').isVisible()
  if (await phone.page.locator('#takeControl').isVisible()) {
    await phone.page.locator('#takeControl').tap()
    await phone.page.locator('#ask #confirm').tap()
    await phone.page.locator('#watching').waitFor({ state: 'hidden' })
  }
  await nav.initLocation({ x: 1, y: 2 })
  await phone.tap('Capture')
  await phone.page.getByLabel('Name (optional)').fill('Basement')
  await phone.tap('Start recording')
  if (await phone.page.getByRole('button', { name: 'Start a new run' }).isVisible())
    await phone.tap('Start a new run')
  await phone.page.locator('.recorders .on').first().waitFor()
  await phone.tap('Mark location')
  await phone.text(/^Marked at [\d:]+ [AP]M$/)
  // A full disk can pass, so the mark waits. A clear no is said at once.
  const { mark } = routes
  routes.mark = async () => {
    throw Error('ENOSPC')
  }
  await phone.tap('Mark location')
  await phone.text(/It waits on this device until the robot answers/)
  routes.mark = mark
  await phone.text(/^Marked at [\d:]+ [AP]M$/)
  assert.equal(routes.statusSnapshot().run.marks.length, 2)
  routes.mark = async () => {
    throw new FieldError('This run has too many marks.')
  }
  await phone.tap('Mark location')
  await phone.page.locator('#panel').getByText('This run has too many marks.').waitFor()
  assert.equal(await phone.page.getByText(/It waits on this device/).count(), 0)
  routes.mark = mark
  await phone.offline(true)
  // The warning moves the buttons down when it appears, so a tap at that moment can miss
  await phone.text(/^No connection to the robot/)
  await phone.tap('Mark location')
  await phone.text(/It waits on this device until the robot answers/)
  await phone.tap('Add a description')
  await phone.text(/The robot adds the position when it answers/)
  await phone.page.getByLabel('Description').fill('Wet wall')
  await phone.tap('Save')
  // The live screen is back without a connection, ready for the next one
  await phone.tap('Mark location')
  await phone.text(/It waits on this device until the robot answers/)
  await phone.snap('marks-waiting')
  await phone.page.locator('#panel #dismiss').tap()
  await phone.text('2 marks wait on this device and are sent when the robot answers.')
  await phone.snap('marks-waiting-home')
  assert.equal(routes.statusSnapshot().run.marks.length, 2)
  // The path has a point every second, and a place between two points is worked out from both
  await delay(1500)
  await nav.initLocation({ x: 3, y: 2 })
  await phone.offline(false)
  await phone.page.locator('#marksWaiting').waitFor({ state: 'hidden' })
  const { runId, marks } = routes.statusSnapshot().run
  assert.deepEqual(
    marks.map((m) => [m.note, m.pose?.x]),
    [
      ['', 1],
      ['', 1],
      ['Wet wall', 1],
      ['', 1],
    ],
  )
  await phone.tap('● Capture')
  await phone.stop().tap()
  await phone.page.locator('button:enabled').getByText('Finish', { exact: true }).tap()
  await phone.text('“Basement” is saved. You find it under Runs.')
  await phone.snap('finished')
  assert.equal(routes.listRuns().find((r) => r.runId === runId).marks, 4)
  await phone.page.locator('#panel #dismiss').tap()
  console.log('marks without a connection arrive with their own time and place')

  // The watch code
  await phone.tap('Let someone watch')
  await phone.tap('Make a code')
  const letters = await phone.page.locator('.watch-code').innerText()
  await phone.snap('watch-code')
  const guest = await device(390, 844)
  await guest.page.locator('#code').fill(letters)
  await guest.tap('Pair device')
  await guest.text(/came in with the watch code/)
  assert.equal(await guest.page.locator('#takeControl').isVisible(), false)
  assert.equal(await guest.page.locator('#watchCode').isVisible(), false)
  await guest.snap('guest')
  await phone.page.locator('#panel #dismiss').tap()
  await begin()
  await phone.page.locator('.route-card.running').waitFor()
  await guest.tap('Open')
  await guest.page.locator('.route-card.running').waitFor()
  assert.equal(await guest.page.locator('#panelTake').isVisible(), false)
  await onlyWatches(guest.page)
  await guest.snap('guest-live')
  await stopped(guest, '#panel')
  await leave()
  await phone.tap('Let someone watch')
  await phone.text('One device uses it.')
  await phone.tap('Turn it off')
  await phone.text('There is no code now.')
  await guest.page.locator('#pair').waitFor()
  await guest.close()
  await phone.close()
  console.log('the watch code lets somebody watch and never control')
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
  server.close()
  rmSync(dir, { recursive: true, force: true })
}
process.exit(0)
