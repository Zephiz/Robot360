// What a working Field must do on the robot, tried on the pretend one. Every check starts from the same calm state.
import { setTimeout as delay } from 'node:timers/promises'
import {
  differences,
  HOTSPOT,
  install,
  on,
  running,
  setPhone,
  setRobot,
  setX5,
  state,
} from './lab.mjs'
import { phone, until } from './phone.mjs'
import { DEFAULT_ROBOT_HOST } from '../../field/nav.mjs'

const POINTS = [
  { x: 4, y: 0, kind: 0 },
  { x: 4, y: 4, kind: 1, dwellSec: 1, label: 'Corner' },
  { x: -2, y: 4, kind: 0 },
  { x: -2, y: -4, kind: 1 },
]
const OK = {
  link: 'ok',
  blocked: false,
  stuck_s: 20,
  lost_s: 30,
  battery: 80,
  speed: 3,
  late_ids: false,
  front: true,
  rear: true,
  map_jump: false,
  map_dies: false,
}
const X5_OK = {
  reach: true,
  battery: 76,
  free: 80e9,
  total: 128e9,
  card: 'pass',
  stops_after_s: 0,
  hide_newest: false,
  office_returns: true,
  wake_s: 1,
}
const CALM = { x: 0, y: 0, yaw: 0, soft_stop: false, located: true, drive: false }

const p = phone()
let mapName

function must(right, text) {
  if (!right) throw new Error(text)
}
const same = (found, wanted, what) =>
  must(found === wanted, `${what}: found "${found}", expected "${wanted}"`)
async function refused(work, words) {
  const e = await work().then(
    () => null,
    (error) => error,
  )
  must(e, `Field should have refused: ${words}`)
  must(e.message.includes(words), `Field refused with "${e.message}", expected "${words}"`)
}
const robot = async () => (await state()).robot
const still = async () => {
  const a = await robot()
  await delay(500)
  const b = await robot()
  return Math.hypot(a.x - b.x, a.y - b.y) < 0.01
}

// Field may still be looking at the robot before it sends the next point
const walks = () => until('the robot walks', async () => !(await still()))

async function calm() {
  await setPhone(true)
  await setRobot({ ...OK, robot: CALM })
  await setX5({ ...X5_OK, camera: { asleep: false, recording: false, wifi: false } })
  // Another device may have signed in or taken control
  const status = await p.ask('/status').catch(() => p.signIn())
  if (status.control?.mine === false) await p.takeControl(status)
  let s = await p.see()
  if (s.active) await p.routes('stop')
  s = await p.ended()
  if (s.run.runId) await p.routes('clear')
  await setRobot({ robot: CALM })
}

async function route(options = {}, points = POINTS) {
  const saved = await p.routes('save', { route: { name: 'Test loop', map: mapName, points } })
  // The first point is 4 m away. Newer versions of Field want a yes to that.
  return p.routes('start', {
    id: saved.route.id,
    confirmed: true,
    acceptOffRoute: true,
    ...options,
  })
}

const all = { path: true, cameras: ['front', 'rear'] }

// Faults that Field has today. They are shown and do not fail the automatic checks. Remove an entry once it is fixed.
const KNOWN = {
  'The robot stops answering: Stop does not claim that the robot stopped': '23 December 2026',
  'The robot stops answering: Emergency stop does not claim that the robot stopped':
    '23 December 2026',
  'A start that the network delivers late does not move the robot': '23 December 2026',
  'Field is restarted during a route: the robot stops, Stop needs no password and nothing starts by itself':
    '23 December 2026',
  'Field crashes during a route: the robot stops, Stop needs no password and nothing starts by itself':
    '23 December 2026',
}

