// Stage 4: the stitched 360 export, from the Insta360 MediaSDK or Insta360 Studio.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { driveOf, partDir } from '../lib/paths.mjs'
import { findInputs, listFiles } from '../lib/session-inputs.mjs'
import {
  DEFAULT_STITCH,
  EXE,
  STITCH_SIZES,
  STITCH_VERSION,
  findStitcher,
  sdkExportName,
  sdkExportSize,
  sdkSearched,
  stitch,
} from '../lib/stitch.mjs'
import {
  FFPROBE,
  decodeCheck,
  endRunning,
  ffBuffer,
  ffmpeg,
  fileSig,
  log,
  probe,
  progress,
  readJson,
  writeJson,
} from '../lib/util.mjs'
import { startsOf, turnBetween } from '../lib/x5-recording.mjs'
import { PART_DIR, clearOldParts, fmtT, freeBytes, gb, mb, part } from './run.mjs'

const CLEAR_TURN = 1.3
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function waitForExport(sess, cfg) {
  const dir = join(sess, 'export')
  let last = null
  log(`\nWaiting for the stitched export to appear in ${dir}`)
  log(
    '(checks every 15 s and carries on once the file has stopped growing; press Ctrl+C to stop and run this again later)',
  )
  for (;;) {
    await sleep(15000)
    const f = findInputs(sess, cfg).export
    if (!f) continue
    const size = statSync(f).size
    if (last && last.f === f && last.size === size) {
      try {
        const p = probe(f)
        if (p.video && p.duration > 0) return f
      } catch {}
    }
    if (!last || last.f !== f || last.size !== size)
      process.stdout.write(`\r  ${basename(f)}: ${gb(size)} so far...   `)
    last = { f, size }
  }
}

function studioInstructions(sess, insv, lrv) {
  return [
    'Stitch the 360 video in Insta360 Studio (this PC has no Insta360 MediaSDK, or --stitch studio was given):',
    `  1. Open ${insv} in Studio${lrv ? ' (keep the LRV file next to it)' : ''}.`,
    '  2. Do NOT trim the start. Trimming the end is fine.',
    '  3. FlowState Stabilization ON. Direction Lock on or off - either works.',
    '  4. Export as 360 Video, 4K (3840 x 1920; 5.7K and 8K also work), frame rate "match source".',
    `  5. Save it into ${join(sess, 'export')}`,
  ].join('\n')
}

async function stitchFile(exe, input, output, size, signal = undefined) {
  log(`  stitching ${basename(input)} at ${size.toUpperCase()} with ${exe}`)
  const r = await stitch(exe, input, output, size, {
    onProgress: (f) => progress('stitching', f),
    signal,
  }).catch((e) => {
    if (e.log && e.log.length)
      e.message +=
        '\nLast lines from the stitcher:\n' +
        e.log
          .slice(-8)
          .map((l) => '  ' + l)
          .join('\n')
    throw e
  })
  log(`  stitched in ${(r.seconds / 60).toFixed(1)} min`)
  return r.seconds
}

// Finished files of a recording wait here until all are stitched, so a stopped run goes on with the next file.
// It is on this computer's disk, not in the session, so Google Drive does not upload them.
const WAIT = 'stitched_',
  WAIT_DAYS = 7
function waitingRoom(id) {
  for (const name of existsSync(partDir()) ? readdirSync(partDir()) : []) {
    const dir = join(partDir(), name)
    if (name.startsWith(WAIT) && Date.now() - statSync(dir).mtimeMs > WAIT_DAYS * 864e5)
      rmSync(dir, { recursive: true, force: true })
  }
  return join(partDir(), WAIT + createHash('sha1').update(id).digest('hex').slice(0, 10))
}

const lastPicture = (file, frame, fps, crop = '') =>
  ffBuffer([
    ...['-ss', Math.max(0, (frame - 0.5) / fps).toFixed(4), '-i', file, '-frames:v', '1'],
    ...['-vf', `${crop}scale=3840:-1:flags=area,format=gray`, '-f', 'rawvideo'],
  ])

