// Notes in the 360 view, with a mouse and with a finger: press the problem, draw around it, write it down, read it
// again, move a point, comment, mark it as fixed.
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { fixture } from './fixtures.mjs'
import { launchBrowser, withServer } from './launch.mjs'

const root = await mkdtemp(join(tmpdir(), 'robot360-notes-'))
const run = await fixture(join(root, 'sessions'), 'First')
const browser = await launchBrowser()
const errors = []

async function tab(url, options) {
  const page = await browser.newPage(options)
  page.setDefaultTimeout(10000)
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto(url)
  await page.waitForFunction(
    () => window.__viewer?.frameReady() && window.__notes?.storage === 'file',
  )
  const card = page.locator('#noteCard')
  const banner = page.locator('#noteBanner')
  return {
    page,
    card,
    banner,
    toast: page.locator('#noteToast'),
    press: (name) => card.getByRole('button', { name, exact: true }).click(),
    onBanner: (name) => banner.getByRole('button', { name, exact: true }).click(),
    said: (text) => banner.getByText(text, { exact: true }).waitFor(),
    edit: () =>
      page.evaluate(() => {
        const { dirs, open } = window.__notes.card.edit
        return { points: dirs.length, open }
      }),
    saved: (action, method = 'PUT') =>
      Promise.all([
        page.waitForResponse(
          (r) => /\/api\/notes(\/|$)/.test(r.url()) && r.request().method() === method,
        ),
        action(),
      ]),
    // the mark on the picture, as the page last drew it
    mark: () =>
      page.evaluate(() => {
        const { shown, card } = window.__notes
        const { g } = shown.find((s) => s.n === card.edit)
        return { kind: g.kind, poly: g.poly, box: g.box }
      }),
  }
}
const stored = async (url, num = 1) =>
  (await (await fetch(url + 'api/notes')).json()).items.find((n) => n.num === num)
const ring = (x, y, rx, ry) =>
  Array.from({ length: 40 }, (_, i) => {
    const a = (i / 39) * 6.2
    return [x + rx * Math.cos(a), y + ry * Math.sin(a)]
  })
const crack = (x, y) =>
  Array.from({ length: 30 }, (_, i) => [x + i * 5, y + i * 3 + 9 * Math.sin(i / 3)])

