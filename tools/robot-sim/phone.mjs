// Uses Field the way the operator's phone does, through the same requests as the page.
import { setTimeout as delay } from 'node:timers/promises'
import { FIELD, PASSWORD } from './lab.mjs'

export class Refused extends Error {}

export async function until(what, test, seconds = 30) {
  const end = Date.now() + seconds * 1000
  let last
  while (Date.now() < end) {
    last = await test()
    if (last) return last
    await delay(200)
  }
  throw new Error(`Not within ${seconds} seconds: ${what}`)
}

export function phone(site = FIELD) {
  let cookie = ''
  async function ask(path, body, { raw = false, timeout = 30000 } = {}) {
    const headers = { cookie }
    if (body)
      Object.assign(headers, {
        origin: site,
        'content-type': 'application/json',
        'x-field': 'mapping',
      })
    const signal = AbortSignal.timeout(timeout)
    const answer = await fetch(site + path, {
      method: body ? 'POST' : 'GET',
      headers,
      body: body && JSON.stringify(body),
      signal,
    })
    const given = answer.headers.get('set-cookie')
    if (given) cookie = given.split(';')[0]
    if (raw) return answer
    const value = await answer.json()
    if (!answer.ok)
      throw Object.assign(new Refused(value.error || 'Refused'), { status: answer.status })
    return value
  }
  // Newer versions of Field want a fresh pass with every start, so that a late one cannot move the robot
  const pass = () =>
    ask('/routes', { op: 'ready' }).then(
      (answer) => answer.pass,
      () => undefined,
    )
  const routes = async (op, more = {}) =>
    ask('/routes', {
      op,
      ...(['start', 'continue'].includes(op) && !('pass' in more) && { pass: await pass() }),
      ...more,
    })
  const library = async (op, item, more = {}) => {
    const { version } = await ask('/status')
    return ask('/library', { op, version, confirmed: true, ...item, ...more })
  }
  const act = async (op, more = {}) => {
    const { version } = await ask('/status')
    return ask('/action', { op, version, confirmed: true, ...more })
  }
  const phase = (wanted, seconds) =>
    until(
      `mapping is ${wanted}`,
      async () => {
        const s = await ask('/status')
        if (s.problem && !s.busy) throw new Error(s.problem)
        return s.phase === wanted && !s.busy && s
      },
      seconds,
    )
  // Newer versions of Field let one device control and the others watch
  const takeControl = ({ control: { id } }) => ask('/control', { id, confirmed: true })
  return {
    ask,
    pass,
    takeControl,
    routes,
    library,
    act,
    phase,
    watch: () => ask('/pair', { code: PASSWORD }),
    async signIn(code = PASSWORD) {
      const s = await ask('/pair', { code })
      return s.control?.mine === false ? takeControl(s) : s
    },
    see: () => ask('/routes?op=status'),
    maps: async () => (await ask('/library?op=list&id=maps')).files.filter((f) => f.map),
    // Waits until the run is over and its recordings are saved
    ended: (seconds = 60) =>
      until(
        'the run ends',
        async () => {
          const s = await ask('/routes?op=status')
          return !s.active && !s.saving && s
        },
        seconds,
      ),
    reached: (points, seconds = 60) =>
      until(
        `point ${points} is reached`,
        async () => {
          const s = await ask('/routes?op=status')
          if (!s.active) throw new Error(`The run ended early: ${s.run.status} ${s.run.lastError}`)
          return s.run.done >= points && s
        },
        seconds,
      ),
    async map(site, walkSeconds = 6) {
      if ((await ask('/status')).phase === 'finished') await act('new')
      await act('connect', { site, floor: '', section: '' })
      await phase('connected')
      await act('start')
      await phase('building')
      await delay(walkSeconds * 1000)
      await act('stop')
      return (await phase('finished', 60)).result
    },
  }
}
