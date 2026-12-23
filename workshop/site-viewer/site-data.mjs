// The open site: its runs, issues and saved names, reloaded when Process or the other computer publishes a new index.
// Handlers read state.site and state.runs when they need them, because a reload replaces both.
import { existsSync, statSync } from 'node:fs'
import { join, sep } from 'node:path'
import { validName } from '../../core/inspections.mjs'
import { buildSiteBeside } from '../lib/build-site.mjs'
import * as gentle from '../lib/gentle.mjs'
import { linkBetween } from '../lib/mapframe.mjs'
import { SESSIONS, SITES, shared } from '../lib/paths.mjs'
import {
  applyCameraHeight,
  camAt,
  findStillSource,
  issueInRun,
  issueOnMap,
  issueSummary,
  loadIssues,
  mapOfRun,
  parseTour,
  roomsForRun,
  routeStops,
  writeJsonAtomic,
} from '../lib/site.mjs'
import { APP } from '../viewer-template/feedback-store.mjs'

export function openSite(id) {
  let SITE = id,
    SDIR = SITE ? join(SITES, SITE) : SITES
  let site = null,
    runs = new Map(),
    indexTime = 0 // run id -> { R, dir, viewer, T, src }
  // One load at a time. The site and its runs are replaced together at the end, so a request meanwhile sees the last ones.
  let loading = Promise.resolve()
  const load = (build = true) => {
    const next = loading.then(() => reload(build))
    loading = next.catch(() => {})
    return next
  }
  const indexOf = () => gentle.infoOrNull(join(SDIR, 'site.json')).then((i) => (i ? i.mtimeMs : 0))
  async function readRun(R) {
    if (!validName(R.id)) throw new Error('Invalid run id.')
    const dir = join(SESSIONS, R.id),
      viewer = join(dir, 'viewer'),
      track = join(viewer, 'data', 'track.js')
    const [at, height, about] = await Promise.all([
      gentle.infoOrNull(track),
      gentle.textOrNull(join(viewer, 'data', 'camera.json')),
      gentle.text(join(viewer, 'data', 'viewer.json')).catch(() => null),
    ])
    if (!at) throw new Error('Missing track for ' + R.id)
    // The track is read and parsed again only when Process has written another one.
    const key = at.size + '|' + at.mtimeMs,
      had = runs.get(R.id)
    const T = applyCameraHeight(
      had?.key === key ? had.T : parseTour(await gentle.text(track)),
      viewer,
      height ? JSON.parse(height) : {},
    )
    let vj = {}
    try {
      vj = JSON.parse(about)
    } catch {}
    vj ||= {}
    const src = await findStillSource(viewer, vj, T, gentle.here)
    for (const path of [src.master, src.video])
      if (path && !path.startsWith(dir + sep)) throw new Error('Expected video inside the run.')
    const map = mapOfRun(R, T)
    return { R: map === R.map ? R : { ...R, map }, dir, viewer, T, vj, src, key }
  }
  async function reload(build) {
    if (!SITE) return
    const index = join(SDIR, 'site.json')
    let version = await indexOf()
    if (!build && shared && !version) return
    let next
    if (build || !version) {
      next = await buildSiteBeside(SITE, { sessionsDir: SESSIONS, sitesDir: SITES })
      version = await indexOf()
    } else next = JSON.parse(await gentle.text(index))
    const read = await Promise.all(next.runs.map(readRun))
    site = next
    runs = new Map(read.map((r) => [r.R.id, r]))
    indexTime = version
  }

  let issuesFile = join(SDIR, 'issues.json'),
    SNAPS = join(SDIR, 'snapshots')
  let saving = Promise.resolve()
  function withIssues(fn) {
    // one change at a time; atomic write with the previous version kept as issues.bak.json
    const p = saving.then(() => {
      const doc = loadIssues(SDIR)
      const out = fn(doc)
      writeJsonAtomic(issuesFile, doc, { backup: true })
      return out
    })
    saving = p.catch(() => {})
    return p
  }
  function saveSite() {
    const file = join(SDIR, 'site.json')
    writeJsonAtomic(file, site)
    indexTime = statSync(file).mtimeMs // what is on the disk is what is open here
  }

  function alignmentOf({ R, T }) {
    const grid = T.map || {}
    const mapId = T.cloudInfo?.map || T.mapId || R.map
    return mapId
      ? JSON.stringify([mapId, grid.res, grid.origin, grid.w, grid.h])
      : 'unknown:' + R.id
  }
  async function evidence({ src, T, vj, viewer, R }) {
    const names = async (dir) => new Set((await gentle.listOrNull(join(viewer, dir)))?.map((e) => e.name))
    const [data, media] = await Promise.all([names('data'), names('media')])
    const has = (path) =>
      /^media\/[^/]+$/.test(path) ? media.has(path.slice(6)) : gentle.here(join(viewer, path))
    const saved =
      data.has('measurements.json') &&
      (await gentle.textOrNull(join(viewer, 'data', 'measurements.json')))
    const measurements = saved ? JSON.parse(saved) : { items: [] }
    // a visit processed again on another map keeps the lengths measured on the earlier one
    const lengthsOf = ({ map, calib, items }) => {
      const scale = calib?.on && Number.isFinite(calib.scale) ? calib.scale : 1
      return items
        .filter((m) =>
          [m.a, m.b].every((p) => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite)),
        )
        .map((m) => ({
          num: m.num,
          label: m.label,
          frame: m.frame,
          ...(map ? { map } : {}),
          length: (Math.hypot(...m.a.map((x, i) => x - m.b[i])) * scale).toFixed(2),
          error:
            Number.isFinite(m.ea) && Number.isFinite(m.eb)
              ? Math.round(100 * Math.max(T.cloudInfo?.grid || 0.03, Math.hypot(m.ea, m.eb)))
              : null,
        }))
    }
    const { calib, items, earlier = [] } = measurements
    const lengths = [{ calib, items }, ...earlier].flatMap(lengthsOf)
    const alignment = alignmentOf({ R, T })
    return {
      alignment,
      still: src.master
        ? vj.width
          ? Math.round(vj.width / 960) + 'K export'
          : 'export'
        : src.video
          ? 'video'
          : null,
      masterWidth: src.master ? vj.width || null : null,
      hasMaster: !!src.master,
      previews: T.thumbs?.dir === 'data/thumbs' ? { fps: T.thumbs.fps || 1, n: T.thumbs.n } : null,
      lengths,
      mapSource: T.cloudInfo?.map,
      mapped: T.cloudInfo?.mapped,
      hasCloud: !!T.cloud && data.has('cloud.bin'),
      las: data.has('cloud_full.las'),
      cut: T.cut,
      front: !!T.controller && (await has(T.controller)),
      rear: !!T.rear && (await has(T.rear)),
    }
  }
  // the route's stops where this run's own plan has them, when it ran on another map than the floor's
  function routeOnRun(R) {
    const F = site.floors.find((f) => f.id === R.floor)
    if (R.map === F.map) return {}
    const Rt = F.routes.find((x) => x.id === R.route)
    return {
      routeStops: routeStops(F, Rt, R.map).map(({ n, x, y }) => ({ n, x, y })),
      toPlan: linkBetween(F, R.map, F.map),
    }
  }
  async function siteView() {
    let seen, about
    do {
      seen = site
      about = new Map(
        await Promise.all(site.runs.map(async (R) => [R.id, await evidence(runs.get(R.id))])),
      )
    } while (seen !== site) // published again meanwhile
    const doc = loadIssues(SDIR)
    return {
      ...site,
      app: APP,
      categories: doc.categories,
      runs: site.runs.map((R) => ({
        ...R,
        stops: R.stops.map((q) => ({ ...q, K: +camAt(runs.get(R.id).T, q.frame).K.toFixed(2) })),
        issues: issueSummary(site, doc.items, R),
        ...routeOnRun(R),
        video: runs.get(R.id).T.video,
        fps: runs.get(R.id).T.fps,
        frames: runs.get(R.id).T.frames,
        ...about.get(R.id),
        camera: runs.get(R.id).T.camera || null,
      })),
      floors: site.floors.map((F) => ({
        ...F,
        rooms: roomsForRun(F, F),
        routes: F.routes.map((Rt) => ({ ...Rt, stops: routeStops(F, Rt) })),
        openIssues: doc.items.filter((it) => it.floor === F.id && !it.closed).length,
      })),
    }
  }
  function issuesView(floor) {
    const doc = loadIssues(SDIR),
      latest = {}
    for (const R of site.runs) latest[R.floor] = R
    return {
      categories: doc.categories,
      items: doc.items
        .filter((it) => !floor || it.floor === floor)
        .map((saved) => {
          const it = issueOnMap(site, saved, site.floors.find((F) => F.id === saved.floor)?.map)
          const per = site.runs
            .filter((R) => R.floor === it.floor)
            .map((R) => {
              const v = issueInRun(site, it, R)
              return v
                ? {
                    run: R.id,
                    label: R.label,
                    state: v.state,
                    by: v.obs ? v.obs.by : null,
                    note: v.obs ? v.obs.note : '',
                  }
                : null
            })
            .filter(Boolean)
          const first = site.runs.find((R) => R.id === it.firstRun)
          const seen = per.filter((p) => p.state === 'new' || p.state === 'present')
          return {
            ...it,
            firstLabel: first ? first.label : it.firstRun,
            lastSeen: seen.length ? seen.at(-1).label : null,
            perRun: per,
            latestRun: latest[it.floor] && latest[it.floor].id,
          }
        }),
    }
  }

  // The processor and the other Drive client can publish a new site while Wizard is open.
  async function syncSite() {
    if (!SITE) {
      const names = (await gentle.listOrNull(SITES)) || []
      const found = []
      for (const { name } of names)
        if (validName(name) && (await gentle.here(join(SITES, name, 'site.json')))) found.push(name)
      if (found.length === 1 && !SITE) {
        SITE = found[0]
        SDIR = join(SITES, SITE)
        issuesFile = join(SDIR, 'issues.json')
        SNAPS = join(SDIR, 'snapshots')
      }
    }
    if (!SITE) return
    await loading
    const version = await indexOf()
    if (version && (!site || version !== indexTime)) await load(false)
  }
  async function visits() {
    try {
      await syncSite()
    } catch {
      /* keep the last readable visits while Drive syncs */
    }
    const aligned = new Map((site?.runs || []).map((r) => [r.id, alignmentOf(runs.get(r.id))]))
    return (site?.runs || []).map((r) => {
      const peers = site.runs.filter(
        (q) =>
          q.id !== r.id &&
          q.floor === r.floor &&
          q.route === r.route &&
          aligned.get(r.id) === aligned.get(q.id),
      )
      const stop =
        r.stops.find((q) => peers.some((p) => p.stops.some((x) => x.n === q.n))) || r.stops[0]
      const compare = peers.length
        ? '/compare.html?run=' + encodeURIComponent(r.id) + (stop ? '&stop=' + stop.n : '')
        : null
      return { id: r.id, floor: r.floor, compare }
    })
  }
  // An issue picture: the site's copy, else the one the run saved with its note (Feedback a932: after the 13 Dec move
  // the site's snapshots folder held only the newest picture, and the list showed empty boxes).
  function snapFile(r, name) {
    // An issue seen on a later visit keeps the picture saved by the visit that raised it.
    const own = join(SNAPS, name)
    if (existsSync(own)) return own
    const saved = [...(r ? [r] : []), ...runs.values()]
      .map((run) => join(run.viewer, 'data', 'snapshots', name))
      .find((file) => existsSync(file))
    return saved || own
  }

  return {
    get id() {
      return SITE
    },
    get dir() {
      return SDIR
    },
    get snapshots() {
      return SNAPS
    },
    get site() {
      return site
    },
    get runs() {
      return runs
    },
    load,
    syncSite,
    withIssues,
    saveSite,
    siteView,
    issuesView,
    alignmentOf,
    evidence,
    visits,
    snapFile,
  }
}