async function withMouse(url) {
  const note = await tab(url, { viewport: { width: 1280, height: 800 } })
  const { page, card, press, said, saved } = note
  const drag = async (points) => {
    await page.mouse.move(...points[0])
    await page.mouse.down()
    for (const p of points) await page.mouse.move(...p)
    await page.mouse.up()
  }

  // One press puts the pin and opens the form. Cancel before that leaves nothing.
  await page.keyboard.press('n')
  await said('Click the problem')
  await note.onBanner('Cancel')
  await page.keyboard.press('n')
  await page.mouse.click(520, 400)
  await card.getByText('What is wrong here?').waitFor()
  assert.deepEqual(await note.edit(), { points: 1, open: false })
  await page.keyboard.type('Trolley in front of the duct') // the box is ready to type in
  await press('4 High')

  // Drawing keeps what was typed. Escape goes back to the form with the pin.
  await press('Draw around it')
  await said('Draw around it, or along a crack')
  await page.keyboard.press('Escape')
  assert.equal(await card.locator('textarea').inputValue(), 'Trolley in front of the duct')
  assert.equal((await note.edit()).points, 1)
  await press('Draw around it')
  await drag(ring(520, 400, 110, 80))
  const drawn = await note.edit()
  assert.ok(drawn.points >= 6 && drawn.points <= 13 && !drawn.open, JSON.stringify(drawn))
  assert.equal((await note.mark()).kind, 'shape')

  // Corners one by one, with the last one taken back.
  await press('Draw it again')
  for (const p of [
    [420, 300],
    [620, 300],
    [700, 460],
  ])
    await page.mouse.click(...p)
  await note.onBanner('Undo')
  await page.mouse.click(620, 500)
  await page.keyboard.press('Enter')
  assert.deepEqual(await note.edit(), { points: 3, open: false })

  // Closing without saving can be taken back, with everything on it.
  await card.getByRole('button', { name: 'Close' }).click()
  await card.waitFor({ state: 'hidden' })
  await note.toast.getByRole('button', { name: 'Undo' }).click()
  assert.equal(await card.locator('textarea').inputValue(), 'Trolley in front of the duct')
  assert.equal((await note.edit()).points, 3)

  await saved(() => press('Save note'))
  let now = await stored(url)
  assert.deepEqual(
    [now.notes, now.severity, now.status, now.dirs.length, now.open, now.author, now.assignee],
    ['Trolley in front of the duct', 4, 'Open', 3, false, '', ''],
  )
  await page.waitForFunction(() =>
    /^data\/snapshots/.test(window.__notes.doc.items[0].snapshot || ''),
  )

  // Reading it. Change opens the form; a white point moves, and the history says so.
  await page.mouse.click(560, 380)
  await card.getByRole('heading', { name: 'Trolley in front of the duct' }).waitFor()
  assert.match(await card.locator('.nc-sum').textContent(), /^#1 · High$/)
  assert.equal(await card.locator('textarea').count(), 0)
  await press('Change')
  await said('Drag a white point to move it')
  const [from] = (await note.mark()).poly
  await drag([from, [from[0] - 30, from[1] - 20], [from[0] - 60, from[1] - 40]])
  const [to] = (await note.mark()).poly
  assert.ok(Math.hypot(to[0] - from[0] + 60, to[1] - from[1] + 40) < 3, `${from} went to ${to}`)
  await press('More details')
  await card.locator('.nc-assignee').fill('Ben')
  await card.getByLabel('Due date').fill('2026-01-02')
  await saved(() => press('Save'))
  now = await stored(url)
  assert.deepEqual([now.assignee, now.due], ['Ben', '2026-01-02'])
  assert.ok(now.history.some((h) => h.field === 'points'))

  // A comment needs a name, which is never filled in.
  await page.mouse.click(560, 380)
  assert.match(await card.locator('.nc-sum').textContent(), /^#1 · High · Ben, \d+ days late$/)
  await card.getByPlaceholder('Write a comment').fill('Still there today')
  await press('Post')
  await note.toast.getByText('Type your name first').waitFor()
  await page.keyboard.type('Ann')
  await saved(() => page.keyboard.press('Enter'), 'POST')
  await card.locator('.nc-cmt').getByText('Still there today').waitFor()
  assert.equal(await card.locator('.nc-cby').inputValue(), '')

  // Marked as fixed, and taken back.
  await saved(() => press('Mark as fixed'))
  assert.equal((await stored(url)).status, 'Closed')
  await saved(() => note.toast.getByRole('button', { name: 'Undo' }).click())
  now = await stored(url)
  assert.equal(now.status, 'Open')
  assert.deepEqual(
    now.comments.map((c) => [c.by, c.text]),
    [['Ann', 'Still there today']],
  )

  // Ends far apart make a line, for a crack.
  await page.keyboard.press('n')
  await page.mouse.click(800, 420)
  await press('Draw around it')
  await drag(crack(760, 380))
  assert.equal((await note.edit()).open, true)
  assert.equal((await note.mark()).kind, 'line')
  await card.locator('textarea').fill('Crack along the wall')
  await saved(() => page.keyboard.press('Control+Enter'))
  assert.equal((await stored(url, 2)).open, true)

  // An issue from another visit keeps its place, so the form does not offer to draw.
  await page.evaluate(() => {
    const { doc, openCard } = window.__notes
    openCard({ ...doc.items[1], id: 'other', num: 9, fromRun: 'Other' })
  })
  await press('Change')
  assert.equal(await card.getByRole('button', { name: /Draw/ }).count(), 0)
  assert.equal(await page.evaluate(() => window.__notes.card.editPts), false)
  await card.getByRole('button', { name: 'Close' }).click()

  // Delete asks first.
  await page.evaluate(() => window.__notes.openCard(window.__notes.doc.items[1]))
  await press('More details')
  await press('Delete note')
  await press('Keep')
  await press('Delete note')
  await saved(() => press('Delete'))
  assert.equal(await stored(url, 2), undefined)
  await page.close()
}

async function withFinger(url) {
  const note = await tab(url, {
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  })
  const { page, card, press, said, saved } = note
  const cdp = await page.context().newCDPSession(page)
  const touch = (type, ...points) =>
    cdp.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: points.map(([x, y], id) => ({ x, y, id })),
    })
  const drag = async (points) => {
    await touch('touchStart', points[0])
    for (const p of points) await touch('touchMove', p)
    await touch('touchEnd')
  }
  const fits = async () => {
    const box = await card.boundingBox()
    assert.ok(box.x >= 0 && box.x + box.width <= 390 && box.y + box.height <= 844)
    const wide = await card.evaluate((e) => e.scrollWidth - e.clientWidth)
    assert.equal(wide, 0, 'nothing on the card is cut off')
    const { box: mark } = await note.mark()
    assert.ok(mark.y1 <= box.y, `the mark ends at ${mark.y1}, the card starts at ${box.y}`)
  }

  await page.locator('#lyNote').tap()
  await said('Tap the problem')
  await page.touchscreen.tap(195, 600) // low on the screen, where the card will be
  await card.getByText('What is wrong here?').waitFor()
  await fits()
  assert.equal(
    await page.evaluate(() => document.activeElement.tagName),
    'BODY',
    'the keyboard waits until the box is tapped',
  )
  await press('Draw around it')

  // Two fingers zoom, and draw nothing.
  const fov = await page.evaluate(() => window.__viewer.st.fov)
  await touch('touchStart', [150, 400])
  await touch('touchMove', [152, 400])
  await touch('touchStart', [150, 400], [250, 400])
  for (let i = 1; i <= 5; i++) await touch('touchMove', [150 - i * 8, 400], [250 + i * 8, 400])
  await touch('touchEnd')
  assert.ok((await page.evaluate(() => window.__viewer.st.fov)) < fov - 5, 'two fingers zoom in')
  await said('Draw around it, or along a crack')

  await drag(ring(195, 380, 60, 90))
  assert.equal((await note.mark()).kind, 'shape')
  await fits()
  // Feedback stays in reach beside the card.
  const pill = await page.locator('#fbBtn').boundingBox()
  assert.ok(pill.y + pill.height < (await card.boundingBox()).y)
  await card.locator('textarea').fill('Wet floor')
  await saved(() => press('Save note'))
  const now = await stored(url, 2)
  assert.deepEqual([now.notes, now.open], ['Wet floor', false])
  await page.evaluate(() => window.__notes.openCard(window.__notes.doc.items[1]))
  await fits()
  await page.close()
}

try {
  const place = { root, home: join(root, 'library') }
  await writeFile(join(run.dir, 'viewer/data/annotations.json'), '{"version":1,"items":[]}')
  await withServer(
    place,
    'workshop/viewer-template/serve.mjs',
    ['--session', run.dir],
    async (url) => {
      await withMouse(url + '/')
      await withFinger(url + '/')
    },
  )
  assert.deepEqual(errors, [])
  console.log('Notes in the 360 view passed: pin, drawing, crack, points, comments, fixed, phone')
} finally {
  await browser.close()
  await rm(root, { recursive: true, force: true, maxRetries: 5 })
}
