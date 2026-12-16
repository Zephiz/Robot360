import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, renameSync, statSync, unlinkSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

// PC-local only. A reprocessed visit gets a new key, even under the same run ID.
export function mobilePath(home, source) {
  const s = statSync(source, { throwIfNoEntry: false })
  if (!s?.isFile()) return null
  const key = createHash('sha256')
    .update(JSON.stringify(['mobile-v1', resolve(source), s.size, s.mtimeMs]))
    .digest('hex')
  return join(home, 'cache', 'mobile', key + '.mp4')
}

function run(program, args) {
  return execFileSync(program, ['-v', 'error', ...args], { windowsHide: true, encoding: 'utf8' })
}

function streams(file) {
  return JSON.parse(
    run('ffprobe', [
      '-show_entries',
      'stream=codec_type,codec_name,start_time,duration,nb_frames,width,height',
      '-of',
      'json',
      file,
    ]),
  ).streams
}

// Some captures omit a packet duration near the end. Compare actual frame
// presentation timestamps, since the container duration can be one frame short.
function timestamps(file) {
  return run('ffprobe', [
    '-select_streams',
    'v:0',
    '-show_entries',
    'packet=pts_time',
    '-of',
    'default=nw=1:nk=1',
    file,
  ])
    .trim()
    .split(/\s+/)
    .map(Number)
    .sort((a, b) => a - b)
}

export function verifyTiming(source, target) {
  const original = timestamps(source)
  const encoded = timestamps(target)
  if (
    !original.length ||
    encoded.length !== original.length ||
    original.some((t, i) => !(Math.abs(t - encoded[i]) <= 0.002))
  ) {
    throw new Error('Mobile copy changed video timestamps')
  }
}

export function prepareMobile(source, target) {
  if (existsSync(target)) return false
  const before = statSync(source)
  const input = streams(source)
  const video = input.find((s) => s.codec_type === 'video')
  if (!video || video.width !== video.height * 2 || !Number(video.nb_frames)) {
    throw new Error('Expected a 2:1 panorama with frame counts')
  }
  mkdirSync(dirname(target), { recursive: true })
  const temp = target + '.' + randomUUID() + '.mp4'
  const remux = temp + '.source.mp4'
  try {
    // A truncated MP4 edit list can mark the final recorded frame for discard.
    // Remux the packets first in that case, then check against the original PTS.
    const discard = run('ffprobe', [
      '-select_streams',
      'v:0',
      '-show_entries',
      'packet=flags',
      '-of',
      'csv=p=0',
      source,
    ]).includes('D')
    if (discard)
      run('ffmpeg', [
        '-nostdin',
        '-n',
        '-i',
        source,
        '-map',
        '0:v:0',
        '-map',
        '0:a:0?',
        '-c',
        'copy',
        remux,
      ])
    run('ffmpeg', [
      '-nostdin',
      '-n',
      '-i',
      discard ? remux : source,
      '-map',
      '0:v:0',
      '-map',
      '0:a:0?',
      '-vf',
      'scale=1600:800:flags=bicubic',
      '-c:v',
      'libx264',
      '-threads',
      '6',
      '-preset',
      'veryfast',
      '-pix_fmt',
      'yuv420p',
      '-b:v',
      '1100k',
      '-maxrate',
      '1400k',
      '-bufsize',
      '1800k',
      '-g',
      '24',
      '-sc_threshold',
      '0',
      '-fps_mode',
      'passthrough',
      '-enc_time_base:v',
      '1:90000',
      '-c:a',
      'copy',
      '-map_metadata',
      '-1',
      '-movflags',
      '+faststart',
      temp,
    ])
    const output = streams(temp)
    for (const type of ['video', 'audio']) {
      const a = input.find((s) => s.codec_type === type)
      if (!a) continue
      const b = output.find((s) => s.codec_type === type)
      if (
        !b ||
        a.nb_frames !== b.nb_frames ||
        Math.abs(a.start_time - b.start_time) > 0.002 ||
        (type === 'audio' &&
          (Math.abs(a.duration - b.duration) > 0.003 || a.codec_name !== b.codec_name))
      ) {
        throw new Error('Mobile copy lost ' + type + ' sync: ' + JSON.stringify([a, b]))
      }
    }
    verifyTiming(source, temp)
    run('ffmpeg', ['-nostdin', '-xerror', '-i', temp, '-f', 'null', '-'])
    const after = statSync(source)
    if (before.size !== after.size || before.mtimeMs !== after.mtimeMs)
      throw new Error('Source changed during encoding')
    renameSync(temp, target)
    return true
  } finally {
    if (existsSync(remux)) unlinkSync(remux)
    if (existsSync(temp)) unlinkSync(temp)
  }
}
