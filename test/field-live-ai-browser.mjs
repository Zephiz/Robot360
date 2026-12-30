// What the AI says in the live view, in a real browser. Run with `node test/field-live-ai-browser.mjs`, or for some
// widths only with `node test/field-live-ai-browser.mjs 390 1366`.
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { practiceCapture } from '../field/capture.mjs'
import { practiceDriver } from '../field/driver.mjs'
import { aiCamera } from '../field/live-ai.mjs'
import { liveViews, source } from '../field/live.mjs'
import { practiceLidar } from '../field/live-practice.mjs'
import { practiceNavClient } from '../field/nav.mjs'
import { createRouteRunner, PRACTICE_MAP } from '../field/routes.mjs'
import { serveField } from '../field/server.mjs'
import { createField } from '../field/session.mjs'

const only = process.argv.slice(2).map(Number)
const browser = await chromium.launch({
  ...(process.env.BROWSER_PATH
    ? { executablePath: process.env.BROWSER_PATH }
    : { channel: process.platform === 'win32' ? 'msedge' : undefined }),
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
})
const SIZES = [
  [390, 844],
  [320, 568],
  [360, 640],
  [844, 390],
  [780, 360],
  [540, 720],
  [667, 375],
  [820, 1180],
  [1366, 768],
]
// Made-up pictures: a yard with a person and a car
const draw = async (front) => {
  const page = await browser.newPage()
  const text = await page.evaluate((isFront) => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 800, height: 600 })
    const g = canvas.getContext('2d')
    const box = (colour, ...at) => ((g.fillStyle = colour), g.fillRect(...at))
    box(isFront ? '#b9cbd6' : '#c6d2d9', 0, 0, 800, 300)
    box(isFront ? '#8f9a9f' : '#a39a8a', 0, 290, 800, 310)
    box('#d9d4c8', 60, 90, 360, 200)
    box('#a33', 540, 300, 190, 60)
    box('#a33', 580, 262, 110, 40)
    const x = isFront ? 290 : 110
    box(isFront ? '#e2662f' : '#c9d43a', x, 240, 110, 150)
    box('#2c3a4c', x + 10, 390, 90, 155)
    box('#c99373', x + 30, 185, 50, 55)
    return canvas.toDataURL('image/jpeg', 0.8)
  }, front)
  await page.close()
  return Buffer.from(text.split(',')[1], 'base64')
}
const PICTURES = { front: await draw(true), rear: await draw(false) }
const PERSON = { box: [0.36, 0.3, 0.5, 0.92], name: 'person', level: 'now', more: 'no helmet' }
const CAR = { box: [0.67, 0.43, 0.92, 0.61], name: 'car', level: null, more: null }
const REAR = { box: [0.13, 0.3, 0.28, 0.92], name: 'person', level: 'look', more: null }
const red = (title) => ({ level: 'now', title, more: null })
const yellow = (title) => ({ level: 'look', title, more: null })
// The left edge is the only place for this name, and it is longer than a phone is wide
const LONG = {
  ...{ box: [0.9, 0.3, 0.98, 0.9], level: 'look' },
  ...{ name: 'person with a long name', more: 'no helmet, no vest, on the walkway' },
}
const QUIET = { age_ms: 200, why: null, boxes: [], warnings: [] }
// The longest that each place has to show in full
const WORDS = [
  'Not checking. View is partly covered.',
  'The camera is starting.',
  'Not checking. Waiting for the robot.',
  'Not checking. The AI is starting.',
  'Not checking. No answer from the AI.',
  'Not checking. Unreadable AI answer.',
  'Not checking. Waiting for an answer.',
  'Checking. Look yourself too.',
]
const TITLE = 'Vehicle coming closer rear left' // 31 letters, the most that the program sends
const ALL = {
  front: { ...QUIET, boxes: [PERSON, CAR], warnings: [red('Person close in front')] },
  rear: { ...QUIET, boxes: [REAR], warnings: [yellow('Person close on the left')] },
}

