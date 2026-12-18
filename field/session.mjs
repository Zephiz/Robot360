import { randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync, renameSync } from 'node:fs'
import { createMapping } from '../workshop/capture/mapping.mjs'

export function journal(file) {
  return {
    read() {
      try {
        const record = JSON.parse(readFileSync(file, 'utf8'))
        if (
          !record?.session ||
          !record.prefix ||
          !(record.saved?.name || Array.isArray(record.saved?.before))
        ) {
          throw new Error('Invalid Field session. Review the saved file before continuing.')
        }
        return record
      } catch (e) {
        if (e.code !== 'ENOENT') throw e
        return null
      }
    },
    write(data) {
      const temp = file + '.' + randomUUID()
      writeFileSync(temp, JSON.stringify(data), { flag: 'wx', mode: 0o600, flush: true })
      renameSync(temp, file)
    },
  }
}

export function slug(value, label, optional = false) {
  const text = typeof value === 'string' ? value.trim() : value
  if (optional && (text == null || text === '')) return ''
  if (typeof text !== 'string' || !/^[a-z0-9][a-z0-9 -]{0,23}$/i.test(text))
    throw new Error(
      label +
        ' must start with a letter or digit. Use up to 24 letters, digits, spaces or hyphens.',
    )
  return text.toLowerCase().replace(/[ -]+/g, '-').replace(/-$/, '')
}

// One mapping session belongs to the host, independent of browser connections.
export function createField({ connect, store, sessions, practice = false, timing = {} }) {
  const control = createMapping({ connect, ...timing })
  let record = store.read()
  if (record?.released) record = null
  let operation = null,
    problem = '',
    change = randomUUID()
  const state = () => {
    const s = control.status()
    const phase = !record
      ? 'idle'
      : s.phase === 'idle' && record.saved
        ? record.saved.name
          ? 'finished'
          : 'restore'
        : s.phase
    return {
      phase,
      practice,
      busy: !!operation,
      problem,
      version: change + '/' + phase,
      site: record?.site || '',
      floor: record?.floor || '',
      section: record?.section || '',
      groupId: record?.groupId || '',
      prefix: record?.prefix || '',
      result: record?.saved?.name || '',
      recovered: !!record?.recovered,
      seconds: record?.started
        ? Math.max(0, Math.floor(((record.ended || Date.now()) - record.started) / 1000))
        : 0,
    }
  }
  function act(request) {
    const { op, version, confirmed, site, floor, section } = request
    const here = state()
    if (operation || version !== here.version)
      throw new Error('Status changed. Review the current session.')
    const allowed = {
      idle: ['connect'],
      connected: ['start', 'edit'],
      building: ['stop'],
      restore: ['resume'],
      uncertain: ['check', 'stop', 'release'],
      finished: ['new'],
    }
    if (!allowed[here.phase]?.includes(op)) throw new Error('Unavailable in this session.')
    if (['start', 'stop', 'release'].includes(op) && confirmed !== true)
      throw new Error('Confirm the action first.')
    if (op === 'connect') {
      const parts = [slug(site, 'Site'), slug(floor, 'Floor', true)]
      const area = slug(section, 'Section', !request.groupId)
      if (request.groupId) {
        const group = sessions?.read(request.groupId)
        if (!group || group.site !== site || group.floor !== (floor || ''))
          throw new Error('Reopen the mapping session.')
      }
      // Keep sections recognizable on disk even when the site has no floor.
      if (area) parts.push('section', area)
      const prefix = parts.filter(Boolean).join('-')
      // The installed robot360-field-map adapter limits prefixes to 49 characters.
      if (prefix.length > 49)
        throw new Error('Shorten the walk details. The map prefix can have at most 49 characters.')
      record = {
        site: site.trim(),
        floor: floor?.trim() || '',
        section: section?.trim() || '',
        prefix,
        session: randomUUID(),
        groupId: request.groupId || '',
      }
    }
    problem = ''
    change = randomUUID()
    if (op === 'new' || op === 'edit') {
      record = null
      // The last verified result on disk remains available until the next start.
      return state()
    }
    const action = op === 'resume' ? 'connect' : op
    const save = (saved) => {
      const updated = {
        ...record,
        recovered: !!saved.name && op === 'check',
        saved,
        ...(saved.name ? { ended: Date.now() } : { started: Date.now() }),
      }
      store.write(updated)
      record = updated
      if (saved.name && record.groupId) {
        try {
          sessions.attach(record.groupId, saved.name, record.section)
        } catch {
          problem = 'Map saved. Open Sessions and add this saved map to the session.'
        }
      }
    }
    operation = control
      .act({ ...record, op: action, save })
      .then(() => {
        if (op === 'release') {
          store.write({ ...record, released: true })
          record = null
        }
      })
      .catch(() => {
        problem =
          op === 'connect' || op === 'resume'
            ? 'Cannot read the map folder. Check access on the robot.'
            : 'Action could not be confirmed. Check the robot before continuing.'
      })
      .finally(() => {
        operation = null
        change = randomUUID()
      })
    return state()
  }
  return { act, state, settled: () => operation }
}
