import { performance } from 'node:perf_hooks'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { buildTrack } from '../workshop/lib/track.mjs'

const seconds = 1200,
  fps = 30,
  frames = seconds * fps
const range = (n, f) => Array.from({ length: n }, (_, i) => f(i))
const input = {
  fps,
  frames,
  E: 0.017,
  D: -0.5,
  k: 1,
  poses: range(seconds * 5, (i) => ({
    t: i / 5,
    x: Math.sin(i * 0.01) * 20,
    y: Math.cos(i * 0.01) * 20,
    yaw: ((i * 2) % 360) - 180,
  })),
  imu: { T: Float64Array.from(range(seconds * 100, (i) => i / 100)) },
  W: Float64Array.from(range(seconds * 100, (i) => Math.sin(i * 0.001))),
  act: range(seconds * 2, (i) => ({ t: i * 0.5, sd: i % 11 ? 20 : 1 })),
}
const fingerprint = (obj) => createHash('sha256').update(JSON.stringify(obj)).digest('hex')
const runs = { candidate: buildTrack }
if (process.argv[2])
  runs.baseline = (await import(pathToFileURL(resolve(process.argv[2])).href)).buildTrack
const hash = fingerprint(buildTrack(input))
const results = {}
for (const [key, run] of Object.entries(runs)) {
  assert.equal(fingerprint(run(input)), hash)
  results[key] = []
}
for (let i = 0; i < 11; i++) {
  const entries = Object.entries(runs)
  for (const [name, run] of i % 2 ? entries.reverse() : entries) {
    const t = performance.now()
    const result = run(input)
    const ms = performance.now() - t
    assert.equal(fingerprint(result), hash)
    results[name].push(+ms.toFixed(2))
  }
}
for (const [name, values] of Object.entries(results)) {
  const sorted = [...values].sort((a, b) => a - b)
  console.log(name, JSON.stringify({ ms: values, median: sorted[5], max: sorted.at(-1) }))
}
console.log(
  JSON.stringify({
    hash,
    frames,
    poses: input.poses.length,
    imu: input.W.length,
    peakKiB: process.resourceUsage().maxRSS,
  }),
)
assert.ok(results.candidate.every((v) => Number.isFinite(v) && v > 0))
assert.ok(
  [...results.candidate].sort((a, b) => a - b)[5] < 500,
  'Track median exceeds provisional 500 ms budget',
)
