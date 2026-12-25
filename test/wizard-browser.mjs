/* global document, S, P */
// The Wizard's first steps in a real browser, on a made-up workspace without a robot or an X5: typing a run, changing
// session, notes, collecting, Start today fresh and a site name with a space. Every check runs, then the failures are listed.
import { mkdtemp, mkdir, rm, readFile, readdir, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { launchBrowser, withServer } from './launch.mjs'

const root = await mkdtemp(join(tmpdir(), 'robot360-wizard-'))
const sessions = join(root, 'sessions')
const now = new Date()
const today = now.toLocaleDateString('en-CA')
const put = async (file, body = 'fixture') => {
  await mkdir(join(file, '..'), { recursive: true })
  await writeFile(file, body)
}
const session = (name, meta) =>
  put(join(sessions, name, 'session.json'), JSON.stringify({ name, created: now.toISOString(), ...meta }))
const shot = (page, name) =>
  process.env.R360_SHOTS ? page.screenshot({ path: join(process.env.R360_SHOTS, name + '.png') }) : null

const browser = await launchBrowser()
const failed = [],
  errors = []
// node test/wizard-browser.mjs "notes": only the checks with that word in their name
const only = process.argv[2] || ''
async function check(name, url, run) {
  if (!name.includes(only)) return
  const context = await browser.newContext({
    viewport: { width: 1280, height: 860 },
    deviceScaleFactor: process.env.R360_SHOTS ? 2 : 1,
  })
  const page = await context.newPage()
  page.setDefaultTimeout(6000)
  page.on('pageerror', (e) => errors.push(name + ': ' + e.message))
  // A real click holds the button for a moment. Dialogs are answered yes and kept, unless a check says otherwise.
  const w = {
    page,
    dialogs: [],
    answer: true,
    typed: '',
    calls: [],
    press: (label) => page.getByRole('button', { name: label, exact: true }).first().click({ delay: 80 }),
    step: (title) => page.locator('#nav button', { hasText: title }).click({ delay: 80 }),
    title: () => page.locator('#card h2').innerText(),
    pick: (name) => page.selectOption('#sessionList', name),
    open: () => page.locator('#sessPill').innerText(),
    field: (label) => page.locator('#card input[list=dl' + label + ']'),
    async type(site, floor, route) {
      for (const [label, text] of Object.entries({ Site: site, Floor: floor, Route: route })) {
        if (text === undefined) continue
        await w.field(label).fill(text)
        await page.locator('#card h2').click()
      }
    },
    async start(site, floor, route) {
      await w.step('Which run?')
      await w.type(site, floor, route)
      const before = await w.open()
      await w.press('Start this run')
      await page.waitForFunction((was) => document.querySelector('#sessPill').textContent !== was, before)
      return w.open()
    },
  }
  page.on('dialog', async (d) => {
    w.dialogs.push(d.message())
    await (w.answer ? d.accept(d.type() === 'prompt' ? w.typed : undefined) : d.dismiss())
  })
  page.on('request', (r) => {
    const action = /\/api\/capture\/(\w+)$/.exec(r.url())?.[1]
    if (action) w.calls.push({ action, body: r.postDataJSON() })
  })
  try {
    await page.goto(url + '/wizard.html')
    await page.locator('#sName').waitFor()
    await run(w)
    console.log('ok      ' + name)
  } catch (e) {
    failed.push(name)
    console.log('FAILED  ' + name + '\n        ' + String(e.message).split('\n').slice(0, 14).join('\n        '))
    await shot(page, 'failed-' + failed.length)
  } finally {
    await context.close()
  }
}
const ticks = (page) => page.locator('#card .tick input').evaluateAll((all) => all.map((x) => x.checked))
// The robot check needs a robot. Its answer is made up here, everything else is the real server.
const robotAnswers = async (page) => {
  await page.route('**/api/capture/check', (r) => r.fulfill({ json: { ok: true, result: 'PASS', out: 'made up' } }))
  await page.route('**/api/capture/activeMap', (r) => r.fulfill({ json: { ok: true, name: 'demo-l1-map', out: '' } }))
  await page.route('**/api/capture/robotMaps', (r) => r.fulfill({ json: { ok: true, active: 'demo-l1-map', names: ['demo-l1-map'] } }))
}

try {
  await session('2026-12-01_office_l2_route', { site: 'office', floor: 'L2', route: 'l2-loop', created: '2026-12-01T09:00:00Z' })
  await withServer({ root, home: join(root, 'home') }, 'app.mjs', [], async (url) => {
    // ---- typing a run ----
    await check('typing a run keeps the next click and Tab', url, async (w) => {
      const { page } = w
      await w.field('Site').click()
      await page.keyboard.type('demo')
      await page.keyboard.press('Tab')
      await page.keyboard.type('L1')
      await w.field('Route').click({ delay: 80 })
      await page.keyboard.type('loop')
      assert.equal(await w.field('Floor').inputValue(), 'L1', 'Tab went to Floor')
      assert.equal(await w.field('Route').inputValue(), 'loop', 'the click on Route counted')
      assert.equal(await page.locator('#sName').inputValue(), 'demo L1 route')
      await shot(page, 'step1-typed')
      await w.press('Start this run')
      await page.waitForFunction(() => /_demo_l1_route$/.test(document.querySelector('#sessPill').textContent))
      assert.equal(await w.title(), '2. Record the run')
    })
    await check('Enter starts the run, once', url, async (w) => {
      await w.type('demo', 'L4', 'enter')
      await w.field('Route').press('Enter')
      await w.page.waitForFunction(() => /_demo_l4_route$/.test(document.querySelector('#sessPill').textContent))
      assert.equal(w.calls.filter((c) => c.action === 'newSession').length, 1)
      assert.match(w.page.url(), /wizard\.html$/, 'the form does not reload the page')
      // also with a result and its Clear button above Start this run
      await robotAnswers(w.page)
      await w.page.getByRole('tab', { name: 'Map a floor' }).click()
      await w.type('demo', 'L4')
      await w.press('Maps on the robot')
      await w.page.getByText('1 maps on the robot').waitFor()
      await w.field('Floor').press('Enter')
      await w.page.waitForFunction(() => /_demo_l4_mapping$/.test(document.querySelector('#sessPill').textContent))
    })
    await check('text that means the same as the open session is not taken back', url, async (w) => {
      const { page } = w
      await w.start('demo', 'L6', '')
      await w.step('Which run?')
      for (const [label, begin, rest, all] of [['Site', ' ', 'Tower', 'demo Tower'], ['Route', 'l6-route', '-b', 'l6-route-b']]) {
        await w.field(label).focus()
        await page.keyboard.press('End')
        await page.keyboard.type(begin)
        await page.waitForTimeout(2800) // the page asks the server for news every 2.5 s
        await page.keyboard.type(rest)
        assert.equal(await w.field(label).inputValue(), all)
      }
      // Undo also forgets the name typed for that run
      await page.locator('#sName').fill('Tower evening')
      await w.press('Undo')
      assert.equal(await page.locator('#sName').inputValue(), 'demo L6 route')
    })
    await check('a session name you typed is kept when the floor changes', url, async (w) => {
      await w.type('demo', 'L1')
      await w.page.locator('#sName').fill('My own name')
      await w.field('Floor').fill('L5')
      await w.field('Route').click()
      assert.equal(await w.page.locator('#sName').inputValue(), 'My own name')
    })
    await check('the change-detection box still adds its step', url, async (w) => {
      await w.type('demo', 'L1')
      await w.page.locator('#card label', { hasText: 'Change-detection run' }).click()
      await w.page.locator('#nav button', { hasText: 'Stage the changes' }).waitFor()
      assert.equal(await w.page.locator('#sName').inputValue(), 'demo L1 route changes')
    })
    await check('a change-detection run does not mark the session that was open', url, async (w) => {
      const { page } = w
      const box = page.locator('#card label', { hasText: 'Change-detection run' }).locator('input')
      const next = page.locator('#nextStep'), header = () => page.locator('#presetPill').innerText()
      const plain = await w.start('staged', 'L1', 'loop')
      await w.step('Which run?')
      await box.check()
      assert.match(await next.innerText(), /Next: Stage the changes/)
      await box.uncheck()
      assert.match(await next.innerText(), /Next: Record the run/)
      await w.type('staged', 'L2')
      await box.check()
      assert.doesNotMatch(await header(), /staged changes/)
      const changes = await w.start('staged', 'L2')
      assert.equal(await w.title(), '2. Stage the changes')
      await w.step('Record the run')
      await w.pick(plain)
      assert.doesNotMatch(await header(), /staged changes/)
      assert.equal(await w.title(), '2. Record the run', 'the same step, although this run has one step less')
      await w.pick(changes)
      assert.match(await header(), /staged changes/)
      assert.equal(await w.title(), '3. Record the run')
      // ticked for the open session itself, and used from the next step on
      await w.pick(plain)
      await w.step('Which run?')
      await box.check()
      await next.click({ delay: 80 })
      assert.equal(await w.title(), '2. Stage the changes')
    })
    await check('correcting a site on the Process step survives a check that finishes', url, async (w) => {
      const { page } = w
      await w.start('correct', 'L1', 'loop')
      await page.route('**/api/capture/checkFiles', async (r) => {
        await new Promise((done) => setTimeout(done, 1500))
        await r.continue()
      })
      await w.step('Process and view')
      await page.locator('#editSite summary').click()
      await page.locator('#esFloor').fill('Ground 3')
      await page.locator('#esRoute').fill('east')
      await page.waitForFunction(() => document.querySelector('#card .verdict.bad'))
      await page.keyboard.type(' wing')
      assert.deepEqual([await page.locator('#esFloor').inputValue(), await page.locator('#esRoute').inputValue()], ['Ground 3', 'east wing'])
    })

    // ---- a file named in session.json that is not there ----
    await check('Process asks what to do about a missing typed file', url, async (w) => {
      const { page } = w
      const name = '2026-12-03_typed', dir = join(sessions, name)
      for (const f of ['occ_grid.yaml', 'occ_grid.pgm', 'full_cloud.pcd']) await put(join(dir, 'robot/map', f))
      await put(join(dir, 'robot/bag/path.db3'))
      await put(join(dir, 'robot/bag/metadata.yaml'), 'message_count: 90\nduration:\n  nanoseconds: 2000000000\n')
      await mkdir(join(dir, 'x5'))
      execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=64x64:rate=10:duration=2', '-f', 'mp4', join(dir, 'x5/VID_20261203_100000_00_001.insv')])
      const meta = { site: 'office', floor: 'L2', route: 'l2-loop', created: '2026-12-03T09:00:00Z' }
      await session(name, { ...meta, inputs: { frontcam: 'gone/front.mp4' } })
      await page.route('**/api/capture/preflight', (r) => r.fulfill({ json: { ok: true, rows: [{ name: 'ffmpeg', ok: true, need: true, detail: 'made up' }] } }))
      await page.route('**/api/capture/processStart', (r) => r.fulfill({ json: { ok: true } }))
      const button = (label) => page.locator('#card').getByRole('button', { name: label, exact: true })
      await page.reload()
      await w.pick(name)
      await w.step('Process and view')
      await page.getByText('Your choice is needed').waitFor()
      const box = page.locator('#card .warnbox', { hasText: 'inputs.frontcam not found' })
      assert.match(await box.innerText(), /go on without it\. Process then makes a view with no front camera\./)
      assert.deepEqual([await button('Process').isEnabled(), await button('Process anyway').count()], [false, 0])
      await shot(page, 'process-choice')
      await button('Process without it').click()
      await page.waitForFunction(() => document.querySelector('#procBox'))
      const started = () => w.calls.filter((c) => c.action === 'processStart').map((c) => [!!c.body.redo, c.body.skipMissing])
      await page.waitForTimeout(500)
      assert.deepEqual([started(), w.dialogs], [[[false, true]], []])
      await button('Process from scratch').click()
      await page.waitForTimeout(500)
      assert.match(w.dialogs.at(-1), /front\.mp4[\s\S]*from scratch without them/)
      assert.deepEqual(started()[1], [true, true])
      // the file is back
      await session(name, meta)
      await put(join(dir, 'frontcam/front.mp4'), await readFile(join(dir, 'x5/VID_20261203_100000_00_001.insv')))
      await button('Check again').click()
      await page.getByText('Ready to process').waitFor()
      assert.ok(await button('Process').isEnabled())
      // nothing in the session can take the place of the map
      await session(name, { ...meta, inputs: { map: 'gone/map' } })
      await rm(join(dir, 'robot/map'), { recursive: true })
      await page.locator('.recheck').click()
      await page.getByText('Process needs this file, and there is no other one in the session: map.').waitFor()
      assert.equal(await button('Process without it').count(), 0)
      await shot(page, 'process-choice-needed')
      // the files come in with Collect: the Process step looks again by itself
      await session(name, meta)
      await page.locator('.recheck').click()
      await page.getByText('the map was not copied from the robot').waitFor()
      for (const f of ['occ_grid.yaml', 'occ_grid.pgm', 'full_cloud.pcd']) await put(join(dir, 'robot/map', f))
      await put(join(dir, 'x5/LRV_20261203_100000_01_001.lrv'))
      await w.step('Collect the files')
      await w.press('Collect the files')
      await page.getByText('All files of the run are in the session').waitFor()
      await w.step('Process and view')
      await page.getByText('Ready to process').waitFor()
      await w.pick('2026-12-01_office_l2_route')
    })

    await check('Collect asks about the rest of a long X5 recording', url, async (w) => {
      const { page } = w
      const name = '2026-12-04_long', dir = join(sessions, name)
      for (const f of ['robot/map/occ_grid.yaml', 'robot/bag/path.db3', 'robot/bag/metadata.yaml', 'x5/LRV_20261204_100000_01_001.lrv', 'frontcam/front.mp4']) await put(join(dir, f))
      // a full file of 29 min 59 s: the X5 went on in the next one
      execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=black:s=16x16:r=1:d=1799', '-c:v', 'libx264', '-preset', 'ultrafast', '-f', 'mp4', join(dir, 'x5/VID_20261204_100000_00_001.insv')])
      await session(name, { site: 'office', floor: 'L2', route: 'l2-long', created: '2026-12-04T09:00:00Z' })
      await page.reload()
      await w.pick(name)
      await w.step('Collect the files')
      await w.press('Collect the files')
      await page.getByText('Your choice is needed').waitFor()
      assert.match(await page.locator('#card .warnbox', { hasText: 'not all of them are here' }).innerText(), /You can also go on with the part that is here\./)
      await shot(page, 'collect-long-choice')
      await w.press('Go on with this part')
      await page.getByText('Everything else is in the session').waitFor()
      assert.equal(await page.getByText('Your choice is needed').count(), 0)
      await shot(page, 'collect-long-part')
      await w.pick('2026-12-01_office_l2_route')
    })

    // ---- ticks and results belong to one session ----
    await check('a new run starts without the last run’s ticks and results', url, async (w) => {
      const { page } = w
      await robotAnswers(page)
      const first = await w.start('ticks', 'L1', 'loop')
      for (const box of await page.locator('#card .tick input').all()) await box.check()
      await w.press('Check robot')
      await page.getByText('Robot PASS').waitFor()
      const second = await w.start('ticks', 'L2', 'loop')
      assert.notEqual(first, second)
      assert.deepEqual(await ticks(page), [false, false, false])
      assert.equal(await page.getByText('Robot PASS').count(), 0, 'the old robot check is not shown')
      w.answer = false
      await w.press('Start all recording')
      assert.match(w.dialogs.at(-1) || '', /has not been checked/, 'the check of the first run does not count')
      // the first run has its own ticks and check when it is opened again
      await w.pick(first)
      assert.deepEqual(await ticks(page), [true, true, true])
      assert.equal(await page.getByText('Robot PASS').count(), 1)
      await page.reload()
      await page.locator('#card .tick input').first().waitFor()
      assert.deepEqual(await ticks(page), [true, true, true])
      await w.pick(second)
      assert.deepEqual(await ticks(page), [false, false, false])
    })
    await check('an answer that comes late belongs to the session that asked', url, async (w) => {
      const { page } = w
      await robotAnswers(page)
      const first = await w.start('late', 'L1', 'loop')
      const second = await w.start('late', 'L2', 'loop')
      await w.pick(first)
      let answer
      const wait = new Promise((r) => (answer = r))
      await page.route('**/api/capture/check', async (r) => {
        await wait
        await r.fulfill({ json: { ok: true, result: 'PASS', out: 'made up' } })
      })
      await w.press('Check robot')
      await w.pick(second)
      answer()
      await page.waitForTimeout(600)
      assert.equal(await page.getByText('Robot PASS').count(), 0)
      await w.pick(first)
      await page.getByText('Robot PASS').waitFor()
    })

    // ---- step 1 against the open session ----
    await check('details that differ from the open session can’t be recorded into it by mistake', url, async (w) => {
      const { page } = w
      const l3 = await w.start('mix', 'L3', 'loop')
      await w.step('Which run?')
      const next = page.locator('#card .foot button', { hasText: 'Next' })
      assert.ok(await next.isEnabled())
      await w.type('mix', 'L2')
      assert.ok(await next.isDisabled(), 'Next is off')
      await shot(page, 'step1-other-floor')
      assert.ok(await page.locator('#card', { hasText: 'mix L3' }).count(), 'names the open run')
      const header = () => page.locator('#presetPill').innerText()
      assert.match(await header(), /mix L3/, 'the header describes the open session')
      // the step list still works, and stays with the open session
      await w.step('Record the run')
      assert.match(await header(), /mix L3/)
      w.answer = false
      await w.press('Start all recording')
      assert.match(w.dialogs.at(-1) || '', /mix L2/, 'asks before recording into the other run')
      assert.equal(w.calls.filter((c) => c.action === 'runStart').length, 0)
      await w.step('Which run?')
      assert.equal(await w.field('Floor').inputValue(), 'L2')
      await w.press('Undo')
      assert.equal(await w.field('Floor').inputValue(), 'L3')
      assert.ok(await next.isEnabled())
      assert.equal(await w.open(), l3)
    })

    // ---- notes ----
    await check('a note is saved when you press Next, and shown again', url, async (w) => {
      const { page } = w
      const name = await w.start('notes', 'L1', 'loop')
      const file = join(sessions, name, 'extras', 'notes.txt')
      const note = page.locator('#nNotes')
      await note.fill('Stop 2 skipped\nby the operator')
      await w.step('Collect the files')
      await page.locator('#card', { hasText: 'Stop 2 skipped' }).waitFor()
      assert.match(await readFile(file, 'utf8'), /Run: notes L1[^\n]*\nNotes: Stop 2 skipped\nby the operator\n/)
      await note.fill('Stop 3 was blocked by a pallet')
      await page.reload()
      await page.locator('#card', { hasText: 'Stop 3 was blocked by a pallet' }).waitFor()
      assert.equal(await note.inputValue(), '', 'leaving the page saves it too')
      await shot(page, 'notes')
      // nothing new was typed, so nothing more is written
      await w.step('Record the run')
      await w.step('Collect the files')
      assert.equal((await readFile(file, 'utf8')).match(/\(capture wizard\)/g).length, 2)
      // another session does not show them
      await w.pick('2026-12-01_office_l2_route')
      await page.waitForTimeout(300)
      assert.equal(await page.getByText('Stop 3 was blocked').count(), 0)
    })
    await check('a note that could not be saved is not lost', url, async (w) => {
      const { page } = w
      await w.start('notes', 'L9', 'loop')
      await page.route('**/api/capture/saveNotes', (r) => r.fulfill({ status: 400, json: { ok: false, error: 'Drive is away' } }))
      await page.locator('#nNotes').fill('Door 4 was locked')
      await w.step('Stitch the 360 video')
      await page.waitForFunction(() => true)
      await w.step('Record the run')
      assert.equal(await page.locator('#nNotes').inputValue(), 'Door 4 was locked')
      assert.ok(w.dialogs.some((d) => /Drive is away/.test(d)))
      // the page is left while it is being saved, and it never arrives: the note is back in its box
      await page.locator('#nNotes').fill('Door 5 was locked')
      await page.unroute('**/api/capture/saveNotes')
      await page.route('**/api/capture/saveNotes', () => {})
      await w.step('Collect the files')
      await page.goto('about:blank')
      await page.goto(url + '/wizard.html')
      await page.waitForFunction(() => document.querySelector('#nNotes')?.value === 'Door 5 was locked')
      // Start today fresh does not count such a session as empty
      await w.step('Which run?')
      await page.getByText('Start today fresh', { exact: false }).first().click()
      await w.press('List today\'s files')
      const row = page.locator('table.st tr', { hasText: '_notes_l9_route' })
      await row.waitFor({ timeout: 90000 })
      assert.match(await row.innerText(), /a note for this run is not saved yet/)
      assert.equal(await row.locator('input').isChecked(), false)
      for (const box of await page.locator('.frTick').all()) await box.uncheck()
      await row.locator('input').check()
      await w.press('Delete the ticked files')
      assert.match(w.dialogs.at(-1), /NOT deleted: session .*_notes_l9_route has a note that is not saved yet/)
    })
    await check('Quit saves the note first', url, async (w) => {
      const { page } = w
      const name = await w.start('notes', 'L8', 'loop')
      await page.route('**/api/capture/quit', (r) => r.fulfill({ json: { ok: false, error: 'made up: still busy' } }))
      await page.locator('#nNotes').fill('Lift was out of order')
      await w.press('Quit')
      await page.locator('#card', { hasText: 'Lift was out of order' }).waitFor()
      assert.match(await readFile(join(sessions, name, 'extras', 'notes.txt'), 'utf8'), /Lift was out of order/)
    })
    await check('typing a note is not interrupted by an answer from the robot', url, async (w) => {
      const { page } = w
      await robotAnswers(page)
      await w.start('typing', 'L1', 'loop')
      await page.route('**/api/capture/check', async (r) => {
        await new Promise((done) => setTimeout(done, 700))
        await r.fulfill({ json: { ok: true, result: 'PASS', out: 'made up' } })
      })
      await w.press('Check robot')
      await page.locator('#nNotes').click()
      await page.keyboard.type('Lift door', { delay: 20 })
      await page.getByText('Robot PASS').waitFor()
      await page.keyboard.type(' was open')
      assert.equal(await page.locator('#nNotes').inputValue(), 'Lift door was open')
    })

    // ---- collecting ----
    await check('collecting a run says so when another run is opened', url, async (w) => {
      const { page } = w
      const chip = page.locator('#jobPill')
      const first = await w.start('collect', 'L1', 'loop')
      await w.step('Collect the files')
      await w.press('Collect the files')
      await page.locator('#collectBox table.st').waitFor()
      assert.match(await chip.innerText(), /Collecting the files/)
      // "no" keeps collecting
      w.answer = false
      await w.pick('2026-12-01_office_l2_route')
      assert.match(w.dialogs.at(-1) || '', /collect L1 is still being collected/)
      assert.equal(await w.open(), first)
      assert.equal(await page.locator('#sessionList').inputValue(), first)
      w.answer = true
      const second = await w.start('collect', 'L2', 'loop')
      assert.notEqual(second, first)
      await page.getByText(/Collecting paused: collect L1, \d+ still missing/).waitFor()
      await shot(page, 'collect-paused')
      // the second run is collected as well: the first is still not forgotten, also after a reload
      await w.step('Collect the files')
      await w.press('Collect the files')
      await page.locator('#collectBox table.st').waitFor()
      assert.match(await chip.innerText(), /paused: collect L1/)
      await page.reload()
      await page.getByText('Collecting paused: collect L1').waitFor()
      w.calls.length = 0
      await page.getByText('Collecting paused: collect L1').click()
      assert.equal(await w.open(), first)
      assert.equal(await w.title(), '3. Collect the files')
      await page.locator('#collectBox table.st').waitFor()
      assert.ok(w.calls.some((c) => c.action === 'collect' && c.body.session === first))
      assert.match(await chip.innerText(), /paused: collect L2/)
      await page.getByRole('button', { name: 'Stop collecting collect L2' }).click()
      assert.doesNotMatch(await chip.innerText(), /collect L2/)
    })
    await check('a paused run is complete once its last copy has ended', url, async (w) => {
      const { page } = w
      let copying = true
      const row = (ok) => ({ name: 'X5 original', need: true, ok, detail: '' })
      const first = await w.start('copying', 'L1', 'loop')
      const job = () => ({ state: copying ? 'copying' : 'done', session: first, pct: 50, total: 100, files: ['VID.insv'], secs: 1 })
      await page.route('**/api/capture/status', async (r) => {
        const answer = await r.fetch()
        await r.fulfill({ json: { ...(await answer.json()), job: job() } })
      })
      const window = { from: Date.now(), to: Date.now(), known: false }
      await page.route('**/api/capture/collect', (r) => r.fulfill({ json: { ok: true, window, log: [], status: { rows: [row(false)] }, job: job() } }))
      await page.route('**/api/capture/checkFolders', (r) => r.fulfill({ json: { rows: [row(true)] } }))
      await w.step('Collect the files')
      await w.press('Collect the files')
      await page.getByText('Collecting · copying 50%').waitFor()
      await w.start('copying', 'L2', 'loop')
      assert.match(w.dialogs.at(-1), /is finished first/)
      await page.getByText(/Collecting copying L1 · finishing this copy/).waitFor()
      copying = false
      await page.waitForFunction(() => !/copying L1/.test(document.querySelector('#jobPill').textContent))
      // opened again, and after a reload: it says that everything is in
      await page.unroute('**/api/capture/collect')
      await page.route('**/api/capture/collect', (r) => r.fulfill({ json: { ok: true, window, log: [], status: { rows: [row(true)] }, job: job() } }))
      const complete = () => page.locator('#collectBox .verdict.ok', { hasText: 'All files of the run are in the session' }).waitFor({ timeout: 12000 })
      await w.pick(first)
      await w.step('Collect the files')
      await complete()
      await page.reload()
      await complete()
    })
    await check('Stop goes to the run that is being recorded', url, async (w) => {
      const { page } = w
      await robotAnswers(page)
      for (const action of ['runStart', 'runStop'])
        await page.route('**/api/capture/' + action, (r) => r.fulfill({ json: { ok: true, parts: { bag: true, cams: true, x5: true }, out: 'made up' } }))
      const other = await w.start('record', 'L1', 'loop')
      await w.step('Collect the files')
      await w.press('Collect the files')
      await page.locator('#collectBox table.st').waitFor()
      const recorded = await w.start('record', 'L2', 'loop')
      await w.press('Start all recording')
      await page.locator('.verdict', { hasText: 'All recording' }).waitFor()
      // Resume asks first, because the robot is still on its way
      w.answer = false
      await page.getByText('Collecting paused: record L1').click()
      assert.match(w.dialogs.at(-1), /still recording record L2/)
      assert.equal(await w.open(), recorded)
      w.answer = true
      await w.pick(other)
      await w.step('Record the run')
      await w.press('Stop all recording')
      await page.locator('.verdict', { hasText: 'All stopped' }).waitFor()
      assert.match(w.dialogs.at(-1), /recording record L2, not the open session/)
      assert.equal(w.calls.find((c) => c.action === 'runStop').body.session, recorded)
      assert.equal(await w.open(), recorded)
      // the same when a new run is made while the robot still records
      await w.press('Start all recording')
      await page.locator('.verdict', { hasText: 'All recording' }).waitFor()
      const next = await w.start('record', 'L3', 'loop')
      assert.match(await page.locator('#recPill').innerText(), /Robot recording record L2 since/)
      const error = `The robot is still recording session ${recorded}. Nothing was started.`
      await page.unroute('**/api/capture/runStart')
      await page.route('**/api/capture/runStart', (r) => r.fulfill({ json: { ok: false, parts: {}, error } }))
      await w.press('Start all recording')
      await page.locator('#card .fix', { hasText: 'Open that session under Continue' }).waitFor()
      w.answer = false
      await w.press('Stop all recording')
      assert.match(w.dialogs.at(-1), /recording record L2, not the open session/)
      assert.equal(await w.open(), next)
      // stopped from another laptop
      await page.route('**/api/capture/runStatus', (r) => r.fulfill({ json: { ok: true, reachable: true, running: { bag: false, front: false, rear: false, x5: null }, out: '' } }))
      await w.press('Is it recording?')
      await page.locator('.verdict', { hasText: 'path off' }).waitFor()
      assert.equal(await page.locator('#recPill').isVisible(), false)
      // a run that ended without Stop: with the robot in reach, the next run asks by itself and can load its map
      w.answer = true
      await page.unroute('**/api/capture/runStart')
      await page.route('**/api/capture/runStart', (r) => r.fulfill({ json: { ok: true, parts: { bag: true, cams: true }, out: 'made up' } }))
      await w.press('Start all recording')
      await page.locator('#recPill').waitFor()
      const asked = w.calls.filter((c) => c.action === 'runStatus').length
      await page.route('**/api/capture/status', async (r) => {
        const res = await r.fetch(), json = await res.json()
        await r.fulfill({ response: res, json: { ...json, devices: true, conn: { ...json.conn, robot: true, checked: Date.now() } } })
      })
      const last = await w.start('record', 'L4', 'loop')
      await page.locator('#recPill').waitFor({ state: 'hidden' })
      assert.deepEqual(w.calls.filter((c) => c.action === 'runStatus').slice(asked).map((c) => c.body.session), [last])
    })

    // ---- Start today fresh ----
    await check('a robot this PC does not recognise: what to do is next to the error', url, async (w) => {
      const { page } = w
      const error = 'Host key verification failed. This PC does not recognise the robot.'
      await page.route('**/api/capture/status', async (r) => {
        const res = await r.fetch()
        await r.fulfill({ response: res, json: { ...(await res.json()), devices: true, offline: false, login: 'ssh user@192.0.2.7' } })
      })
      for (const a of ['robotMaps', 'camsStatus']) await page.route('**/api/capture/' + a, (r) => r.fulfill({ status: 400, json: { ok: false, error } }))
      await page.reload()
      await w.start('unknown', 'L1', 'loop')
      await w.step('Record the run')
      await page.getByRole('button', { name: 'Refresh maps' }).click()
      const advice = page.locator('#card .fix', { hasText: 'No password was sent' }).first()
      await advice.waitFor()
      assert.match(await advice.innerText(), /ssh-keygen -R 192\.0\.2\.7, then ssh user@192\.0\.2\.7/)
      await shot(page, 'unknown-robot')
      assert.equal(await page.getByText('Not a known problem yet').count(), 0)
    })
    await check('Start today fresh ticks only what was checked', url, async (w) => {
      const { page } = w
      const empty = `${today}_fresh_empty`, noted = `${today}_fresh_noted`, mapped = `${today}_fresh_mapped`, recorded = `${today}_fresh_recorded`, again = `${today}_fresh_again`, library = `${today}_fresh_library`
      for (const name of [empty, noted, mapped, recorded, again, library]) await session(name, { site: 'fresh', floor: 'L1', route: 'r' })
      await put(join(sessions, noted, 'extras/notes.txt'), '\n--- 23/12/2026, 14:32:05 (capture wizard) ---\nNotes: Stop 3 blocked\n')
      await put(join(sessions, mapped, 'robot/fresh-l1-20261223-101010/occ_grid.yaml'), 'image: occ_grid.pgm')
      const map = 'fresh-l1-20261222-101010', floor = join(root, 'maps/other/L9')      // filed under another floor
      await put(join(floor, 'floor.json'), JSON.stringify({ site: 'other', floor: 'L9', inUse: map, maps: [{ name: map }] }))
      for (const dir of [join(floor, map), join(sessions, library, 'robot', map)]) await put(join(dir, 'occ_grid.yaml'), 'image: occ_grid.pgm')
      await put(join(sessions, again, 'extras/notes.txt'), '\n--- 23/12/2026, 14:32:05 (capture wizard) ---\nRun redone at: 14:32:05\nInterrupted attempt: deleted\n')
      await put(join(sessions, recorded, 'x5/VID_20261223_091500_00_007.insv'))
      await page.getByText('Start today fresh', { exact: false }).first().click()
      await w.press('List today\'s files')
      const row = (name) => page.locator('table.st tr', { hasText: name })
      await row(empty).waitFor({ timeout: 90000 })
      await row(noted).scrollIntoViewIfNeeded()
      await shot(page, 'fresh')
      const ticked = (name) => row(name).locator('input').isChecked()
      assert.equal(await ticked(noted), false, 'a session with notes')
      assert.match(await row(noted).innerText(), /notes/i)
      assert.equal(await ticked(mapped), false, 'a session with a map')
      assert.match(await row(mapped).innerText(), /Not checked: the robot was not reached/)
      assert.equal(await ticked(library), true, 'its map is in the library')
      assert.match(await row(library).innerText(), /1 map\. Other copies: the map library/)
      assert.equal(await ticked(again), true, 'started over, nothing typed')
      assert.equal(await ticked(recorded), false)
      assert.match(await row(recorded).innerText(), /Not checked/)
      assert.equal(await ticked(empty), true, 'an empty session')
      assert.equal(await page.getByText('still on the X5 card and the robot', { exact: true }).count(), 0)
      assert.match(await row(empty).innerText(), /This PC/)
      // ticked by hand: still kept, because no copy exists
      for (const box of await page.locator('.frTick').all()) await box.uncheck()
      for (const name of [empty, noted, mapped, recorded]) await row(name).locator('input').check()
      await w.press('Delete the ticked files')
      await page.getByText('Not everything was deleted').waitFor({ timeout: 90000 })
      assert.match(w.dialogs.at(-1), /This PC/)
      assert.doesNotMatch(w.dialogs.at(-1), /Google Drive/)
      assert.equal(existsSync(join(sessions, empty)), false)
      for (const name of [noted, mapped, recorded]) assert.ok(existsSync(join(sessions, name, 'session.json')), name + ' is kept')
    })

    // ---- site names ----
    await check('a site name with a space becomes a usable one', url, async (w) => {
      const { page } = w
      await w.type('Warehouse A', 'L1', 'loop')
      await page.locator('#card', { hasText: 'Warehouse_A' }).waitFor()
      await shot(page, 'site-name')
      await w.press('Start this run')
      await page.waitForFunction(() => /_warehouse_a_l1_route$/.test(document.querySelector('#sessPill').textContent))
      const made = JSON.parse(await readFile(join(sessions, await w.open(), 'session.json'), 'utf8'))
      assert.equal(made.site, 'Warehouse_A')
      const refused = await fetch(url + '/api/capture/newSession', {
        method: 'POST',
        headers: { Origin: url, 'X-Robot360-Action': 'capture', 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'x', site: 'Ware house', floor: 'L1' }),
      })
      assert.equal(refused.status, 400)
      assert.match((await refused.json()).error, /Ware house/)
      assert.equal((await readdir(sessions)).filter((n) => n.endsWith('_x')).length, 0)
    })
  })

  // A workspace that already has such a site: Robot360 used to stop with "Invalid site name."
  const older = join(root, 'older')
  for (const [name, route] of [['2026-12-02_a', 'loop'], ['2026-12-02_b', 'l1-mapping']])
    await put(join(older, 'sessions', name, 'session.json'), JSON.stringify({ name, site: 'Warehouse A', floor: 'L1', route, created: '2026-12-02T09:00:00Z' }))
  await put(join(older, 'sessions/2026-12-02_c/session.json'), JSON.stringify({ name: '2026-12-02_c', site: '办公室', floor: 'L1', route: 'l1-mapping', created: '2026-12-02T09:00:00Z' }))
  try {
    await withServer({ root: older, home: join(older, 'home') }, 'app.mjs', [], (url) =>
      check('a workspace with an unusable site name opens and can be corrected', url, async (w) => {
        const { page } = w
        await page.getByText('Warehouse A', { exact: true }).first().waitFor()
        await shot(page, 'site-name-old')
        await page.evaluate(() => { S.floorMaps['Warehouse A/L1'] = 'map-20261220-090000' })
        await w.press('Change it to Warehouse_A')
        await page.waitForFunction(() => document.querySelectorAll('#card .warnbox').length === 1)
        // no letter or digit to keep: asks for a name
        w.typed = 'office two'
        await w.press('Change it')
        await page.waitForFunction(() => !document.querySelector('#card .warnbox'))
        assert.equal(JSON.parse(await readFile(join(older, 'sessions/2026-12-02_c/session.json'), 'utf8')).site, 'office_two')
        for (const name of ['2026-12-02_a', '2026-12-02_b']) {
          const saved = JSON.parse(await readFile(join(older, 'sessions', name, 'session.json'), 'utf8'))
          assert.equal(saved.site, 'Warehouse_A', name)
          assert.equal(saved.siteHistory[0].from.site, 'Warehouse A')
        }
        await w.pick('2026-12-02_a')
        assert.equal(await page.evaluate(() => P().map), 'map-20261220-090000', 'the map this floor used is remembered')
      }),
    )
  } catch (e) {
    failed.push('a workspace with an unusable site name opens')
    console.log('FAILED  a workspace with an unusable site name opens\n        ' + e.message.split('\n')[0])
  }
  assert.deepEqual(errors, [])
  assert.deepEqual(failed, [], failed.length + ' Wizard checks failed')
  console.log('Wizard checks passed')
} finally {
  await browser.close()
  await rm(root, { recursive: true, force: true, maxRetries: 5 })
}