const checks = [
  {
    name: 'The files on the robot are exactly those of the chosen version',
    async run() {
      const version = await running()
      same((await differences(version)).join('; '), '', 'Differences')
      return version.slice(0, 7)
    },
  },
  {
    name: 'Sign-in works on both of the robot networks and nowhere without the password',
    async run() {
      for (const site of [phone(), phone(HOTSPOT)]) {
        await refused(() => site.ask('/status'), 'Pair this device')
        await refused(() => site.signIn('wrong'), 'Check the robot account password')
        await site.signIn()
        same((await site.ask('/status')).practice, false, 'Practice mode')
      }
    },
  },
  {
    name: 'Mapping makes a new map and loads it',
    async run() {
      const before = (await p.maps()).length
      const name = await p.map('Test office')
      const maps = await p.maps()
      same(maps.length, before + 1, 'Number of maps')
      same(maps.find((m) => m.active)?.name, name, 'Loaded map')
      mapName = name
    },
  },
  {
    name: 'A tracking jump in a map shows a warning that must be accepted',
    async run() {
      const good = mapName
      await setRobot({ map_jump: true })
      mapName = await p.map('Jumped')
      await setRobot({ map_jump: false, robot: CALM })
      const { mapWarning } = await p.ask('/routes?op=overview')
      must(mapWarning, 'Field showed no warning for a map with a tracking jump')
      await refused(() => route(), 'Review the map warning')
      const old = (await p.maps()).find((m) => m.name === good)
      await p.library('apply', { id: old.id, key: old.key, stamp: old.stamp })
      same((await p.maps()).find((m) => m.active).name, good, 'Loaded map')
      mapName = good
      return mapWarning
    },
  },
  {
    name: 'Mapping that ends by itself is not reported as a finished map',
    async run() {
      await setRobot({ map_dies: true })
      if ((await p.ask('/status')).phase === 'finished') await p.act('new')
      await p.act('connect', { site: 'Ends early', floor: '', section: '' })
      await p.phase('connected')
      await p.act('start')
      await until('mapping starts', async () => (await p.ask('/status')).phase !== 'connected')
      await delay(8000)
      await setRobot({ map_dies: false })
      let s = await p.ask('/status')
      if (s.phase === 'building') {
        await p.act('stop')
        s = await until(
          'the stop is settled',
          async () => {
            const now = await p.ask('/status')
            return !now.busy && now
          },
          90,
        )
      }
      const said = `Field says ${s.phase}${s.problem ? ': ' + s.problem : ''}`
      const last = (await p.maps()).some((m) => m.name === s.result)
      if (s.phase === 'uncertain') await p.act('release')
      await until('Field is ready for the next map', async () => !(await p.ask('/status')).busy)
      must(s.phase !== 'finished' || last, said + ', but there is no such map')
      const active = (await p.maps()).find((m) => m.active)
      if (active?.name !== mapName) {
        const old = (await p.maps()).find((m) => m.name === mapName)
        await p.library('apply', { id: old.id, key: old.key, stamp: old.stamp })
      }
      return said
    },
  },
  {
    name: 'A route reaches every point and saves the path and both cameras',
    needs: 'runs',
    async run() {
      await route({ record: all })
      const s = await p.ended(90)
      same(s.run.status, 'completed', 'Route')
      same(s.run.done, POINTS.length, 'Points reached')
      const { files } = s.run.parts[0]
      same(files.map((f) => f.state).join(), 'saved,saved,saved', 'Recordings')
      const at = await robot()
      must(Math.hypot(at.x + 2, at.y + 4) < 0.2, `The robot ended at ${at.x}, ${at.y}`)
      const view = await p.ask('/routes?op=view&id=' + s.run.runId)
      must(view, 'The run cannot be viewed')
      const clip = files.find((f) => f.camera === 'front')
      const query = `/routes?op=video&format=h264&id=${encodeURIComponent(clip.id)}`
      await until(
        'the clip is ready',
        async () =>
          (await p.ask(query.replace('op=video', 'op=clip'))).state === 'ready' ||
          (await p.ask(query.replace('op=video', 'op=clip'))).ready,
        60,
      )
      const video = Buffer.from(await (await p.ask(query, null, { raw: true })).arrayBuffer())
      same(video.subarray(4, 8).toString(), 'ftyp', 'Video')
      return `${s.run.elapsedSec} s, clip ${Math.round(video.length / 1024)} KB`
    },
  },
  {
    name: 'Stop halfway stops the robot, saves the files, and Continue finishes the route',
    needs: 'runs',
    async run() {
      await route({ record: all })
      await p.reached(2)
      await delay(400)
      const s = await p.routes('stop')
      same(s.run.status, 'stopped', 'Route')
      must(await still(), 'The robot still moves after Stop')
      const { run } = await p.ended()
      same(run.parts[0].files.map((f) => f.state).join(), 'saved,saved,saved', 'Recordings')
      must(run.canContinue, 'Continue is not offered')
      const id = run.runId
      await p.ask('/routes?op=resume&id=' + id)
      await p.routes('continue', {
        id,
        confirmed: true,
        acceptOffRoute: true,
        record: { path: true },
      })
      const last = await p.ended(90)
      same(last.run.status, 'completed', 'Continued route')
      same(last.run.parts.length, 2, 'Parts')
      const detail = await p.ask('/routes?op=run&id=' + id)
      const visits = (detail.run || detail).visits.map((v) => v.index)
      same([...new Set(visits)].join(), '0,1,2,3', 'Points visited')
    },
  },
  {
    name: 'The phone loses its connection and the robot finishes the route',
    needs: 'runs',
    async run() {
      await route()
      await p.reached(1)
      await setPhone(false)
      const lost = await p.see().then(
        () => false,
        () => true,
      )
      must(lost, 'The phone was still connected')
      await until(
        'the robot reaches the last point',
        async () => {
          const at = await robot()
          return Math.hypot(at.x + 2, at.y + 4) < 0.1
        },
        60,
      )
      await setPhone(true)
      same((await p.ended()).run.status, 'completed', 'Route')
    },
  },
  {
    name: 'The robot drops the navigation connection: Field ends the run and says why',
    needs: 'runs',
    async run() {
      await route()
      await p.reached(1)
      await setRobot({ speed: 0.3 })
      await walks()
      await setRobot({ link: 'closed' })
      const { run } = await p.ended(20)
      same(run.status, 'failed', 'Route')
      const moves = !(await still())
      await setRobot({ link: 'ok' })
      await p.routes('stop')
      must(await still(), 'The robot still moves after Stop')
      return `"${run.lastError}"${moves ? ' The robot itself walked on until Stop was pressed again.' : ''}`
    },
  },
  {
    name: 'A second device watches a route and can change nothing until it takes control',
    needs: 'control',
    async run() {
      await route()
      await p.reached(1)
      const second = phone(HOTSPOT)
      const seen = await second.watch()
      must(seen.routing, 'The second device does not see the route')
      // Newer versions let every device stop the robot
      const anyStop = 'stop' in seen
      const ops = ['estop', 'start', 'continue', 'manual', 'localize', 'clear']
      for (const op of anyStop ? ops : ['stop', ...ops])
        await refused(() => second.routes(op, { confirmed: true }), 'only watching')
      await refused(() => second.act('start'), 'only watching')
      must((await p.see()).active, 'The route stopped')
      must(!(await still()), 'The robot stopped')
      await second.takeControl(seen)
      must(!(await still()), 'Taking control stopped the robot')
      if (!anyStop) await refused(() => p.routes('stop'), 'only watching')
      const { run } = await second.routes('stop')
      same(run.status, 'stopped', 'Route')
      must(await still(), 'The robot did not stop')
      await second.ended()
      // The first device continues the run that the second one stopped
      await p.takeControl(await p.ask('/status'))
      await p.routes('continue', { id: run.runId, confirmed: true })
      const done = (await p.ended(90)).run
      same(done.status, 'completed', 'Route')
      same(done.parts.length, 2, 'Parts of the run')
    },
  },
  {
    name: 'A watching device and one that signed out can stop the route',
    needs: 'anyStop',
    async run() {
      const second = phone(HOTSPOT)
      await second.watch()
      for (const signedOut of [false, true]) {
        await route()
        await p.reached(1)
        if (signedOut)
          same((await second.ask('/unpair', {})).stop, 'route', 'Stop after signing out')
        await second.routes('stop')
        must(await still(), 'The robot did not stop')
        const { run } = await p.ended()
        same(run.status, 'stopped', 'Route')
        same((await p.ask('/status')).control.mine, true, 'The first device is in control')
      }
    },
  },
  {
    name: 'The watch code lets somebody watch and stop a route, and never control the robot',
    needs: 'watchCode',
    async run() {
      const { code } = await p.ask('/watch', { op: 'new' })
      const guest = phone(HOTSPOT)
      const seen = await guest.ask('/pair', { code: code.toLowerCase() })
      same(seen.control.viewer, true, 'Came in with the watch code')
      await route()
      await p.reached(1)
      await refused(() => guest.takeControl(seen), 'can only watch')
      for (const op of ['estop', 'start', 'continue', 'manual', 'localize', 'mark', 'clear'])
        await refused(() => guest.routes(op, { confirmed: true }), 'only watching')
      must(!(await still()), 'The robot stopped')
      await guest.routes('stop')
      must(await still(), 'The robot did not stop')
      await p.ended()
      await p.ask('/watch', { op: 'off' })
      await refused(() => guest.ask('/status'), 'Pair this device')
      await refused(() => phone(HOTSPOT).ask('/pair', { code }), 'Check the robot account password')
    },
  },
  {
    name: 'A mark that waited on a phone gets the place where the robot was at the tap, once',
    needs: 'watchCode',
    async run() {
      await setRobot({ speed: 0.5 })
      const { run } = await route()
      await walks()
      await delay(3000)
      const then = await robot()
      const tapped = Date.now()
      // The phone has no connection for the rest of the walk
      await delay(5000)
      const now = await robot()
      must(Math.hypot(now.x - then.x, now.y - then.y) > 1, 'The robot did not walk on')
      await p.routes('stop')
      await p.ended()
      const mark = crypto.randomUUID()
      const send = () =>
        p.routes('mark', { id: run.runId, mark, ago: Date.now() - tapped, note: 'Leak' })
      const saved = (await send()).mark
      await send()
      const off = saved.pose && Math.hypot(saved.pose.x - then.x, saved.pose.y - then.y)
      must(off !== null && off < 0.5, `The mark is ${off} m from the place of the tap`)
      const { marks } = (await p.ask('/routes?op=view&id=' + run.runId)).run
      same(marks.length, 1, 'Marks')
      return `${off.toFixed(2)} m from the place of the tap`
    },
  },
  {
    name: 'The robot is moved or lost while the recordings start: it does not get its first point',
    needs: 'anyStop',
    async run() {
      const said = []
      for (const change of [{ x: 0, y: 3 }, { located: false }]) {
        await setRobot({ robot: CALM })
        await setX5({ wake_s: 8, camera: { asleep: true } })
        await route({ record: { x5: true } })
        await delay(3000)
        await setRobot({ robot: change })
        const { run } = await p.ended(120)
        same(run.status, 'failed', 'Route')
        must(await still(), 'The robot moved')
        const { x, y } = await robot()
        must(Math.hypot(x, y - (change.y || 0)) < 0.1, 'The robot walked off')
        said.push(run.lastError)
      }
      return said.join(' ')
    },
  },
  {
    name: 'The link to the robot fails: Field says how old the position is, and a Soft E-stop does not arrive late',
    needs: 'anyStop',
    async run() {
      const cut = (how) =>
        on('nos', `iptables ${how} OUTPUT -d ${DEFAULT_ROBOT_HOST} -p tcp --dport 30001 -j DROP`)
      await setRobot({ speed: 0.2 })
      await route()
      await walks()
      let old
      await cut('-I')
      try {
        old = await until(
          'Field says that the robot is silent',
          async () => {
            const { routeStatus } = await p.ask('/status')
            return routeStatus.silent > 5 && routeStatus.silent
          },
          20,
        )
        const { run } = await p.routes('estop')
        must(run.unconfirmed, 'Field said that the robot stopped')
        await delay(7000)
      } finally {
        await cut('-D')
      }
      await until('the robot confirms the stop', async () => !(await p.see()).run.unconfirmed, 40)
      must(await still(), 'The robot still walks')
      must(!(await robot()).soft_stop, 'The Soft E-stop arrived after the link came back')
      return `Silent for ${old} s`
    },
  },
  ...['stop', 'estop'].map((op) => ({
    name: `The robot stops answering: ${op === 'stop' ? 'Stop' : 'Emergency stop'} does not claim that the robot stopped`,
    needs: 'runs',
    async run() {
      await route()
      await p.reached(1)
      await setRobot({ speed: 0.3 })
      await walks()
      await setRobot({ link: 'silent' })
      await delay(300)
      const { run } = await p.routes(op)
      const moves = !(await still())
      await setRobot({ link: 'ok' })
      await p.routes('stop')
      const said = [run.status, run.lastError, run.log.at(-1).text].filter(Boolean).join(', ')
      must(moves, 'The pretend robot should have gone on walking')
      must(
        run.status !== 'stopped' || run.lastError,
        `Field said "${said}" while the robot was still walking`,
      )
      return said
    },
  })),
  {
    name: 'A start that the network delivers late does not move the robot',
    async run() {
      const { route: saved } = await p.routes('save', {
        route: { name: 'Test loop', map: mapName, points: POINTS },
      })
      const pass = await p.pass()
      await delay(8000)
      const answer = await p.routes('start', { id: saved.id, confirmed: true, pass }).then(
        () => 'started',
        (e) => e.message,
      )
      await delay(1000)
      must(await still(), 'The robot walked off 8 seconds after the tap')
      return answer
    },
  },
  ...[
    ['Field is restarted', 'systemctl restart robot360-field'],
    ['Field crashes', 'kill -9 $(systemctl show -p MainPID --value robot360-field)'],
  ].map(([what, command]) => ({
    name: `${what} during a route: the robot stops, Stop needs no password and nothing starts by itself`,
    needs: 'runs',
    async run() {
      await route({ record: { path: true } })
      await p.reached(1)
      await setRobot({ speed: 0.3 })
      await walks()
      const from = await robot()
      await on('nos', command)
      // The page asks again and again, with the sign-in it has
      const first = await until(
        'Field answers',
        () =>
          p.see().then(
            (s) => s,
            (e) => (e.status === 401 ? 'signed out' : null),
          ),
        40,
      )
      if (first === 'signed out') await p.signIn()
      const { run } = await p.ended(30)
      await until('the robot stands still', still, 30)
      const at = await robot()
      const { x, y } = POINTS[1]
      must(Math.hypot(at.x - x, at.y - y) > 0.3, 'The robot walked on to its point')
      must(first !== 'signed out', 'Stop needs the password again')
      // Field says "Stop not confirmed" until the robot has stood still for a while
      const now = await until(
        'the stop is confirmed',
        async () => {
          const { run } = await p.see()
          return !run.unconfirmed && run
        },
        15,
      )
      must(['stopped', 'interrupted'].includes(now.status), 'Route: ' + now.status)
      must(run.canContinue, 'Continue is not offered')
      await delay(1500)
      const later = await robot()
      must(Math.hypot(at.x - later.x, at.y - later.y) < 0.01, 'The robot moved on by itself')
      // After a crash, the path recorder goes on until the operator continues or finishes the run
      await p.routes('clear')
      const detail = await p.ask('/routes?op=run&id=' + run.runId)
      same((detail.run || detail).parts[0].files[0]?.state, 'saved', 'Path recording')
      return `The robot walked ${Math.hypot(at.x - from.x, at.y - from.y).toFixed(1)} m before it stopped, at 0.3 m/s`
    },
  })),
  {
    name: 'An obstacle ends the route with a reason',
    needs: 'runs',
    async run() {
      await setRobot({ stuck_s: 2 })
      await route()
      await p.reached(1)
      await setRobot({ blocked: true })
      const { run } = await p.ended(20)
      same(run.status, 'failed', 'Route')
      must(run.canContinue, 'Continue is not offered')
      return run.lastError
    },
  },
  {
    name: 'Emergency stop stops the robot, and the next start says why it cannot move',
    needs: 'runs',
    async run() {
      await route()
      await p.reached(1)
      await walks()
      const { run } = await p.routes('estop')
      same(run.status, 'stopped', 'Route')
      must((await robot()).soft_stop, 'The robot is not in emergency stop')
      must(await still(), 'The robot still moves')
      await p.ended()
      await route()
      const next = await p.ended()
      same(next.run.status, 'failed', 'Next route')
      return next.run.lastError
    },
  },
  {
    name: 'A lost position stops the route, blocks a new one, and Set position brings it back',
    needs: 'runs',
    async run() {
      await setRobot({ lost_s: 2 })
      await route()
      await p.reached(1)
      await setRobot({ robot: { located: false } })
      const { run } = await p.ended(20)
      same(run.status, 'failed', 'Route')
      await refused(() => route(), 'localization is lost')
      const { x, y, yaw } = await robot()
      await p.routes('localize', { x: x + 0.3, y, yaw })
      await until('the robot knows its position', async () => (await robot()).located, 15)
      await route()
      await p.reached(1)
      await p.routes('stop')
      return run.lastError
    },
  },
  {
    name: 'Arrival messages with a new number still count',
    needs: 'runs',
    async run() {
      await setRobot({ late_ids: true })
      await route({}, POINTS.slice(0, 2))
      same((await p.ended()).run.status, 'completed', 'Route')
    },
  },
  {
    name: 'A robot camera without pictures keeps the robot where it is',
    needs: 'runs',
    async run() {
      await setRobot({ rear: false })
      await route({ record: all })
      const { run } = await p.ended(40)
      same(run.status, 'failed', 'Route')
      must(Math.hypot((await robot()).x, (await robot()).y) < 0.01, 'The robot moved')
      return run.lastError
    },
  },
  {
    name: 'Low robot battery stops the start with a reason',
    needs: 'runs',
    async run() {
      await setRobot({ battery: 10 })
      await route()
      const { run } = await p.ended()
      same(run.status, 'failed', 'Route')
      return run.lastError
    },
  },
  {
    name: 'The X5 wakes up, records the route and gives the name of its clip',
    needs: 'x5',
    async run() {
      await setX5({ camera: { asleep: true } })
      await route({ record: { x5: true } })
      await p.reached(1, 120)
      must((await state()).x5.recording, 'The X5 is not recording')
      await p.routes('mark')
      const { run } = await p.ended(90)
      same(run.status, 'completed', 'Route')
      same(run.marks.length, 1, 'Marks')
      const clip = run.parts[0].files.find((f) => f.kind === 'x5')
      const { x5 } = await state()
      must(!x5.recording, 'The X5 still records')
      same(clip.name, x5.clips.at(-1), 'Clip')
    },
  },
  {
    name: 'The X5 stops by itself during a run and Field shows it',
    needs: 'x5',
    async run() {
      await setX5({ stops_after_s: 5 })
      await p.routes('manual', { name: 'X5 test', record: { x5: true } })
      const s = await until(
        'Field notices',
        async () => {
          const now = await p.see()
          const gap = now.run.parts[0].gaps.find((g) => g.id === 'x5')
          return gap && now
        },
        60,
      )
      await p.routes('stop')
      await p.ended(60)
      return s.run.parts[0].gaps[0].text
    },
  },
  {
    name: 'The X5 goes out of reach: Field says that it may still be recording',
    needs: 'x5',
    async run() {
      await p.routes('manual', { name: 'X5 far', record: { x5: true } })
      await until('it records', async () => (await p.see()).run.status === 'running', 60)
      await setX5({ reach: false })
      await until(
        'Field notices',
        async () => (await p.see()).run.parts[0].gaps.some((g) => g.id === 'x5'),
        90,
      )
      const { run } = await p.routes('stop')
      const end = await p.ended(120)
      const clip = end.run.parts[0].files.find((f) => f.kind === 'x5')
      same(clip.state, 'unconfirmed', 'X5 clip')
      must((await state()).x5.recording, 'The pretend X5 should have gone on recording')
      return end.run.parts[0].problem || run.lastError
    },
  },
  {
    name: 'Battery and card of the X5 are read over its Wi-Fi, and the office Wi-Fi comes back',
    needs: 'details',
    async run() {
      await setX5({ battery: 41, free: 3e9 })
      await p.routes('readX5')
      // The office way is gone while GOS is on the camera's Wi-Fi. Look through the hotspot, as a phone would.
      const near = phone(HOTSPOT)
      await near.signIn()
      const read = await until(
        'the reading is there',
        async () => {
          const { recorders } = await near.ask('/routes?op=recorders')
          return !recorders.x5.reading && recorders.x5.details
        },
        150,
      )
      await p.signIn()
      same(read.problem, '', 'Problem')
      same(read.battery, 41, 'Battery')
      must(Math.abs(read.free - 3e9) < 1e6, `Free space ${read.free}`)
    },
  },
]

