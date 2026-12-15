// Optional processor benchmark. Only generated data goes in the temporary folder.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { trackFile } from '../workshop/lib/bodyshift.mjs'
import { decodeCheck, verifyThumbs, writeThumbs, FFMPEG } from '../workshop/lib/util.mjs'

const dir = mkdtempSync(join(tmpdir(), 'robot360-bench-'))
async function measure(methods) {
  const results = new Map()
  let expected
  for (let i = 0; i < 3; i++) {
    const entries = Object.entries(methods)
    for (const [name, run] of i % 2 ? entries.reverse() : entries) {
      const start = performance.now()
      const value = await run()
      const ms = Math.round(performance.now() - start)
      if (!results.has(name)) results.set(name, [])
      results.get(name).push(ms)
      expected ??= value
      assert.deepEqual(value, expected)
    }
  }
  for (const [name, times] of results)
    console.log(name, { ms: times, medianMs: [...times].sort((a, b) => a - b)[1] })
}

try {
  const video = join(dir, 'probe.mp4'), single = join(dir, 'single'), outDir = join(dir, 'combined')
  execFileSync(FFMPEG, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=3840x1920:rate=30:duration=3',
    '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-threads', '3', '-preset', 'ultrafast', '-g', '15', video])
  await measure({
    async separate() {
      const check = await decodeCheck(video)
      assert.ok(check.ok, check.first)
      return writeThumbs(video, single, { duration: 3, label: '' })
    },
    async combined() {
      const previews = { outDir, duration: 3 }
      const check = await decodeCheck(video, { previews })
      assert.ok(check.ok, check.first)
      return verifyThumbs(previews)
    },
  })
  assert.deepEqual(readdirSync(single), readdirSync(outDir))
  for (const f of readdirSync(single))
    assert.deepEqual(readFileSync(join(single, f)), readFileSync(join(outDir, f)))
  console.log('Preview bytes match')

  const w = 960, h = 120, count = 180, ref = 7, band = join(dir, 'band.gray')
  let seed = 1
  const random = () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) >>> 24
  const base = Buffer.from(Array.from({ length: w * h }, random))
  const data = Buffer.alloc(w * h * count)
  for (let i = 0; i < count; i++) for (let j = 0; j < w * h; j++)
    data[i * w * h + j] = j < 47000 ? random() : base[Math.floor(j / w) * w + ((j + 5 * i) % w)]
  writeFileSync(band, data)
  const methods = {}
  if (process.argv[2]) {
    const { bodyShift } = await import(pathToFileURL(resolve(process.argv[2])).href)
    methods.baseline = () => bodyShift(readFileSync(band), w, h, ref)
  }
  methods.bounded = () => trackFile(band, w, h, ref)
  await measure(methods)
  console.log('Tracking results match across runs')
} finally {
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
}
