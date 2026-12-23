// One Process run of one session: its folders, step cache, checks, timing and verified outputs.
// Stages receive this object plus the values they need, and return what later stages use.
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  rmdirSync,
  rmSync,
  statSync,
  statfsSync,
} from 'node:fs'
import { basename, join } from 'node:path'
import { ProcessingAudit } from '../lib/performance.mjs'
import { partDir } from '../lib/paths.mjs'
import { replaceFile } from '../lib/safemove.mjs'
import { Steps, decodeCheck, log, readJson, setLog, warn } from '../lib/util.mjs'

export const VERSION = 1
const STEPS = 11

export const mb = (b) => `${(b / 1e6).toFixed(0)} MB`,
  gb = (b) => `${(b / 1e9).toFixed(2)} GB`
export const fmtT = (s) =>
  s < 0 ? `-${fmtT(-s)}` : `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`

// Slow outputs are made in a temp folder on this PC and moved into place when ffmpeg finishes. So a run that stops
// halfway never leaves a broken video where a working one was, and Google Drive never uploads a half-written file.
// The temp folder is Windows' temp folder unless another one (e.g. on D:) is set in the wizard (lib/paths.mjs workDir).
export const PART_DIR = join(partDir(), String(process.pid))
export const part = (f) =>
  join(PART_DIR, `${createHash('sha1').update(f).digest('hex').slice(0, 10)}_${basename(f)}`)
const dropParts = (...files) => {
  for (const f of files) rmSync(part(f), { force: true })
} // a failed step leaves nothing
const isRunning = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return e.code !== 'ESRCH'
  }
}
// Parts left by a run that was stopped (Stop, or the window closed). Every run has its own folder here, named after its
// process, so a folder whose process has gone belongs to nobody. Two quiet minutes let an ffmpeg that outlived it finish.
export function clearOldParts(root = partDir()) {
  let names = []
  try {
    names = readdirSync(root).filter((name) => /^\d+$/.test(name) && !isRunning(Number(name)))
  } catch {}
  for (const name of names) {
    const dir = join(root, name)
    try {
      const files = readdirSync(dir)
      if (files.some((f) => Date.now() - statSync(join(dir, f)).mtimeMs < 2 * 60e3)) continue
      rmSync(dir, { recursive: true, force: true })
      if (files.length)
        log(`  removed what a stopped run left in the temp folder: ${files.join(', ')}`)
    } catch {} // still in use: the next run tries again
  }
}
export const freeBytes = (p) => {
  try {
    const s = statfsSync(p)
    return s.bavail * s.bsize
  } catch {
    return null
  }
}
// finished outputs into place: the old file stays until the new one is complete beside it, and Drive's busy refusals
// are tried again (lib/safemove.mjs; a reprocess lost pano_4k.mp4 when Drive said EPERM after the old was deleted)
export const commit = (...files) => {
  for (const f of files) replaceFile(part(f), f, { onRetry: (m) => log(`  ${m}`) })
}

