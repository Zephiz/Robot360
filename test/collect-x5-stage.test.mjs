// Collect X5 Wi-Fi download live stages and folderStatus/jobView behavior (offline, synthetic session only).
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

process.env.R360_OFFLINE = '1'
const { busyNow, withX5s, x5WifiDownload, folderStatus, jobView } = await import(
  '../workshop/capture/operations.mjs'
)

test('Wizard restart stays blocked until both recording devices stop', async t => {
  const { recording, deviceStatus } = await import('../workshop/capture/connections.mjs')
  t.after(() => {
    recording.setRobot(null)
    recording.setX5(false)
  })
  recording.setRobot('test-session')
  assert.ok(busyNow())
  recording.setX5(true)
  const snapshot = deviceStatus()
  recording.setRobot(null)
  assert.ok(busyNow())
  recording.setX5(false)
  assert.ok(!busyNow())
  assert.equal(snapshot.conn.recording, 'test-session')
  assert.ok(snapshot.x5.recording)
})

async function makeSession(t, { name = '2026-12-14_office_l3_route', withRobotFiles = true, x5File = 'VID_20261214_100000_00_001.insv' } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'r360-x5stage-'))
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }))
  const dir = join(root, name)
  await mkdir(join(dir, 'robot'), { recursive: true })
  await mkdir(join(dir, 'x5'), { recursive: true })
  await mkdir(join(dir, 'frontcam'), { recursive: true })
  await mkdir(join(dir, 'rearcam'), { recursive: true })
  await writeFile(
    join(dir, 'session.json'),
    JSON.stringify({
      name,
      site: 'office',
      floor: 'L3',
      route: 'l3-route',
      run: {
        cams: ['front', 'rear'],
        ...(x5File ? { x5File } : {}),
      },
    }),
  )
  if (withRobotFiles) {
    await mkdir(join(dir, 'robot', 'map-20261214'), { recursive: true })
    await writeFile(join(dir, 'robot', 'map-20261214', 'occ_grid.yaml'), 'resolution: 0.05\n')
    await mkdir(join(dir, 'robot', 'bag_1'), { recursive: true })
    await writeFile(join(dir, 'robot', 'bag_1', 'bag_1_0.db3'), 'db3')
    await writeFile(join(dir, 'frontcam', 'front_t1_p00.mkv'), 'front')
    await writeFile(join(dir, 'rearcam', 'rear_t1_p00.mkv'), 'rear')
  }
  return { root, dir, name }
}

const rowOf = (status, name) => status.rows.find((r) => r.name === name)

