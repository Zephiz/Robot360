// The small motion and robot-body streams (read before the route is cut), the 4K playback copy and hover previews.
import os from 'node:os'
import {
  closeSync,
  mkdirSync,
  openSync,
  readSync,
  readdirSync,
  rmSync,
  statSync,
  truncateSync,
  writeSync,
} from 'node:fs'
import { join } from 'node:path'
import { clipFilter, cutInputArgs } from '../lib/cut.mjs'
import { motionFromFile, trackFile } from '../lib/bodyshift.mjs'
import { driveOf } from '../lib/paths.mjs'
import { replaceDir } from '../lib/safemove.mjs'
import {
  decodeCheck,
  encodeAndDecode,
  ffmpeg,
  holdsPackets,
  fileSig,
  log,
  probe,
  progress,
  readJson,
  verifyThumbs,
  warn,
  writeJson,
  writeThumbs,
} from '../lib/util.mjs'
import { PART_DIR, VERSION, freeBytes, gb, mb, part } from './run.mjs'

const MOTION = [192, 96],
  BAND = [960, 120]

// The parts of a joined export, turned to face the same way (process/export.mjs). from: the first frame read.
// Both give the same size and quality (VMAF 97.3 and 96.5 on a real walk). The graphics card takes a third of the time.
const NVENC =
  '-c:v h264_nvenc -preset p4 -tune hq -rc vbr -cq 26 -b:v 0 -bf 2 -spatial-aq 1 -no-scenecut 1'.split(
    ' ',
  )
const X264 = '-c:v libx264 -preset faster -crf 20 -keyint_min 15 -sc_threshold 0'.split(' ')

function turnFilter(turns, from, width) {
  return turns
    .map(({ frame, turn }, i) => {
      const px = (Math.round((turn * width) / 2) * 2) % width,
        a = Math.max(0, frame - from),
        b = (turns[i + 1]?.frame ?? Infinity) - 1 - from
      return px && b >= a
        ? `scroll=hpos=${((width - px) / width).toFixed(9)}:enable='gte(n,${a})${Number.isFinite(b) ? `*lte(n,${b})` : ''}',`
        : ''
    })
    .join('')
}
const turnKey = (turns) =>
  turns.length ? '|turned ' + turns.map((p) => `${p.frame}:${p.turn.toFixed(5)}`).join(',') : ''

// Tracking starts from one picture. When that one is a poor example (the robot was turning, or something stood in the way),
// the match settles on the floor and hardly any robot pixels are left. Two other pictures get a try then.
export async function trackBody(refF, N, track) {
  const weak = (b) => b.stablePixels < 0.05 * b.of
  let best = await track(refF)
  for (const ref of [N >> 1, 0]) {
    if (!weak(best)) break
    if (ref === refF) continue
    log(`  only ${best.stablePixels} robot pixels found: trying again from picture ${ref}`)
    const next = await track(ref)
    if (next.stablePixels > best.stablePixels) best = next
  }
  return best
}

const FRAME = { mot: MOTION[0] * MOTION[1], band: BAND[0] * BAND[1] },
  FRAME_BYTES = FRAME.mot + FRAME.band
const rawOut = (label, file) => ['-map', label, '-fps_mode', 'passthrough', '-f', 'rawvideo', file]
const movementFilter = (held, from, width, clip = '') =>
  `[0:v]${clip}${turnFilter(held, from, width)}split[b][c];[b]scale=${MOTION.join(':')}:flags=area,format=gray[m];[c]crop=iw:ih/4:0:ih*3/4,scale=${BAND.join(':')}:flags=area,format=gray[band]`

