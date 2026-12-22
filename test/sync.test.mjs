import test from 'node:test'
import assert from 'node:assert/strict'
import { activity, gyroBias, yawRate } from '../workshop/lib/insv.mjs'
import { fitRobot } from '../workshop/lib/sync.mjs'
import { findEvents } from '../workshop/lib/track.mjs'

const RATE = 200, UNITS = 16.4, BIAS = [-1.2, 5, -0.1]

// Heading in degrees at robot time t, from [start, end, degrees] turns.
const headingFrom = turns => t =>
  turns.reduce((sum, [a, b, deg]) => sum + deg * Math.min(1, Math.max(0, (t - a) / (b - a))), 0)

// X5 motion samples for a camera that starts `offset` s into the robot's path. Gravity is along the second axis.
// still: [from, to] stretches in X5 time. Everywhere else the acceleration shakes like a walking robot.
function camera({ heading, offset, seconds, still }) {
  const n = seconds * RATE
  const imu = { n, T: new Float64Array(n), A: new Float32Array(3 * n), G: new Float32Array(3 * n), rate: RATE }
  for (let i = 0; i < n; i++) {
    const t = i / RATE
    const rate = (heading(t + offset + 0.5 / RATE) - heading(t + offset - 0.5 / RATE)) * RATE
    const standing = still.some(([a, b]) => t >= a && t < b)
    imu.T[i] = t
    imu.A[3 * i + 1] = 8192 + (standing ? 0 : 1500 * (i % 2 ? 1 : -1))
    for (let k = 0; k < 3; k++) imu.G[3 * i + k] = BIAS[k]
    imu.G[3 * i + 1] += rate * UNITS
  }
  return imu
}
const posesFrom = (heading, seconds) =>
  Array.from({ length: seconds * 2 + 1 }, (_, i) => ({ t: 1000 + i / 2, x: 0, y: 0, yaw: heading(i / 2) }))
const fitted = (imu, poses) => {
  const bias = gyroBias(imu, activity(imu))
  return { bias, fit: fitRobot(imu, yawRate(imu, bias.bias), poses) }
}

const TURNS = [[11.5, 15, -130], [20, 24, 130], [34, 37, -85], [47, 50, 25], [61, 64, -90], [70, 74, -165]]

test('a run that starts turning at once still matches the robot path', () => {
  const heading = headingFrom(TURNS)
  const imu = camera({ heading, offset: 10, seconds: 70, still: [[0, 1.5], [68, 70]] })
  const { bias, fit } = fitted(imu, posesFrom(heading, 84))
  assert.deepEqual(bias.still, [68, 70])
  assert.ok(Math.abs(fit.D - 10) < 0.05, `offset ${fit.D}`)
  assert.ok(Math.abs(fit.lsbPerDps / UNITS - 1) < 0.02, `scale ${fit.lsbPerDps}`)
  assert.ok(fit.rms < 0.5 && fit.runnerUp.rms > 2 * fit.rms)
})

test('a run without any still stretch assumes no gyro bias', () => {
  const heading = headingFrom(TURNS)
  const { bias, fit } = fitted(camera({ heading, offset: 10, seconds: 70, still: [] }), posesFrom(heading, 84))
  assert.equal(bias.found, false)
  assert.deepEqual(bias.bias, [0, 0, 0])
  assert.ok(Math.abs(fit.D - 10) < 0.05, `offset ${fit.D}`)
})

test('a still start is used before a longer stop later on', () => {
  const heading = headingFrom(TURNS)
  const imu = camera({ heading, offset: 5, seconds: 70, still: [[0, 4], [40, 50]] })
  const { bias } = fitted(imu, posesFrom(heading, 84))
  assert.deepEqual(bias.still, [0, 4])
  assert.ok(bias.bias.every((v, k) => Math.abs(v - BIAS[k]) < 0.01))
})

test('turns the opposite way never count as a match', () => {
  const heading = headingFrom(TURNS), mirrored = t => -heading(t)
  const imu = camera({ heading: mirrored, offset: 8, seconds: 70, still: [[0, 3]] })
  const { fit } = fitted(imu, posesFrom(heading, 84))
  assert.ok(fit.k >= 0)
  assert.ok(fit.rms > 3, `match ${fit.rms}`)
})

test('a left-and-back sync turn is one event and separate turns stay separate', () => {
  const fps = 30, seconds = 165
  const heading = headingFrom([
    [27, 29, 90], [32.5, 34.5, -90], [88, 90, 90], [98.5, 100.5, 90], [154.5, 156.5, 90], [160, 162, -90],
  ])
  const rows = Array.from({ length: seconds * fps }, () => [0, 0])
  const events = findEvents(rows, rows.map((_, f) => heading(f / fps)), [{ t: 0 }, { t: 164 }], fps)
  assert.deepEqual(events.map(e => e.label), [
    'Mapping starts', 'Sync turn (start)', 'Turn on the spot', 'Turn on the spot', 'Sync turn (end)', 'Mapping ends',
  ])
})