test('folderStatus marks X5 rows active during X5 copy, waiting before robot files finish, and missing when idle/failed', async (t) => {
  // 1. Robot files not in yet, run.x5File set, no copy job running -> waiting (not red missing)
  const waitingSess = await makeSession(t, { withRobotFiles: false })
  const stWait = folderStatus(waitingSess.dir, null)
  assert.equal(stWait.rows.some((row) => row.name.includes('notes.txt')), false)
  assert.equal(stWait.ok, false)
  const waitInsv = rowOf(stWait, 'x5\\ 360 original')
  const waitLrv = rowOf(stWait, 'x5\\ .lrv')
  assert.equal(waitInsv.ok, false)
  assert.equal(waitInsv.waiting, true)
  assert.equal(waitInsv.active, undefined)
  assert.doesNotMatch(waitInsv.detail, /^missing:/i)
  assert.match(waitInsv.detail, /waiting for robot files first/i)
  assert.equal(waitLrv.ok, false)
  assert.equal(waitLrv.waiting, true)
  assert.doesNotMatch(waitLrv.detail, /^missing:/i)

  // 2. Robot files in, no X5 job running -> existing fallback missing: message
  const { dir, name } = await makeSession(t, { withRobotFiles: true })
  const stIdle = folderStatus(dir, null)
  assert.equal(stIdle.ok, false)
  const idleInsv = rowOf(stIdle, 'x5\\ 360 original')
  const idleLrv = rowOf(stIdle, 'x5\\ .lrv')
  assert.equal(idleInsv.ok, false)
  assert.equal(idleInsv.active, undefined)
  assert.equal(idleInsv.waiting, undefined)
  assert.match(idleInsv.detail, /^missing: VID_20261214_100000_00_001\.insv downloads over the X5 Wi-Fi/)
  assert.match(idleLrv.detail, /^missing: copied together with the 360 original/)

  // 3. Active X5 Wi-Fi download for THIS session before file size known (total === 0)
  const wakeJob = {
    state: 'copying',
    what: 'x5',
    session: name,
    stage: 'Waking X5 Wi-Fi over Bluetooth…',
    files: ['VID_20261214_100000_00_001.insv', 'LRV_20261214_100000_01_001.lrv'],
    done: 0,
    total: 0,
    started: Date.now() - 4000,
    out: '',
  }
  const stWake = folderStatus(dir, wakeJob)
  assert.equal(stWake.ok, false, 'Collect must NOT be marked complete while X5 download is active')
  const wakeInsv = rowOf(stWake, 'x5\\ 360 original')
  const wakeLrv = rowOf(stWake, 'x5\\ .lrv')
  assert.equal(wakeInsv.ok, false)
  assert.equal(wakeInsv.active, true)
  assert.equal(wakeInsv.detail, 'Waking X5 Wi-Fi over Bluetooth…')
  assert.doesNotMatch(wakeInsv.detail, /missing:/i)
  assert.equal(wakeLrv.ok, false)
  assert.equal(wakeLrv.active, true)
  assert.match(wakeLrv.detail, /Waking X5 Wi-Fi over Bluetooth…/)
  assert.doesNotMatch(wakeLrv.detail, /missing:/i)

  // 4. Active X5 copy job for a DIFFERENT session must NOT mark this session active
  const otherJob = { ...wakeJob, session: '2026-12-14_other_run' }
  const stOther = folderStatus(dir, otherJob)
  assert.equal(rowOf(stOther, 'x5\\ 360 original').active, undefined)
  assert.match(rowOf(stOther, 'x5\\ 360 original').detail, /^missing:/)

  // 5. Active X5 download once total bytes are known and bytes are arriving
  const dlJob = {
    ...wakeJob,
    stage: 'Downloading VID_20261214_100000_00_001.insv…',
    done: 1_200_000_000,
    total: 2_400_000_000,
  }
  const stDl = folderStatus(dir, dlJob)
  assert.equal(stDl.ok, false)
  assert.equal(rowOf(stDl, 'x5\\ 360 original').active, true)
  assert.equal(
    rowOf(stDl, 'x5\\ 360 original').detail,
    'Downloading VID_20261214_100000_00_001.insv… (50% of 2.4 GB)',
  )

  // 6. Failed X5 job falls back to missing: (not active, not waiting)
  const failedJob = { ...wakeJob, state: 'failed', stage: 'Download failed' }
  const stFail = folderStatus(dir, failedJob)
  assert.equal(stFail.ok, false)
  assert.equal(rowOf(stFail, 'x5\\ 360 original').active, undefined)
  assert.equal(rowOf(stFail, 'x5\\ 360 original').waiting, undefined)
  assert.match(rowOf(stFail, 'x5\\ 360 original').detail, /^missing:/)
})