// The decode check of a new export reads every frame. The two small streams come from that same read, for all frames,
// and readMovement takes the ones it needs. One part for each stitched file, in order.
export function movementWhileChecking(run) {
  const parts = []
  let whole = true, // every part is there
    writing = 0
  const size = (f) => statSync(f, { throwIfNoEntry: false })?.size || 0
  const drop = () => {
    whole = false
    for (const p of parts.splice(0))
      for (const f of [p.mot, p.band])
        try {
          rmSync(f, { force: true, maxRetries: 5, retryDelay: 100 })
        } catch {} // still open: the next run clears the temp folder (clearOldParts)
  }
  // Without all parts none is of use. They go at once, because the stitcher may need the room.
  const dropUseless = () => {
    if (!whole && !writing) drop()
  }
  return {
    drop,
    // As decodeCheck. frames: how many of the file count. start: s, its first picture. turn: how far its picture is
    // turned. toCome: bytes that others still have to write in the temp folder.
    async check(file, { width, frames, start = 0, turn = 0, back = false, toCome = 0 }) {
      const free = freeBytes(PART_DIR),
        need = parts.reduce(
          (n, p) => n + Math.max(0, p.frames * FRAME_BYTES - size(p.mot) - size(p.band)),
          frames * FRAME_BYTES + toCome + 1e9,
        )
      if (whole && free !== null && free < need) {
        whole = false
        log('  little free space, so the movement is read later')
        dropUseless()
      }
      if (!whole) return decodeCheck(file, { back })
      const n = parts.length,
        p = {
          frames,
          start,
          mot: part(join(run.work, `motion_${n}.gray`)),
          band: part(join(run.work, `band_${n}.gray`)),
        }
      parts.push(p)
      mkdirSync(PART_DIR, { recursive: true })
      writing++
      const c = await decodeCheck(file, {
        back,
        before: ['-filter_complex', movementFilter(turn ? [{ frame: 0, turn }] : [], 0, width)],
        outputs: [...rawOut('[m]', p.mot), ...rawOut('[band]', p.band)],
      })
      writing--
      if (!c.ok) whole = false
      dropUseless()
      // a full disk fails here too, so the video alone has the last word
      return c.ok || c.stopped ? c : decodeCheck(file, { back })
    },
    // Export frames span.c0 to span.c1 (null: all) as { mot, band, at: { first, count } }, or null when they are not there.
    take(span) {
      const all = parts.reduce((n, p) => n + p.frames, 0),
        first = span?.c0 || 0,
        end = span ? span.c1 : all
      // The 4K copy is cut by time. The frames of a video that starts late count differently then.
      const late = span && parts.length === 1 && parts[0].start
      if (!whole || !all || end > all || late || !parts.every(isWhole)) {
        drop()
        return null
      }
      if (parts.length > 1)
        try {
          for (const k of ['mot', 'band']) joinRaw(parts, k)
          parts.splice(0, parts.length, { ...parts[0], frames: all, start: 0 })
        } catch (e) {
          drop()
          log(`  the movement is read again (${e.message})`)
          return null
        }
      return { ...parts[0], at: { first, count: end - first } }
    },
  }
  // The stitcher can add a frame at the end of a file, which is not in the joined export.
  function isWhole(p, _, { length }) {
    return ['mot', 'band'].every((k) => {
      const have = size(p[k]) / FRAME[k]
      return Number.isInteger(have) && (length > 1 ? have >= p.frames : have === p.frames)
    })
  }
}

// Puts the frames of all parts in the first part's file.
function joinRaw([head, ...rest], k) {
  truncateSync(head[k], head.frames * FRAME[k])
  const to = openSync(head[k], 'a'),
    buf = Buffer.allocUnsafe(16 << 20)
  try {
    for (const p of rest) {
      const from = openSync(p[k], 'r')
      try {
        for (let left = p.frames * FRAME[k]; left;) {
          const n = readSync(from, buf, 0, Math.min(left, buf.length), null)
          if (!n) throw new Error('a stream ended early')
          for (let at = 0; at < n;) at += writeSync(to, buf, at, n - at)
          left -= n
        }
      } finally {
        closeSync(from)
      }
      rmSync(p[k])
    }
  } finally {
    closeSync(to)
  }
}