// The joined export holds the very pictures that were checked file by file: the same data, read back from the disk, for a
// decoder that is set up the same way. Anything else is decoded in full, as a single file is.
const HASH = 'murmur3'
const decoderSetup = (file) =>
  /extradata_hash=(.*)/.exec(
    spawnSync(
      FFPROBE,
      [
        ...['-v', 'error', '-select_streams', 'v:0', '-show_data_hash', 'md5'],
        ...['-show_entries', 'stream=extradata_hash', file],
      ],
      { encoding: 'utf8', windowsHide: true },
    ).stdout,
  )?.[1]
async function joinedAsChecked(file, { sent, made }) {
  const { codec } = probe(file).video,
    setup = decoderSetup(made[0])
  let got = ''
  if (sent)
    await ffmpeg(
      [
        ...['-i', file, '-map', '0:v:0', '-c', 'copy', '-bsf:v', `${codec}_metadata`],
        ...['-f', 'hash', '-hash', HASH, '-'],
      ],
      { stdout: (s) => s.on('data', (c) => (got += c)) },
    ).catch(() => {}) // the full decode tells what is wrong
  if (sent && got === sent && setup && [file, ...made].every((f) => decoderSetup(f) === setup)) {
    log('  the joined file holds exactly the pictures that were checked')
    return { ok: true, errors: 0, first: '' }
  }
  log('  the joined file cannot be compared with its parts, so all of it is decoded')
  return decodeCheck(file)
}

// Several files of one recording: each is stitched on its own, cut to the frames its original holds (the stitcher can
// add one) and joined without encoding again. turns: how far each part has to be turned to go on facing the same way.
// Every stitched file is checked while the next one is stitched. Its movement comes from that same read, turned like the
// first file, so how it is turned is measured first.
async function stitchParts(run, { exe, clips, size, output, turnsFile, dir }) {
  const made = [],
    checks = [],
    bad = [],
    damaged = new AbortController() // stops the work on the next file
  let seconds = 0
  const starts = startsOf(clips),
    frame0 = starts.map((s) => Math.round(s * clips[0].fps)),
    parts = [{ frame: 0, turn: 0, clear: null }],
    originals = clips.reduce((n, c) => n + c.size, 0)
  const checkFile = async (i) => {
    const file = made[i],
      // the files to come, all of them joined, and the joined file in the session (often a copy on the same disk)
      rest = clips.slice(i + 1).reduce((n, c) => n + c.size, 2 * originals),
      c = await run.audit.time(`stitch_file${i + 1} decode`, () =>
        run.movement
          ? run.movement.check(file, {
              width: probe(file).video.width,
              frames: clips[i].frames,
              turn: parts[i].turn,
              back: i < clips.length - 1,
              toCome: rest * (statSync(file).size / clips[i].size),
            })
          : decodeCheck(file, { back: i < clips.length - 1 }),
      )
    if (c.ok) return
    if (c.stopped) throw new Error(`the check of ${basename(file)} was stopped`) // it stays for the next run
    bad.push(file) // stitched again next time
    throw new Error(`${basename(clips[i].file)}: its stitched file failed decoding: ${c.first}`)
  }
  // Nothing may still be reading these files when a failure clears them away. A damaged file explains a failure best.
  const fail = async (e) => {
    const why = damaged.signal.reason || e
    endRunning()
    await Promise.allSettled(checks)
    for (const file of bad) rmSync(file, { force: true, maxRetries: 10, retryDelay: 100 })
    throw why
  }
  for (const [i, clip] of clips.entries()) {
    const file = join(dir, `${i + 1}_${size}.mp4`)
    log(`  file ${i + 1} of ${clips.length}`)
    try {
      await run.videoStep(
        `stitch_file${i + 1}`,
        `${STITCH_VERSION}|${fileSig(clip.file)}|${size}`,
        [file],
        async () => {
          seconds += await stitchFile(exe, clip.file, part(file), size, damaged.signal)
        },
        async (f) => {
          const frames = probe(f).video?.frames || 0
          return {
            ok: frames >= clip.frames && frames <= clip.frames + 2,
            first: `${frames} frames, the original has ${clip.frames}`,
          }
        },
      )
      damaged.signal.throwIfAborted()
      made.push(file)
      if (i) parts.push(measureTurn(i))
    } catch (e) {
      await fail(e)
    }
    checks.push(checkFile(i))
    checks[i].catch((e) => damaged.abort(e))
  }
  function measureTurn(i) {
    // While a route was stopped the surroundings can change and the robot can be turned. Only its own body, at the bottom
    // of the picture, is sure to look the same.
    const stopped = clips[i].part !== clips[i - 1].part,
      crop = stopped ? 'crop=iw:ih/4:0:ih*3/4,' : '',
      { turn, clear } = turnBetween(
        lastPicture(made[i - 1], clips[i - 1].frames - 1, clips[i - 1].fps, crop),
        lastPicture(made[i], 0, clips[i].fps, crop),
        3840,
        stopped ? 480 : 1920,
      )
    log(
      `  file ${i + 1} starts turned ${(turn > 0.5 ? turn * 360 - 360 : turn * 360).toFixed(1)} deg from the end of file ${i} (${clear.toFixed(1)}x clearer than other directions)`,
    )
    return {
      ...{ frame: frame0[i], turn: (parts[i - 1].turn + turn) % 1, clear: +clear.toFixed(2) },
      ...(stopped ? { stopped } : {}),
    }
  }
  let sent = ''
  // The export is only read from a disk, so its index can stay at the end: moving it to the front writes the file twice.
  const joinFiles = async () => {
    const list = join(dir, 'list.txt')
    writeFileSync(
      list,
      made
        .map((file, i) => {
          const { frames, fps } = clips[i]
          return [
            `file '${file.replaceAll('\\', '/').replaceAll("'", "'\\''")}'`,
            `outpoint ${((frames - 0.5) / fps).toFixed(6)}`,
            `duration ${(frames / fps).toFixed(6)}`,
          ].join('\n')
        })
        .join('\n') + '\n',
    )
    const { codec } = probe(made[0]).video,
      input = ['-y', '-f', 'concat', '-safe', '0', '-i', list],
      // -copyts: without it the picture starts 21 ms late, after the sound's encoder delay, and a seek lands a frame early
      copy = ['-map', '0:v:0', '-map', '0:a:0?', '-c', 'copy', '-copyts', part(output)],
      hash = [
        ...['-map', '0:v:0', '-c', 'copy', '-bsf:v', `${codec}_metadata`],
        ...['-f', 'hash', '-hash', HASH, '-'],
      ]
    try {
      await ffmpeg([...input, ...copy, ...hash], {
        stdout: (s) => s.on('data', (c) => (sent += c)),
      })
    } catch {
      // The hash reads the video's headers more strictly than a decoder does. The joined file is decoded in full then.
      sent = ''
      await ffmpeg([...input, ...copy])
    }
  }
  const [joined] = await Promise.allSettled([run.audit.time('stitch join', joinFiles), ...checks])
  if (damaged.signal.aborted || joined.status === 'rejected') await fail(joined.reason)
  const want = clips.reduce((n, c) => n + c.frames, 0),
    { frames: got, start } = probe(part(output)).video
  if (start) throw new Error(`The joined export starts at ${start} s, not at 0.`)
  if (got !== want) throw new Error(`The joined export has ${got} frames, expected ${want}.`)
  writeJson(part(turnsFile), { parts })
  return { seconds, sent, made }
}

