import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { check } from './track.mjs'

export function command(exe, args, signal, consume) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted()
    const proc = spawn(exe, args, { windowsHide: true, signal, stdio: ['ignore', 'pipe', 'pipe'] })
    let error,
      output = '',
      warnings = false
    proc.on('error', (err) => {
      error = err
    })
    proc.stderr.on('data', () => {
      warnings = true
    })
    const lines = createInterface({ input: proc.stdout })
    lines.on('line', (line) => {
      if (error) return
      try {
        if (consume) consume(line)
        else {
          check(output.length + line.length < 65536, 'Unexpected media metadata.')
          output += line
        }
      } catch (err) {
        error = err
        proc.kill()
      }
    })
    proc.once('close', (code) => {
      if (error) reject(error)
      else if (code !== 0 || warnings)
        reject(
          new Error(`${exe} could not read the full video. Check the file and codec installation.`),
        )
      else resolve(output)
    })
  })
}

export async function probe(file, signal) {
  const result = JSON.parse(
    await command(
      'ffprobe',
      [
        '-v',
        'error',
        '-protocol_whitelist',
        'file',
        '-f',
        'mov',
        '-select_streams',
        'v:0',
        '-show_entries',
        'stream=codec_name,pix_fmt,width,height,avg_frame_rate,nb_frames,duration:stream_side_data=rotation',
        '-of',
        'json',
        file,
      ],
      signal,
    ),
  )
  const s = result.streams[0]
  check(
    s?.codec_name === 'h264' && ['yuv420p', 'yuvj420p'].includes(s.pix_fmt),
    'Export a browser-compatible H.264 MP4 in 8-bit 4:2:0.',
  )
  check(
    s.width === s.height * 2 && s.width <= 4096 && !s.side_data_list?.some((e) => e.rotation),
    'Use an upright 2:1 equirectangular video up to 4096 pixels wide.',
  )
  const [a, b] = s.avg_frame_rate.split('/').map(Number),
    fps = a / b,
    frames = Number(s.nb_frames)
  check(
    fps >= 1 &&
      fps <= 60.01 &&
      Number.isSafeInteger(frames) &&
      frames > 0 &&
      frames <= 216000 &&
      Math.abs(Number(s.duration) * fps - frames) < 0.5,
    'Use a constant rate of 1–60 fps and at most 216000 frames.',
  )
  return { width: s.width, height: s.height, frames, fps, duration: frames / fps }
}

export async function verifyVideo(file, video, signal, progress) {
  let n = 0
  await command(
    'ffprobe',
    [
      '-v',
      'error',
      '-protocol_whitelist',
      'file',
      '-f',
      'mov',
      '-select_streams',
      'v:0',
      '-show_frames',
      '-show_entries',
      'frame=best_effort_timestamp_time',
      '-of',
      'default=noprint_wrappers=1',
      file,
    ],
    signal,
    (line) => {
      if (!line.startsWith('best_effort_timestamp_time=')) return
      const t = Number(line.split('=')[1])
      check(
        Math.abs(t * video.fps - n) < 0.2,
        'Frame clock gap or drift. Export at a constant frame rate starting at zero.',
      )
      if (++n % 10 === 0) progress(n / video.frames)
    },
  )
  check(n === video.frames, 'Frame loss during decode. Recopy the complete recording.')
}

export async function still(file, seconds, destination, signal) {
  await command(
    'ffmpeg',
    [
      '-nostdin',
      '-v',
      'error',
      '-protocol_whitelist',
      'file',
      '-f',
      'mov',
      '-ss',
      String(seconds),
      '-i',
      file,
      '-map',
      '0:v:0',
      '-frames:v',
      '1',
      '-vf',
      'scale=min(1920\\,iw):-2',
      '-q:v',
      '3',
      '-update',
      '1',
      '-y',
      destination,
    ],
    signal,
  )
}
