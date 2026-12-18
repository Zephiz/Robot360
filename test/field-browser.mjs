import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { serveField } from '../field/server.mjs'
import { createField } from '../field/session.mjs'
import { practiceDriver } from '../field/driver.mjs'

const store = { read: () => null, write: () => {} }
const field = createField({ connect: practiceDriver, practice: true, store })
const server = serveField({ host: '127.0.0.1', port: 0, field })
await once(server, 'listening')
const url = 'http://127.0.0.1:' + server.address().port
const browser = await chromium.launch({
  channel: process.platform === 'win32' ? 'msedge' : undefined,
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
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
  server.close()
}
