// What the pages do when something fails or two people work at once: a download that breaks, a server that stops,
// a note added in another tab, a route chosen before the last one has loaded.
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { fixture } from './fixtures.mjs'
import { launchBrowser, withServer } from './launch.mjs'

const root = await mkdtemp(join(tmpdir(), 'robot360-recovery-'))
const place = { root, home: join(root, 'library') }
const browser = await launchBrowser()
const errors = []

async function tab(url) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  page.setDefaultTimeout(10000)
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto(url)
  return page
}
const ready = (page) =>
  page.waitForFunction(() => window.__viewer?.frameReady() && window.__notes?.storage === 'file')

// Adds a note through the page's own code, as pressing Save on the note card does.
const addNote = (page, text) =>
  page.evaluate((notes) => {
    const at = new Date().toISOString()
    const { doc, save } = window.__notes
    const num = doc.items.length + 1
    doc.items.push({
      id: 'n-' + notes,
      num,
      notes,
      dirs: [[0, 0]],
      frame: 0,
      created: at,
      updated: at,
    })
    save()
  }, text)
const saved = (page, action) =>
  Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/api/notes') && r.request().method() === 'PUT'),
    action(),
  ])
const notesOf = async (url) =>
  (await (await fetch(url + 'api/notes')).json()).items.map((n) => n.notes).sort()

async function twoTabs(url) {
  const first = await tab(url)
  const second = await tab(url)
  await ready(first)
  await ready(second)
  await saved(first, () => addNote(first, 'first'))
  await saved(second, () => addNote(second, 'second'))
  assert.deepEqual(await notesOf(url), ['first', 'second'], 'a note from another tab is kept')
  await saved(second, () =>
    second.evaluate(() => {
      const { doc, save } = window.__notes
      doc.items = doc.items.filter((n) => n.notes !== 'second')
      save()
    }),
  )
  assert.deepEqual(await notesOf(url), ['first'], 'a deleted note is still deleted')

  // The server cannot save for a while. The edit stays in this browser and is saved at the next opening.
  await first.route('**/api/notes', (route) =>
    route.request().method() === 'PUT' ? route.abort() : route.continue(),
  )
  await first.evaluate(() => {
    const { doc, save } = window.__notes
    Object.assign(doc.items[0], { notes: 'edited', updated: new Date().toISOString() })
    save()
  })
  await first.waitForFunction(() => window.__notes.storage === 'browser')
  await first.unroute('**/api/notes')
  await saved(first, () => first.reload())
  await ready(first)
  assert.deepEqual(await notesOf(url), ['edited'], 'an edit made while saving failed is not lost')
  await first.close()
  await second.close()
}

try {
  const runs = {}
  for (const name of ['First', 'Second']) {
    const run = (runs[name] = await fixture(join(root, 'sessions'), name))
    const cloud = Int16Array.from({ length: 3000 }, (_, i) => ((i * 7919) % 600) - 100)
    await writeFile(join(run.dir, 'viewer/data/cloud.bin'), Buffer.from(cloud.buffer))
    const track = { ...run.t, cloud: 'data/cloud.bin' }
    await writeFile(
      join(run.dir, 'viewer/data/track.js'),
      `window.TOUR = ${JSON.stringify(track)};`,
    )
  }
  await withServer(
    place,
    'workshop/viewer-template/serve.mjs',
    ['--session', runs.Second.dir],
    (url) => twoTabs(url + '/'),
  )
  await rm(join(runs.Second.dir, 'viewer/data/annotations.json'))

  // A visit upstairs, for changing floors on the Site page.
  const { dir } = await fixture(join(root, 'sessions'), 'Upstairs')
  const session = join(dir, 'session.json')
  const about = JSON.parse(await readFile(session, 'utf8'))
  await writeFile(session, JSON.stringify({ ...about, floor: 'L2', start: '2026-01-02T12:00' }))

  await withServer(place, 'app.mjs', ['--site', 'training'], async (url) => {
    await lostFloor(url)
    await twoTabs(url + '/run/First/')

    const page = await tab('about:blank')
    // The point cloud fails once. The next use downloads it again.
    await page.route('**/data/cloud.bin', (route) => route.abort())
    await page.goto(url + '/run/First/')
    await ready(page)
    await page.keyboard.press('p')
    await page.getByText(/point cloud could not be loaded/).waitFor()
    await page.unroute('**/data/cloud.bin')
    await page.keyboard.press('p')
    await page.keyboard.press('p')
    await page.waitForFunction(() => window.__scene.cloud?.length === 3000)
    await page.keyboard.press('p')

    // The other date fails to load beside this one, then works.
    await page.route('**/api/track?run=Second', (route) => route.fulfill({ status: 500, json: {} }))
    await page.evaluate(() => window.__dateSplit.open('Second'))
    await page.getByText(/^Could not load .*try again/).waitFor()
    await page.unroute('**/api/track?run=Second')
    await page.evaluate(() => {
      window.__dateSplit.close()
      return window.__dateSplit.open('Second')
    })
    await page.waitForFunction(() => document.querySelector('#dsVid').readyState >= 2)
    await page.close()

    await earlyFrame(url)
    await quickRoutes(url)
  })
  assert.deepEqual(errors, [])
  console.log('Failed downloads, floors and saves, two tabs and quick route changes passed')
} finally {
  await browser.close()
  await rm(root, { recursive: true, force: true, maxRetries: 5 })
}

