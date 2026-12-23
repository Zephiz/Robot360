// Collect with a run recorded by Field. The robot is a folder behind stand-ins for ssh, scp and sudo, and the X5 card
// is a folder. The scripts that would run on the robot run for real.
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { previewName } from '../workshop/lib/session-inputs.mjs'
import { recordingFiles } from '../workshop/lib/x5-files.mjs'
import { routeParts } from '../workshop/process/parts.mjs'

const STEP = 1799
// A clip that starts `at` seconds after 10:00:00 on the camera's clock
const clip = (at, number) => {
  const time = new Date(Date.UTC(2026, 11, 22, 10) + at * 1000).toISOString()
  return `VID_20261222_${time.slice(11, 19).replaceAll(':', '')}_00_${String(number).padStart(3, '0')}.insv`
}

test('the other files of a long X5 recording are found by their number and start time', () => {
  const [a, b, c] = [clip(0, 7), clip(STEP, 8), clip(2 * STEP, 9)]
  const card = [clip(-900, 6), a, b, c, clip(2 * STEP + 1200, 10)]
  const hour = 2 * STEP + 1000
  // The X5 may name the first file or the last one
  for (const named of [a, b, c])
    assert.deepEqual(recordingFiles(named, hour, card), { files: [a, b, c], complete: true })
  // Files that share one start time
  const same = [clip(0, 7), clip(0, 8)]
  assert.deepEqual(recordingFiles(same[1], 2000, same), { files: same, complete: true })
  // A short recording never takes its neighbour
  assert.deepEqual(recordingFiles(a, 600, card), { files: [a], complete: true })
  // One is missing, or belongs to another recording
  assert.deepEqual(recordingFiles(a, hour, [a, b]), { files: [a, b], complete: false })
  assert.equal(recordingFiles(a, hour, card, new Set([b])).complete, false)
  assert.equal(recordingFiles(a, hour, [a, clip(700, 8)]).complete, false)
})

const linux = process.platform === 'linux'
const root = await mkdtemp(join(tmpdir(), 'r360-field-collect-'))
const here = process.cwd()
after(async () => {
  process.chdir(here)
  await rm(root, { recursive: true, force: true, maxRetries: 5 })
})
const data = join(root, 'data')
const robot = join(root, 'robot')
const media = join(robot, 'data', 'robot360-field')
const runs = join(robot, 'field', '.robot360-field', 'runs')
const ID = '11111111-2222-4333-8444-555555555555'
const T0 = Date.UTC(2026, 11, 22, 2)
const TRACKS = ['route-20261222-100000', 'route-20261222-111000']
const CAMERA = `front_t${T0}_p01.mkv`

async function put(file, content = 'fixture') {
  await mkdir(join(file, '..'), { recursive: true })
  await writeFile(file, content)
}
async function script(name, text) {
  await put(join(root, 'bin', name), `#!/bin/bash\n${text}\n`)
  await chmod(join(root, 'bin', name), 0o755)
}

async function fakeRobot() {
  const paths = `sed -e 's#/var/lib/robot360-field/#${robot}/field/#g' -e 's#/var/opt/robot/data#${robot}/data#g'`
  await script(
    'ssh',
    `echo "\${@: -1}" >> ${root}/ssh.log
if [ "\${@: -1}" = "bash -s" ]; then ${paths} | bash; else echo "\${@: -1}" | ${paths} | bash; fi`,
  )
  await script(
    'scp',
    `from=$(echo "\${@: -2:1}" | cut -d: -f2- | ${paths}); cp -r "$from" "\${@: -1}"`,
  )
  await script(
    'sudo',
    `read -r password; [ "$password" = "it's secret" ] || exit 1
[ "$1 $2 $3" = "-S -p " ] || exit 1; shift 3
[ "$1 $2" = "-u robot360-field" ] || { echo "not as Field" >&2; exit 1; }; shift 2; exec "$@"`,
  )
  await put(
    join(data, 'Tools', 'Robot360', 'robot.local.json'),
    JSON.stringify({ host: '127.0.0.1', user: 'user', password: "it's secret" }),
  )
  Object.assign(process.env, {
    PATH: join(root, 'bin') + delimiter + process.env.PATH,
    R360_HOME: join(root, 'home'),
    R360_PROJECT: data,
    R360_TEMP: join(root, 'tmp'),
  })
  delete process.env.R360_OFFLINE
  for (const track of TRACKS) await put(join(media, 'tracks', track, track + '_0.db3'), track)
  await put(join(robot, 'data', 'maps', 'office-map', 'occ_grid.yaml'), 'resolution: 0.05\n')
  await mkdir(join(media, 'cameras'), { recursive: true })
  const video = '-v error -f lavfi -i testsrc=size=64x48:rate=5 -t 1 -c:v mpeg4'.split(' ')
  execFileSync('ffmpeg', [...video, join(media, 'cameras', CAMERA)])
}

