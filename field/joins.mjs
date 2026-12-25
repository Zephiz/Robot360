// Joined maps: which walks belong to one map, every version of it, and the joins that wait, run or need an answer.
// Nothing here talks to the robot's navigation. A joined map is for viewing, and the original walks are only read.
//
// One folder for each mapping session:
//   map.json, revisions/0001/…, removals/…   the same layout as workshop/mapstitch, without its copies of the walks
//   joins.json                               the joins of this session
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { lstat, mkdir, readdir, readFile, rename, rm } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { JoinLater, JoinStopped } from './join-link.mjs'
import { readJson, writeAtomic } from './runs.mjs'
import { FieldError } from './storage.mjs'

const WALK_FILES = [
  'full_cloud.pcd',
  'occ_grid.pgm',
  'occ_grid.yaml',
  'occ_grid_id_map.toml',
  'gps.txt',
]
const OPEN = ['waiting', 'running', 'ready']
const sha256 = async (path) => {
  const digest = createHash('sha256')
  for await (const part of createReadStream(path)) digest.update(part)
  return digest.digest('hex')
}
const folderOf = (number) => String(number).padStart(4, '0')

// The files of a walk that joining needs, as mapstitch copies them.
export async function walkFiles(folder) {
  const out = []
  const add = async (dir, inside, wanted) => {
    for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const path = join(dir, entry.name),
        name = inside + entry.name
      if (entry.isDirectory()) {
        if (inside.startsWith('.sessions/session_0/')) await add(path, name + '/', wanted)
      } else if (entry.isFile() && wanted(entry.name))
        out.push({ name, path, size: (await lstat(path)).size })
    }
  }
  await add(folder, '', (name) => WALK_FILES.includes(name))
  await add(
    join(folder, '.sessions', 'session_0'),
    '.sessions/session_0/',
    (name) => /\.(txt|pose|pcd)$/.test(name) && name !== 'full_cloud.pcd',
  )
  return out
}

/**
 * dir: where joined maps are kept. maps: the robot's map folder. joiner: how a join is carried out, see join-link.mjs.
 * busy(): what the robot is doing that a join must wait for, or ''. activeMap(): the robot's own active map.
 */