// The detection program, as far as Field sees it
let says = ALL
let decision = { text: 'Wait', sure: 0.57, age_ms: 4200 }
const NOBODY = { text: 'Nobody close', sure: 0.9, age_ms: 6000 }
let asked = 0 // how many cameras the program is asked for now
const program = http.createServer((req, res) => {
  const name = new URL(req.url, 'http://x').searchParams.get('camera')
  if (!says) return res.destroy()
  res.flushHeaders()
  asked++
  const timer = setInterval(() => {
    if (!says) return res.destroy()
    if (!says[name]) return // it says nothing about this camera
    const about = { decision, ...says[name] }
    const head = Buffer.from(JSON.stringify({ ...about, picture: undefined }))
    const data = about.age_ms === null ? Buffer.alloc(0) : about.picture || PICTURES[name]
    const sizes = Buffer.alloc(8)
    sizes.writeUInt32LE(head.length, 0)
    sizes.writeUInt32LE(data.length, 4)
    res.write(Buffer.concat([sizes, head, data]))
  }, 200)
  res.on('close', () => {
    asked--
    clearInterval(timer)
  })
})
program.listen(0, '127.0.0.1')
await once(program, 'listening')
const address = '127.0.0.1:' + program.address().port

// The robot, as far as Field knows
let walks = false
let stands = true
const camera = (name) =>
  source(
    (put, ended) => {
      const picture = { about: {}, data: PICTURES[name], type: 'image/jpeg' }
      const timer = setInterval(put, 200, picture)
      return () => (clearInterval(timer), ended())
    },
    { idleMs: 1000 },
  )
