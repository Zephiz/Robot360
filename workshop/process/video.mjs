// Stage 5: the 4K playback copy, the small motion and robot-body streams made with it, and hover previews.
import os from 'node:os'
import { readdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { clipFilter, cutInputArgs } from '../lib/cut.mjs'
import { replaceDir } from '../lib/safemove.mjs'
import {
  decodeCheck,
  ffmpeg,
  fileSig,
  log,
  probe,
  readJson,
  verifyThumbs,
  warn,
  writeJson,
  writeThumbs,
} from '../lib/util.mjs'
import { VERSION, mb, part } from './run.mjs'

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

export async function makePlaybackCopy(run, { inp, pe, fps, cut }) {
  const { viewer, work, audit, head, videoStep } = run
  head('Making the 4K playback copy')
  const pano = join(viewer, 'media', 'pano_4k.mp4'),
    motRaw = join(work, 'motion_192x96.gray'),
    bandRaw = join(work, 'band_960x120.gray')
  const tcKey = `${VERSION}|${fileSig(inp.export)}${cut ? `|cut-v3 ${cut.c0}-${cut.c1}` : ''}`
  const checkCutCounts = (pFile, mFile, bFile) => {
    const bN = statSync(bFile).size / (960 * 120)
    const mSize = statSync(mFile).size
    const vN = probe(pFile).video?.frames
    if (
      !Number.isInteger(bN) ||
      !bN ||
      (cut && bN !== cut.c1 - cut.c0) ||
      vN !== bN ||
      mSize !== bN * 192 * 96
    ) {
      throw new Error(
        'Inconsistent frame counts (expected ' +
          (cut ? cut.c1 - cut.c0 : 'matching streams') +
          ', video=' +
          vN +
          ', band=' +
          bN +
          ', motion=' +
          mSize / (192 * 96) +
          '). Retry with --redo transcode.',
      )
    }
    return bN
  }
  const previews = hoverPreviews(run, pano, fps),
    { tmpDir } = previews
  let encodedFrames
  const encodePano = async () => {
    const range = pe.video.range === 'tv' ? 'tv' : 'full'
    // -fps_mode passthrough on rawvideo prevents FFmpeg 7/8 from resampling filtered 24 fps streams to default 25 fps CFR
    await ffmpeg(
      [
        '-y',
        '-threads',
        String(os.cpus().length),
        ...(cut ? cutInputArgs(cut, fps) : []),
        '-i',
        inp.export,
        '-filter_complex',
        `[0:v]${clipFilter(cut)}split=3[a][b][c];[a]scale=3840:1920:flags=bicubic:in_range=${range}:out_range=tv,format=yuv420p[v4k];[b]scale=192:96:flags=area,format=gray[m];[c]crop=iw:ih/4:0:ih*3/4,scale=960:120:flags=area,format=gray[band]`,
        '-map',
        '[v4k]',
        '-map',
        '0:a:0?',
        '-fps_mode',
        'passthrough',
        '-c:v',
        'libx264',
        '-preset',
        'faster',
        '-crf',
        '20',
        '-profile:v',
        'high',
        '-level',
        '5.1',
        '-g',
        '15',
        '-keyint_min',
        '15',
        '-sc_threshold',
        '0',
        '-c:a',
        'copy',
        '-movflags',
        '+faststart',
        '-color_range',
        'tv',
        part(pano),
        '-map',
        '[m]',
        '-fps_mode',
        'passthrough',
        '-f',
        'rawvideo',
        part(motRaw),
        '-map',
        '[band]',
        '-fps_mode',
        'passthrough',
        '-f',
        'rawvideo',
        part(bandRaw),
      ],
      { total: cut ? cut.to - cut.from : pe.duration, label: 'making the 4K copy' },
    )
    encodedFrames = checkCutCounts(part(pano), part(motRaw), part(bandRaw))
  }
  // Only publish after the full decode and all JPEGs pass. On a retry with
  // cached video, the normal preview step below still handles missing previews.
  let prepared
  try {
    await videoStep('transcode', tcKey, [pano, motRaw, bandRaw], encodePano, async (file) => {
      const target = { outDir: tmpDir, duration: encodedFrames / fps }
      const result = await decodeCheck(file, { previews: target })
      if (result.ok) prepared = await verifyThumbs(target)
      return result
    })
    if (prepared) previews.publishThumbs(prepared)
  } finally {
    rmSync(tmpDir, { recursive: true, force: true })
  }
  const N = checkCutCounts(pano, motRaw, bandRaw)
  Object.assign(audit.data.counts, {
    frames: N,
    fps,
    panoBytes: statSync(pano).size,
    motionBytes: statSync(motRaw).size,
    bandBytes: statSync(bandRaw).size,
  })
  log(`  ${N} frames (${(N / fps).toFixed(2)} s); 4K copy ${mb(statSync(pano).size)}`)
  return { pano, motRaw, bandRaw, tcKey, N, previews }
}
