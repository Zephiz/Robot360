// A made-up site for practice mode: four walks through one floor, and joining without the real joining tool.
// It only merges floor plans that already fit. It says nothing about how well real walks join.
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { JoinStopped } from './join-link.mjs'
import { examplePlan, parseGrid } from './plan.mjs'
import { mappingSessions } from './sessions.mjs'
import { FieldError, roots } from './storage.mjs'

const CELL = 0.1
const FAR = 'Too little of the walk overlaps the map.'
const ONE_PLACE = 'The walk meets the map in only one place, so its far end can swing.'
const report = (verdict, values = {}, reasons = []) => ({
  verdict,
  reasons,
  removal_notes: [],
  pieces: 18,
  pieces_on_map: 7,
  matched_pieces: 7,
  expected_error_cm: 9,
  largest_bend_deg: 0.4,
  largest_stretch_cm: 1.2,
  ...values,
})
// Which part of the example floor each walk saw, in cells from the left and the top
const WALKS = {
  'office-l3-section-lift-lobby': { label: 'Lift lobby', x: [0, 92], box: true },
  'office-l3-section-east-rooms': { label: 'East rooms', x: [70, 168], report: report('good') },
  'office-l3-section-plant-room': {
    label: 'Plant room',
    x: [0, 60],
    room: true,
    report: report('weak', { pieces_on_map: 3, matched_pieces: 3, expected_error_cm: 41 }, [
      ONE_PLACE,
    ]),
  },
  'office-l3-section-car-park': {
    label: 'Car park',
    x: [118, 168],
    // Joined in the wrong place, to show what a poor match looks like
    shift: -83,
    report: report('poor', { pieces_on_map: 16, matched_pieces: 1, expected_error_cm: 310 }, [FAR]),
  },
}
const BOX = { x: [70, 77], y: [88, 95] }

function fill(grid, [x0, x1], [y0, y1], value) {
  for (let y = y0; y < y1; y++) grid.pixels.fill(value, y * grid.width + x0, y * grid.width + x1)
}
function writeGrid(folder, { width, height, pixels, left = 0, bottom = 0 }) {
  mkdirSync(folder, { recursive: true })
  const head = Buffer.from(`P5\n${width} ${height}\n255\n`)
  writeFileSync(join(folder, 'occ_grid.pgm'), Buffer.concat([head, pixels]))
  writeFileSync(
    join(folder, 'occ_grid.yaml'),
    `image: occ_grid.pgm\nresolution: ${CELL}\norigin: [${(left * CELL).toFixed(1)}, ${(bottom * CELL).toFixed(1)}, 0.0]\n`,
  )
}
function writeWalk(folder, { x, box, room }) {
  const whole = examplePlan()
  if (room) {
    fill(whole, [8, 54], [8, 35], 0)
    fill(whole, [10, 52], [10, 33], 255)
    fill(whole, [28, 36], [33, 35], 255)
  }
  if (box) {
    fill(whole, BOX.x, BOX.y, 0)
  }
  const width = x[1] - x[0],
    pixels = Buffer.alloc(width * whole.height)
  for (let y = 0; y < whole.height; y++)
    whole.pixels.copy(pixels, y * width, y * whole.width + x[0], y * whole.width + x[1])
  writeGrid(folder, { width, height: whole.height, pixels, left: x[0] })
  const session = join(folder, '.sessions', 'session_0')
  mkdirSync(session, { recursive: true })
  const path = Array.from({ length: 12 }, (_, i) => {
    const at = ((x[0] + 12 + ((width - 24) * i) / 11) * CELL).toFixed(2)
    return `${1000 + i} ${at} 4.60 0.6 0 0 0 1\n`
  }).join('')
  writeFileSync(join(session, 'poses.txt'), path)
  // Practice shows floor plans only
  for (const name of ['full_cloud.pcd', 'occ_grid_id_map.toml'])
    writeFileSync(join(folder, name), 'practice\n')
}

function readPlace(folder) {
  const grid = parseGrid(readFileSync(join(folder, 'occ_grid.pgm')))
  const yaml = readFileSync(join(folder, 'occ_grid.yaml'), 'utf8')
  const [left, bottom] = /origin: \[([^\]]+)/
    .exec(yaml)[1]
    .split(',')
    .map((n) => Math.round(n / CELL))
  const { shift = 0 } = JSON.parse(readFileSync(join(folder, 'practice.json'), 'utf8'))
  return { ...grid, left: left + shift, bottom }
}
function merge(grids) {
  const left = Math.min(...grids.map((g) => g.left)),
    right = Math.max(...grids.map((g) => g.left + g.width))
  const { height, bottom } = grids[0]
  const width = right - left,
    pixels = Buffer.alloc(width * height, 128)
  for (const g of grids)
    for (let y = 0; y < height; y++)
      for (let x = 0; x < g.width; x++) {
        const value = g.pixels[y * g.width + x],
          at = y * width + x + g.left - left
        if (value === 0 || pixels[at] === 128) pixels[at] = value
      }
  return { width, height, pixels, left, bottom }
}