// Picture movement and the robot body's direction in export frames c0 to c1 (null: all of them). The raw streams are
// 134 KB a frame, about 6 GB for 30 minutes, so they stay in the temp folder and go once they are read.
export async function readMovement(run, { inp, pe, fps, turns, span, refOf }) {
  const { work, steps, done, audit } = run
  // After a stop the robot can face any way. The body is followed in a picture turned to keep it in place.
  const held = turns.map((p) => ({ ...p, turn: p.held ?? p.turn })),
    out = join(work, 'movement.json'),
    ref = span ? `${span.c0}-${span.c1}` : 'all',
    key = `${VERSION}|body 2|${fileSig(inp.export)}${turnKey(turns)}|${ref}|${refOf(span?.c0 || 0)}|refs2`
  if (done('body_movement', key, [out])) {
    audit.reuse('movement')
    log('  already done')
    return { ...readJson(out), key }
  }
  const made = run.movement?.take(span)
  if (made) log('  read while the export was checked')
  const motRaw = made?.mot || part(join(work, 'motion.gray')),
    bandRaw = made?.band || part(join(work, 'band.gray')),
    at = made?.at || null
  mkdirSync(PART_DIR, { recursive: true })
  const need = (span ? span.c1 - span.c0 : pe.video.frames) * FRAME_BYTES + 1e9,
    free = freeBytes(PART_DIR)
  if (!made && free !== null && free < need)
    throw new Error(
      `Not enough free space: ${gb(free)} free on ${driveOf(PART_DIR)} (the temp folder), reading the movement needs about ${gb(need)}. Free space there, or set the temp folder to a drive with more room.`,
    )
  try {
    if (!made)
      await audit.time('movement decode', () =>
        ffmpeg(
          [
            ...['-y', '-threads', String(os.cpus().length)],
            ...(span ? cutInputArgs(span, fps) : []),
            ...['-i', inp.export, '-filter_complex'],
            movementFilter(held, span?.c0 || 0, pe.video.width, clipFilter(span)),
            ...rawOut('[m]', motRaw),
            ...rawOut('[band]', bandRaw),
          ],
          { total: span ? (span.c1 - span.c0) / fps : pe.duration, label: 'reading the movement' },
        ),
      )
    const frames = at?.count ?? statSync(bandRaw).size / FRAME.band
    if (!frames || (span && frames !== span.c1 - span.c0))
      throw new Error(
        `Inconsistent frame counts: ${frames} frames read from the export, expected ${span ? span.c1 - span.c0 : 'some'}.`,
      )
    const motion = motionFromFile(motRaw, MOTION[0], MOTION[1], at)
    if (motion.length !== frames)
      throw new Error('Inconsistent frame counts in the movement streams.')
    const body = await audit.time('body tracking', () =>
      trackBody(Math.min(frames - 1, refOf(span?.c0 || 0)), frames, (ref) =>
        trackFile(
          bandRaw,
          BAND[0],
          BAND[1],
          ref,
          (f) => progress('tracking the robot body', f),
          at,
        ),
      ),
    )
    body.jumps = turns
      .filter((p) => p.stop)
      .map((p) => ({ f: p.frame - (span?.c0 || 0), deg: -p.stop }))
    writeJson(out, { motion, body })
    steps.mark('body_movement', key)
    return { motion, body, key }
  } finally {
    // kept for a second look with other clocks; process-session drops them when the clocks are measured
    if (!made) for (const f of [motRaw, bandRaw]) rmSync(f, { force: true })
    // left here by versions that kept them in the session, where Google Drive uploaded them
    for (const f of ['motion_192x96.gray', 'band_960x120.gray'])
      rmSync(join(work, f), { force: true })
  }
}

// Previews normally come from the decode check of a new playback copy. ensure() makes them for a reused one.
function hoverPreviews(run, pano, fps) {
  const { viewer, steps, done, audit } = run
  const thumbsDir = join(viewer, 'data', 'thumbs'),
    thumbsMeta = join(thumbsDir, 'thumbs.json')
  const thumbsKey = () => VERSION + '|' + fileSig(pano)
  const tmpDir = part(thumbsDir)
  let thumbs
  function publishThumbs(meta) {
    thumbs = { dir: 'data/thumbs', ...meta }
    writeJson(join(tmpDir, 'thumbs.json'), thumbs)
    replaceDir(tmpDir, thumbsDir, { onRetry: (m) => log('  ' + m) })
    steps.mark('thumbs', thumbsKey())
    log('  hover previews: ' + thumbs.n + ' pictures, all checked')
  }
  async function ensure(N) {
    audit.stage('Checking or rebuilding hover previews')
    // A cached panorama can need a separate preview rebuild.
    if (!thumbs) {
      if (done('thumbs', thumbsKey(), [thumbsMeta])) {
        try {
          const meta = readJson(thumbsMeta)
          const names = new Set(readdirSync(thumbsDir))
          if (
            Number.isInteger(meta.n) &&
            meta.n > 0 &&
            meta.n <= names.size &&
            meta.n >= Math.floor((N / fps) * meta.fps) &&
            meta.dir === 'data/thumbs' &&
            Array.from({ length: meta.n }, (_, i) => String(i).padStart(5, '0') + '.jpg').every(
              (file) => names.has(file),
            )
          ) {
            audit.reuse('thumbs')
            thumbs = meta
          }
        } catch (e) {
          warn('Cannot reuse hover previews: ' + e.message)
        }
      }
      if (thumbs) {
        log('  hover previews already made (' + thumbs.n + ')')
      } else {
        try {
          publishThumbs(
            await writeThumbs(pano, tmpDir, {
              duration: N / fps,
              label: 'floor-plan hover previews',
            }),
          )
        } finally {
          rmSync(tmpDir, { recursive: true, force: true })
        }
      }
    }
    return thumbs
  }
  return { tmpDir, publishThumbs, ensure }
}