// The live view as the page asks for it: one picture after the other
async function livePicture(who, view, after = 0, more = '') {
  const r = await who.ask(`/live?view=${view}&after=${after}${more}`, null, { raw: true })
  must(r.ok, `The live view answered ${r.status}`)
  const head = r.headers.get('x-live')
  if (!head) return { waiting: (await r.json()).waiting }
  return { ...JSON.parse(head), data: Buffer.from(await r.arrayBuffer()) }
}
const firstPicture = (who, view, seconds = 15) =>
  until(
    `the first live picture (${view})`,
    async () => {
      const seen = await livePicture(who, view)
      return seen.data && seen
    },
    seconds,
  )
async function follow(who, view, ms) {
  const seen = []
  for (let after = 0, end = Date.now() + ms; Date.now() < end;) {
    const picture = await livePicture(who, view, after)
    if (picture.data) seen.push(picture)
    after = picture.n || 0
  }
  return seen
}
const liveWorkers = async () =>
  (
    await on('nos', "pgrep -af 'robot360-lidar|[m]pjpeg|[h]evc pipe:1' | grep -v pgrep", {
      allowFailure: true,
    })
  ).text

checks.push(
  {
    name: 'The live view shows the LiDAR and both cameras to two devices and ends by itself',
    needs: 'live',
    async run() {
      const { live } = await p.ask('/status')
      same(live.views.join(), 'lidar,front,rear', 'Live views')
      await refused(() => phone().ask('/live?view=lidar'), 'Pair this device')
      const second = phone(HOTSPOT)
      await second.watch()
      await Promise.all(live.views.map((view) => firstPicture(p, view)))
      same(
        (await liveWorkers()).split('\n').filter((l) => l.includes('--listen')).length,
        1,
        'LiDAR programs',
      )
      const [points, front, rear] = await Promise.all([
        ...live.views.map((view) => follow(p, view, 5000)),
        follow(second, 'lidar', 5000),
        follow(second, 'front', 5000),
      ])
      must(points.length > 15, `Only ${points.length} LiDAR pictures in 5 s`)
      for (const camera of [front, rear]) {
        must(camera.length > 15, `Only ${camera.length} camera pictures in 5 s`)
        same(camera[0].data.subarray(0, 2).toString('hex'), 'ffd8', 'Camera picture')
      }
      const last = points.at(-1)
      same(last.data.length, last.points * 6, 'Size of a LiDAR picture')
      const at = await robot()
      must(last.pose, 'The LiDAR picture has no position')
      same(last.frame, 'map', 'Frame')
      must(Math.hypot(last.pose[0] - at.x, last.pose[1] - at.y) < 0.1, `Position ${last.pose}`)
      const map = await livePicture(p, 'map', 0, '&map=' + encodeURIComponent(mapName))
      must(map.points > 1000, `The saved map has ${map.points} points`)
      await until('the live programs end', async () => !(await liveWorkers()), 12)
      return `${points.length / 5} LiDAR and ${front.length / 5} camera pictures a second`
    },
  },
  {
    name: 'Stop is quick and a recording goes first while every live preview is open',
    needs: 'live',
    async run() {
      const second = phone(HOTSPOT)
      await second.watch()
      const views = ['lidar', 'front', 'rear']
      await Promise.all(views.map((view) => firstPicture(p, view)))
      let open = true
      const watching = [p, second].flatMap((who) =>
        views.map(async (view) => {
          const kinds = new Set()
          for (let after = 0; open;) {
            const seen = await livePicture(who, view, after)
            after = seen.n || 0
            if (seen.data) kinds.add(!!seen.recording)
          }
          return kinds
        }),
      )
      let took, readers, run
      try {
        await route({ record: all })
        await p.reached(1)
        readers = await on('nos', "pgrep -fc '^/usr/bin/ffmpeg|^ffmpeg'", {
          allowFailure: true,
        })
        const began = Date.now()
        // Field answers after the robot has confirmed the stop. The robot itself has to stand still long before that.
        const answer = p.routes('stop')
        for (let last, at; ; last = at) {
          at = await robot()
          if (last && at.x === last.x && at.y === last.y) break
          await delay(60)
        }
        took = Date.now() - began
        same((await answer).run.status, 'stopped', 'Route')
        must(took < 500, `The robot stood still after ${took} ms`)
        ;({ run } = await p.ended())
      } finally {
        open = false
      }
      const kinds = await Promise.all(watching)
      same(run.parts[0].files.map((f) => f.state).join(), 'saved,saved,saved', 'Recordings')
      must(kinds[1].has(true), 'The preview did not show the picture of the recording')
      same(readers.text, '2', 'Programs that read a camera during the recording')
      return `The robot stood still after ${took} ms`
    },
  },
  {
    name: 'The camera previews pause while the robot walks, and the LiDAR goes on',
    needs: 'live',
    async run() {
      await Promise.all(['front', 'rear'].map((view) => firstPicture(p, view)))
      await route()
      const paused = async (view) =>
        /while the robot walks/.test((await livePicture(p, view)).waiting)
      await until(
        'both cameras pause',
        async () => (await paused('front')) && (await paused('rear')),
        3,
      )
      same(/ffmpeg/.test(await liveWorkers()), false, 'Camera programs')
      await firstPicture(p, 'lidar')
      await p.routes('stop')
      await p.ended()
      await firstPicture(p, 'front')
    },
  },
  {
    name: 'A camera preview comes back by itself after the camera was away, and comes last on the computer',
    needs: 'live',
    async run() {
      await Promise.all(['front', 'rear'].map((view) => firstPicture(p, view)))
      const { text } = await on(
        'nos',
        "for p in $(pgrep -f '^/usr/bin/ffmpeg'); do sed 's/.* nice //' /proc/$p/autogroup; done",
      )
      same(text.split('\n').join(), '19,19,19,19', 'Place of the four camera programs')
      await setRobot({ front: false })
      try {
        await until(
          'the front camera is missed',
          async () => /no picture/.test((await livePicture(p, 'front')).waiting),
          12, // FFmpeg waits 5 seconds for a silent camera
        )
        await delay(3000)
      } finally {
        await setRobot({ front: true })
      }
      await firstPicture(p, 'front', 8)
    },
  },
  {
    name: 'An open camera preview lets go when the Wizard starts to record that camera, and asks',
    needs: 'live',
    async run() {
      const guest = phone(HOTSPOT)
      await guest.watch()
      await firstPicture(p, 'front')
      const file = '/home/user/robot360_cams/front.run'
      const asked = async (who, more) => (await livePicture(who, 'front', 0, more)).ask
      try {
        // As the Wizard marks its recording
        await on('nos', `mkdir -p ${file.replace(/[^/]+$/, '')} && touch ${file}`)
        await until('the question', () => asked(p), 5)
        await until('the camera programs end', async () => !/ffmpeg/.test(await liveWorkers()), 4)
        same(await asked(guest, '&anyway=1'), false, 'Question to a device that only watches')
        await delay(3000)
        same(/ffmpeg/.test(await liveWorkers()), false, 'Camera programs without a yes')
        await livePicture(p, 'front', 0, '&anyway=1')
        await firstPicture(p, 'front')
      } finally {
        await on('nos', `rm -f ${file}`)
      }
    },
  },
  {
    name: 'The live view says why there is no picture, and Field works on',
    needs: 'live',
    async run() {
      await until('the live programs end', async () => !(await liveWorkers()), 12)
      await on('nos', 'mv /opt/ros/foxy/setup.bash /opt/ros/foxy/setup.off')
      try {
        const said = await until('a reason', async () => {
          const { waiting } = await livePicture(p, 'lidar')
          return waiting !== 'Waiting for the first picture.' && waiting
        })
        must(said.includes('was not found'), said)
        await p.see()
      } finally {
        await on('nos', 'mv /opt/ros/foxy/setup.off /opt/ros/foxy/setup.bash')
      }
      await firstPicture(p, 'lidar')
      const { text } = await on(
        'nos',
        'runuser -u robot360-field -- sudo -n /usr/local/sbin/robot360-lidar --listen 2>&1',
        { allowFailure: true },
      )
      must(
        /password is required|not allowed/.test(text),
        `The LiDAR program takes options: ${text}`,
      )
    },
  },
  {
    name: 'The installer changes nothing while the robot runs a route',
    needs: 'x5',
    async run() {
      await setRobot({ speed: 0.2 })
      await route()
      const { code, text } = await install(await running(), { quiet: true })
      const stopped = /STOP: .*/.exec(text)?.[0].trim()
      must(code && stopped, `The installer went on. It ended with "${text.split('\n').at(-1)}"`)
      must((await p.see()).active, 'The route did not go on')
      return stopped
    },
  },
  {
    name: 'The installer puts the same version on again, and its way back works',
    needs: 'x5',
    async run() {
      const version = await running()
      const { code, text } = await install(version, { quiet: true })
      same(code, 0, 'Installer')
      const back = /To go back: sudo (sh \S+)/.exec(text)[1]
      same((await differences(version)).join('; '), '', 'Differences')
      await on('nos', back)
      await until(
        'Field answers',
        () =>
          p.ask('/status').then(
            () => true,
            (e) => e.status === 401,
          ),
        30,
      )
      same((await differences(version)).join('; '), '', 'Differences after going back')
      await p.signIn()
      same(
        (await p.maps()).some((m) => m.name === mapName),
        true,
        'The map is still there',
      )
    },
  },
)

