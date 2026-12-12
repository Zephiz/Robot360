import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { spawnSync } from 'node:child_process'
import { Script } from 'node:vm'
import assert from 'node:assert/strict'
import { VIEWER_FILES } from '../workshop/lib/paths.mjs'

const files = []
function collect(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue
    const path = join(dir, entry.name)
    if (entry.isDirectory()) collect(path)
    else if (/\.(html|m?js)$/.test(path)) files.push(path)
  }
}
collect('.')
for (const file of files) {
  const source = readFileSync(file, 'utf8')
  if (file.endsWith('.html')) {
    for (const [, script] of source.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi))
      new Script(script, { filename: file })
  } else {
    const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
    for (const [, rel] of source.matchAll(
      /(?:^import .*? from |^export .*? from |import\()['"](\.[^'"]+\.(?:js|mjs))['"]/gm,
    )) {
      assert.ok(statSync(join(dirname(file), rel)).isFile(), rel)
    }
  }
}
for (const name of VIEWER_FILES)
  assert.ok(statSync(join('workshop/viewer-template', name)).isFile())
for (const tool of ['ffmpeg', 'ffprobe'])
  assert.equal(spawnSync(tool, ['-version']).status, 0, tool + ' required on PATH')
console.log('Source build verified for', files.length, 'files. No bundling needed.')
