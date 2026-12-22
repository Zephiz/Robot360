// Stage 4: the stitched 360 export, from the Insta360 MediaSDK or Insta360 Studio.
import { mkdirSync, rmSync, statSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { driveOf } from '../lib/paths.mjs'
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
import { decodeCheck, fileSig, log, probe, progress } from '../lib/util.mjs'
import { PART_DIR, clearOldParts, fmtT, freeBytes, gb, mb, part } from './run.mjs'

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

// The MediaSDK stitches an export into export\\ when there is none. Returns who stitched it and how long it took,
// and sets inp.export.
async function sdkStitch(run, inp) {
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
      key = `${STITCH_VERSION}|${fileSig(inp.insv)}|${stitchWant}`
    if (!inp.export || (madeSize && (madeSize !== stitchWant || !done('stitch', key, [out])))) {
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
        const need = 2 * statSync(inp.insv).size + 1e9,
          free = freeBytes(PART_DIR)
        if (!done('stitch', key, [out]) && free != null && free < need)
          throw new Error(
            `Not enough free space to stitch: ${gb(free)} free on ${driveOf(PART_DIR)} (the temp folder ${PART_DIR}), it needs about ${gb(need)} (twice the X5 file plus 1 GB). Nothing was written. Free space there, or in the wizard's Process step set the temp folder to a drive with more room (Change, beside Free space).`,
          )
        await videoStep('stitch', key, [out], async () => {
          log(`  stitching ${basename(inp.insv)} at ${stitchWant.toUpperCase()} with ${exe}`)
          const r = await stitch(exe, inp.insv, part(out), stitchWant, {
            onProgress: (f) => progress('stitching', f),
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
          stitchSecs = r.seconds
          log(`  stitched in ${(r.seconds / 60).toFixed(1)} min`)
        })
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
  log(`  X5 original:  ${inp.insv} (${gb(statSync(inp.insv).size)})`)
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
// Returns null when the export is still to be made in Studio.
export async function getExport(run, inp, original) {
  const { sess, cfg, flag, audit, check, head } = run
  head('Getting the stitched 360 export')
  let { stitchedBy } = await sdkStitch(run, inp)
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
  return { pe, fps, fpsStr, stitchedBy }
}
