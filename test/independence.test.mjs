// The new app must keep working however the original app (repo Veridian_Robotic) and its Legacy data change: it never
// reads the original app's checkout, folders, temp files or environment names, and never uses its data folder.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join, relative } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { checkWorkspace, LEGACY_MARK, WORKSPACE_MARK } from '../workshop/lib/paths.mjs'
import { findSdk, x5Conf, robotConf, askpass } from '../workshop/lib/setup.mjs'
import { keptRoot, appHome } from '../workshop/viewer-template/feedback-store.mjs'
import { TOOL_DIR } from '../workshop/viewer-template/outside.mjs'

const repo = fileURLToPath(new URL('../', import.meta.url))
async function scratch(t) {
  const root = await mkdtemp(join(tmpdir(), 'r360-'))
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }))
  return root
}

test('the original app data is refused as a workspace, even after it is renamed or moved', async (t) => {
  const dir = await scratch(t)
  for (const p of [
    join(dir, 'Legacy', 'Robot360_Data'),
    join(dir, 'Testbed', 'Robot360_Data'),
    join(dir, 'Legacy', 'anything'),
  ]) {
    await mkdir(join(p, 'sessions'), { recursive: true })
    assert.throws(() => checkWorkspace(p), /original app/, p)
  }
  const marked = join(dir, 'renamed-by-hand')
  await mkdir(join(marked, 'sessions'), { recursive: true })
  await writeFile(join(marked, LEGACY_MARK), '{"app":"veridian-robotic"}')
  assert.throws(() => checkWorkspace(marked), /original app/)
  const own = join(dir, 'Sync_Workspace')
  await mkdir(join(own, 'sessions'), { recursive: true })
  assert.doesNotThrow(() => checkWorkspace(own))
})

test("choosing the workspace marks it as this app's, so the original app can refuse it", async (t) => {
  const dir = await scratch(t)
  const own = join(dir, 'Sync_Workspace')
  await mkdir(join(own, 'sessions'), { recursive: true })
  const env = { ...process.env, R360_HOME: join(dir, 'home'), R360_PROJECT: '', R360_SHARED: '' }
  const r = spawnSync(process.execPath, ['app.mjs', 'workspace', own], {
    cwd: repo,
    env,
    encoding: 'utf8',
  })
  assert.equal(r.status, 0, r.stderr)
  const mark = JSON.parse(await readFile(join(own, WORKSPACE_MARK), 'utf8'))
  assert.equal(mark.app, 'robot360')
})

test('the robot password, the X5 Wi-Fi file and the SDK come from the workspace Tools folder, not the original app', async (t) => {
  const dir = await scratch(t)
  const root = join(dir, 'Sync_Workspace')
  assert.equal(x5Conf(root), join(root, 'Tools', 'Robot360', 'x5.local.json'))
  assert.equal(robotConf(root), join(root, 'Tools', 'Robot360', 'robot.local.json'))
  assert.throws(() => askpass(root), /robot\.local\.json/)
  await mkdir(join(root, 'Tools', 'Robot360'), { recursive: true })
  await writeFile(robotConf(root), JSON.stringify({ password: "a'b&c" }))
  assert.equal(askpass(root), "@echo a'b^&c\r\n")
  assert.equal(findSdk(root), null)
  const bin = join(root, 'Tools', 'Insta360_SDK', 'Windows_SDK', 'MediaSDK-3.2.0', 'bin')
  await mkdir(bin, { recursive: true })
  await writeFile(join(bin, 'MediaSDKTest.exe'), '')
  assert.equal(findSdk(root), bin)
})

test("per-PC files live in this app's own folder, not in the system temp or %LOCALAPPDATA%\\Robot360", () => {
  assert.ok(keptRoot().startsWith(appHome()))
  assert.ok(TOOL_DIR.startsWith(appHome()))
  assert.ok(!/AppData[\\/]Local[\\/]Robot360/i.test(TOOL_DIR))
})

test('no code reads the original app checkout, its temp names or its environment names', async () => {
  const files = []
  const walk = async (d) => {
    for (const e of await readdir(d, { withFileTypes: true })) {
      if (['node_modules', '.git', 'test'].includes(e.name)) continue
      const p = join(d, e.name)
      if (e.isDirectory()) await walk(p)
      else if (/\.(mjs|js|cmd)$/.test(e.name)) files.push(p)
    }
  }
  await walk(repo)
  const banned = [
    [/Veridian_Robotic[\\/]/i, 'the original app checkout'],
    [/ROBOT360_[A-Z]/, 'the original app environment names (use R360_)'],
    [/tmpdir\(\),\s*'robot360[-_](stills|feedback-kept|part)/, 'the original app temp folders'],
    [/['"]robot360_part['"]/, 'the original app Process temp folder'],
    [/Legacy[\\/]+Robot360_Data/i, 'the original app data folder'],
    [/@echo '\\r/, 'the robot password (it belongs in Tools/Robot360/robot.local.json)'],
  ]
  const hits = []
  for (const f of files) {
    const text = (await readFile(f, 'utf8'))
      .split('\n')
      .filter((line) => !/^\s*\/\//.test(line))
      .join('\n')
    for (const [re, what] of banned) if (re.test(text)) hits.push(`${relative(repo, f)}: ${what}`)
  }
  assert.deepEqual(hits, [])
  assert.ok(existsSync(join(repo, 'workshop', 'lib', 'setup.mjs')))
})