// How the parts of a joined export are turned: [{ frame (first export frame), turn (share of the width) }].
export const TURNS = 'stitch_parts.json'
function exportTurns(run, inp) {
  const file = join(run.work, TURNS)
  if (!(inp.clips.length > 1 && sdkExportSize(inp.export) && existsSync(file))) return []
  // A join after a stop was measured on the robot's body. What the robot was turned meanwhile comes from its path.
  let away = 0
  return readJson(file).parts.map(({ stopped, ...p }) => {
    const stop = stopped && inp.joins?.find((j) => j.frame === p.frame)?.turn
    away += (stop || 0) / 360
    return away || stop
      ? { ...p, held: p.turn, turn: (((p.turn + away) % 1) + 1) % 1, stop: stop || 0 }
      : p
  })
}

// The MediaSDK stitches an export into export\\ when there is none. Returns who stitched it and how long it took,
// and sets inp.export. onStitch is called when a stitch starts.
async function sdkStitch(run, inp, onStitch) {
  const { id, sess, cfg, opt, done, videoStep } = run
  let stitchSecs = null
  const stitchWant = String(opt('--stitch') || cfg.stitch || DEFAULT_STITCH).toLowerCase()
  if (stitchWant !== 'studio' && !STITCH_SIZES[stitchWant])
    throw new Error(
      `--stitch ${stitchWant}: use ${Object.keys(STITCH_SIZES).join(', ')} or studio.`,
    )
  const madeSize = sdkExportSize(inp.export)
  let stitchedBy = inp.export
    ? madeSize
      ? `Insta360 MediaSDK (${madeSize.toUpperCase()})`
      : 'Insta360 Studio'
    : null
  if (stitchWant !== 'studio') {
    const out = join(sess, 'export', sdkExportName(id, stitchWant)),
      many = inp.clips.length > 1,
      turnsFile = join(run.work, TURNS),
      outs = many ? [out, turnsFile] : [out],
      key = `${STITCH_VERSION}|${inp.clips.map((c) => fileSig(c.file)).join('|')}|${stitchWant}`
    if (!inp.export || (madeSize && (madeSize !== stitchWant || !done('stitch', key, outs)))) {
      const exe = findStitcher({ log })
      if (!exe)
        log(
          `  The Insta360 MediaSDK is not on this PC (no ${EXE}; set INSTA360_MEDIASDK to its folder), so the export comes from Studio.`,
        )
      else {
        mkdirSync(dirname(out), { recursive: true })
        // room for it first: the stitched file is made on this laptop's disk (temp folder), then copied into the session
        // (Google Drive keeps a copy on this disk too). Twice the X5 file is a safe estimate (4K: 0.56 GB for a 0.7 GB file).
        mkdirSync(PART_DIR, { recursive: true })
        clearOldParts()
        // Several files are also joined there, which needs a second copy.
        const need = (many ? 3 : 2) * inp.clips.reduce((n, c) => n + c.size, 0) + 1e9,
          free = freeBytes(PART_DIR)
        if (!done('stitch', key, outs) && free != null && free < need)
          throw new Error(
            `Not enough free space to stitch: ${gb(free)} free on ${driveOf(PART_DIR)} (the temp folder ${PART_DIR}), it needs about ${gb(need)} (${many ? 'three times the X5 files' : 'twice the X5 file'} plus 1 GB). Nothing was written. Free space there, or in the wizard's Process step set the temp folder to a drive with more room (Change, beside Free space).`,
          )
        const dir = waitingRoom(id)
        if (!done('stitch', key, outs)) onStitch?.()
        let joined
        await videoStep(
          'stitch',
          key,
          outs,
          async () => {
            if (many)
              joined = await stitchParts(run, {
                exe,
                clips: inp.clips,
                size: stitchWant,
                output: out,
                turnsFile,
                dir,
              })
            stitchSecs = many
              ? joined.seconds
              : await stitchFile(exe, inp.insv, part(out), stitchWant)
          },
          (file) => {
            if (many) return joinedAsChecked(file, joined)
            if (!run.movement) return decodeCheck(file)
            const { width, frames, start } = probe(file).video
            return run.movement.check(file, { width, frames, start, toCome: statSync(file).size })
          },
        )
        rmSync(dir, { recursive: true, force: true })
        // an export of the other size that this pipeline made earlier is replaced (never a Studio export)
        for (const f of listFiles(join(sess, 'export'), /_360_sdk_\w+\.mp4$/i))
          if (f !== out) {
            rmSync(f)
            log(`  removed ${basename(f)} (stitched here earlier at another size)`)
          }
        inp.export = out
        stitchedBy = `Insta360 MediaSDK (${stitchWant.toUpperCase()})`
      }
    }
  }
  return { stitchedBy, stitchSecs }
}

