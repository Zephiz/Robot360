import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, readFileSync, rmSync, mkdirSync, cpSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { stageRaw } from '../core/field.mjs'
import { compareSessions } from '../tools/compare-sessions.mjs'
import { bodyShift, trackFile, motionFromFile } from '../workshop/lib/bodyshift.mjs'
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

test('body tracking matches the original tracker across wraps and histogram sizes', t => {
  const path = join(scratch(t), 'band.gray')
  // Digests from the original sort-based matcher at 0e54a8c. Include all
  // per-frame shifts, NCC values, mean, stable pixel and low-quality counts.
  for (const [w, h, n, ref, hash] of [
    [48, 24, 41, 7, 'e7d75d126ebba127b45bfa8b80fc4088075c1aa65b57695fea9b10e678708f2b'],
    [32, 16, 1801, 3, 'ef0da7eecbb5d27edc33268434c220af7334ddd3e582122028579481adcf7c1d'],
    [48, 24, 80, 37, '328b3aafa51c82d75e3a6aaba7d521ae6ac0e6b9f456ff11219ddc1400d52389'],
  ]) {
    const bytes = Buffer.alloc(w * h * n)
    for (let i = 0; i < bytes.length; i++) {
      const f = Math.floor(i / (w * h)), x = (i % w + f * 3) % w, y = Math.floor(i / w) % h
      bytes[i] = (x * 63 + y * 19 + (y < 8 ? f * 17 : i % 17)) % 256
    }
    writeFileSync(path, bytes)
    const result = trackFile(path, w, h, ref)
    assert.deepEqual(result, bodyShift(bytes, w, h, ref))
    assert.equal(createHash('sha256').update(JSON.stringify(result)).digest('hex'), hash)
  }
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
