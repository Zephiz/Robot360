import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, readFileSync, rmSync, mkdirSync, cpSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { stageRaw } from '../core/field.mjs'
import { compareSessions } from '../tools/compare-sessions.mjs'
import { bodyVerdict, trackFile, motionFromFile } from '../workshop/lib/bodyshift.mjs'
import { ProcessingAudit, compareTrack, publishText } from '../workshop/lib/performance.mjs'
import { decodeCheck, verifyThumbs, writeThumbs } from '../workshop/lib/util.mjs'
import { findInputs } from '../workshop/lib/session-inputs.mjs'

test('session override wins over a larger X5 recording and selects its own preview', t => {
  const dir = scratch(t)
  const x5 = join(dir, 'x5')
  mkdirSync(x5)
  const file = 'VID_20261214_100000_00_001.mp4'
  const preview = 'LRV_20261214_100000_01_001.lrv'
  const other = 'VID_20261214_110000_00_002.insv'
  writeFileSync(join(x5, file), 'a')
  writeFileSync(join(x5, preview), 'b')
  writeFileSync(join(x5, other), 'larger')
  assert.equal(findInputs(dir, {}).insv, join(x5, other))
  const selected = findInputs(dir, { inputs: { insv: join('x5', file) } })
  assert.equal(selected.insv, join(x5, file))
  assert.equal(selected.lrv, join(x5, preview))
  assert.throws(() => findInputs(dir, { inputs: { insv: 'missing' } }), /inputs.insv not found/)
})

function scratch(t) {
  const folder = mkdtempSync(join(tmpdir(), 'robot360-timing-'))
  t.after(() => rmSync(folder, { recursive: true, force: true, maxRetries: 5 }))
  return folder
}

test('the robot body is followed through bright and dark rooms and found again after it was covered', async t => {
  const path = join(scratch(t), 'band.gray'), W = 240, H = 60, N = 1500
  const at = f => Math.round(60 * Math.sin(f / 90) + f / 12) // where the body is, px
  const frames = Buffer.alloc(W * H * N), floor = Math.round(H * 0.45)
  let seed = 5
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  for (let f = 0, o = 0; f < N; f++) {
    // every room has its own light; twice something covers the robot while it turns half round
    const light = [1, 0.45, 1.3][Math.floor(f / 170) % 3], base = [0, 60, -20][Math.floor(f / 170) % 3]
    const covered = (f > 400 && f < 425) || (f > 1000 && f < 1025)
    const back = f >= 412 && f < 1012 ? W / 2 : 0
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++, o++) {
      // front and back differ only by the small last term
      const a = ((x - at(f) - back) / W) * 2 * Math.PI
      const robot = 110 + 40 * Math.sin(2 * a) + 25 * Math.sin(6 * a + y / 9) + 12 * Math.sin(a + 1)
      frames[o] = Math.max(0, Math.min(255, base + light * (covered || y < floor ? 200 * random() : robot)))
    }
  }
  writeFileSync(path, frames)
  const { deg, ncc, stablePixels, of } = await trackFile(path, W, H, 20)
  for (let f = 0; f < N; f++) {
    if ((f > 385 && f < 440) || (f > 985 && f < 1040)) continue
    const want = ((at(f) - at(20)) / W) * 360 + (f >= 412 && f < 1012 ? 180 : 0)
    const off = ((((deg[f] - want + 180) % 360) + 360) % 360) - 180
    assert.ok(Math.abs(off) < 3, `frame ${f}: ${deg[f]}, expected ${want}`)
    assert.ok(ncc[f] > 0.8, `match of frame ${f}: ${ncc[f]}`)
  }
  assert.ok(stablePixels > of * 0.3 && stablePixels < of * 0.8, `${stablePixels} of ${of} pixels belong to the robot`)
})

test('a reference picture that is all one shade does not stall the tracker', async t => {
  const path = join(scratch(t), 'band.gray'), W = 240, H = 60, N = 300, frames = Buffer.alloc(W * H * N, 16)
  for (let f = 15, o = f * W * H; f < N; f++) for (let y = 0; y < H; y++) for (let x = 0; x < W; x++, o++) {
    const a = ((x - f / 5) / W) * 2 * Math.PI
    frames[o] = 110 + 40 * Math.sin(2 * a) + 25 * Math.sin(6 * a + y / 9) + 12 * Math.sin(a + 1)
  }
  writeFileSync(path, frames)
  const { deg } = await trackFile(path, W, H, 5)
  for (let f = 90; f < N; f += 30) assert.ok(Math.abs(deg[f] - deg[60] - ((f - 60) / 5 / W) * 360) < 1, `frame ${f}: ${deg[f]}`)
})

test('a track that lost the robot fails the QA check, however well it matches', () => {
  const good = { nccMean: 0.89, lowShare: 0.05, stablePixels: 31531, of: 92160 }
  assert.equal(bodyVerdict(good), 'ok')
  assert.equal(bodyVerdict({ ...good, nccMean: 0.966, lowShare: 0.022, stablePixels: 6 }), 'fail')
  assert.equal(bodyVerdict({ ...good, nccMean: 0.1 }), 'fail')
  assert.equal(bodyVerdict({ ...good, lowShare: 0.2 }), 'warn')
})

