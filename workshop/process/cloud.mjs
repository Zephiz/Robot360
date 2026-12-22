// Stage 10: the lidar cloud for the viewer, the full-detail LAS and the edges the ruler snaps to.
import { mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { packForViewer } from '../lib/calib.mjs'
import { edgesDoc, findEdges, readCloudBin } from '../lib/edges.mjs'
import { checkLas, writeLas } from '../lib/las.mjs'
import { fileSig, log, warn, writeJson } from '../lib/util.mjs'
import { PART_DIR, VERSION, commit, mb, part } from './run.mjs'

export function writeCloud(run, { map, fit, track, pcd, fc, N }) {
  const { viewer, steps, done, audit } = run
  audit.stage('Packing the viewer point cloud')
  const cloudOut = join(viewer, 'data', 'cloud.bin'),
    cloudKey = `${VERSION}|${fileSig(map.cloud)}|${fit.D.toFixed(2)}|${N}`
  if (done('cloud', cloudKey, [cloudOut])) {
    audit.reuse('cloud')
    log('  viewer cloud already packed')
  } else {
    const path = []
    for (let f = 0; f < N; f += 15) path.push([track.rows[f][0], track.rows[f][1]])
    const pk = packForViewer(pcd.xyz, path, 45, 0.03)
    if (!pk.data.length || pk.data.length % 3) throw new Error('Invalid packed cloud')
    mkdirSync(PART_DIR, { recursive: true })
    writeFileSync(
      part(cloudOut),
      Buffer.from(pk.data.buffer, pk.data.byteOffset, pk.data.byteLength),
    )
    commit(cloudOut)
    log(
      `  viewer cloud: ${pk.data.length / 3} points within 45 m of the path, ${mb(pk.data.byteLength)}${pk.clipped ? ` (${pk.clipped} points beyond 327 m left out)` : ''}${pk.far ? `; ${((pk.far / pcd.n) * 100).toFixed(1)} % of the map lies further away and is only in the LAS export` : ''}`,
    )
    steps.mark('cloud', cloudKey)
  }
  // every point of the map cloud as LAS, for measuring at full detail in CloudCompare (the viewer's cloud is on a 3 cm grid)
  audit.stage('Writing full resolution LAS')
  const lasOut = join(viewer, 'data', 'cloud_full.las'),
    lasKey = `${VERSION}|${fileSig(map.cloud)}`
  if (done('cloud_las', lasKey, [lasOut])) {
    audit.reuse('cloud_las')
    log('  LAS export already written')
  } else {
    mkdirSync(PART_DIR, { recursive: true })
    writeLas(part(lasOut), pcd)
    const c = checkLas(part(lasOut))
    if (c.n !== pcd.n) throw new Error(`LAS export holds ${c.n} of ${pcd.n} points`)
    commit(lasOut)
    steps.mark('cloud_las', lasKey)
    log(
      `  LAS export: all ${c.n} points, ${mb(statSync(lasOut).size)}, read back OK (data/cloud_full.las)`,
    )
  }
  // the edges the ruler snaps to (corners, door and opening frames, wall-floor / ceiling lines, top edges), from the web
  // cloud with the viewer's own code (viewer-template/edges-core.js); older runs work them out in the browser
  audit.stage('Finding measurement edges')
  const edgesOut = join(viewer, 'data', 'edges.json'),
    edgesKey = `${cloudKey}|edges3|${fc.floorZ}|${fc.ceilZ}`
  if (done('edges', edgesKey, [edgesOut])) {
    audit.reuse('edges')
    log('  edges for the ruler already found')
  } else {
    try {
      const fz = { floorZ: fc.floorZ, ceilZ: fc.ceilZ },
        res = findEdges(readCloudBin(cloudOut), fz)
      if (!res) throw new Error('no wall points between floor and ceiling')
      const d = edgesDoc(res, fz)
      writeJson(edgesOut, d)
      steps.mark('edges', edgesKey)
      log(
        `  edges for the ruler: ${d.walls} walls, ${d.corners} corners, ${d.openings.length} doors / openings, ${d.lines.length} edges (${(d.ms / 1000).toFixed(1)} s)`,
      )
    } catch (e) {
      warn(`  edges for the ruler not found (${e.message}): the viewer works them out itself`)
      rmSync(edgesOut, { force: true })
    }
  }
  return { cloudOut, lasOut, edgesOut }
}
