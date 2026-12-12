import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'

export async function fixture(root, name = 'visit', large = false) {
  const dir = join(root, name),
    data = join(dir, 'viewer/data'),
    media = join(dir, 'viewer/media')
  await mkdir(data, { recursive: true })
  await mkdir(media, { recursive: true })
  const ff = (args) =>
    execFileSync('ffmpeg', ['-nostdin', '-v', 'error', ...args], { windowsHide: true })
  ff([
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=512x256:rate=10:duration=8',
    '-c:v',
    'libx264',
    '-g',
    '10',
    '-pix_fmt',
    'yuv420p',
    ...(large
      ? [
          '-b:v',
          '6M',
          '-minrate',
          '6M',
          '-maxrate',
          '6M',
          '-bufsize',
          '6M',
          '-x264-params',
          'nal-hrd=cbr',
        ]
      : []),
    join(media, 'pano_4k.mp4'),
  ])
  ff([
    '-f',
    'lavfi',
    '-i',
    'color=c=white:s=240x120',
    '-frames:v',
    '1',
    '-threads',
    '1',
    join(data, 'occ_grid.png'),
  ])
  const track = Array.from({ length: 80 }, (_, i) => [Math.min(300, 100 + 10 * i), 150, 0, -840])
  const t = {
    id: name,
    title: name,
    kind: 'Route',
    fps: 10,
    frames: 80,
    duration: 8,
    video: 'media/pano_4k.mp4',
    controller: null,
    rear: null,
    map: { png: 'data/occ_grid.png', res: 0.05, origin: [-1, -1], w: 240, h: 120 },
    rows: track.flat(),
    keyframes: track
      .filter((_, i) => i % 10 === 0)
      .map(([x, y], k) => ({ k, t: k, x: x / 100, y: y / 100, yaw: 0 })),
    events: [{ t: 2, label: 'Task point 1 reached' }],
    camera: { cz: 1.2, dfwd: 0, dleft: 0, dyaw: 0, floorZ: 0, ceilZ: 3 },
    cloud: null,
    thumbs: null,
    notes: { synthetic: true },
  }
  await writeFile(
    join(data, 'track.js'),
    '// synthetic\nwindow.TOUR = ' + JSON.stringify(t) + ';\n',
  )
  await writeFile(
    join(data, 'viewer.json'),
    JSON.stringify({ id: name, title: name, width: 512, height: 256, fps: 10 }),
  )
  await writeFile(
    join(dir, 'session.json'),
    JSON.stringify({
      name,
      site: 'training',
      floor: 'L1',
      map: 'room',
      route: 'loop',
      start: '2026-01-01T12:00',
      processed: { viewer: 'viewer' },
    }),
  )
  return { dir, t, media: join(media, 'pano_4k.mp4') }
}