test('motion reads across blocks and rejects truncated frames', t => {
  const path = join(scratch(t), 'motion.gray'), size = 192 * 96, n = 500
  const frames = Buffer.alloc(size * n)
  for (let i = 0; i < n; i++) frames.fill(i % 256, size * i, size * (i + 1))
  writeFileSync(path, frames)
  assert.deepEqual(motionFromFile(path, 192, 96), Array.from({ length: n }, (_, i) => i === 0 ? 0 : i === 256 ? 255 : 1))
  writeFileSync(path, frames.subarray(1))
  assert.throws(() => motionFromFile(path, 192, 96), /Incomplete/)
})

test('staging accounts for verified copies and duplicates', async t => {
  const dir = scratch(t), source = join(dir, 'Visit'), sessions = join(dir, 'sessions')
  mkdirSync(join(source, 'x5'), { recursive: true })
  writeFileSync(join(source, 'x5', 'test.insv'), 'synthetic')
  const first = await stageRaw(source, sessions), second = await stageRaw(source, sessions)
  assert.equal(first.timing.writtenBytes, 9)
  assert.equal(second.timing.writtenBytes, 0)
  assert.equal(second.timing.reusedBytes, 9)
  assert.ok(first.timing.totalMs >= first.timing.copyMs)
})

test('full decode also produces the same checked JPEGs as separate regeneration', async t => {
  const root = scratch(t), video = join(root, 'clip.mp4')
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=768x384:rate=24:duration=2',
    '-threads', '2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '15', video])
  const single = join(root, 'single'), outDir = join(root, 'together'), previews = { outDir, duration: 2 }
  const result = await decodeCheck(video, { previews })
  assert.ok(result.ok, result.first)
  const before = await writeThumbs(video, single, { duration: 2, label: '' })
  assert.deepEqual(await verifyThumbs(previews), before)
  for (const file of readdirSync(single))
    assert.deepEqual(readFileSync(join(single, file)), readFileSync(join(outDir, file)))
  writeFileSync(join(outDir, '00001.jpg'), Buffer.from('truncated'))
  await assert.rejects(verifyThumbs(previews), /damaged/)
  // Exercise the real stitch-only entry point with a pre-existing Studio export.
  const sess = join(root, 'sessions', 'Visit')
  for (const d of ['x5', 'export']) mkdirSync(join(sess, d), { recursive: true })
  cpSync(video, join(sess, 'x5', 'VID_sample_00_test.mp4'))
  const master = join(sess, 'export', 'movie.mp4')
  cpSync(video, master)
  const run = () => spawnSync(process.execPath, ['workshop/process-session.mjs', sess, '--only', 'stitch', '--stitch', 'studio'],
    { encoding: 'utf8', env: { ...process.env, R360_HOME: join(root, 'home'), R360_PROJECT: root } })
  const good = run()
  assert.equal(good.status, 0, good.stderr + good.stdout)
  const report = join(sess, 'work', 'performance-stitch.json'), recorded = readFileSync(report, 'utf8')
  assert.equal(JSON.parse(recorded).status, 'complete')
  writeFileSync(master, 'bad')
  assert.equal(run().status, 1)
  assert.equal(readFileSync(report, 'utf8'), recorded)
  assert.equal(JSON.parse(readFileSync(join(sess, 'work', 'performance-stitch-failed.json'))).status, 'failed')
})

test('comparison detects frame, geometry, camera, measurement and snapshot changes', async t => {
  const dir = scratch(t), a = join(dir, 'old'), b = join(dir, 'new')
  const track = { frames: 1, fps: 30, rows: [1, 2, 3, 4], camera: { cz: 1 } }
  const write = (base, key, body) => {
    const file = join(base, 'viewer', key)
    mkdirSync(join(file, '..'), { recursive: true })
    publishText(file, body)
    return file
  }
  const file = write(a, 'data/track.js', '// generated\nwindow.TOUR = ' + JSON.stringify(track) + ';\n')
  write(a, 'data/viewer.json', '{"masterFrame0":0,"fps":30}')
  for (const name of ['media/pano_4k.mp4', 'data/cloud.bin', 'data/occ_grid.png', 'data/measurements.json', 'data/annotations.json', 'data/snapshots/1.jpg'])
    write(a, name, 'sample')
  cpSync(a, b, { recursive: true })
  assert.deepEqual((await compareSessions(a, b)).differences, [])
  assert.equal(compareTrack(file, track).previous, 'matched')
  assert.throws(() => compareTrack(file, { ...track, frames: 2 }), /Invalid frame/)
  const altered = { ...track, camera: { cz: 2 }, rows: [1, 2, 4, 3], ctrlOffset: 1 }
  write(b, 'data/track.js', 'window.TOUR = ' + JSON.stringify(altered))
  write(b, 'data/measurements.json', 'changed')
  rmSync(join(b, 'viewer/data/snapshots/1.jpg'))
  assert.deepEqual((await compareSessions(a, b)).differences, [
    'Changed timing', 'Changed pathAndHeading', 'Changed camera',
    'Changed data/measurements.json', 'Missing data/snapshots/1.jpg',
  ])
  await assert.rejects(compareSessions(a, a), /distinct/)
})

test('stage report separates failed operations and reused work', async t => {
  const audit = new ProcessingAudit(scratch(t), 'process')
  audit.stage('Transcode')
  audit.reuse('stitch')
  await assert.rejects(audit.time('verify', () => { throw new Error('bad media') }))
  assert.equal(audit.finish('failed'), 'performance-failed.json')
  assert.equal(audit.data.operations[0].failed, true)
  assert.equal(audit.data.stages[0].failed, true)
  assert.deepEqual(audit.data.reused, ['stitch'])
})