// --only stitch: just the stitched export, every frame decode-checked; no map or path needed. Ends with a STITCHED:
// line the wizard shows (file, size, length, time, decode check) or an ERROR: that says why.
export async function stitchOnly(run, inp) {
  const { sess, steps, audit, started } = run
  if (!inp.insv)
    throw new Error(
      `No X5 video in this session: there is no VID_…_00_….insv (or .mp4) in ${join(sess, 'x5')}. Collect the X5 clip first.`,
    )
  log(
    `  X5 original:  ${inp.clips.map((c) => c.file).join(', ')} (${gb(inp.clips.reduce((n, c) => n + c.size, 0))})`,
  )
  const had = inp.export,
    { stitchedBy: by, stitchSecs } = await sdkStitch(run, inp)
  if (!inp.export)
    throw new Error(
      `The Insta360 SDK (${EXE}) was not found on this computer, so it cannot stitch here. Looked in:\n${sdkSearched()
        .map((l) => '  - ' + l)
        .join('\n')}`,
    )
  if (!(sdkExportSize(inp.export) && steps.info('stitch').decoded)) {
    log(`  checking every frame of ${basename(inp.export)} decodes…`)
    const c = await audit.time('Existing export decode', () => decodeCheck(inp.export))
    if (!c.ok)
      throw new Error(
        `${basename(inp.export)} does not decode cleanly (${c.errors} errors, first: ${c.first}).`,
      )
  }
  const pe = probe(inp.export),
    size = statSync(inp.export).size,
    mins = (s) => `${(s / 60).toFixed(1)} min`
  const how =
    stitchSecs != null
      ? `stitched in ${mins(stitchSecs)}, whole step ${mins((Date.now() - started) / 1000)}`
      : had === inp.export
        ? `already there (${by}), checked in ${mins((Date.now() - started) / 1000)}`
        : by
  audit.data.counts = { exportBytes: size, fps: pe.video.fps, frames: pe.video.frames }
  run.finish('complete')
  log(
    `\nSTITCHED: ${basename(inp.export)} · ${pe.video.width} x ${pe.video.height} · ${fmtT(pe.duration)} long · ${size >= 1e9 ? gb(size) : mb(size)} · ${how} · decode check OK`,
  )
}

