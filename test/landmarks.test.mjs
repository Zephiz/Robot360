import assert from 'node:assert/strict'
import { test } from 'node:test'
import { biggestTurn, cameraAt, peak, poseAt, travel } from '../tools/check-landmarks.mjs'

const fps = 24
// Straight along x at 0.48 m/s, with one 90 degree turn on the spot that passes 180 degrees.
const heading = (i) => (i < 300 ? 170 : i < 324 ? 170 + ((i - 300) * 90) / 24 : 260)
const wrap = (d) => ((d + 180) % 360) - 180
const tour = {
  fps,
  frames: 600,
  camera: { dfwd: 0, dleft: 0, cz: 0.5 },
  rows: Array.from({ length: 600 }, (_, i) => [i < 300 ? i * 2 : 600, 0, Math.round(wrap(heading(i)) * 10), 0]).flat(),
}

test('the landmark check places the camera where the track says it was a moment later', () => {
  assert.equal(cameraAt(tour, 100, 0).x, 2)
  assert.ok(Math.abs(cameraAt(tour, 100, 0.5).x - 2.24) < 1e-9)
  assert.equal(cameraAt(tour, 599, 1), null, 'no place after the end')
  const across = [...Array(24).keys()].map((k) => poseAt(tour, 300.5 + k).heading)
  for (let k = 1; k < across.length; k++) assert.ok(Math.abs(wrap(across[k] - across[k - 1] + 360)) < 10)
})

test('the landmark check finds the best offset between two steps and flags the search limit', () => {
  const curve = (at) => [-0.2, -0.1, 0, 0.1, 0.2].map((dt) => ({ dt, score: 10 - (dt - at) ** 2 }))
  assert.ok(Math.abs(peak(curve(0.03)).dt - 0.03) < 0.002)
  assert.equal(peak(curve(0.03)).atEdge, false)
  assert.equal(peak(curve(0.5)).atEdge, true)
})

test('the landmark check ignores a standing robot and finds the turn', () => {
  assert.ok(travel(tour, 100) > 0.9)
  assert.equal(travel(tour, 500), 0)
  assert.ok(Math.abs(biggestTurn(tour) - 312) <= 26)
})
