import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { serveField } from '../field/server.mjs'
import { createField } from '../field/session.mjs'
import { practiceDriver } from '../field/driver.mjs'
import { createRouteRunner } from '../field/routes.mjs'
import { practiceNavClient } from '../field/nav.mjs'
import { practiceCapture } from '../field/capture.mjs'
import { practiceX5, x5Camera } from '../field/x5.mjs'

const store = { read: () => null, write: () => {} }
const field = createField({ connect: practiceDriver, practice: true, store })
const nav = practiceNavClient({ speedMps: 2.4, tickMs: 60 })
const x5Link = practiceX5({
  battery: null,
  details: { battery: 98, card: 'pass', free: 84e9, total: 128e9 },
})
let aiSays = { answer: 'slower', slow: true }
const routes = createRouteRunner({
  practice: true,
  nav,
  field,
  capture: practiceCapture({ x5: x5Camera(x5Link, { staleMs: 300, settleMs: 50 }) }),
  ai: { watch: () => async () => aiSays },
  pollMs: 120,
  watchMs: 300,
})
const server = serveField({ host: '127.0.0.1', port: 0, field, routes })
await once(server, 'listening')
const url = 'http://127.0.0.1:' + server.address().port
const browser = await chromium.launch({
  ...(process.env.BROWSER_PATH
    ? { executablePath: process.env.BROWSER_PATH }
    : { channel: process.platform === 'win32' ? 'msedge' : undefined }),
})
const errors = []
try {
  for (const [width, height] of [
    [390, 844],
    [960, 600],
    [320, 568],
    [680, 360],
  ]) {
    const page = await browser.newPage({
      isMobile: true,
      hasTouch: true,
      viewport: { width, height },
    })
    page.setDefaultTimeout(8000)
    page.on('pageerror', (e) => errors.push(e.message))
    const snap = async (step) => {
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      if (process.env.R360_SHOTS)
        await page.screenshot({
          path: join(tmpdir(), 'field-' + width + '-' + step + '.png'),
          fullPage: true,
        })
    }
    const tap = (name) => page.getByRole('button', { name, exact: true }).tap()
    await page.goto(url)
    await page.getByText('Set up a walk').waitFor()
    await snap('setup')
    await page.fill('#site', 'Office')
    const floor = width === 320 ? '' : 'L3'
    const section = width === 680 ? '' : 'East Wing'
    const prefix = ['office', floor.toLowerCase(), section && 'section-east-wing']
      .filter(Boolean)
      .join('-')
    await page.fill('#floor', floor)
    await page.getByLabel('Section', { exact: true }).fill(section)
    await tap('Check connection')
    await tap('Edit walk details')
    assert.equal(await page.inputValue('#section'), section)
    await tap('Check connection')
    await tap('Start mapping')
    await tap('Cancel')
    await tap('Start mapping')
    await page.tap('#confirm')
    await page.getByText('Building map', { exact: true }).waitFor()
    await page.context().setOffline(true)
    await page.locator('#offline').waitFor()
    assert.equal(await page.locator('#controls').isVisible(), false)
    await page.context().setOffline(false)
    await page.tap('#retry')
    await page.getByText('Building map', { exact: true }).waitFor()
    await page.reload()
    await page.getByText('Building map', { exact: true }).waitFor()
    assert.equal(
      await page.textContent('#title'),
      ['Office', floor, section].filter(Boolean).join(' · '),
    )
    assert.equal(await page.textContent('#prefix'), prefix)
    await snap('building')
    await tap('Stop mapping')
    await snap('confirm')
    await page.tap('#confirm')
    await page.getByText('Map verified').waitFor()
    assert.equal(await page.textContent('#prefix'), prefix + '-practice')
    await page.locator('#expand').waitFor()
    await snap('finished')
    await page.tap('#expand')
    await tap('Zoom in')
    assert.ok(
      await page
        .locator('#viewport')
        .evaluate((e) => e.scrollWidth > e.clientWidth || e.scrollHeight > e.clientHeight),
    )
    await snap('zoom')
    await tap('Fit map')
    await tap('Done')
    await page.locator('#expand canvas').waitFor()
    if (width === 390) {
      await page.route('**/plan', (route) => route.fulfill({ status: 422 }), { times: 1 })
      await page.reload()
      await tap('Retry preview')
      await page.locator('#expand').waitFor()
      assert.equal(await page.locator('#plan').evaluate((c) => c.width), 168)
    }
    await tap('New walk')
    await page.getByText('Set up a walk').waitFor()
    assert.equal(await page.locator('#review').isVisible(), false)
    assert.equal(await page.inputValue('#section'), '')
    await page.close()
    console.log(
      width,
      height,
      'practice start, cancel, reload, stop, verified, map, zoom and reset passed',
    )
  }

  // Autonomous onboard Routes browser test (mobile 390x844 + desktop 960x600)
  for (const [width, height] of [
    [390, 844],
    [960, 600],
  ]) {
    const page = await browser.newPage({
      isMobile: width < 500,
      hasTouch: width < 500,
      viewport: { width, height },
    })
    page.setDefaultTimeout(10000)
    page.on('pageerror', (e) => errors.push(e.message))
    const snap = async (step) => {
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      if (process.env.R360_SHOTS)
        await page.screenshot({
          path: join(tmpdir(), 'field-routes-' + width + '-' + step + '.png'),
          fullPage: true,
        })
    }
    const click = (name) => page.getByRole('button', { name, exact: true }).click()
    const stopNow = (name) =>
      page.locator('#panel').getByRole('button', { name, exact: true }).click()
    await page.goto(url)
    await page.locator('#routesButton').waitFor({ state: 'visible' })
    await page.click('#routesButton')
    await page.getByText('Example Patrol Loop').waitFor()
    await snap('home')

    // Create route by importing recorded walk + tapping floor plan + saving
    if (width === 390) {
      await click('+ New route')
      await page.locator('#routeName').fill('Hallway Quick')
      await page.getByRole('button', { name: 'Import path', exact: true }).waitFor()
      await click('Import path')
      const beforePts = await page.locator('.wp-row').count()
      assert.ok(beforePts >= 2)
      const canvas = page.locator('#body canvas.pickable')
      await canvas.waitFor()
      const box = await canvas.boundingBox()
      await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.5)
      assert.equal(await page.locator('.wp-row').count(), beforePts + 1)
      // Two-tap Localize robot right inside New route editor
      await click('Change position')
      await click('Show on the map')
      await page.mouse.click(box.x + box.width * 0.35, box.y + box.height * 0.5)
      await page.mouse.click(box.x + box.width * 0.55, box.y + box.height * 0.5)
      await page.getByText(/Is the robot at the orange arrow/).waitFor()
      await snap('position')
      await click('Yes, set position')
      await page.locator('.loc-bar.ok').waitFor()
      assert.equal(await page.locator('.wp-row').count(), beforePts + 1)
      await snap('editor')
      await click('Save route')
      await page.getByText('Start route', { exact: true }).waitFor()
      // The route screen asks before it sets the position to point 1
      await click('Change position')
      await click('Set position to point 1')
      await page.getByText(/Is the robot at point 1, facing the way/).waitFor()
      await snap('position-point-1')
      await click('Yes, set position')
      await page.locator('.loc-bar.ok').waitFor()
      await snap('detail')

      // Start route, then go completely offline while onboard runner completes autonomously
      await click('Start route')
      await click('Start route now')
      await page.getByText('Running onboard', { exact: true }).waitFor()
      await snap('running')
      await page.context().setOffline(true)
      // Wait for onboard runner to keep advancing & finish while browser has zero connectivity
      await routes.settled()
      assert.equal(routes.statusSnapshot().run.status, 'completed')
      await page.context().setOffline(false)
      await page.reload()
      await page.locator('#routesButton').waitFor({ state: 'visible' })
      await page.click('#routesButton')
      await page.getByText('Completed', { exact: true }).waitFor()
      await snap('completed')
      await click('Clear')
      await page.getByText('Completed', { exact: true }).waitFor({ state: 'detached' })
    } else {
      // A tracking jump warns on both screens and leaves the choice to the operator
      const warning = 'Tracking jump of 34.0 m between saved poses.'
      const warned = (u) =>
        u.pathname === '/routes' && ['status', 'start'].includes(u.searchParams.get('op'))
      await page.route(warned, async (r) => {
        const response = await r.fetch()
        await r.fulfill({ response, json: { ...(await response.json()), mapWarning: warning } })
      })
      await page.getByText('Example Patrol Loop').click()
      await page.getByText(warning, { exact: true }).waitFor()
      await click('Start route')
      await page.getByText('could leave the planned path').waitFor()
      await page.getByRole('button', { name: 'Start route anyway' }).waitFor()
      await snap('warning')
      await page.unroute(warned)
      await click('Cancel')

      // Desktop: start the sample route, verify live progress and one-tap Stop route
      await nav.initLocation({ x: 0, y: 1 })
      await click('Start route')
      await page.getByText(/is 2\.8 m from point 1 and walks there first/).waitFor()
      await page.locator('.small-map canvas').waitFor()
      await snap('far')
      await nav.initLocation({ x: -1.8, y: -1.2 })
      await click('Start route now')
      await page.getByText('Running onboard', { exact: true }).waitFor()
      await stopNow('Stop route')
      await page.getByText('Stopped', { exact: true }).waitFor()
      await snap('stopped')
      await click('‹ Back')
    }

    // Stop halfway, move the robot off the route, then continue the same run
    await page.getByRole('button', { name: /^Example Patrol Loop/ }).click()
    await nav.initLocation({ x: -1.8, y: -1.2 })
    await click('Start route')
    await page.getByLabel('Rear camera').waitFor()
    await snap('record')
    await page.getByLabel('Rear camera').uncheck()
    const aiTick = page.getByLabel('The AI may slow the robot')
    assert.equal(await aiTick.isChecked(), false)
    await page.getByText(/The longest stretch without one is \d+ m/).waitFor()
    await aiTick.check()
    aiSays = { answer: 'slower', slow: true }
    await click('Start route now')
    await page.getByText('The AI may slow the robot at each point.').waitFor()
    await page.getByText('Point 2 of 4 · going slowly, as the AI asked').waitFor()
    await snap('ai-slower')
    await stopNow('Stop route')
    await page.getByText('Stopped', { exact: true }).waitFor()
    await snap('halfway')
    await nav.initLocation({ x: 0, y: 1 })
    await click('Continue')
    await page.getByText('m from the unfinished part of the route').waitFor()
    assert.equal(await page.getByLabel('Rear camera').isChecked(), false)
    assert.equal(await aiTick.isChecked(), false)
    await aiTick.check()
    aiSays = { answer: '', slow: false }
    await page.locator('#body canvas').waitFor()
    await snap('continue-away')
    await nav.initLocation({ x: 0, y: -1.2 })
    await page.getByRole('button', { name: 'Continue run', exact: true }).waitFor()
    await snap('continue')
    await page.getByRole('button', { name: 'Continue run', exact: true }).scrollIntoViewIfNeeded()
    await snap('continue-button')
    await click('Continue run')
    await page.getByText('Running onboard', { exact: true }).waitFor()
    await page.getByText('The AI gave no good answer at the last point.', { exact: true }).waitFor()
    await snap('ai-silent')
    await routes.settled()
    await page.getByText('All 4 points reached').waitFor()
    await click('Run details')
    await page.getByRole('heading', { name: 'Part 2' }).waitFor()
    assert.equal(await page.locator('.run-file.saved').count(), 4)
    await page.locator('#body canvas').waitFor()
    await snap('run')
    await click('‹ Back')
    await click('‹ Back')
    await click('Runs')
    await page.getByText('4 of 4 points').first().waitFor()
    await snap('runs')
    await click('‹ Back')
    await click('Clear')
    await page.getByText('Completed', { exact: true }).waitFor({ state: 'detached' })
    await page.close()
    console.log(
      width,
      height,
      'autonomous routes create, start, stop, continue and run record passed',
    )
  }

  // Capture without a route: every recorder, marks, a camera out of reach, continue and finish
  for (const [width, height] of [
    [390, 844],
    [960, 600],
  ]) {
    const page = await browser.newPage({
      isMobile: width < 500,
      hasTouch: width < 500,
      viewport: { width, height },
    })
    page.setDefaultTimeout(10000)
    page.on('pageerror', (e) => errors.push(e.message))
    const snap = async (step) => {
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      if (process.env.R360_SHOTS)
        await page.screenshot({
          path: join(tmpdir(), 'field-capture-' + width + '-' + step + '.png'),
        })
    }
    const click = (name) => page.getByRole('button', { name, exact: true }).click()
    const stopNow = (name) =>
      page.locator('#panel').getByRole('button', { name, exact: true }).click()
    await page.goto(url)
    x5Link.set({ asleep: true })
    await page.locator('#captureButton').click()
    await page.getByText(/Unavailable\. No contact with the X5/).waitFor()
    await click('Wake X5')
    assert.ok(await page.getByLabel('X5 360° camera').isChecked())
    // The second layout still shows the earlier reading
    await page.getByText(/drops the office Wi-Fi|Battery 98%/).waitFor()
    await click('Check battery')
    await page.getByText('Battery 98% · 84 of 128 GB free').waitFor()
    await page.getByText('X5 card: at least 62 minutes of recording').waitFor()
    await snap('new')
    await page
      .getByLabel('Route', { exact: true })
      .selectOption({ label: 'Route: Example Patrol Loop' })
    await click('Review route')
    await page.getByRole('button', { name: 'Start route', exact: true }).waitFor()
    await click('‹ Back')
    await page.getByLabel('Name (optional)').fill('Level 3 check')
    await page.getByLabel('Rear camera').uncheck()
    await click('Start recording')
    await page
      .locator('.recorders .on')
      .getByText(/^Recording · \d\d:\d\d$/)
      .waitFor()
    assert.equal(await page.locator('.recorders .on').count(), 3)
    await nav.initLocation({ x: 1, y: 0.5, yaw: 1 })
    await page.waitForTimeout(1200)
    await click('Mark location')
    await click('Add a description')
    await page.getByLabel('Description').fill('Water on the floor')
    await click('Save')
    await page.getByText('1 marked').waitFor()
    x5Link.set({ reach: false })
    await page.locator('.recorders .off').getByText('No contact').waitFor()
    await page
      .getByRole('alert')
      .getByText(/X5 360° camera, .*: No contact.*others are still recording\.$/)
      .waitFor()
    await snap('live')
    x5Link.set({ reach: true, recording: false })
    await page
      .getByRole('alert')
      .getByText(/Stopped by itself.*stop and choose Continue/)
      .waitFor()
    x5Link.set({ recording: true })
    await page
      .locator('.recorders .on')
      .getByText(/^Recording · \d\d:\d\d$/)
      .waitFor()
    await stopNow('Stop recording')
    await page.getByText('Stopped', { exact: true }).waitFor()
    // The screen follows until the recordings are closed
    await page.locator('button:enabled').getByText('Finish', { exact: true }).waitFor()
    await snap('stopped')
    await click('Continue')
    await page.getByText('Field records into the same run').waitFor()
    await click('Continue recording')
    await page
      .locator('.recorders .on')
      .getByText(/^Recording · \d\d:\d\d$/)
      .waitFor()
    await stopNow('Stop recording')
    await page.getByText('Stopped', { exact: true }).waitFor()
    await click('Run details')
    await page.getByText('1. Water on the floor').waitFor()
    // The screen follows until the recordings are saved
    await page.locator('.run-file.oncamera').nth(1).waitFor()
    await page.getByText(/X5 360° camera: no contact/).waitFor()
    await snap('details')
    await click('View run')
    await click('Mark 1 · Water on the floor')
    await snap('view')
    await click('‹ Back')
    await click('‹ Back')
    await click('Finish')
    await page.getByText('Stopped', { exact: true }).waitFor({ state: 'detached' })
    await click('X5 clips')
    await click('Read the card')
    await page
      .getByText(/Level 3 check, part 2/)
      .first()
      .waitFor()
    await snap('clips')
    await page
      .getByRole('button', { name: /Level 3 check, part 2/ })
      .first()
      .click()
    await page.locator('.run-file.oncard').first().waitFor()
    assert.equal(await page.locator('.run-file.oncard').count(), 2)
    await page.close()
    console.log(width, height, 'capture without a route, X5, marks, continue and finish passed')
  }

  assert.deepEqual(errors, [])
} finally {
  nav.close()
  await browser.close()
  server.close()
}
