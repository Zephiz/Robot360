// The open site: its runs, issues and saved names, reloaded when Process or the other computer publishes a new index.
// Handlers read state.site and state.runs when they need them, because a reload replaces both.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, sep } from 'node:path'
import { validName } from '../../core/inspections.mjs'
import { invert, linkBetween } from '../lib/mapframe.mjs'
import { SESSIONS, SITES, shared } from '../lib/paths.mjs'
import {
  buildSite,
  camAt,
  issueInRun,
  issueOnMap,
  issueSummary,
  loadIssues,
  mapOfRun,
  missedStops,
  offPlan,
  readTour,
  roomsForRun,
  routeStops,
  stillSource,
  writeJsonAtomic,
} from '../lib/site.mjs'
import { whileLocked } from '../lib/filelock.mjs'
import { APP } from '../viewer-template/feedback-store.mjs'

export function openSite(id) {
  let SITE = id,
    SDIR = SITE ? join(SITES, SITE) : SITES
  let site = null,
    runs = new Map(),
    indexTime = 0 // run id -> { R, dir, viewer, T, src }
  function load(build = true) {
    if (!SITE) return
    const previous = site,
      previousRuns = runs
    try {
      const index = join(SDIR, 'site.json')
      if (!build && shared && !existsSync(index)) return
      const version = existsSync(index) ? statSync(index).mtimeMs : 0
      if (build || !existsSync(index))
        site = buildSite(SITE, { sessionsDir: SESSIONS, sitesDir: SITES })
      else site = JSON.parse(readFileSync(join(SDIR, 'site.json'), 'utf8'))
      runs = new Map()
      for (const R of site.runs) {
        if (!validName(R.id)) throw new Error('Invalid run id.')
        const dir = join(SESSIONS, R.id)
        const viewer = join(dir, 'viewer'),
          T = readTour(viewer)
        if (!T) throw new Error('Missing track for ' + R.id)
        let vj = {}
        try {
          vj = JSON.parse(readFileSync(join(viewer, 'data', 'viewer.json'), 'utf8'))
        } catch {}
        const src = stillSource(viewer, vj, T)
        for (const path of [src.master, src.video])
          if (path && !path.startsWith(dir + sep)) throw new Error('Expected video inside the run.')
        const map = mapOfRun(R, T)
        runs.set(R.id, { R: map === R.map ? R : { ...R, map }, dir, viewer, T, vj, src })
      }
      indexTime = version
    } catch (error) {
      site = previous
      runs = previousRuns
      throw error
    }
  }

  let issuesFile = join(SDIR, 'issues.json'),
    SNAPS = join(SDIR, 'snapshots')
  let saving = Promise.resolve()
  function withIssues(fn) {
    // one change at a time; atomic write with the previous version kept as issues.bak.json
    const p = saving.then(() =>
      whileLocked(issuesFile, () => {
        const doc = loadIssues(SDIR)
        const out = fn(doc)
        writeJsonAtomic(issuesFile, doc, { backup: true })
        return out
      }),
    )
    saving = p.catch(() => {})
    return p
  }
  function saveSite() {
    writeJsonAtomic(join(SDIR, 'site.json'), site)
  }

  // From a run's map to the one its places are asked for: 'plan' for the floor's, else a run id. null: not lined up.
  function linkOnto(R, on) {
    const F = site.floors.find((f) => f.id === R.floor),
      to = on === 'plan' ? F.map : runs.get(on)?.R.map
    return to && to !== R.map ? linkBetween(F, R.map, to) : null
  }
  function alignmentOf({ R, T }) {
    const grid = T.map || {}
    // a map that is lined up with the floor's counts as the same map
    const F = site.floors.find((f) => f.id === R.floor),
      { res, origin, w, h } = F.plan
    if (R.map !== F.map && linkOnto(R, 'plan')) return JSON.stringify([F.map, res, origin, w, h])
    const mapId = T.cloudInfo?.map || T.mapId || R.map
    return mapId
      ? JSON.stringify([mapId, grid.res, grid.origin, grid.w, grid.h])
      : 'unknown:' + R.id
  }
  function evidence({ src, T, vj, viewer, R }) {
    const file = join(viewer, 'data', 'measurements.json')
    const measurements = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { items: [] }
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
      hasCloud: !!T.cloud && existsSync(join(viewer, 'data/cloud.bin')),
      las: existsSync(join(viewer, 'data/cloud_full.las')),
      cut: T.cut,
      front: !!T.controller && existsSync(join(viewer, T.controller)),
      rear: !!T.rear && existsSync(join(viewer, T.rear)),
    }
  }
  // the route's stops where this run's own plan has them, when it ran on another map than the floor's
  function routeOnRun(R) {
    const F = site.floors.find((f) => f.id === R.floor)
    if (R.map === F.map) return {}
    const Rt = F.routes.find((x) => x.id === R.route)
    const toPlan = linkBetween(F, R.map, F.map)
    return {
      routeStops: routeStops(F, Rt, R.map, site.runs).map(({ n, x, y }) => ({ n, x, y })),
      toPlan,
      fromPlan: toPlan && invert(toPlan),
    }
  }
  function siteView() {
    const doc = loadIssues(SDIR)
    return {
      ...site,
      app: APP,
      categories: doc.categories,
      runs: site.runs.map((R) => ({
        ...R,
        stops: R.stops.map((q) => ({ ...q, K: +camAt(runs.get(R.id).T, q.frame).K.toFixed(2) })),
        issues: issueSummary(site, doc.items, R),
        missed: missedStops(site, R).map((q) => q.n),
        ...routeOnRun(R),
        video: runs.get(R.id).T.video,
        fps: runs.get(R.id).T.fps,
        frames: runs.get(R.id).T.frames,
        ...evidence(runs.get(R.id)),
        camera: runs.get(R.id).T.camera || null,
      })),
      floors: site.floors.map((F) => ({
        ...F,
        rooms: roomsForRun(F, F),
        routes: F.routes.map((Rt) => {
          const placed = new Map(routeStops(F, Rt, F.map, site.runs).map((q) => [q.n, q]))
          // a stop without x and y has no place on this plan, and is still listed with its name
          return {
            ...Rt,
            stops: Rt.stops.map(({ x: _x, y: _y, ...q }) => placed.get(q.n) || q),
          }
        }),
        offPlan: offPlan(F, doc.items, site.runs),
        openIssues: doc.items.filter((it) => it.floor === F.id && !it.closed).length,
      })),
    }
  }
  // on: a run whose own plan the positions are for, when it is not lined up with the floor's
  function issuesView(floor, on = null) {
    const doc = loadIssues(SDIR),
      latest = {}
    for (const R of site.runs) latest[R.floor] = R
    return {
      categories: doc.categories,
      items: doc.items
        .filter((it) => !floor || it.floor === floor)
        .map((saved) => {
          const plan = site.floors.find((F) => F.id === saved.floor)?.map
          const it = issueOnMap(site, saved, runs.get(on)?.R.map || plan)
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
  function syncSite() {
    if (!SITE && existsSync(SITES)) {
      const found = readdirSync(SITES).filter(
        (id) => validName(id) && existsSync(join(SITES, id, 'site.json')),
      )
      if (found.length === 1) {
        SITE = found[0]
        SDIR = join(SITES, SITE)
        issuesFile = join(SDIR, 'issues.json')
        SNAPS = join(SDIR, 'snapshots')
      }
    }
    if (!SITE) return
    const file = join(SDIR, 'site.json')
    if (existsSync(file) && (!site || statSync(file).mtimeMs !== indexTime)) load(false)
  }
  function visits() {
    try {
      syncSite()
    } catch {
      /* keep the last readable visits while Drive syncs */
    }
    return (site?.runs || []).map((r) => {
      const peers = site.runs.filter(
        (q) =>
          q.id !== r.id &&
          q.floor === r.floor &&
          q.route === r.route &&
          alignmentOf(runs.get(r.id)) === alignmentOf(runs.get(q.id)),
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
    linkOnto,
    evidence,
    visits,
    snapFile,
  }
}