// With no export yet, the Insta360 MediaSDK stitches one into export\ (lib/stitch.mjs): 4K by default, --stitch 8k
// (or session.json "stitch": "8k") for full size, --stitch studio to wait for a Studio export instead. A Studio
// export in export\ is always used as it is.
// Returns null when the export is still to be made in Studio. onStitch is called when the MediaSDK starts.
export async function getExport(run, inp, original, onStitch) {
  const { sess, cfg, flag, audit, check, head } = run
  head('Getting the stitched 360 export')
  let { stitchedBy } = await sdkStitch(run, inp, onStitch)
  if (!inp.export) {
    log(studioInstructions(sess, inp.insv, inp.lrv))
    if (flag('--no-wait') || !process.stdin.isTTY) {
      log('\nRun this again once the export is in the export folder.')
      run.finish('waiting')
      process.exitCode = 2
      return null
    }
    inp.export = await audit.time('Waiting for Studio', () => waitForExport(sess, cfg))
    log('')
    stitchedBy = 'Insta360 Studio'
  }
  audit.data.counts.exportBytes = statSync(inp.export).size
  const pe = probe(inp.export),
    fps = pe.video.fps,
    fpsStr = pe.video.rate
  log(
    `  ${basename(inp.export)}: ${pe.video.width} x ${pe.video.height}, ${fps.toFixed(3)} fps, ${pe.duration.toFixed(1)} s`,
  )
  if (Math.abs(pe.video.width - 2 * pe.video.height) > 2)
    throw new Error(
      `${inp.export} is ${pe.video.width} x ${pe.video.height}, not a 2:1 360 video. Export it as "360 Video" in Studio.`,
    )
  check(
    'Export format',
    pe.video.width >= 3840 ? 'ok' : 'warn',
    `${pe.video.width} x ${pe.video.height}, ${fps.toFixed(2)} fps, stitched by ${stitchedBy}`,
    '4K or larger; paused frames are shown at this size (--stitch 8k for sharper ones).',
  )
  if (original.video && Math.abs(original.video.fps - fps) > 0.01)
    check(
      'Export frame rate',
      'fail',
      `${fps.toFixed(3)} fps vs. ${original.video.fps.toFixed(3)} fps original`,
      'Export with frame rate "match source".',
    )
  const turns = exportTurns(run, inp),
    unclear = turns.filter((p) => p.clear !== null && p.clear < CLEAR_TURN)
  if (turns.length)
    check(
      'Files joined',
      unclear.length ? 'warn' : 'ok',
      `${turns.length} X5 files, ${turns
        .slice(1)
        .map((p) => `joined at ${fmtT(p.frame / fps)}`)
        .join(', ')}`,
      unclear.length
        ? 'The picture was too plain at a join to tell which way it faces. Look at the video there: it may turn suddenly.'
        : 'The X5 starts a new file every 30 minutes. The files are shown as one recording, turned to face the same way.',
    )
  return { pe, fps, fpsStr, stitchedBy, turns }
}
