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
    await page.fill('#floor', 'L3')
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
    await snap('building')
    await tap('Stop mapping')
    await snap('confirm')
    await page.tap('#confirm')
    await page.getByText('Map verified').waitFor()
    assert.equal(await page.textContent('#prefix'), 'office-l3-practice')
    await snap('finished')
    await tap('New walk')
    await page.getByText('Set up a walk').waitFor()
    await page.close()
    console.log(width, height, 'practice start, cancel, reload, stop, verified and reset passed')
  }
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
  server.close()
}