// A floor that does not come must not show the floor before it under the new name.
async function lostFloor(url) {
  const none = async (page) => {
    for (const part of ['#focus h2', '#plan', '#stops .stop', '#issues'])
      assert.equal(
        await page.locator(part).first().isVisible(),
        false,
        part + ' of the other floor',
      )
  }
  const page = await tab(url + '/?floor=L1&run=First')
  const upstairs = page.getByRole('tab', { name: 'Level 2' })
  await page.locator('#stops .stop').first().waitFor()
  const waiting = []
  const data = /\/api\/(issues|track)\?/
  await page.route(data, (route) => waiting.push(route))
  await upstairs.click()
  await page.getByText('Loading Level 2…').waitFor()
  await none(page)
  await page.setViewportSize({ width: 900, height: 700 }) // turning a phone draws nothing old
  await none(page)
  for (const route of waiting.splice(0)) await route.abort()
  await page.getByText('Could not load Level 2.').waitFor()
  await none(page)
  await page.unroute(data)
  await page.getByRole('button', { name: 'Try again' }).click()
  await page.locator('#focus h2', { hasText: '2 Jan 2026' }).waitFor()
  assert.equal(await page.locator('#plan').isVisible(), true)
  assert.equal(await page.locator('#floorState').isVisible(), false)

  // The visit already on screen stays when only its refresh fails.
  await page.route(data, (route) =>
    route.fulfill({ status: 503, json: { error: 'folder is away' } }),
  )
  await upstairs.click()
  await page.getByText('Could not refresh: Folder is away').waitFor()
  assert.equal(await page.locator('#plan').isVisible(), true)
  await page.close()

  // A guest whose link was stopped.
  const share = (action) =>
    fetch(url + '/api/share', {
      method: 'POST',
      headers: { Origin: url, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action }),
    }).then((r) => r.json())
  const guest = await tab((await share('start')).urls[0])
  await guest.locator('#stops .stop').first().waitFor()
  await share('stop')
  await guest.getByRole('tab', { name: 'Level 1' }).click()
  await guest.getByText('sharing was stopped').waitFor()
  await none(guest)
  await guest.close()
}

// Two routes of two visits each. Route b answers slowly, and route a is chosen again before it has.
async function quickRoutes(url) {
  const site = await (await fetch(url + '/api/site')).json()
  const track = await (await fetch(url + '/api/track?run=First')).json()
  const [floor] = site.floors
  floor.routes = ['a', 'b'].map((id) => ({ id, name: id, stops: [] }))
  site.runs = ['a1', 'a2', 'b1', 'b2'].map((id, i) => ({
    ...site.runs[0],
    id,
    label: id,
    route: id[0],
    stops: [],
    start: `2026-01-0${i + 1}T10:00:00`,
  }))
  let release
  const gate = new Promise((resolve) => (release = resolve))
  let slow = 0
  const page = await tab('about:blank')
  await page.route('**/api/site', (route) => route.fulfill({ json: site }))
  await page.route('**/api/track?*', async (route) => {
    const run = new URL(route.request().url()).searchParams.get('run')
    if (run[0] === 'b' && ++slow) await gate
    await route.fulfill({ json: { ...track, run } })
  })
  await page.goto(url + '/compare.html?run=a2')
  await page.waitForFunction(() => window.__compare?.panes.every((p) => p.frame >= 0))
  await page.selectOption('#routeSel', 'b')
  await page.waitForFunction(() => window.__compare.panes[1].run === 'b2')
  await page.selectOption('#routeSel', 'a')
  await page.waitForFunction(() => window.__compare.panes[1].run === 'a2')
  const answered = page.waitForResponse('**/api/track?run=b2')
  release()
  await answered
  await page.waitForTimeout(200)
  assert.equal(slow, 2)
  assert.deepEqual(
    await page.evaluate(() =>
      window.__compare.panes.map((p) => [p.run, window.__compare.trk(p).run]),
    ),
    [
      ['a1', 'a1'],
      ['a2', 'a2'],
    ],
    'each side keeps the track of the visit it shows',
  )
  await page.close()
}

// A busy phone's browser can announce the new picture before it may be copied, and then only say that the seek ended.
async function earlyFrame(url) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  page.setDefaultTimeout(10000)
  page.on('pageerror', (e) => errors.push(e.message))
  await page.addInitScript(() => {
    const landed = new WeakSet()
    const waiting = new WeakMap()
    const state = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'readyState')
    Object.defineProperty(HTMLMediaElement.prototype, 'readyState', {
      get() {
        return landed.has(this) ? state.get.call(this) : Math.min(1, state.get.call(this))
      },
    })
    // It came during the seek too, when there was nothing to copy.
    addEventListener('loadeddata', (e) => e.stopImmediatePropagation(), true)
    HTMLVideoElement.prototype.requestVideoFrameCallback = function (call) {
      waiting.set(this, call)
    }
    addEventListener(
      'seeked',
      ({ target }) => {
        const call = waiting.get(target)
        waiting.delete(target)
        call?.(performance.now(), { mediaTime: target.currentTime })
        landed.add(target)
      },
      true,
    )
  })
  await page.route('**/still?*', (route) => route.abort())
  await page.goto(url + '/compare.html?run=Second&stop=1')
  await page.waitForFunction(() => window.__compare?.panes.every((p) => p.ready))
  await page.close()
}
