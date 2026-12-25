// What the pages do when something fails or two people work at once: a download that breaks, a server that stops,
// a note added in another tab, a route chosen before the last one has loaded.
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { fixture } from './fixtures.mjs'
import { launchBrowser, withServer } from './launch.mjs'

const root = await mkdtemp(join(tmpdir(), 'robot360-recovery-'))
const place = { root, home: join(root, 'library') }
const browser = await launchBrowser()
const errors = []

async function tab(url, context = null) {
  context ||= await browser.newContext({ viewport: { width: 1280, height: 800 } })
  const page = await context.newPage()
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
const stored = async (url) => (await (await fetch(url + 'api/notes')).json()).items
const notesOf = async (url) => (await stored(url)).map((n) => n.notes).sort()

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

  // Two devices change different things about one note. Neither puts the other's back.
  const change = (page, fields) =>
    saved(page, () =>
      page.evaluate((f) => {
        const { doc, save } = window.__notes
        Object.assign(doc.items[0], f, { updated: new Date().toISOString() })
        save()
      }, fields),
    )
  const held = (page) => page.evaluate(() => window.__notes.doc.items[0])
  await change(first, { severity: 5 })
  await change(second, { assignee: 'Ben' })
  for (const note of [(await stored(url))[0], await held(second)])
    assert.deepEqual([note.severity, note.assignee], [5, 'Ben'])

  // A note deleted on one device stays deleted when the other, which still shows it, saves something else.
  await saved(first, () => addNote(first, 'extra'))
  await change(second, { notes: 'edited here' })
  await second.waitForFunction(() => window.__notes.doc.items.length === 2)
  await saved(first, () =>
    first.evaluate(() => {
      const { doc, save } = window.__notes
      doc.items = doc.items.filter((n) => n.notes !== 'extra')
      save()
    }),
  )
  await change(second, { due: '2026-02-01' })
  assert.deepEqual(await notesOf(url), ['edited here'])
  await second.waitForFunction(() => window.__notes.doc.items.length === 1)

  // The server cannot save for a while. The page says so, keeps everything and saves it by itself.
  const cut = (page) =>
    page.route('**/api/notes**', (r) => (r.request().method() === 'GET' ? r.continue() : r.abort()))
  const mend = (page) => page.unroute('**/api/notes**')
  const card = first.locator('#noteCard')
  const line = first.locator('#noteWait')
  await first.reload()
  await ready(first)
  await cut(first)
  await first.evaluate(() => window.__notes.openCard(window.__notes.doc.items[0]))
  await card.locator('textarea').fill('while offline')
  await card.locator('.nc-ctxt').fill('Seen today')
  await card.getByRole('button', { name: 'Done' }).click()
  await first.getByText('Type your name to post this comment').waitFor()
  await card.locator('.nc-cby').fill('Ann')
  await card.getByRole('button', { name: 'Done' }).click()
  await line.getByText('1 note not saved yet. Trying again').waitFor()
  await first.getByText(/kept here and is added/).waitFor()
  assert.deepEqual(await notesOf(url), ['edited here'])
  await first.reload() // nothing is lost by closing the page
  await line.waitFor()
  assert.equal((await held(first)).notes, 'while offline')
  await first.evaluate(() => window.__notes.openCard(window.__notes.doc.items[0]))
  await card.getByText('not saved yet').waitFor()
  await mend(first)
  await line.getByRole('button', { name: 'Try now' }).click()
  await line.getByText('All notes saved').waitFor()
  const [kept] = await stored(url)
  assert.deepEqual([kept.notes, kept.severity, kept.due], ['while offline', 5, '2026-02-01'])
  assert.deepEqual(
    kept.comments.map((c) => [c.by, c.text]),
    [['Ann', 'Seen today']],
  )

  // Post, by a click on the button, saves the comment at once.
  await first.evaluate(() => window.__notes.openCard(window.__notes.doc.items[0]))
  await card.locator('.nc-cby').fill('Ann')
  await card.locator('.nc-ctxt').fill('Posted')
  await card.getByRole('button', { name: 'Post', exact: true }).click()
  await first.getByText('Comment added').waitFor()
  assert.equal((await stored(url))[0].comments.at(-1).text, 'Posted')
  assert.equal(await card.getByText('not saved yet').count(), 0)

  // Closing the card without saving can be taken back, with everything typed.
  await card.locator('textarea').fill('typed, then Escape')
  await card.locator('.nc-ctxt').fill('half a comment')
  await first.keyboard.press('Escape')
  await card.waitFor({ state: 'hidden' })
  await first.locator('#noteToast').getByRole('button', { name: 'Undo' }).click()
  assert.equal(await card.locator('textarea').inputValue(), 'typed, then Escape')
  assert.equal(await card.locator('.nc-ctxt').inputValue(), 'half a comment')
  await card.locator('.nc-ctxt').fill('')
  await card.getByRole('button', { name: 'Cancel' }).click()
  const said = () => first.evaluate(() => document.querySelector('#noteToast').textContent)
  assert.match(await said(), /Note not saved/)
  await first.evaluate(() => {
    document.querySelector('#noteToast').textContent = ''
    window.__notes.openCard(window.__notes.doc.items[0])
  })
  await card.getByRole('button', { name: 'Cancel' }).click()
  assert.equal(await said(), '', 'nothing changed, so there is nothing to bring back')
  assert.equal((await stored(url))[0].notes, 'while offline')
  await first.close()
  await second.close()
  await leaving(url)
}