export function createJoins({
  dir,
  maps,
  sessions,
  joiner,
  busy = () => '',
  activeMap = async () => null,
  tickMs = 2000,
  retryMs = 30000,
}) {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const home = (id) => join(dir, id)
  // One change at a time, so that two taps, or a tap and a finished join, never write over each other.
  let tail = Promise.resolve()
  const alone = (work) => {
    const done = tail.then(work)
    tail = done.catch(() => {})
    return done
  }
  let running = null // { session, id, stop }
  let again = 0
  let trouble = ''

  const readMap = (id) => {
    const file = join(home(id), 'map.json')
    if (!existsSync(file)) return null
    return JSON.parse(readFileSync(file, 'utf8'))
  }
  const readJobs = (id) => readJson(join(home(id), 'joins.json')) || { jobs: [], next: null }
  const writeMap = (id, data) => writeAtomic(join(home(id), 'map.json'), data)
  function writeJobs(id, data) {
    mkdirSync(home(id), { recursive: true, mode: 0o700 })
    writeAtomic(join(home(id), 'joins.json'), data)
  }
  const known = () =>
    readdirSync(dir).filter(
      (id) => /^[0-9a-f-]{36}$/.test(id) && existsSync(join(dir, id, 'joins.json')),
    )
  const revision = (map, number) => map?.revisions.find((r) => r.number === number)
  const inMap = (map) => revision(map, map?.current)?.sections || []
  const recipe = (id, number) =>
    JSON.parse(readFileSync(join(home(id), 'revisions', folderOf(number), 'recipe.json'), 'utf8'))

  function change(id, jobId, values) {
    const data = readJobs(id)
    const job = data.jobs.find((j) => j.id === jobId)
    if (!job) return null
    Object.assign(job, values, { changed: Date.now() })
    writeJobs(id, data)
    return job
  }
  function find(id, jobId, states) {
    const job = readJobs(id).jobs.find((j) => j.id === jobId)
    if (!job) throw new FieldError('Open the session again. This join is no longer there.')
    if (states && !states.includes(job.state))
      throw new FieldError('This join changed in the meantime. Look at it again.')
    return job
  }
  // An answer is only good for the version of the map it was made for, and while the walk is in the session.
  function outdated(id, job, map = readMap(id)) {
    if (job.state !== 'ready') return false
    return job.base !== map?.current || !sessions.read(id).sections.some((s) => s.map === job.walk)
  }

  // ---- What people ask for ----

  const session = (id) => sessions.read(id)
  async function start({ session: id, walk, first }) {
    const { sections } = session(id)
    const has = (name) => sections.some((s) => s.map === name)
    if (!has(walk)) throw new FieldError('Add this walk to the session first.')
    const map = readMap(id)
    if (inMap(map).includes(walk)) throw new FieldError('This walk is already in the map.')
    if (
      readJobs(id).jobs.some(
        (j) => j.walk === walk && OPEN.includes(j.state) && !outdated(id, j, map),
      )
    )
      throw new FieldError('This walk is already being joined.')
    let from = ''
    if (!map) {
      const active = await activeMap()
      from =
        first ||
        [active, ...sections.map((s) => s.map)].find((name) => name && has(name) && name !== walk)
      if (!from || !has(from) || from === walk)
        throw new FieldError('Choose another section to start the map from.')
    }
    for (const name of [walk, from].filter(Boolean)) {
      const files = (await walkFiles(join(maps, name))).map((f) => f.name)
      const missing = ['full_cloud.pcd', 'occ_grid.pgm', 'occ_grid.yaml'].find(
        (f) => !files.includes(f),
      )
      if (missing) throw new FieldError(`${name} has no ${missing}, so it cannot be joined.`)
    }
    const job = {
      id: randomUUID(),
      kind: 'join',
      state: 'waiting',
      walk,
      first: from,
      created: Date.now(),
      changed: Date.now(),
    }
    // A finished or out-of-date join of the same walk is replaced by this one
    const replaced = (j) => j.walk === walk && j.state !== 'accepted'
    const data = readJobs(id)
    writeJobs(id, { ...data, jobs: [...data.jobs.filter((j) => !replaced(j)), job] })
    for (const { version } of data.jobs.filter(replaced)) if (version) await dropDraft(id, version)
    again = 0
    void tick()
    return { job: job.id }
  }

  function expect(id) {
    const { sections } = session(id)
    if (!sections.length) throw new FieldError('Record or add the first section of the map first.')
    const data = readJobs(id)
    writeJobs(id, { ...data, next: { known: sections.map((s) => s.map), at: Date.now() } })
    return {}
  }

  // Compares every stored file of a version with the fingerprints taken when it was made.
  async function damaged(id, number) {
    const entry = revision(readMap(id), number)
    const folder = join(home(id), 'revisions', folderOf(number))
    const file = join(folder, 'recipe.json')
    if (!existsSync(file) || (await sha256(file)) !== entry.recipe_sha256) return 'recipe.json'
    for (const [name, print] of Object.entries(recipe(id, number).files))
      if ((await sha256(join(folder, name)).catch(() => '')) !== print) return name
    return ''
  }
  async function makeCurrent(id, number) {
    const bad = await damaged(id, number)
    if (bad)
      throw new FieldError(
        `Version ${number} is damaged: ${bad} is missing or changed. The map was not changed.`,
      )
    const map = readMap(id)
    revision(map, number).accepted = true
    writeMap(id, { ...map, current: number })
  }

  async function accept({ session: id, job: jobId, remove = [] }) {
    const job = find(id, jobId, ['ready'])
    if (outdated(id, job))
      throw new FieldError('The map changed after this join was made. Run the join again.')
    if (!Array.isArray(remove) || remove.some((r) => !job.objects.some((o) => o.id === r)))
      throw new FieldError('Look at the removed objects again.')
    if (remove.length) {
      // Leaving objects out means making the map files once more
      change(id, jobId, {
        state: 'waiting',
        kind: 'remove',
        remove: [...new Set(remove)],
        step: '',
      })
      again = 0
      void tick()
      return {}
    }
    await makeCurrent(id, job.version)
    change(id, jobId, { state: 'accepted' })
    return {}
  }

  async function dropDraft(id, number) {
    const map = readMap(id)
    if (!revision(map, number) || revision(map, number).accepted) return
    writeMap(id, { ...map, revisions: map.revisions.filter((r) => r.number !== number) })
    await rm(join(home(id), 'revisions', folderOf(number)), { recursive: true, force: true })
  }

  const actions = {
    start,
    expect: ({ session: id }) => expect(id),
    forget({ session: id }) {
      writeJobs(id, { ...readJobs(id), next: null })
      return {}
    },
    accept,
    // The old map stays. The proposal is kept as a draft that can be opened again.
    keep({ session: id, job: jobId }) {
      find(id, jobId, ['ready'])
      change(id, jobId, { state: 'kept' })
      return {}
    },
    reopen({ session: id, job: jobId }) {
      find(id, jobId, ['kept'])
      change(id, jobId, { state: 'ready' })
      return {}
    },
    async drop({ session: id, job: jobId }) {
      const job = find(id, jobId, ['ready', 'kept', 'failed'])
      if (job.version) await dropDraft(id, job.version)
      const data = readJobs(id)
      writeJobs(id, { ...data, jobs: data.jobs.filter((j) => j.id !== jobId) })
      return {}
    },
    stop({ session: id, job: jobId }) {
      const job = find(id, jobId, ['waiting', 'running'])
      if (running?.id === jobId) running.stop.abort()
      const data = readJobs(id)
      // Stopping while objects are left out goes back to the proposal. Nothing was accepted yet.
      if (job.kind === 'remove')
        change(id, jobId, { state: 'ready', kind: 'join', remove: [], step: '' })
      else writeJobs(id, { ...data, jobs: data.jobs.filter((j) => j.id !== jobId) })
      return {}
    },
    async retry({ session: id, job: jobId }) {
      const job = find(id, jobId, ['ready', 'failed', 'kept'])
      if (job.kind === 'rebuild') {
        change(id, jobId, { state: 'waiting', step: '', problem: '' })
        again = 0
        void tick()
        return { job: jobId }
      }
      return start({ session: id, walk: job.walk, first: job.first })
    },
    async use({ session: id, version }) {
      const entry = revision(readMap(id), version)
      if (!entry?.accepted) throw new FieldError('Choose a version that was used before.')
      if (await damaged(id, version)) return { damaged: true }
      await makeCurrent(id, version)
      return {}
    },
    rebuild({ session: id, version }) {
      if (!revision(readMap(id), version)) throw new FieldError('Choose an existing version.')
      const data = readJobs(id)
      if (data.jobs.some((j) => j.kind === 'rebuild' && OPEN.includes(j.state)))
        throw new FieldError('A version is already being made again.')
      const job = {
        id: randomUUID(),
        kind: 'rebuild',
        state: 'waiting',
        version,
        created: Date.now(),
        changed: Date.now(),
      }
      const jobs = data.jobs.filter((j) => j.kind !== 'rebuild')
      writeJobs(id, { ...data, jobs: [...jobs, job] })
      again = 0
      void tick()
      return { job: job.id }
    },
  }

  // ---- Running the joins ----

  // Why a waiting join does not run yet, or '' when it can.
  function reason(id, job) {
    const now = busy()
    if (now) return now
    const jobs = readJobs(id).jobs,
      map = readMap(id)
    const first = jobs.find((j) => j.state === 'ready' && !outdated(id, j, map))
    if (first && job.kind === 'join') return 'It waits for your answer on the walk before it.'
    if (running && running.id !== job.id) return 'Another join is running.'
    return ''
  }

  async function runJob(id, job) {
    const map = readMap(id),
      base = map?.current || 0
    if (job.kind === 'join' && !session(id).sections.some((s) => s.map === job.walk))
      throw new FieldError('This walk is no longer in the session.')
    if (job.kind === 'remove' && job.base !== base)
      throw new FieldError('The map changed in the meantime. Run the join again.')
    const files = []
    const walk = async (name, to) => {
      const found = await walkFiles(join(maps, name))
      if (!found.length)
        throw new FieldError(`The original map ${name} is not on the robot any more.`)
      for (const f of found) files.push({ ...f, name: `${to}/${name}/${f.name}` })
    }
    const order = { kind: job.kind, name: 'joined' }
    if (map) {
      const source = job.kind === 'join' ? base : job.version
      const last = Math.max(map.last || 0, ...map.revisions.map((r) => r.number))
      files.push({ name: 'map/map.json', data: JSON.stringify({ ...map, last }) })
      files.push({
        name: `map/revisions/${folderOf(source)}/recipe.json`,
        path: join(home(id), 'revisions', folderOf(source), 'recipe.json'),
      })
      // All of them, so that a new one never gets a name that is taken
      for (const name of await readdir(join(home(id), 'removals')).catch(() => []))
        files.push({ name: 'map/removals/' + name, path: join(home(id), 'removals', name) })
      for (const { name } of recipe(id, source).sections) await walk(name, 'map/walks')
    } else {
      await walk(job.first, 'new')
      order.first = job.first
    }
    if (job.kind === 'join') {
      await walk(job.walk, 'new')
      order.walk = job.walk
    } else order.version = job.version
    if (job.kind === 'remove') order.ids = job.remove
    order.bytes = files.reduce((n, f) => n + (f.size || 0), 0)

    const into = join(home(id), 'incoming')
    await rm(into, { recursive: true, force: true })
    await mkdir(into, { recursive: true })
    const stop = running.stop
    try {
      const { result, prints } = await joiner.run({
        order,
        files,
        into,
        busy: () => !!busy(),
        // Until the second computer answers, the join is still waiting
        step: (step) => {
          trouble = ''
          change(id, job.id, { state: 'running', step })
        },
        signal: stop.signal,
      })
      await alone(async () => {
        if (stop.signal.aborted) throw new JoinStopped('Stopped.')
        await finish(id, job, result, prints, into, base)
      })
    } finally {
      await rm(into, { recursive: true, force: true })
    }
  }

  // Only a version whose files all have the fingerprints in its recipe gets into the map folder.
  async function install(id, map, number, prints, into, accepted) {
    const inside = `revisions/${folderOf(number)}/`
    const data = await readFile(join(into, inside, 'recipe.json'), 'utf8').then(
      JSON.parse,
      () => null,
    )
    const bad =
      !data?.files || data.revision !== number
        ? 'recipe.json'
        : Object.keys(data.files).find((name) => prints.get(inside + name) !== data.files[name])
    if (bad) throw new JoinLater(`${bad} did not arrive whole from the second computer.`)
    await mkdir(join(home(id), 'revisions'), { recursive: true })
    await mkdir(join(home(id), 'removals'), { recursive: true })
    for (const { id: name } of data.removed) {
      const file = join(into, 'removals', name + '.npy')
      if (existsSync(file) && !existsSync(join(home(id), 'removals', name + '.npy')))
        await rename(file, join(home(id), 'removals', name + '.npy'))
    }
    const target = join(home(id), inside)
    // Left from a save that was cut off before the map knew about it, or a damaged version that was made again
    await rm(target, { recursive: true, force: true })
    await rename(join(into, inside), target)
    const entry = {
      number,
      created: data.created,
      summary: data.summary,
      accepted,
      recipe_sha256: prints.get(inside + 'recipe.json'),
      sections: data.sections.map((s) => s.name),
      match: data.checks?.verdict || '',
    }
    const revisions = [...map.revisions.filter((r) => r.number !== number), entry]
    return { ...map, last: Math.max(map.last || 0, number), revisions }
  }

  async function finish(id, job, result, prints, into, base) {
    if (job.kind === 'rebuild') {
      const entry = revision(readMap(id), job.version)
      if (prints.get(`revisions/${folderOf(job.version)}/recipe.json`) !== entry.recipe_sha256)
        throw new JoinLater('recipe.json did not arrive whole from the second computer.')
      writeMap(id, await install(id, readMap(id), job.version, prints, into, entry.accepted))
      change(id, job.id, { state: 'accepted', step: '' })
      return
    }
    const report = job.kind === 'join' ? result : job.report
    if (result.verdict === 'already there')
      throw new FieldError('This walk is already in the map, perhaps under another name.')
    const number = result.revision
    let map = readMap(id) || { format: 1, name: 'joined', current: 0, revisions: [] }
    if (map.current !== base) {
      if (job.kind === 'remove')
        throw new FieldError('The map changed in the meantime. Run the join again.')
      // The answer is kept and shown as out of date
    }
    if (!base && !map.revisions.length) {
      map = await install(id, map, 1, prints, into, true)
      map.current = 1
    }
    map = await install(id, map, number, prints, into, job.kind === 'remove')
    if (job.kind === 'remove') map.current = number
    writeMap(id, map)
    const objects = recipe(id, number).removed
    change(id, job.id, {
      state: job.kind === 'remove' ? 'accepted' : 'ready',
      kind: 'join',
      step: '',
      version: number,
      base: job.kind === 'remove' ? job.base : base || 1,
      report,
      objects: objects
        .filter((o) => o.waiting)
        .map(({ id: name, centre, size, section: walk }) => ({ id: name, centre, size, walk })),
    })
    if (job.kind === 'remove') await dropDraft(id, job.version)
  }

  let ticking = false,
    closed = false
  async function tick() {
    if (ticking || running || closed) return
    ticking = true
    try {
      await alone(async () => {
        for (const id of known()) await notice(id)
      })
      if (Date.now() < again) return
      const waiting = known()
        .flatMap((id) => readJobs(id).jobs.map((job) => ({ id, job })))
        .filter(({ job }) => ['waiting', 'running'].includes(job.state))
        // An accepted map without some objects comes first, so that the next walk is joined to that map
        .sort(
          (a, b) =>
            (b.job.kind === 'remove') - (a.job.kind === 'remove') || a.job.changed - b.job.changed,
        )
      const next = waiting.find(({ id, job }) => !reason(id, job))
      if (next) void work(next.id, next.job)
    } catch (e) {
      if (!closed) console.error('Joining maps:', e)
    } finally {
      ticking = false
    }
  }
  // "Continue this map" was chosen before the walk. Its section is joined as soon as the walk is saved.
  async function notice(id) {
    const data = readJobs(id)
    if (!data.next) return
    const added = session(id).sections.find((s) => !data.next.known.includes(s.map))
    if (!added) return
    writeJobs(id, { ...data, next: null })
    await start({ session: id, walk: added.map }).catch((e) => {
      const failed = {
        id: randomUUID(),
        kind: 'join',
        state: 'failed',
        walk: added.map,
        problem: e.message,
      }
      const now = readJobs(id)
      writeJobs(id, {
        ...now,
        jobs: [...now.jobs, { ...failed, created: Date.now(), changed: Date.now() }],
      })
    })
  }
  async function work(id, job) {
    running = { session: id, id: job.id, stop: new AbortController() }
    try {
      change(id, job.id, { state: 'waiting', step: '', problem: '' })
      await runJob(id, job)
    } catch (e) {
      if (e instanceof JoinStopped) return
      if (e instanceof JoinLater) {
        // It starts again from the beginning, because nothing half finished is kept
        trouble = e.message
        again = Date.now() + retryMs
        change(id, job.id, { state: 'waiting', step: '' })
        return
      }
      if (!(e instanceof FieldError)) console.error('Joining maps:', e)
      change(id, job.id, {
        // The proposal itself is still good when only leaving out objects failed
        ...(job.kind === 'remove'
          ? { state: 'ready', kind: 'join', remove: [] }
          : { state: 'failed' }),
        step: '',
        problem:
          e instanceof FieldError ? e.message : 'Something went wrong. The map was not changed.',
      })
    } finally {
      running = null
    }
  }
  const timer = setInterval(() => void tick(), tickMs)
  timer.unref()

  // ---- What the screens show ----

  function view(id) {
    const { sections } = session(id)
    const map = readMap(id),
      { jobs, next } = readJobs(id)
    const label = (name) => sections.find((s) => s.map === name)?.label || name
    // The joining tool only knows folder names
    const plain = (text) => sections.reduce((t, s) => t.replaceAll(s.map, s.label), text)
    const missing = sections.filter((s) => !inMap(map).includes(s.map))
    return {
      session: id,
      current: map?.current || 0,
      versions: (map?.revisions || [])
        .filter((r) => r.accepted)
        .map((r) => ({
          number: r.number,
          created: r.created,
          sections: r.sections.map(label),
          match: r.match || '',
        }))
        .reverse(),
      // Before the first join, every section can be the start. After it, only the ones that are left.
      missing: map || sections.length > 1 ? missing : [],
      expecting: !!next,
      jobs: jobs.map((job) => ({
        id: job.id,
        kind: job.kind,
        state: outdated(id, job, map) ? 'outdated' : job.state,
        step: job.step || '',
        walk: job.walk,
        label: job.walk ? label(job.walk) : 'Version ' + job.version,
        first: job.first ? label(job.first) : '',
        reason:
          job.state === 'waiting'
            ? reason(id, job) || trouble
            : job.state === 'running'
              ? busy()
              : '',
        problem: job.problem || '',
        version: job.version || 0,
        base: job.base || 0,
        changed: job.changed,
        report: job.report && {
          ...job.report,
          reasons: job.report.reasons.map(plain),
          removal_notes: (job.report.removal_notes || []).map(plain),
        },
        objects: (job.objects || []).map((o) => ({ ...o, walk: label(o.walk) })),
      })),
    }
  }

  // The floor plan and other files of one version
  function file(id, number, name) {
    session(id)
    if (!Number.isSafeInteger(number) || !revision(readMap(id), number))
      throw new FieldError('This version is no longer there.')
    if (!['occ_grid.pgm', 'occ_grid.yaml', 'stitched.pcd'].includes(basename(name)))
      throw new FieldError('Choose a file of this map.')
    return join(home(id), 'revisions', folderOf(number), basename(name))
  }

  return {
    act(body) {
      return alone(async () => {
        if (!Object.hasOwn(actions, body.op)) throw new FieldError('Unknown action.')
        session(body.session)
        return actions[body.op](body)
      })
    },
    view,
    file,
    // Original walks that a joined map is made of. They must not be deleted.
    protectedMaps: () =>
      new Set(
        known().flatMap((id) => [
          ...(readMap(id)?.revisions || []).flatMap((r) => r.sections),
          ...readJobs(id).jobs.flatMap((j) => [j.walk, j.first].filter(Boolean)),
        ]),
      ),
    close() {
      closed = true
      clearInterval(timer)
      running?.stop.abort()
    },
  }
}