const min = 60000
function part(n, from, minutes, { x5, camera }) {
  const [startedAt, endedAt] = [T0 + from * min, T0 + (from + minutes) * min]
  return {
    n,
    startedAt,
    endedAt,
    capture: { x5: { file: x5, startedAt, stoppedAt: endedAt } },
    files: [
      { kind: 'path', name: TRACKS[n - 1], bytes: 21, state: 'saved' },
      { kind: 'x5', name: x5, bytes: 0, start: startedAt, end: endedAt, state: 'oncamera' },
      ...(camera
        ? [
            {
              kind: 'camera',
              camera: 'front',
              id: 'cameras/' + camera,
              name: camera,
              bytes: 1,
              start: T0 + 250,
              state: 'saved',
            },
          ]
        : []),
    ],
  }
}
const saveRun = (extra) =>
  put(
    join(runs, ID + '.json'),
    JSON.stringify({
      runId: ID,
      kind: 'manual',
      routeName: 'Substation',
      map: 'office-map',
      status: 'completed',
      closed: true,
      startedAt: T0,
      marks: [],
      ...extra,
    }),
  )

test(
  'a Field run arrives as one session with exactly its own files',
  { skip: !linux && 'needs bash' },
  async () => {
    await fakeRobot()
    // Part 1 took 45 minutes, so the X5 made two files and named the last one
    const long = [clip(0, 7), clip(STEP, 8)]
    const second = clip(4200, 9)
    const first = part(1, 0, 45, { x5: long[1], camera: CAMERA })
    await saveRun({ status: 'stopped', closed: false, parts: [first] })
    const dir = join(data, 'sessions', 'visit')
    await put(
      join(dir, 'session.json'),
      JSON.stringify({ site: 'substation', floor: 'yard', route: 'walk' }),
    )
    await put(join(data, 'sessions', 'other', 'session.json'), '{}')
    process.chdir(root)
    const card = join(root, 'D:\\', 'DCIM', 'Camera01')
    for (const name of [clip(-900, 6), ...long, second, clip(9000, 10)]) {
      await put(join(card, name), name)
      await put(join(card, previewName(name)), 'preview')
    }

    const { actions, jobView } = await import('../workshop/capture/operations.mjs')
    const session = 'visit'
    const [listed] = (await actions.fieldRuns()).runs
    assert.deepEqual(
      [listed.name, listed.parts, listed.x5, listed.finished, listed.session],
      ['Substation', 1, 1, false, null],
    )
    assert.equal((await actions.useFieldRun({ session, id: ID })).ok, true)
    assert.equal((await actions.fieldRuns()).runs[0].session, 'visit')
    await assert.rejects(
      actions.useFieldRun({ session, id: '../../etc/passwd' }),
      /another Field run/,
    )
    await assert.rejects(
      actions.useFieldRun({ session: 'other', id: '../../etc/passwd' }),
      /from the list/,
    )

    // Continued on the robot after it was chosen here
    await saveRun({ parts: [first, part(2, 70, 5, { x5: second })] })
    let result
    for (let i = 0; i < 12; i++) {
      result = await actions.collect({ session })
      while (jobView()?.state === 'copying') await new Promise((done) => setTimeout(done, 20))
      if (result.status.ok) break
    }
    assert.equal(result.status.ok, true, JSON.stringify(result, null, 1))
    assert.deepEqual(result.warnings, [])
    for (const file of [
      ...TRACKS.map((t) => `robot/${t}/${t}_0.db3`),
      'robot/office-map/occ_grid.yaml',
      'frontcam/' + CAMERA,
      ...[...long, second].flatMap((n) => ['x5/' + n, 'x5/' + previewName(n)]),
    ])
      assert.ok(existsSync(join(dir, file)), file)
    // The clips before and after the run stay out, and the robot keeps its recording
    assert.equal(existsSync(join(dir, 'x5', clip(-900, 6))), false)
    assert.equal(existsSync(join(dir, 'x5', clip(9000, 10))), false)
    assert.ok(existsSync(join(media, 'cameras', CAMERA)))
    const { run } = JSON.parse(readFileSync(join(dir, 'session.json'), 'utf8'))
    assert.deepEqual(
      run.x5Files.map((f) => [f.name, f.part, f.complete]),
      [
        [long[0], 1, true],
        [long[1], 1, true],
        [second, 2, true],
      ],
    )
    assert.deepEqual(run.parts, [
      { part: 1, bag: TRACKS[0], cams: [CAMERA] },
      { part: 2, bag: TRACKS[1], cams: [] },
    ])
    // Process finds every part with its own files
    const route = routeParts(dir, JSON.parse(readFileSync(join(dir, 'session.json'), 'utf8')))
    assert.deepEqual(route, {
      missing: [],
      parts: [
        [1, long, [join(dir, 'frontcam', CAMERA)]],
        [2, [second], []],
      ].map(([n, clips, front]) => ({
        part: n,
        bag: join(dir, 'robot', TRACKS[n - 1], TRACKS[n - 1] + '_0.db3'),
        x5: clips.map((name) => join(dir, 'x5', name)),
        cams: { front, rear: [] },
      })),
    })
    const [entry] = JSON.parse(readFileSync(join(dir, 'robot', 'cams.json'), 'utf8')).files
    assert.deepEqual([entry.ok, entry.first_frame_epoch], [true, (T0 + 250) / 1000])
    assert.doesNotMatch(readFileSync(join(root, 'ssh.log'), 'utf8'), /secret|\brm\b/)
  },
)