function practiceJoiner(root, stepMs) {
  return {
    async run({ order, files, into, step, busy, signal }) {
      const pause = async (name) => {
        step(name)
        for (let spent = 0; spent < stepMs || busy(); spent += busy() ? 0 : 50) {
          await delay(50)
          if (signal.aborted) throw new JoinStopped('Stopped.')
        }
      }
      const prints = new Map()
      const write = (name, data) => {
        mkdirSync(dirname(join(into, name)), { recursive: true })
        writeFileSync(join(into, name), data)
        prints.set(name, createHash('sha256').update(data).digest('hex'))
      }
      const sent = (pattern) => files.find((f) => pattern.test(f.name))
      const map = JSON.parse(sent(/^map\/map\.json$/)?.data || '{"current":0,"last":0}')
      const old =
        sent(/recipe\.json$/) && JSON.parse(await readFile(sent(/recipe\.json$/).path, 'utf8'))
      const save = (number, walks, removed, summary, checks) => {
        const folder = `revisions/${String(number).padStart(4, '0')}/`
        const grid = merge(walks.map((name) => readPlace(join(root, name))))
        if (removed.some((r) => !r.restored))
          fill(
            grid,
            BOX.x.map((x) => x - grid.left),
            BOX.y,
            255,
          )
        writeGrid(join(into, 'plan'), grid)
        for (const name of ['occ_grid.pgm', 'occ_grid.yaml'])
          write(folder + name, readFileSync(join(into, 'plan', name)))
        write(folder + 'stitched.pcd', 'practice\n')
        const inside = [...prints].filter(([name]) => name.startsWith(folder))
        const recipe = {
          revision: number,
          created: new Date().toISOString(),
          summary,
          sections: walks.map((name) => ({ name })),
          removed,
          checks,
          files: Object.fromEntries(
            inside.map(([name, print]) => [name.slice(folder.length), print]),
          ),
        }
        write(folder + 'recipe.json', JSON.stringify(recipe))
        return number
      }
      await pause('copy')
      if (order.kind !== 'join') {
        await pause('save')
        const removed = old.removed.map((r) =>
          order.ids?.includes(r.id) ? { ...r, restored: false, waiting: undefined } : r,
        )
        const number = order.kind === 'rebuild' ? order.version : map.last + 1
        if (order.kind === 'rebuild')
          throw new FieldError('Practice versions cannot be made again.')
        save(
          number,
          old.sections.map((s) => s.name),
          removed,
          'Removed objects',
          old.checks,
        )
        return { result: { revision: number }, prints }
      }
      await pause('place')
      await pause('match')
      await pause('check')
      const { report: found } = JSON.parse(
        readFileSync(join(root, order.walk, 'practice.json'), 'utf8'),
      )
      if (found.verdict !== 'poor') await pause('gone')
      const walks = old ? old.sections.map((s) => s.name) : [order.first]
      if (!old) save(1, walks, [], 'Started', {})
      const removed = old ? [...old.removed] : []
      if (order.walk.includes('east') && walks.some((name) => name.includes('lift-lobby')))
        removed.push({
          id: 'R0001',
          section: walks.find((name) => name.includes('lift-lobby')),
          centre: [7.35, 2.45, 0.6],
          size: [0.7, 0.7, 1.1],
          restored: true,
          waiting: true,
        })
      await pause('save')
      const number = save(
        (map.last || 1) + 1,
        [...walks, order.walk],
        removed,
        'Added a walk',
        found,
      )
      return { result: { ...found, revision: number }, prints }
    },
  }
}

export function practiceSite({ stepMs = 1500 } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'robot360-practice-')))
  const maps = join(root, 'maps')
  const add = (name, walk) => {
    writeWalk(join(maps, name), walk)
    writeFileSync(
      join(maps, name, 'practice.json'),
      JSON.stringify({ report: walk.report || report('good'), shift: walk.shift }),
    )
  }
  for (const [name, walk] of Object.entries(WALKS)) add(name, walk)
  const saved = mappingSessions(root)
  const { id } = saved.create({ site: 'Example office', floor: 'L3' })
  for (const [name, { label }] of Object.entries(WALKS)) saved.attach(id, name, label)
  const none = () => {
    throw new FieldError('Practice only. Nothing was changed.')
  }
  return {
    dir: join(root, 'joined'),
    dirs: Object.fromEntries(Object.keys(roots).map((name) => [name, join(root, name)])),
    maps,
    sessions: {
      ...saved,
      // A walk mapped in practice gets a made-up map too
      attach(group, name, label) {
        add(name, { x: [60, 168] })
        return saved.attach(group, name, label)
      },
    },
    joiner: practiceJoiner(maps, stepMs),
    recording: {
      status: async () => ({ tracking: false, cameras: [], configured: [] }),
      operate: none,
      live: none,
      busy: () => false,
    },
    command: async () => none(),
    clear: () => rmSync(root, { recursive: true, force: true, maxRetries: 5 }),
  }
}
