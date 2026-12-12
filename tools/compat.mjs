import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const home = mkdtempSync(join(tmpdir(), 'robot360-compat-'))
try {
  for (const name of [
    'space-synthetic',
    'safemove',
    'edges-synthetic',
    'edgealign-synthetic',
    'camdir-synthetic',
    'stepkey-synthetic',
    'comments-history',
    'maps-synthetic',
    'navlog-fake',
  ]) {
    const result = spawnSync(process.execPath, ['workshop/test/' + name + '.mjs'], {
      encoding: 'utf8',
      env: { ...process.env, R360_PROJECT: home, R360_HOME: home },
      timeout: 120000,
    })
    if (result.status !== 0) {
      console.error(result.stdout, result.stderr)
      throw new Error(name + ' failed')
    }
    console.log(name, 'passed')
  }
} finally {
  rmSync(home, { recursive: true, force: true, maxRetries: 5 })
}