test('x5WifiDownload and withX5s track live stages through jobView and folderStatus until done or failed', async (t) => {
  const { dir, name } = await makeSession(t, { withRobotFiles: true })
  const clip = 'VID_20261214_100000_00_001.insv'
  const lrv = 'LRV_20261214_100000_01_001.lrv'
  const seenStages = []
  const snapshots = []
  let held = null

  const fakeBle = {
    async wifiOn() {
      seenStages.push(jobView().stage)
      snapshots.push({ job: jobView(), status: folderStatus(dir) })
      return { ok: true, out: 'Bluetooth: X5 Wi-Fi switched on' }
    },
    async hold(secs) {
      held = secs
      return { ok: true }
    },
  }

  const fakeWithX5 = async (fn, opts = {}) => {
    seenStages.push(jobView().stage)
    opts.onStage?.('Joining X5 Wi-Fi…')
    const osc = {
      async listAll() {
        seenStages.push(jobView().stage)
        snapshots.push({ job: jobView(), status: folderStatus(dir) })
        return [
          { name: clip, size: 1000, fileUrl: 'http://fake/clip' },
          { name: lrv, size: 200, fileUrl: 'http://fake/lrv' },
        ]
      },
      async download(url, to, { onProgress } = {}) {
        seenStages.push(jobView().stage)
        const bytes = url.endsWith('/clip') ? 1000 : 200
        onProgress?.(Math.floor(bytes / 2))
        snapshots.push({ job: jobView(), status: folderStatus(dir) })
        await writeFile(to, 'x'.repeat(bytes))
        onProgress?.(bytes)
        return { bytes, secs: 1 }
      },
      async state() {
        return { state: { batteryLevel: 0.85 } }
      },
    }
    try {
      const out = await fn(osc)
      return { out, log: ['joined X5'], secs: 2 }
    } finally {
      opts.onStage?.('Reconnecting previous Wi-Fi…')
      seenStages.push(jobView().stage)
      snapshots.push({ job: jobView(), status: folderStatus(dir) })
    }
  }

  await x5WifiDownload(dir, clip, { ble: fakeBle, withX5: fakeWithX5, hotspotWaitMs: 0 })

  assert.deepEqual(seenStages, [
    'Waking X5 Wi-Fi over Bluetooth…',
    'Joining X5 Wi-Fi…',
    'Listing X5 card…',
    `Downloading ${clip}…`,
    `Downloading ${lrv}…`,
    'Reconnecting previous Wi-Fi…',
  ])
  assert.equal(held, 0)

  // Before size is known: total === 0, pct === 0, session & stage populated, rows active
  assert.equal(snapshots[0].job.session, name)
  assert.equal(snapshots[0].job.total, 0)
  assert.equal(snapshots[0].job.stage, 'Waking X5 Wi-Fi over Bluetooth…')
  assert.equal(rowOf(snapshots[0].status, 'x5\\ 360 original').active, true)
  assert.equal(rowOf(snapshots[0].status, 'x5\\ 360 original').ok, false)

  // Mid-download of clip: total === 1200, done === 500, pct === 42
  assert.equal(snapshots[2].job.total, 1200)
  assert.equal(snapshots[2].job.done, 500)
  assert.equal(snapshots[2].job.pct, 42)
  assert.equal(snapshots[2].job.stage, `Downloading ${clip}…`)

  // Mid-download of lrv: clip is already ok, lrv is still active
  assert.equal(rowOf(snapshots[3].status, 'x5\\ 360 original').ok, true)
  assert.equal(rowOf(snapshots[3].status, 'x5\\ .lrv').ok, false)
  assert.equal(rowOf(snapshots[3].status, 'x5\\ .lrv').active, true)

  // Reconnecting Wi-Fi: files on disk, job still copying so COL_DONE waits
  assert.equal(snapshots[4].job.state, 'copying')
  assert.equal(snapshots[4].job.stage, 'Reconnecting previous Wi-Fi…')

  // Completed job
  const doneJob = jobView()
  assert.equal(doneJob.state, 'done')
  assert.equal(doneJob.stage, 'Download complete')
  assert.equal(doneJob.pct, 100)
  assert.match(doneJob.out, /Waking X5 Wi-Fi over Bluetooth…/)
  assert.match(doneJob.out, /Waiting for X5 hotspot…/)
  assert.match(doneJob.out, /Reconnecting previous Wi-Fi…/)
  assert.equal(folderStatus(dir).ok, true)

  // withX5s without onStage still works as a safe no-op
  const direct = await withX5s(async () => 'ok', {
    ble: { wifiOn: async () => ({ ok: false, skipped: true }), hold: async () => ({ ok: true }) },
    withX5: async (fn) => ({ out: await fn({ state: async () => ({}) }), log: [] }),
    hotspotWaitMs: 0,
  })
  assert.equal(direct.out, 'ok')

  // Failure path: reverts folderStatus to missing (not active) and marks job failed
  const sessFail = await makeSession(t, { name: '2026-12-14_office_l3_fail', withRobotFiles: true })
  await x5WifiDownload(sessFail.dir, clip, {
    ble: { wifiOn: async () => ({ ok: false, skipped: true }), hold: async () => ({ ok: true }) },
    withX5: async () => {
      throw new Error('Could not join "X5": is the X5 on with Wi-Fi switched on?')
    },
    hotspotWaitMs: 0,
  })
  const failed = jobView()
  assert.equal(failed.state, 'failed')
  assert.equal(failed.stage, 'Download failed')
  assert.match(failed.out, /FAILED: Could not join/)
  const afterFail = folderStatus(sessFail.dir)
  assert.equal(afterFail.ok, false)
  assert.equal(rowOf(afterFail, 'x5\\ 360 original').active, undefined)
  assert.match(rowOf(afterFail, 'x5\\ 360 original').detail, /^missing:/)
})

