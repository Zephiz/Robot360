import { randomUUID } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { FieldError } from './storage.mjs'
import { slug } from './session.mjs'

const valid = (id) =>
  typeof id === 'string' && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)

export function mappingSessions(config) {
  const root = join(config, 'sessions')
  mkdirSync(root, { recursive: true, mode: 0o700 })
  function read(id) {
    if (!valid(id) || !existsSync(join(root, id, 'session.json')))
      throw new FieldError('Choose a saved session.')
    const data = JSON.parse(readFileSync(join(root, id, 'session.json'), 'utf8'))
    if (data.id !== id || !Array.isArray(data.sections))
      throw new FieldError('Cannot read session. Check its saved file.')
    return data
  }
  function save(data) {
    data.revision = randomUUID()
    const dir = join(root, data.id)
    const tmp = join(dir, data.revision + '.tmp')
    writeFileSync(tmp, JSON.stringify(data, null, 2), { flag: 'wx', mode: 0o600, flush: true })
    renameSync(tmp, join(dir, 'session.json'))
    return data
  }
  function list() {
    return readdirSync(root)
      .filter(valid)
      .map(read)
      .sort((a, b) => b.created - a.created)
  }
  function create({ site, floor }) {
    try {
      slug(site, 'Site')
      slug(floor, 'Floor', true)
    } catch (e) {
      throw new FieldError(e.message)
    }
    if ([site.trim(), floor?.trim()].filter(Boolean).join('-').length > 39)
      throw new FieldError('Shorten the site or floor to leave room for a section.')
    const id = randomUUID()
    mkdirSync(join(root, id), { mode: 0o700 })
    return save({
      id,
      site: site.trim(),
      floor: floor?.trim() || '',
      created: Date.now(),
      sections: [],
    })
  }
  function attach(id, map, label) {
    const data = read(id)
    if (data.sections.some((s) => s.map === map)) return data
    data.sections.push({ map, label: label || map })
    return save(data)
  }
  function edit({ id, revision, op, map, label }) {
    const data = read(id)
    if (revision !== data.revision) throw new FieldError('Session changed. Open it again.')
    if (
      typeof label !== 'string' ||
      label.trim().length > 60 ||
      (!label.trim() && op === 'renameSection')
    )
      throw new FieldError('Use a section name of up to 60 characters.')
    if (op === 'addSection') return attach(id, map, label.trim())
    const entry = data.sections.find((s) => s.map === map)
    if (!entry) throw new FieldError('Select an existing section.')
    if (op === 'renameSection') entry.label = label.trim()
    else if (op === 'unlinkSection') data.sections = data.sections.filter((s) => s !== entry)
    else throw new FieldError('Unknown session action.')
    return save(data)
  }
  async function preview(id) {
    if (!read(id).preview) throw new FieldError('No combined preview yet.')
    return readFile(join(root, id, 'preview.png'))
  }
  return {
    read,
    list,
    create,
    attach,
    edit,
    preview,
    protectedMaps: () => new Set(list().flatMap((s) => s.sections.map((entry) => entry.map))),
  }
}
