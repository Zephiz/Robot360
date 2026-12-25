// Full-size and small pictures cut from a run's export or video, kept in this computer's cache.
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, renameSync, statSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { appHome } from '../viewer-template/feedback-store.mjs'
import { turnPart } from '../viewer-template/preview.mjs'

function flat({ lon, pitch, fov }, w) {
  const up = (2 * Math.atan((Math.tan((fov * Math.PI) / 360) * 5) / 8) * 180) / Math.PI
  return `v360=e:flat:yaw=${lon}:pitch=${pitch}:h_fov=${fov}:v_fov=${up.toFixed(2)}:w=${w}:h=${Math.round((w * 5) / 16) * 2},`
}

/** @param {string} siteDir @param {(id: string) => any} findRun */
export function stillStore(siteDir, findRun) {
  const CACHE = join(
    appHome(),
    'cache',
    'stills',
    'site_' + createHash('sha1').update(siteDir).digest('hex').slice(0, 10),
  )
  mkdirSync(CACHE, { recursive: true })
  const jobs = new Map()
  let running = 0
  const queue = []
  // look: { lon, pitch, fov } for a flat picture, w by 5/8 w, of one direction instead of the whole turn
  function extract(run, f, w, preferVideo = false, look = null) {
    // -> Promise<file>; at most 2 ffmpeg at a time, the same request shared
    const r = findRun(run),
      src = (preferVideo && r.src.video) || r.src.master || r.src.video
    if (!src) return Promise.reject(new Error('no export or video for ' + run))
    const F0 = src === r.src.master ? r.vj.masterFrame0 || 0 : 0 // a run cut to its route: viewer frame f = export frame f + F0
    if (w && (!Number.isSafeInteger(w) || w < 1 || w > 7680))
      return Promise.reject(new Error('Invalid still width'))
    const key = `${createHash('sha1')
        .update(`${src}|${statSync(src).size}|${statSync(src).mtimeMs}`)
        .digest('hex')
        .slice(
          0,
          10,
        )}_${f + F0}_${w || 'full'}${look ? `_${look.lon}_${look.pitch}_${look.fov}` : ''}`,
      out = join(CACHE, key + '.jpg')
    if (existsSync(out)) return Promise.resolve(out)
    if (jobs.has(key)) return jobs.get(key)
    if (queue.length >= 12) return Promise.reject(new Error('Still queue full. Try again.'))
    const fps = src === r.src.video ? r.T.fps : r.vj.fps || r.T.fps,
      ss = Math.max(0, (f + F0 - 0.3) / fps).toFixed(4)
    const vf =
      (src === r.src.master ? turnPart(r.vj.masterParts, f + F0, r.vj.width) : '') +
      (look ? flat(look, w) : w ? `scale=${w}:-2,` : '') +
      'scale=in_color_matrix=bt709:out_color_matrix=bt601:in_range=full:out_range=full,format=yuvj420p'
    const p = new Promise((resolve, reject) => {
      const go = () => {
        running++
        const tmp = out + '.part.jpg'
        const proc = spawn(
          'ffmpeg',
          [
            '-v',
            'error',
            '-y',
            '-ss',
            ss,
            '-i',
            src,
            '-frames:v',
            '1',
            '-vf',
            vf,
            '-q:v',
            w ? '5' : '3',
            tmp,
          ],
          { windowsHide: true },
        )
        proc.stderr.resume()
        proc.once('error', reject)
        proc.on('close', (code) => {
          running--
          jobs.delete(key)
          if (queue.length) queue.shift()()
          if (code !== 0 || !existsSync(tmp)) return reject(new Error('decode failed'))
          try {
            renameSync(tmp, out)
            prune()
            resolve(out)
          } catch (e) {
            reject(e)
          }
        })
      }
      running < 2 ? go() : queue.push(go)
    })
    jobs.set(key, p)
    return p
  }
  function prune() {
    const files = readdirSync(CACHE)
      .filter((n) => n.endsWith('.jpg') && !n.includes('.part'))
      .map((n) => ({ n, t: statSync(join(CACHE, n)).mtimeMs }))
      .sort((a, b) => b.t - a.t)
    for (const { n } of files.slice(400))
      try {
        unlinkSync(join(CACHE, n))
      } catch {}
  }
  return extract
}