// Which X5 functions this Field has on this robot
async function functions() {
  // Before the X5 helper, Field had no recordings with a route, no Continue and no list of recorders
  const { recorders } = await p.ask('/routes?op=recorders').catch(() => ({}))
  const { control, stop, live } = await p.ask('/status')
  return {
    anyStop: stop !== undefined,
    runs: !!recorders,
    x5: !!recorders?.x5,
    live: !!live,
    details: !!recorders?.x5?.canRead,
    control: !!control,
    watchCode: control?.viewer !== undefined,
  }
}

export async function check(names, say = console.log) {
  await p.signIn()
  const has = await functions()
  mapName = (await p.maps()).find((m) => m.active)?.name
  const wanted = checks.filter(
    (c) => !names?.length || names.some((n) => c.name.toLowerCase().includes(n.toLowerCase())),
  )
  const results = []
  for (const c of wanted) {
    if (c.needs && !has[c.needs]) {
      say(`-  ${c.name}\n     Not in this version of Field`)
      continue
    }
    const began = Date.now()
    let result
    try {
      await calm()
      if (!mapName && !/Sign-in|Mapping makes/.test(c.name)) mapName = await p.map('Test office')
      result = { name: c.name, ok: true, text: (await c.run()) || '' }
    } catch (e) {
      result = { name: c.name, ok: false, text: e.message }
    }
    result.known = !result.ok && KNOWN[c.name]
    if (result.ok && KNOWN[c.name])
      result.text += ' This was a known fault. Remove it from the list in checks.mjs.'
    result.seconds = Math.round((Date.now() - began) / 1000)
    results.push(result)
    say(
      `${result.ok ? '✓' : result.known ? '!' : '✗'}  ${c.name} (${result.seconds} s)${result.text ? '\n     ' + result.text : ''}`,
    )
  }
  await calm().catch(() => {})
  await setRobot({ speed: 1 }).catch(() => {})
  return results
}