test('X5 transfer needs the original and preserves a conflicting local file', async (t) => {
  const { dir } = await makeSession(t)
  const clip = 'VID_20261214_100000_00_001.mp4'
  const lrv = 'LRV_20261214_100000_01_001.lrv'
  const files = [{ name: lrv, size: 1 }]
  let downloads = 0
  const options = {
    ble: { wifiOn: async () => ({ ok: false, skipped: true }), hold: async () => ({ ok: true }) },
    withX5: async (fn) => ({
      out: await fn({
        state: async () => ({}),
        listAll: async () => files,
        download: async () => {
          downloads++
          return { bytes: 1, secs: 1 }
        },
      }),
      log: [],
    }),
    hotspotWaitMs: 0,
  }
  await x5WifiDownload(dir, clip, options)
  assert.equal(jobView().state, 'failed')
  assert.match(jobView().out, /is not on the X5 card/)
  files.push({ name: clip, size: 500 })
  const local = join(dir, 'x5', clip)
  await writeFile(local, 'partial')
  await x5WifiDownload(dir, clip, options)
  assert.equal(jobView().state, 'failed')
  assert.match(jobView().out, /size differs/)
  assert.equal(await readFile(local, 'utf8'), 'partial')
  assert.equal(downloads, 0)
})

test('Wizard checks the same saved inputs as processing during a partial sync', async (t) => {
  const { dir } = await makeSession(t)
  const { findInputs } = await import('../workshop/lib/session-inputs.mjs')
  const { checkFiles } = await import('../workshop/capture/session-files.mjs')
  const x5 = join(dir, 'x5')
  const clip = 'VID_20261214_100000_00_001.mp4'
  const map = join(dir, 'robot', 'selected')
  await mkdir(map)
  for (const file of ['occ_grid.yaml', 'occ_grid.pgm', 'full_cloud.pcd'])
    await writeFile(join(map, file), 'map')
  await writeFile(join(x5, 'VID_20261214_110000_00_002.insv'), 'other clip')
  await writeFile(join(x5, 'LRV_20261214_100000_01_0010.lrv'), 'different number')
  await writeFile(join(dir, 'picked.mov'), '')
  await writeFile(join(dir, 'export.mp4'), '')
  const cfg = {
    inputs: { insv: join('x5', clip), map, frontcam: 'picked.mov', export: 'export.mp4' },
  }
  await writeFile(join(dir, 'session.json'), JSON.stringify(cfg))
  const missing = folderStatus(dir)
  assert.equal(missing.has.insv, false)
  assert.match(missing.issues[0], /inputs.insv not found/)
  assert.throws(() => findInputs(dir, cfg), /inputs.insv not found/)
  await writeFile(join(x5, clip), '')
  const selected = findInputs(dir, cfg)
  const status = folderStatus(dir)
  assert.equal(status.insvFile, selected.insv)
  assert.equal(status.exportFile, selected.export)
  assert.equal(selected.lrv, null)
  assert.equal(rowOf(status, 'x5\\ .lrv').ok, false)
  assert.equal(rowOf(status, 'frontcam\\ front camera').detail, 'picked.mov')
  assert.equal(rowOf(status, 'robot\\ map').detail, 'selected')
  const checked = await checkFiles(dir)
  assert.equal(rowOf(checked, 'Map').ok, true)
  assert.match(rowOf(checked, 'Front camera').detail, /empty file/)
  assert.equal(rowOf(checked, 'X5 360 video').need, true)
  assert.equal(rowOf(checked, 'X5 preview (.lrv)').ok, false)
})