/** @param {{ flag: (name: string) => boolean, opt: (name: string) => string | undefined }} options */
export function startRun(sess, { flag, opt }) {
  process.once('exit', () => {
    try {
      rmdirSync(PART_DIR) // only when nothing is left in it
    } catch {}
  })
  const id = basename(sess)
  const cfgFile = join(sess, 'session.json'),
    cfg = existsSync(cfgFile) ? readJson(cfgFile) : {}
  const work = join(sess, 'work'),
    viewer = join(sess, 'viewer'),
    qa = join(sess, 'qa')
  for (const d of [work, join(viewer, 'data'), join(viewer, 'media'), qa])
    mkdirSync(d, { recursive: true })
  setLog(join(work, 'log.txt'))
  const audit = new ProcessingAudit(work, opt('--only') === 'stitch' ? 'stitch' : 'process')
  const steps = new Steps(join(work, 'steps.json')),
    redo = new Set((opt('--redo') || '').split(',').filter(Boolean))
  // --redo front matches the steps front_video and motion_front (a redo word matches any part of a step name).
  const done = (name, key, outs = []) =>
    !redo.has('all') &&
    !name.split('_').some((p) => redo.has(p)) &&
    !redo.has(name) &&
    steps.ok(name, key, outs)
  const checks = [],
    check = (name, status, value, note) => {
      const made = { name, status, value, note },
        i = checks.findIndex((c) => c.name === name)
      if (i < 0) checks.push(made)
      else checks[i] = made // measured again
      if (status === 'warn' || status === 'fail')
        warn(`${name}: ${value}${note ? ' - ' + note : ''}`)
    }
  const sections = [],
    images = []
  const started = Date.now()
  let stepNo = 0
  const head = (s) => {
    audit.stage(s)
    log('\n[' + ++stepNo + '/' + STEPS + '] ' + s)
  }

  // A video step: encode into the temp folder, decode-check every frame, then move into place. A cached video made
  // before this check existed is checked once, and made again if it is damaged. outs[0] is the video.
  const made = new Set() // steps done earlier in this same run
  const videoStep = async (name, key, outs, encode, verify = decodeCheck, later = false) => {
    const vid = outs[0]
    const sizes = steps.info(name).sizes
    if (done(name, key, outs) && (!sizes || outs.every((o, i) => statSync(o).size === sizes[i]))) {
      if (steps.info(name).decoded) {
        if (made.has(name)) log(`  ${basename(vid)} was made during the stages before this one`)
        else {
          audit.reuse(name)
          log('  already done')
        }
        return
      }
      const c = await audit.time(name + ' cached decode', () => decodeCheck(vid))
      if (c.ok) {
        audit.reuse(name)
        steps.mark(name, key, { decoded: true })
        log(`  already done (${basename(vid)} decodes cleanly)`)
        return
      }
      warn(
        `${basename(vid)} is damaged (${c.errors} decode errors, first: ${c.first}) - making it again`,
      )
    }
    mkdirSync(PART_DIR, { recursive: true })
    clearOldParts()
    try {
      await audit.time(name + ' encode', encode)
    } catch (e) {
      dropParts(...outs)
      const [h, ...r] = e.message.split('\n')
      e.message = [h + ' (the unfinished file was deleted; nothing was saved)', ...r].join('\n')
      throw e
    }
    const checked = async () => {
      log(`  checking every frame of ${basename(vid)} decodes…`)
      try {
        await audit.time(
          name === 'transcode' ? '4K decode and preview generation' : name + ' decode',
          async () => {
            const result = await verify(part(vid))
            if (!result.ok) throw new Error(basename(vid) + ' failed decoding: ' + result.first)
          },
        )
      } catch (e) {
        dropParts(...outs)
        throw e
      }
      log(`  decode check: ${basename(vid)} decodes cleanly`)
    }
    const publish = async () => {
      await audit.time(name + ' publish', () => commit(...outs))
      steps.mark(name, key, { decoded: true, sizes: outs.map((f) => statSync(f).size) })
    }
    made.add(name)
    if (!later) {
      await checked()
      return publish()
    }
    const check = checked()
    check.catch(() => {}) // thrown again by publish
    return {
      file: part(vid),
      publish: async () => {
        await check
        await publish()
      },
    }
  }
  // The same, but it returns after the encode: { file, publish }. The check goes on while others read the file.
  videoStep.later = async (name, key, outs, encode, verify) =>
    (await videoStep(name, key, outs, encode, verify, true)) || { file: outs[0], publish: async () => {} }
  let finished = false
  function finish(status) {
    if (finished) return
    try {
      const report = audit.finish(status)
      const slowest = audit.data.stages.reduce((a, b) => (a && a.wallMs >= b.wallMs ? a : b), null)
      if (slowest)
        log(
          '  Timing: work/' +
            report +
            ' | longest stage: ' +
            slowest.name +
            ' (' +
            (slowest.wallMs / 1000).toFixed(1) +
            ' s)',
        )
    } catch (e) {
      warn('Could not save performance report: ' + e.message)
    }
    finished = true
  }
  return {
    id,
    sess,
    cfg,
    cfgFile,
    work,
    viewer,
    qa,
    flag,
    opt,
    started,
    audit,
    steps,
    done,
    check,
    checks,
    sections,
    images,
    head,
    videoStep,
    made,
    finish,
  }
}