// N: how many frames the copy must have, counted when the movement was read.
export async function makePlaybackCopy(run, { inp, pe, fps, cut, turns, N }) {
  const { viewer, audit, head, videoStep } = run
  head('Making the 4K playback copy')
  const pano = join(viewer, 'media', 'pano_4k.mp4')
  const tcKey = `${VERSION}|${fileSig(inp.export)}${cut ? `|cut-v3 ${cut.c0}-${cut.c1}` : ''}${turnKey(turns)}`
  const checkFrames = (file) => {
    const frames = probe(file).video?.frames
    if (frames !== N)
      throw new Error(
        `Inconsistent frame counts (expected ${N}, video=${frames}). Retry with --redo transcode.`,
      )
  }
  const previews = hoverPreviews(run, pano, fps),
    { tmpDir } = previews
  const target = { outDir: tmpDir, duration: N / fps }
  let streamed
  const encodePano = async () => {
    const range = pe.video.range === 'tv' ? 'tv' : 'full'
    // -fps_mode passthrough on rawvideo prevents FFmpeg 7/8 from resampling filtered 24 fps streams to default 25 fps CFR
    const encode = async (codec) =>
      (streamed = await encodeAndDecode(
        [
          ...['-y', '-threads', String(os.cpus().length)],
          ...(cut ? cutInputArgs(cut, fps) : []),
          ...['-i', inp.export, '-filter_complex'],
          `[0:v]${clipFilter(cut)}${turnFilter(turns, cut?.c0 || 0, pe.video.width)}scale=3840:1920:flags=bicubic:in_range=${range}:out_range=tv,format=yuv420p[v4k]`,
          ...['-map', '[v4k]', '-map', '0:a:0?', '-fps_mode', 'passthrough', ...codec],
          ...[
            '-profile:v',
            'high',
            '-level',
            '5.1',
            '-g',
            '15',
            '-c:a',
            'copy',
            '-color_range',
            'tv',
          ],
        ],
        part(pano),
        {
          total: cut ? cut.to - cut.from : pe.duration,
          label: 'making the 4K copy',
          previews: target,
        },
      ))
    try {
      await encode(NVENC)
    } catch {
      log('  the graphics card could not make the 4K copy, so the processor does (slower)')
      await encode(X264)
    }
    checkFrames(part(pano))
  }
  // Only publish after the full decode and all JPEGs pass. On a retry with
  // cached video, the normal preview step below still handles missing previews.
  let prepared
  try {
    await videoStep('transcode', tcKey, [pano], encodePano, async (file) => {
      // decoded while it was made; the file only has to hold the same pictures
      const result =
        streamed.ok && (await holdsPackets(file, streamed.packets))
          ? streamed
          : await decodeCheck(file, { previews: target })
      if (result !== streamed)
        log(
          `  not decoded while it was made${streamed.first ? ` (${streamed.first})` : ''}, so it was read again`,
        )
      if (result.ok) prepared = await verifyThumbs(target)
      return result
    })
    if (prepared) previews.publishThumbs(prepared)
  } finally {
    rmSync(tmpDir, { recursive: true, force: true })
  }
  checkFrames(pano)
  Object.assign(audit.data.counts, {
    frames: N,
    fps,
    panoBytes: statSync(pano).size,
  })
  log(`  ${N} frames (${(N / fps).toFixed(2)} s); 4K copy ${mb(statSync(pano).size)}`)
  return { pano, tcKey, N, previews }
}