const store = { read: () => null, write: () => {} }
const field = createField({ connect: practiceDriver, practice: true, store })
const nav = practiceNavClient({ speedMps: 0.2, tickMs: 60 })
const routes = createRouteRunner({
  ...{ practice: true, nav, field, capture: practiceCapture({}), pollMs: 120, watchMs: 300 },
})
let wizard = 0 // the Wizard's recording of the front camera
const start = async (ai) => {
  const live = liveViews({
    sources: { lidar: practiceLidar(), front: camera('front'), rear: camera('rear') },
    wizard: (name) => (name === 'front' ? wizard : 0),
    robot: { walks: () => walks, stands: () => stands },
    ...(ai && { ai: (name, options) => aiCamera(name, address, { ...options, retryMs: 300 }) }),
  })
  const server = serveField({ host: '127.0.0.1', port: 0, field, routes, live })
  await once(server, 'listening')
  const url = 'http://127.0.0.1:' + server.address().port
  return { live, server, url }
}
const servers = [await start(true), await start(false)]
const errors = []
try {
  for (const [width, height] of SIZES.filter(([w]) => !only.length || only.includes(w))) {
    says = ALL
    const context = await browser.newContext({
      viewport: { width, height },
      hasTouch: width < 900,
      deviceScaleFactor: process.env.R360_SHOTS ? 2 : 1,
    })
    const open = async (url) => {
      const page = await context.newPage()
      page.setDefaultTimeout(8000)
      page.on('pageerror', (e) => errors.push(e.message))
      await page.goto(url)
      await page.getByRole('button', { name: 'Live', exact: true }).click()
      await page.locator('.live-view[data-view=lidar][data-n]').waitFor()
      return page
    }
    const page = await open(servers[0].url)
    const snap = async (step) => {
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      if (process.env.R360_SHOTS)
        await page.screenshot({ path: join(tmpdir(), `ai-${width}-${step}.png`) })
    }
    const view = (name) => page.locator(`.live-view[data-view=${name}]`)
    const row = (name) => page.locator(`.ai-row[data-camera=${name}]`)
    const says_ = (name, text) => row(name).getByText(text, { exact: true }).waitFor()
    const place = (p, what) =>
      p.evaluate(
        (all) =>
          [...document.querySelectorAll(all)].map((e) => {
            const { x, y, width: w, height: h } = e.getBoundingClientRect()
            return [e.className || e.id, x, y, w, h].join(' ')
          }),
        what,
      )
    const SCREEN = '#live .stop-now, #liveDone, #live .not-stopped, #liveViews, .live-view'

    // The AI is off at first, on every screen, and nothing asks the program
    const ai = page.getByRole('button', { name: 'AI detection and decision' })
    const turned = async (on) => {
      if ((await ai.getAttribute('aria-pressed')) !== String(on)) await ai.click()
      assert.equal(await page.locator('#liveAi').isVisible(), on)
    }
    const quietProgram = async () => {
      for (const end = Date.now() + 5000; asked; await delay(50))
        assert.ok(Date.now() < end, 'The AI goes on')
    }
    assert.equal(await ai.getAttribute('aria-pressed'), 'false')
    assert.equal(await page.locator('#liveAi').isVisible(), false)
    await view('front').and(page.locator('[data-n]')).waitFor()
    await quietProgram() // the last screen has let go
    await delay(500)
    assert.equal(asked, 0)
    await snap('off')
    const buttons = await place(page, '#liveChoice button')
    await turned(true)
    // Only the rows come in, and no button changes its size
    const sizes = (all) =>
      all.map((b) => b.split(' ').filter((_, i, { length }) => i > length - 3 || i === length - 4))
    assert.deepEqual(sizes(await place(page, '#liveChoice button')), sizes(buttons))

    // Hafiz's view: the LiDAR, the front camera, what the AI sees and its decision, all on one screen
    await view('front').locator('.live-boxes i').nth(1).waitFor()
    assert.equal(await page.locator('.live-view').count(), 2)
    await says_('front', 'Person close in front')
    await says_('rear', 'Person close on the left')
    assert.match(
      await page.locator('.ai-decision').textContent(),
      /^AI decision, view only: Wait, 57% sure, \d+ s old$/,
    )
    assert.deepEqual(
      [await row('front').getAttribute('class'), await row('rear').getAttribute('class')],
      ['ai-row now', 'ai-row look'],
    )
    await snap('two')
    // Every text is there in full, also the longest ones, and the rows lie beside everything that can be tapped
    const parts = await page.evaluate(
      ([words, title]) => {
        const cut = []
        const look = () => {
          for (const e of document.querySelectorAll('.ai-text, .ai-more, .ai-decision'))
            if (e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 1)
              cut.push(e.textContent)
        }
        look()
        const row = document.querySelector('.ai-row')
        const [text, more] = [row.querySelector('.ai-text'), row.querySelector('.ai-more')]
        const last = document.querySelector('.ai-decision').lastElementChild
        const before = [row.className, text.textContent, more.textContent, last.textContent]
        last.textContent = 'Slow down, 100% sure, 19 s old'
        more.textContent = ''
        row.className = 'ai-row off'
        for (const t of words) {
          text.textContent = t
          look()
        }
        row.className = 'ai-row now'
        text.textContent = title
        more.textContent = '+1 red'
        look()
        ;[row.className, text.textContent, more.textContent, last.textContent] = before
        return cut
      },
      [WORDS, TITLE],
    )
    assert.deepEqual(parts, [])
    // No word of a button breaks
    const heights = await page
      .locator('#liveChoice button')
      .evaluateAll((all) =>
        all.map(
          (b) => b.scrollWidth <= b.clientWidth + 1 && !/\s/.test(b.textContent) && b.scrollHeight,
        ),
      )
    assert.ok(!heights.some((h) => h > 50), heights.join())
    const overlaps = await page.evaluate(() => {
      const a = document.querySelector('#liveAi').getBoundingClientRect()
      return [...document.querySelectorAll('#live button, #liveTitle')]
        .filter((e) => {
          // The words, because the title's box is as wide as the free room
          const words = document.createRange()
          words.selectNodeContents(e)
          const b = (e.id === 'liveTitle' ? words : e).getBoundingClientRect()
          const side = a.left < b.right && a.right > b.left
          return b.width && side && a.top < b.bottom - 0.5 && a.bottom > b.top + 0.5
        })
        .map((e) => e.textContent)
    })
    assert.deepEqual(overlaps, [])

    // The boxes lie on the picture where the AI saw them, and their names are free
    const boxes = await view('front').evaluate((tile) => {
      const canvas = tile.querySelector('canvas').getBoundingClientRect()
      const scale = Math.min(canvas.width / 800, canvas.height / 600)
      const x0 = canvas.x + (canvas.width - 800 * scale) / 2
      const y0 = canvas.y + (canvas.height - 600 * scale) / 2
      return [...tile.querySelectorAll('.live-boxes i')].map((e) => {
        const b = e.getBoundingClientRect()
        const name = e.firstChild.getBoundingClientRect()
        const middle = [name.x + name.width / 2, name.y + name.height / 2]
        const under = [...tile.querySelectorAll('.live-top > *')].some((t) => {
          const r = t.getBoundingClientRect()
          return middle[0] > r.x && middle[0] < r.right && middle[1] > r.y && middle[1] < r.bottom
        })
        const at = [b.x - x0, b.y - y0, b.right - x0, b.bottom - y0]
        return {
          at: at.map((v, i) => v / scale / (i % 2 ? 600 : 800)),
          text: e.textContent,
          kind: e.className.split(' ')[0],
          under,
        }
      })
    })
    for (const [i, { box }] of [PERSON, CAR].entries())
      box.forEach((v, k) => assert.ok(Math.abs(boxes[i].at[k] - v) < 0.01, JSON.stringify(boxes)))
    assert.deepEqual(
      boxes.map((b) => [b.text, b.kind, b.under]),
      [
        ['person, no helmet', 'now', false],
        ['car', '', false],
      ],
    )

    // A name that is too long loses its end and not its beginning
    says = { ...ALL, front: { ...QUIET, boxes: [LONG] } }
    await view('front').getByText('person with a long name').waitFor()
    const [name, tile] = await view('front').evaluate((t) =>
      [t.querySelector('.live-boxes span'), t].map((e) => {
        const { left, right } = e.getBoundingClientRect()
        return { left, right }
      }),
    )
    assert.ok(name.left >= tile.left - 0.5 && name.right <= tile.right + 0.5, JSON.stringify(name))
    if (width <= 390) await snap('long')

    // Warnings come and go, and nothing else moves
    const before = await place(page, SCREEN)
    says = { front: QUIET, rear: { ...QUIET, why: 'The AI is starting' } }
    await says_('front', 'Checking. Look yourself too.')
    await says_('rear', 'The AI is starting.')
    assert.deepEqual(await place(page, SCREEN), before)
    await snap('quiet')
    // A name from the program is text and nothing else
    says = {
      front: { ...QUIET, warnings: [red('<b>One</b>'), red('Two'), yellow('Three')] },
      rear: { age_ms: null, why: 'No picture', warnings: [red("Camera can't see")] },
    }
    await says_('front', '<b>One</b>')
    await row('front').getByText('+1 red', { exact: true }).waitFor()
    await says_('rear', 'Not checking. No picture.')
    assert.match(await row('rear').getAttribute('class'), /now/)
    assert.deepEqual(await place(page, SCREEN), before)
    // New red warnings are read out once, and none pushes out another one
    const spoken = page.locator('#liveAiSay')
    for (const text of [
      'Rear camera: Not checking. No picture..',
      'Front camera: <b>One</b>. Front camera: Two.',
    ])
      await spoken.getByText(text).waitFor()
    const read = await spoken.textContent()
    await delay(600)
    assert.equal(await spoken.textContent(), read)

    // What is true now stands first, and only that is counted
    says = { ...ALL, front: { ...QUIET, warnings: [red('Vehicle coming in front')] } }
    await says_('front', 'Vehicle coming in front')
    says = { ...ALL, front: { ...QUIET, warnings: [red('Car close in front')] } }
    await says_('front', 'Car close in front')
    assert.equal(await row('front').locator('.ai-more').textContent(), '')
    says = {
      ...ALL,
      front: { ...QUIET, warnings: [red('Person close in front'), red('Car close in front')] },
    }
    await says_('front', 'Person close in front')
    await row('front').getByText('+1 red', { exact: true }).waitFor()
    // A decision that the program took back in one camera is gone, whatever the other one said before
    says = { front: { ...ALL.front, decision: null } }
    await page.locator('.ai-decision').getByText('none now').waitFor({ timeout: 1200 })

    // Beside a warning that somebody is close, and until a new question was answered, only "Wait" is a decision
    const decided = page.locator('.ai-decision span').last()
    const calm = { front: QUIET, rear: QUIET }
    decision = NOBODY
    says = calm
    await decided.getByText('Nobody close, 90% sure').waitFor()
    await page.evaluate(() => {
      window.pairs = new Set()
      const look = () => {
        const rows = [...document.querySelectorAll('.ai-row')].map((r) => r.className.slice(7))
        const text = document.querySelector('.ai-decision').lastElementChild.textContent
        window.pairs.add([...rows, text.split(',')[0]].join())
      }
      new MutationObserver(look).observe(document.querySelector('#liveAi'), {
        ...{ childList: true, characterData: true, subtree: true, attributes: true },
      })
    })
    for (const warning of [red('Person close in front'), yellow('Person close on the left')]) {
      says = { ...calm, front: { ...QUIET, warnings: [warning], decision: null } }
      await says_('front', warning.title)
      await delay(500)
      // The program gives its answer from before the warning again
      says = calm
      await says_('front', 'Checking. Look yourself too.')
      await delay(700)
      assert.equal(await decided.textContent(), 'none now')
      decision = { ...NOBODY, age_ms: 300 }
      await decided.getByText('Nobody close, 90% sure').waitFor()
      decision = NOBODY
    }
    const pairs = await page.evaluate(() => [...window.pairs])
    assert.ok(pairs.includes('now,checking,none now'), pairs.join(' | '))
    assert.ok(!pairs.some((pair) => /^(now|look),.*Nobody/.test(pair)), pairs.join(' | '))
    // The same while one camera isn't checked
    says = { ...calm, front: { ...QUIET, age_ms: 1700 } }
    await says_('front', 'Not checking. No new picture.')
    await decided.getByText('none now').waitFor()
    decision = { text: 'Wait', sure: 0.57, age_ms: 4200 }
    await decided.getByText('Wait, 57% sure').waitFor()

    // Switched off, the AI ends on the robot too, and the pictures go on. It is off after every opening.
    says = ALL
    await view('front').locator('.live-boxes i').first().waitFor()
    await turned(false)
    await view('front').locator('.live-boxes i').first().waitFor({ state: 'hidden' })
    const switchedOff = Date.now()
    await quietProgram()
    if (width === 390) console.log('The AI ended', Date.now() - switchedOff, 'ms after the tap')
    const shownAt = await view('front').getAttribute('data-n')
    await page.waitForFunction(
      (old) => document.querySelector('.live-view[data-view=front]').dataset.n !== old,
      shownAt,
    )
    // Also when a stop has just made every question wait
    await turned(true)
    await says_('front', 'Person close in front')
    await page.evaluate(() => dispatchEvent(new Event('robot360-stop')))
    await delay(300)
    await turned(false)
    await quietProgram()
    for (const again of ['reload', 'Done']) {
      await turned(true)
      await says_('front', 'Person close in front')
      if (again === 'reload') await page.reload()
      else await page.locator('#liveDone').click()
      await quietProgram()
      await page.getByRole('button', { name: 'Live', exact: true }).click()
      assert.equal(await ai.getAttribute('aria-pressed'), 'false')
      assert.equal(await page.locator('#liveAi').isVisible(), false)
    }
    // Two devices: it stays on for the one that wants it, and only there
    if (width === 390) {
      const other = await (await browser.newContext({ viewport: { width, height } })).newPage()
      await other.goto(servers[0].url)
      await other.getByRole('button', { name: 'Live', exact: true }).click()
      const otherAi = other.getByRole('button', { name: 'AI detection and decision' })
      await turned(true)
      await says_('front', 'Person close in front')
      await other.locator('.live-view[data-view=front][data-n]').waitFor()
      await delay(1000)
      const elsewhere = (p) => p.getByText('AI is on for another device.').first()
      await elsewhere(other).waitFor()
      assert.equal(await otherAi.getAttribute('aria-pressed'), 'false')
      assert.equal(await other.locator('.live-boxes i:visible').count(), 0)
      if (process.env.R360_SHOTS)
        await other.screenshot({ path: join(tmpdir(), 'ai-elsewhere.png') })
      await otherAi.click()
      await other.locator('.live-boxes i').first().waitFor()
      await turned(false)
      await delay(3000)
      assert.equal(await page.locator('#liveAi').isVisible(), false)
      await elsewhere(page).waitFor()
      assert.equal(asked, 2)
      await other.context().close()
      await quietProgram()
      await elsewhere(page).waitFor({ state: 'hidden' })
    }
    await turned(true)
    await view('front').locator('.live-boxes i').first().waitFor()

    // A walk switches it off, and it stays off when the robot stands. A tap meanwhile changes nothing.
    const button = () => ai.getAttribute('aria-pressed')
    const isOff = async (text) => {
      const line = page.locator('.ai-ended').getByText(text, { exact: true })
      await line.waitFor()
      assert.equal(await button(), 'false')
      assert.ok(
        await line.evaluate(
          (e) => e.scrollWidth <= e.clientWidth && e.scrollHeight <= e.parentElement.clientHeight,
        ),
      )
    }
    const WALKS = 'AI off, the robot may be walking. Tap AI again when it stands.'
    const stripAt = await place(page, SCREEN)
    walks = true
    await isOff(WALKS)
    assert.deepEqual(await place(page, SCREEN), stripAt)
    await snap('walked')
    await quietProgram()
    await ai.click()
    await page.waitForFunction(() => document.querySelector('.ai-ended').hidden === false)
    await isOff(WALKS)
    walks = false
    await delay(1500)
    assert.deepEqual([await button(), asked], ['false', 0])
    // It begins as soon as the robot has said that it stands
    stands = false
    await turned(true)
    await says_('front', 'Not checking. Waiting for the robot.')
    await delay(600)
    assert.deepEqual([await button(), asked], ['true', 0])
    stands = true
    await says_('front', 'Person close in front')
    // After a break that the page doesn't notice, such as a locked phone, it needs a tap too
    if (width === 390) {
      await context.setOffline(true)
      await delay(16000)
      await context.setOffline(false)
      await isOff('AI off after a break. Tap AI to start it again.')
      await delay(500)
      assert.equal(asked, 0)
    }
    // With all three previews, nothing lies on a button
    await turned(true)
    await page.getByRole('button', { name: 'Rear camera' }).click()
    await view('rear').and(page.locator('[data-n]')).waitFor()
    const covered = await page.evaluate(() =>
      [...document.querySelectorAll('#live button')]
        .filter((b) => b.checkVisibility())
        .filter((b) => {
          const { x, y, width: w, height: h } = b.getBoundingClientRect()
          return !b.contains(document.elementFromPoint(x + w / 2, y + h / 2))
        })
        .map((b) => b.textContent),
    )
    assert.deepEqual(covered, [])
    await snap('three')
    await page.getByRole('button', { name: 'Rear camera' }).click()
    await view('front').locator('.live-boxes i').first().waitFor()

    // The front camera fills the screen, and the rear one can still warn
    await view('front').getByRole('button', { name: 'Full screen' }).click()
    assert.equal(await ai.count(), 1)
    assert.ok(await view('front').getByRole('button', { name: 'AI detection' }).isVisible())
    says = { ...ALL, rear: { ...QUIET, warnings: [red('Vehicle coming closer')] } }
    await says_('rear', 'Vehicle coming closer')
    await delay(300)
    await snap('full')
    // Escape leaves the large picture, and the button keeps the focus
    await ai.focus()
    await page.keyboard.press('Escape')
    await view('front').getByRole('button', { name: 'Full screen' }).waitFor()
    assert.equal(await page.evaluate(() => document.activeElement.textContent), 'AI')

    // The program ends, and so does what it said
    says = null
    await says_('front', 'Not checking. No answer from the AI.')
    await view('front').locator('.live-boxes i').first().waitFor({ state: 'hidden' })
    assert.equal(await page.locator('.ai-decision span').last().textContent(), 'none now')
    const n = await view('front').getAttribute('data-n')
    await page.waitForFunction(
      (old) => document.querySelector('.live-view[data-view=front]').dataset.n !== old,
      n,
    )
    await snap('dead')
    says = ALL
    await says_('front', 'Person close in front')
    // The same without a connection to the robot. The red warning never turns into "Checking" meanwhile.
    await page.evaluate(() => {
      const text = document.querySelector('.ai-row[data-camera=front] .ai-text')
      window.rows = [text.textContent]
      new MutationObserver(() => window.rows.push(text.textContent)).observe(text, {
        ...{ childList: true, characterData: true, subtree: true },
      })
    })
    await context.setOffline(true)
    await says_('front', 'Not checking. Waiting for an answer.')
    assert.deepEqual(await page.evaluate(() => window.rows), [
      'Person close in front',
      'Not checking. Waiting for an answer.',
    ])
    assert.equal(await page.locator('.ai-decision span').last().textContent(), 'none now')
    await context.setOffline(false)
    await says_('front', 'Person close in front')

    // The time that an answer needs to arrive counts too
    await page.route('**/live?**', async (r) => {
      const answer = await r.fetch()
      await delay(3500)
      await r.fulfill({ response: answer }).catch(() => {})
    })
    await says_('front', 'Not checking. Waiting for an answer.')
    await delay(4500)
    await says_('front', 'Not checking. Waiting for an answer.')
    await page.unroute('**/live?**')
    await says_('front', 'Person close in front')
    for (const name of ['LiDAR', 'Front camera'])
      await page.locator('#liveChoice').getByRole('button', { name, exact: true }).click()
    await says_('front', 'Not checking. No preview is open.')
    // A recording switches it off for both cameras
    wizard = 1
    await page.locator('#liveChoice').getByRole('button', { name: 'Front camera' }).click()
    const anyway = view('front').getByRole('button', { name: 'Show anyway' })
    await anyway.waitFor()
    await isOff('AI off during a recording. Tap AI again after it.')
    await quietProgram()
    if (width === 390) await snap('asks')
    // In full screen, the AI and the way back can still be tapped, also on the lowest phone
    if (width === 667) await page.setViewportSize({ width, height: 331 })
    await view('front')
      .locator('.live-full')
      .evaluate((b) => b.click())
    for (const name of ['AI detection and decision', 'Smaller', 'Show anyway'])
      await view('front').getByRole('button', { name }).click({ trial: true })
    await snap('asks-full')
    await view('front').getByRole('button', { name: 'Smaller' }).click()
    if (width === 667) await page.setViewportSize({ width, height })
    // The recording ends, and so does the question
    wizard = 0
    says = ALL
    await anyway.waitFor({ state: 'hidden' })
    assert.equal(await button(), 'false')
    await turned(true)
    await view('front').locator('.live-boxes i').first().waitFor()
    await page.locator('#liveChoice').getByRole('button', { name: 'LiDAR' }).click()
    await page.locator('#liveOffline').waitFor({ state: 'hidden' })

    // On a route, Stop and its messages are exactly where they are without the AI
    const route = routes.saveRoute({
      name: 'Loop',
      map: PRACTICE_MAP,
      points: [
        { x: 1, y: 1 },
        { x: 9, y: 1 },
      ],
    })
    await routes.startRoute(route.id, { confirmed: true, acceptOffRoute: true })
    const plain = await open(servers[1].url)
    assert.equal(await plain.locator('#liveAi').isHidden(), true)
    const STOP = '#live .stop-now, #liveDone, #live .not-stopped, #liveTitle'
    for (const p of [plain, page]) await p.locator('#live .stop-now').waitFor()
    assert.deepEqual(await place(page, STOP), await place(plain, STOP))
    for (const p of [plain, page]) {
      await p.route(
        (at) => at.pathname === '/routes',
        (r) =>
          r.request().method() === 'POST'
            ? r.fulfill({ status: 409, json: { error: 'Check robot status and refresh.' } })
            : r.fallback(),
      )
      await p.bringToFront()
      await p.locator('#live .stop-now').click()
      await p.locator('#live .not-stopped').getByText('Check robot status').waitFor()
    }
    assert.deepEqual(await place(page, STOP), await place(plain, STOP))
    await says_('front', 'Person close in front')
    await snap('stop')
    const onTop = await page.locator('#live .stop-now').evaluate((b) => {
      const { x, y, width: w, height: h } = b.getBoundingClientRect()
      const at = [0.1, 0.5, 0.9]
      return at.every((i) =>
        at.every((k) => document.elementFromPoint(x + w * i, y + h * k)?.closest('button') === b),
      )
    })
    assert.ok(onTop, 'Something lies over Stop')
    await page.unrouteAll()
    await page.waitForFunction(() => !document.querySelector('#live .stop-now').disabled)
    await page.locator('#live .stop-now').click()
    await page.waitForFunction(() => document.querySelector('#live .stop-now').hidden)
    assert.equal(routes.statusSnapshot().run.status, 'stopped')
    await routes.settled()
    routes.clearHistory()
    await context.close()
    console.log(width, height, 'boxes, warnings, decision, switch and Stop passed')
  }
  assert.deepEqual(errors, [])
} finally {
  nav.close()
  await browser.close()
  program.close()
  program.closeAllConnections()
  for (const { live, server } of servers) {
    await live.close()
    server.closeAllConnections()
    server.close()
  }
}
