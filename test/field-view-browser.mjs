// View run with real camera files: H.265 clips made here, converted by Field and played in a browser.
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fieldCapture } from '../field/capture.mjs'
import { practiceDriver } from '../field/driver.mjs'
import { practiceNavClient } from '../field/nav.mjs'
import { createRouteRunner } from '../field/routes.mjs'
import { serveField } from '../field/server.mjs'
import { createField } from '../field/session.mjs'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'robot360-view-')))
const dirs = {}
for (const name of ['maps', 'tracks', 'cameras']) mkdirSync((dirs[name] = join(root, name)))
const map = 'yard-20261222-100000'
mkdirSync(join(dirs.maps, map))
writeFileSync(join(dirs.maps, map, 'occ_grid.yaml'), 'resolution: 0.05\norigin: [0, 0, 0]\n')
symlinkSync(join(dirs.maps, map), join(dirs.maps, 'active'), 'junction')
for (const [name, source] of [
  ['front', 'testsrc=size=800x600:rate=30'],
  ['rear', 'testsrc2=size=800x600:rate=14'],
])
  execFileSync('ffmpeg', [
    ...['-v', 'error', '-f', 'lavfi', '-i', source, '-t', '12', '-c:v', 'libx265'],
    ...[
      '-preset',
      'ultrafast',
      '-x265-params',
      'log-level=error',
      '-pix_fmt',
      'yuv420p',
      join(root, name + '.mkv'),
    ],
  ])

let feeds = []
let started = 0
const recording = {
  configured: ['front', 'rear'],
  feeds: () => feeds,
  status: async () => ({ tracking: false, cameras: feeds.map((f) => ({ ...f, receiving: true })) }),
  async startCameras(names) {
    started = Date.now()
    feeds = names.map((name) => ({ name, epoch: started }))
    return started
  },
  async stopCameras() {
    for (const { name, epoch } of feeds) {
      const file = join(dirs.cameras, `${name}_t${epoch}_p01`)
      copyFileSync(join(root, name + '.mkv'), file + '.mkv')
      // The rear camera connected one second later
      writeFileSync(file + '.start', String(epoch + (name === 'rear' ? 1000 : 200)))
    }
    feeds = []
  },
}
const field = createField({
  connect: practiceDriver,
  practice: true,
  store: { read: () => null, write: () => {} },
})
const nav = practiceNavClient({ speedMps: 1.6, tickMs: 50, startPose: { x: -1.8, y: -1.2 } })
const routes = createRouteRunner({
  configDir: join(root, 'config'),
  dirs,
  nav,
  field,
  capture: fieldCapture({ recording, dirs }),
  pollMs: 200,
})
const { id } = routes.saveRoute({
  name: 'Yard loop',
  map,
  points: [
    { x: 1.8, y: -1.2 },
    { x: 1.8, y: 1.2 },
    { x: -1.8, y: 1.2 },
  ],
})
const record = { path: false, cameras: ['front', 'rear'] }
await routes.startRoute(id, { confirmed: true, acceptOffRoute: true, record })
await routes.settled()
assert.equal(routes.statusSnapshot().run.status, 'completed')

const server = serveField({ host: '127.0.0.1', port: 0, field, routes, dirs })
await once(server, 'listening')
const browser = await chromium.launch(
  process.env.BROWSER_PATH
    ? { executablePath: process.env.BROWSER_PATH }
    : { channel: process.platform === 'win32' ? 'msedge' : 'chrome' },
)
try {
  const page = await browser.newPage({
    isMobile: true,
    hasTouch: true,
    viewport: { width: 390, height: 844 },
  })
  page.setDefaultTimeout(20000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  const click = (name) => page.getByRole('button', { name, exact: true }).click()
  await page.goto('http://127.0.0.1:' + server.address().port)
  await page.click('#routesButton')
  await click('View run')
  const videos = page.locator('.run-camera video')
  const times = () =>
    videos.evaluateAll((all) =>
      all.map((v) => ({ at: v.currentTime, shown: v.style.visibility, ready: v.readyState })),
    )
  const settle = async (check) => {
    for (let i = 0; i < 200; i++) {
      const now = await times()
      if (now.length === 2 && now.every((v) => v.ready >= 2 && v.shown === 'visible') && check(now))
        return now
      await page.waitForTimeout(100)
    }
    assert.fail('The cameras did not settle: ' + JSON.stringify(await times()))
  }
  // Each camera shows its own moment for the same point on the map
  const { run } = await routes.viewRun(routes.listRuns()[0].runId)
  await click('Point 2')
  const expected = (run.visits[1].reachedAt - started) / 1000
  await settle(
    ([front, rear]) =>
      Math.abs(front.at - (expected - 0.2)) < 0.12 && Math.abs(rear.at - (expected - 1)) < 0.12,
  )
  assert.ok(
    await page.evaluate(
      () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
    ),
  )
  if (process.env.R360_SHOTS) await page.screenshot({ path: join(tmpdir(), 'field-view.png') })
  await click('Play')
  await page.waitForTimeout(1200)
  const [front, rear] = await times()
  assert.ok(front.at > expected + 0.3, 'the video plays')
  assert.ok(Math.abs(front.at - rear.at - 0.8) < 0.4, 'both cameras stay together')
  await click('Pause')
  assert.deepEqual(errors, [])
  console.log('View run played two H.265 cameras with the map, lined up at a point')
} finally {
  await browser.close()
  nav.close()
  server.close()
  rmSync(root, { recursive: true, force: true, maxRetries: 5 })
}