// A page that closes or loses its connection at a bad moment, while a colleague works on the same notes.
async function leaving(url) {
  const colleague = await tab(url)
  await ready(colleague)
  const first = async () => (await stored(url)).find((n) => n.num === 1)
  const edit = (p, fields) =>
    p.evaluate((f) => {
      const { doc, save } = window.__notes
      Object.assign(
        doc.items.find((n) => n.num === 1),
        f,
        { updated: new Date().toISOString() },
      )
      save()
    }, fields)
  const correct = async (fields) => {
    await colleague.reload()
    await ready(colleague)
    await saved(colleague, () => edit(colleague, fields))
  }
  // requests of one kind fail in this page; `arrives`: the server gets them, only the answer is lost
  const fail = (p, method, arrives = false) =>
    p.evaluate(
      ([m, sent]) => {
        const real = window.fetch
        window.fetch = async (at, more = {}) => {
          if (!String(at).startsWith('api/notes') || (more.method || 'GET') !== m)
            return real(at, more)
          if (sent) await real(at, more)
          throw new TypeError('no connection')
        }
        window.mend = () => (window.fetch = real)
      },
      [method, arrives],
    )
  const line = (p) => p.locator('#noteWait')
  let ann = await tab(url)
  const open = async () => {
    await ann.goto('about:blank')
    await ann.goto(url)
    await ready(ann)
    await ann.waitForTimeout(500)
  }
  await ready(ann)

  // Saved, but the page closed before it knew. The colleague puts the old value back, and it stays.
  await correct({ status: 'Open' })
  await open()
  await fail(ann, 'PUT', true)
  await edit(ann, { status: 'Closed' })
  await line(ann)
    .getByText(/not saved yet/)
    .waitFor()
  await correct({ status: 'Open' })
  assert.equal((await first()).status, 'Open')
  await open()
  assert.equal((await first()).status, 'Open')
  // the same while the page stays open
  await fail(ann, 'PUT', true)
  await edit(ann, { status: 'Closed' })
  await line(ann)
    .getByText(/not saved yet/)
    .waitFor()
  await correct({ status: 'Open' })
  await ann.evaluate(() => window.mend())
  await line(ann).getByRole('button', { name: 'Try now' }).click()
  await line(ann).getByText('All notes saved').waitFor()
  assert.equal((await first()).status, 'Open')
  // and leaving at once, without waiting for anything
  await edit(ann, { status: 'Closed' })
  await ann.goto('about:blank')
  for (let i = 0; i < 20 && (await first()).status !== 'Closed'; i++)
    await colleague.waitForTimeout(100)
  assert.equal((await first()).status, 'Closed', 'a change made just before leaving arrives')
  await correct({ status: 'Open' })
  await open()
  assert.equal((await first()).status, 'Open')

  // A note deleted without a connection stays when a colleague has changed it since, and the page says so.
  await fail(ann, 'PUT')
  const remove = async () => {
    await ann.evaluate(() =>
      window.__notes.openCard(window.__notes.doc.items.find((n) => n.num === 1)),
    )
    await ann.locator('#noteCard').getByRole('button', { name: 'Delete', exact: true }).click()
    await ann.locator('#noteCard').locator('button.danger').click()
  }
  await remove()
  await line(ann)
    .getByText(/1 note not saved yet/)
    .waitFor()
  await correct({ notes: 'still needed' })
  await open()
  await ann.getByText(/#1 is not deleted, because someone else has changed it since/).waitFor()
  assert.equal((await first()).notes, 'still needed')
  assert.equal(await ann.evaluate(() => window.__notes.doc.items.some((n) => n.num === 1)), true)

  // Two windows of one browser close with unsaved notes. Both notes arrive.
  const twin = await tab(url, ann.context())
  await ready(twin)
  for (const p of [ann, twin]) await fail(p, 'PUT')
  await addNote(ann, 'window one')
  await addNote(twin, 'window two')
  for (const p of [ann, twin])
    await line(p)
      .getByText(/1 note not saved yet/)
      .waitFor()
  await twin.close()
  await open()
  const both = await notesOf(url)
  assert.ok(both.includes('window one') && both.includes('window two'), String(both))

  // A new note whose picture is still on its way when the page closes is saved, and its picture follows.
  await ann.evaluate(() => {
    const real = window.fetch
    window.fetch = (at, more) =>
      String(at).startsWith('api/snapshot') ? new Promise(() => {}) : real(at, more)
  })
  await ann.evaluate(() => {
    const c = document.createElement('canvas'),
      { doc, save } = window.__notes
    c.width = c.height = 8
    doc.items.push({
      id: 'slow',
      num: 50,
      category: 'Crack',
      notes: 'slow line',
      dirs: [[0, 0]],
      frame: 0,
      t: 0,
      robot: { x: 0, y: 0, heading: 0 },
      created: new Date().toISOString(),
      updated: new Date().toISOString(),
      snapshot: c.toDataURL('image/jpeg'),
    })
    save()
  })
  await ann.waitForTimeout(500)
  await ann.goto('about:blank')
  const slow = async () => (await stored(url)).find((n) => n.id === 'slow')
  for (let i = 0; i < 20 && !(await slow()); i++) await colleague.waitForTimeout(100)
  assert.equal((await slow())?.snapshot, null, 'the note is there without its picture')
  await open()
  assert.equal((await slow()).snapshot, 'data/snapshots/slow.jpg')
  assert.equal((await fetch(url + 'data/snapshots/slow.jpg')).status, 200)
  await ann.close()
  await colleague.close()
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

  await withServer(place, 'app.mjs', ['--site', 'training'], async (url) => {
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
    await page.route('**/api/track?run=Second&*', (route) =>
      route.fulfill({ status: 500, json: {} }),
    )
    await page.evaluate(() => window.__dateSplit.open('Second'))
    await page.getByText(/^Could not load .*try again/).waitFor()
    await page.unroute('**/api/track?run=Second&*')
    await page.evaluate(() => {
      window.__dateSplit.close()
      return window.__dateSplit.open('Second')
    })
    await page.waitForFunction(() => document.querySelector('#dsVid').readyState >= 2)
    await page.close()

    // A half-written comment on the Site page stays while the list around it is drawn again.
    const site = await tab(url + '/site.html')
    const issue = site.locator('#issues tr').filter({ hasText: 'still needed' }).first()
    await issue.locator('.iss-cmtbtn, button').first().click()
    await site.locator('.iss-cby').fill('Ben')
    await site.locator('.iss-ctxt').fill('half a sentence')
    await site.locator('.iss-tabs button').nth(1).click()
    await site.locator('.iss-tabs button').first().click()
    assert.equal(await site.locator('.iss-ctxt').inputValue(), 'half a sentence')
    await site.locator('.iss-cform button').click()
    await site.getByText('Comment added').waitFor()
    assert.equal(await site.locator('.iss-ctxt').inputValue(), '')
    await site.close()

    await earlyFrame(url)
    await quickRoutes(url)
  })
  assert.deepEqual(errors, [])
  console.log('Failed downloads, failed saves, two tabs and quick route changes passed')
} finally {
  await browser.close()
  await rm(root, { recursive: true, force: true, maxRetries: 5 })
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
  const answered = page.waitForResponse('**/api/track?run=b2&*')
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
