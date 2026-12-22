// Stage 10: where the X5 sits on the robot and which way it looks in each frame, both fitted to the lidar map.
import { existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { calibrate, floorCeil, readPcd, smoothYaw, spreadOut, voxel } from '../lib/calib.mjs'
import { EDGE_MIN_SHARP, edgeAlignSummary, edgeOverlay } from '../lib/edgealign.mjs'
import { readCloudBin } from '../lib/edges.mjs'
import { MOUNT_FILE, MOUNT_SEED } from '../lib/paths.mjs'
import { inPool } from '../lib/pool.mjs'
import { steadyCameraDirection } from '../lib/track.mjs'
import {
  ffBuffer,
  fileSig,
  keyFrames,
  log,
  progress,
  readJson,
  saveImage,
  wrap180,
  writeJson,
} from '../lib/util.mjs'
import { VERSION, fmtT } from './run.mjs'

// The playback copy has a key frame every 15 frames, and only those are decoded for the two checks below.
const STEP = 15
async function* checkFrames(pano, w, h, N, extra) {
  let f = 0
  for await (const gray of keyFrames(pano, w, h)) {
    if (f < N) yield { f, gray, ...extra(f) }
    f += STEP
  }
  if (f / STEP !== Math.ceil(N / STEP))
    throw new Error(
      `The playback copy has ${f / STEP} key frames, expected ${Math.ceil(N / STEP)}. Retry with --redo transcode.`,
    )
}

const DEFAULT_MOUNT = { cz: 0.6, dfwd: 0, dleft: 0 }

export async function fitCamera(
  run,
  { map, fit, track, heading, sm, pano, tcKey, bodyKey, N, fps, Ef, G },
) {
  const { id, work, qa, steps, done, audit, check, images, head } = run
  head('Fitting the camera position to the lidar map')
  const pcd = readPcd(map.cloud),
    fc = floorCeil(pcd.xyz)
  writeJson(join(qa, 'cloud.json'), pcd.qa)
  check(
    'Lidar integrity',
    pcd.qa.atOrigin > pcd.n * 0.01 || pcd.qa.span.includes(0) ? 'warn' : 'ok',
    pcd.n + ' finite points',
    'Extent in metres ' +
      pcd.qa.span.map((v) => v.toFixed(2)).join(' × ') +
      '. Points at origin ' +
      pcd.qa.atOrigin +
      '.',
  )
  log(`  ${pcd.n} lidar points; floor at ${fc.floorZ} m, ceiling at ${fc.ceilZ} m (lidar height)`)
  const prior = existsSync(MOUNT_FILE)
    ? readJson(MOUNT_FILE)
    : existsSync(MOUNT_SEED)
      ? readJson(MOUNT_SEED)
      : DEFAULT_MOUNT
  const calFile = join(work, 'calib.json'),
    calKey = `${VERSION}${N / fps > 300 ? '|places' : ''}|${tcKey}|${fileSig(map.cloud)}|${fit.D.toFixed(3)}|${Ef}|${G}|${bodyKey}|${JSON.stringify([prior.cz, prior.dfwd, prior.dleft])}`
  let cal
  if (done('calib', calKey, [calFile])) {
    audit.reuse('calib')
    cal = readJson(calFile)
    log('  already done')
  } else {
    const t0 = Date.now(),
      rate = (i) =>
        (Math.abs(heading[Math.min(N - 1, i + 15)] - heading[Math.max(0, i - 15)]) * fps) / 30
    const kt0 = track.keyframes[0].t + 2,
      kt1 = track.keyframes.at(-1).t - 1,
      // over 5 minutes: a look every 2 s, of which the 24 most different places are used
      long = kt1 - kt0 > 300,
      looks = long ? Math.floor((kt1 - kt0) / 2) : 12
    let picks = []
    for (let j = 0; j < looks; j++) {
      const tc = kt0 + ((kt1 - kt0) * (j + 0.5)) / looks
      let best = null
      for (let dt = -1.5; dt <= 1.5; dt += 0.1) {
        const f = Math.round((tc + dt) * fps)
        if (f >= 0 && f < N && (!best || rate(f) < best.r)) best = { f, r: rate(f) }
      }
      if (best && !picks.some((p) => Math.abs(p.f - best.f) < fps)) picks.push(best)
    }
    if (long)
      picks = spreadOut(
        picks.map(({ f }) => ({ f, x: track.rows[f][0], y: track.rows[f][1], h: heading[f] })),
        24,
      )
    const frames = picks.map(({ f }, i) => {
      progress('reading frames', (i + 1) / picks.length)
      return {
        f,
        gray: ffBuffer([
          '-ss',
          ((f + 0.5) / fps).toFixed(4),
          '-i',
          pano,
          '-frames:v',
          '1',
          '-vf',
          'scale=1024:512:flags=area,format=gray',
          '-f',
          'rawvideo',
        ]),
        r: { x: track.rows[f][0], y: track.rows[f][1], h: heading[f], fwd: sm[f] },
      }
    })
    const c = await calibrate({
      cloud: voxel(pcd.xyz, 0.04),
      frames,
      floorZ: fc.floorZ,
      ceilZ: fc.ceilZ,
      prior,
      log,
    })
    for (const [j, k] of [0, 4, 7, 10].filter((k) => k < frames.length).entries())
      saveImage(join(qa, `align_${j + 1}.jpg`), c.W, c.H, c.overlay(k), 3)
    cal = {
      ...c.q,
      score: c.score,
      perFrame: c.perFrame,
      yawSearch: c.yawSearch,
      heightCheck: c.heightCheck,
      frames: picks.map((p) => p.f),
      overlays: [0, 4, 7, 10].filter((k) => k < frames.length).map((k) => picks[k].f),
    }
    writeJson(calFile, cal)
    steps.mark('calib', calKey)
    log(`  took ${((Date.now() - t0) / 60000).toFixed(1)} min`)
  }
  const camera = {
    mountYaw: cal.dyaw,
    cz: cal.cz,
    dfwd: cal.dfwd,
    dleft: cal.dleft,
    floorZ: fc.floorZ,
    ceilZ: fc.ceilZ,
  }
  const camHeight = cal.cz - fc.floorZ
  log(
    `  camera ${camHeight.toFixed(2)} m above the floor, ${cal.dfwd.toFixed(2)} m ahead, ${(-cal.dleft).toFixed(2)} m right of the lidar; robot forward at ${wrap180(cal.dyaw).toFixed(1)} deg in the reference frame`,
  )
  const ys = cal.yawSearch
  check(
    'Camera direction fit',
    ys.ratio >= 1.5 ? 'ok' : ys.ratio >= 1.2 ? 'warn' : 'fail',
    `best direction ${ys.ratio.toFixed(1)}x clearer than the next (${wrap180(ys.secondYaw - ys.yaw).toFixed(0)} deg away)`,
    'Lidar edges rendered from the camera position compared with edges in 12 to 24 frames, all the way round. Red lines in the pictures should sit on the real edges.',
  )
  const hOk = camHeight > 0.6 && camHeight < 2.0
  check(
    'Camera height',
    hOk ? 'ok' : 'warn',
    `${camHeight.toFixed(2)} m above the floor`,
    'Should match where the X5 is mounted on the robot.',
  )
  if (hOk && ys.ratio >= 1.5)
    writeJson(MOUNT_FILE, {
      cz: cal.cz,
      dfwd: cal.dfwd,
      dleft: cal.dleft,
      from: id,
      at: new Date().toISOString(),
    })
  // heading check against the map every 0.5 s: the mount fit is one number for the whole run, but the X5's direction
  // lock and the robot heading wander a few degrees (2-5 deg near the fire-exit wall), which moves a click
  // 20-40 cm sideways at 6 m and makes measurements slip onto nearer surfaces
  audit.stage('Checking camera heading')
  const yawFile = join(work, 'yawfix.json'),
    yawKey = `${VERSION}|${calKey}|${cal.cz}|${cal.dfwd}|${cal.dleft}|${cal.dyaw}`
  let yawS
  if (done('yawfix', yawKey, [yawFile])) {
    audit.reuse('yawfix')
    yawS = readJson(yawFile)
    log('  heading check already done')
  } else {
    const t0 = Date.now(),
      { cz, dfwd, dleft, dyaw } = cal,
      { floorZ, ceilZ } = fc
    const found = await inPool(
      'heading',
      { cloud: voxel(pcd.xyz, 0.04), floorZ, ceilZ, q: { cz, dfwd, dleft, dyaw }, maxDeg: 8 },
      checkFrames(pano, 1024, 512, N, (f) => ({
        r: { x: track.rows[f][0], y: track.rows[f][1], h: heading[f], fwd: sm[f] },
      })),
      (n) => progress('heading check', n / Math.ceil(N / STEP)),
    )
    yawS = found.map((s) => ({
      ...s,
      deg: +s.deg.toFixed(2),
      gain: +s.gain.toFixed(3),
      sharp: +s.sharp.toFixed(3),
    }))
    writeJson(yawFile, yawS)
    steps.mark('yawfix', yawKey)
    log(`  heading check: ${yawS.length} frames in ${((Date.now() - t0) / 1000).toFixed(0)} s`)
  }
  const yf = smoothYaw(yawS, N, fps)
  let yss = 0,
    ymx = 0
  for (const v of yf.corr) {
    yss += v * v
    ymx = Math.max(ymx, Math.abs(v))
  }
  const yrms = Math.sqrt(yss / N),
    yshare = yf.used / Math.max(1, yawS.length)
  log(
    `  heading corrected to the map: ${yrms.toFixed(1)} deg rms, max ${ymx.toFixed(1)} deg (${yf.used} of ${yawS.length} checks clear)`,
  )
  check(
    'Heading matches the map',
    yshare >= 0.5 && ymx <= 8 ? 'ok' : 'warn',
    `corrected by ${yrms.toFixed(1)} deg rms (max ${ymx.toFixed(1)}), ${Math.round(yshare * 100)}% of checks clear`,
    'Every half second the lidar edges are matched with the picture, turning only. Clicks and notes land where the picture shows them.',
  )
  const fwd0 = Array.from(sm, (v, i) => v + cal.dyaw + yf.corr[i])
  // camera direction wobble (lib/track.mjs steadyCameraDirection): smoothed over 1 s when the stitch holds the picture
  // still in the building, before the edge alignment measures what is left
  const sd = steadyCameraDirection(fwd0, heading, fps),
    fwd = sd.fwd
  log(
    sd.smoothed
      ? `  camera direction steadied: ${sd.wobble.toFixed(2)} deg rms of step wobble removed (the picture holds still: turns with the robot ${sd.share.toFixed(2)})`
      : `  camera direction kept frame by frame (the picture turns with the robot: ${sd.share.toFixed(2)})`,
  )
  images.push(
    ...(cal.overlays || []).map((f, j) => ({
      src: `align_${j + 1}.jpg`,
      wide: true,
      caption: `Frame at ${fmtT(f / fps)}: red = edges of the lidar map drawn from where the camera is calculated to be. They should sit on walls, doors and floor edges.`,
    })),
  )
  return { pcd, fc, cal, camera, camHeight, yawKey, yf, sd, fwd }
}

// fine heading alignment to the building edges (lib/edgealign.mjs): corners, door frames and wall-floor lines from
// edges.json drawn into this run's own frames at 2048 px every 0.5 s and slid sideways to where they sit on the picture's
// edges. Measured per frame on every run, never a fixed number; added on top of the heading check above.
// Turns fwd in place.
export async function alignToEdges(
  run,
  { track, heading, fwd, cal, sd, yf, yawKey, pano, cloudOut, edgesOut, N, fps, fpsStr },
) {
  const { work, qa, steps, done, audit, check, images } = run
  audit.stage('Checking alignment against video')
  const alignFile = join(work, 'edgealign.json')
  if (existsSync(edgesOut)) {
    const alignKey = `${VERSION}|${yawKey}|${fileSig(edgesOut)}|${N}|steady${sd.smoothed ? 1 : 0}`,
      AW = 2048,
      AH = 1024
    const camOf = (f) => {
      const h = heading[f],
        c = Math.cos((h * Math.PI) / 180),
        s = Math.sin((h * Math.PI) / 180)
      return {
        x: track.rows[f][0] + cal.dfwd * c - cal.dleft * s,
        y: track.rows[f][1] + cal.dfwd * s + cal.dleft * c,
        z: cal.cz,
        F: fwd[f] + h,
      }
    }
    let ea
    if (done('edgealign', alignKey, [alignFile])) {
      audit.reuse('edgealign')
      ea = readJson(alignFile)
      log('  edge alignment already done')
    } else {
      const t0 = Date.now(),
        lines = readJson(edgesOut).lines,
        ci = readCloudBin(cloudOut),
        cloudM = new Float32Array(ci.length)
      for (let i = 0; i < ci.length; i++) cloudM[i] = ci[i] / 100
      const samples = await inPool(
        'edges',
        { lines, cloud: cloudM, W: AW, H: AH, maxDeg: 4 },
        checkFrames(pano, AW, AH, N, (f) => ({ cam: camOf(f) })),
        (n) => progress('edge alignment', n / Math.ceil(N / STEP)),
      )
      ea = {
        samples: samples.map((s) => ({
          ...s,
          deg: +s.deg.toFixed(3),
          sharp: +s.sharp.toFixed(3),
          gain: +s.gain.toFixed(3),
          s0: +s.s0.toFixed(3),
          s1: +s.s1.toFixed(3),
        })),
      }
      writeJson(alignFile, ea)
      steps.mark('edgealign', alignKey)
      log(
        `  edge alignment: ${samples.length} frames in ${((Date.now() - t0) / 1000).toFixed(0)} s`,
      )
    }
    const ef = smoothYaw(ea.samples, N, fps, { minSharp: EDGE_MIN_SHARP })
    for (let i = 0; i < N; i++) fwd[i] += ef.corr[i]
    const sum = edgeAlignSummary(ef.corr, ea.samples, ef.used, yf.corr)
    log(`  heading fine-aligned to the building edges: ${sum.text}`)
    check(
      'Picture lined up with the building edges',
      sum.share >= 0.3 ? 'ok' : 'warn',
      sum.text,
      'Corners, door frames and wall-floor lines of the lidar map drawn into the video every half second and slid sideways to where the picture shows them. The correction is measured on this run, frame by frame.',
    )
    if (ea.samples.length) {
      const best = ea.samples
        .filter((s) => s.sharp >= EDGE_MIN_SHARP && !s.atEdge)
        .sort((a, b) => Math.abs(ef.corr[b.f]) - Math.abs(ef.corr[a.f]))[0]
      if (best) {
        const g = ffBuffer([
          '-ss',
          ((best.f + 0.5) / fps).toFixed(4),
          '-i',
          pano,
          '-frames:v',
          '1',
          '-vf',
          `scale=${AW}:${AH}:flags=area,format=gray`,
          '-f',
          'rawvideo',
        ])
        const lines = readJson(edgesOut).lines,
          ci = readCloudBin(cloudOut),
          cloudM = Float32Array.from(ci, (v) => v / 100),
          cam = camOf(best.f)
        saveImage(
          join(qa, 'edge_align_before.jpg'),
          AW,
          AH,
          edgeOverlay(g, AW, AH, lines, cloudM, { ...cam, F: cam.F - ef.corr[best.f] }),
          3,
        )
        saveImage(
          join(qa, 'edge_align_after.jpg'),
          AW,
          AH,
          edgeOverlay(g, AW, AH, lines, cloudM, cam, [40, 220, 40]),
          3,
        )
        images.push(
          {
            src: 'edge_align_before.jpg',
            wide: true,
            caption: `Frame at ${fmtT(best.f / fps)} before the edge alignment: red = building edges from the lidar map.`,
          },
          {
            src: 'edge_align_after.jpg',
            wide: true,
            caption: `The same frame after it (turned ${ef.corr[best.f] >= 0 ? '+' : ''}${ef.corr[best.f].toFixed(2)} deg): green should sit on the corners, door frames and wall-floor lines.`,
          },
        )
      }
    }
  } else rmSync(alignFile, { force: true })
}
