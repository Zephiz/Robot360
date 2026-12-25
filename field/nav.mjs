// Lynx M20 Pro inspection & navigation protocol client (Development Guide V1.3.1, §1.2 & §1.4).
// Onboard Field connects to the M20 motion host. The desktop uses its own private settings.
// Keeps workshop/lib/robotproto.mjs strictly read-only.
import net from 'node:net'
import { NAV_STATUS, NAV_ERROR } from '../workshop/lib/navlog.mjs'
import {
  Deframer,
  encode,
  isCallStatus,
  poseRecord,
  isPoseItems,
} from '../workshop/lib/robotproto.mjs'

export const DEFAULT_ROBOT_HOST = '10.21.31.103'
export const DEFAULT_TCP_PORT = 30001

export const GAIT = {
  FLAT: 0x3002,
  STAIR: 0x3003,
}

export const POINT_KIND = {
  TRANSITION: 0,
  TASK: 1,
  CHARGE: 3,
}

export const NAV_MODE = {
  STRAIGHT: 0,
  AUTO: 1,
}

export const SPEED = {
  NORMAL: 0,
  LOW: 1,
  HIGH: 2,
}

export const MOTION_PARAM = {
  IDLE: 0,
  STAND: 1,
  SOFT_ESTOP: 2,
  DAMPING: 3,
  SIT: 4,
}

export const num = (v) => {
  if (v === undefined || v === null || v === '') return null
  const n = typeof v === 'string' && /^0x/i.test(v) ? parseInt(v, 16) : Number(v)
  return Number.isFinite(n) ? n : null
}

const hex = (n) => (n === null ? null : '0x' + n.toString(16).toUpperCase().padStart(4, '0'))

export function describeNavError(code) {
  const n = num(code)
  if (n === null || n === 0) return { code: 0, hex: null, name: 'none' }
  return { code: n, hex: hex(n), name: NAV_ERROR[n] || 'error ' + hex(n) }
}

export function buildNavTaskItems(point, value) {
  const navMode = point.navMode === NAV_MODE.AUTO ? NAV_MODE.AUTO : NAV_MODE.STRAIGHT
  // Development Guide V1.3.1 §1.4.4: Auto navigation supports only Flat gait and Low speed.
  const gait =
    navMode === NAV_MODE.AUTO ? GAIT.FLAT : point.gait === GAIT.STAIR ? GAIT.STAIR : GAIT.FLAT
  const speed =
    navMode === NAV_MODE.AUTO
      ? SPEED.LOW
      : [SPEED.NORMAL, SPEED.LOW, SPEED.HIGH].includes(point.speed)
        ? point.speed
        : SPEED.NORMAL
  const kind = [POINT_KIND.TRANSITION, POINT_KIND.TASK, POINT_KIND.CHARGE].includes(point.kind)
    ? point.kind
    : POINT_KIND.TRANSITION
  return {
    Value: value,
    MapID: 0,
    PosX: +Number(point.x).toFixed(4),
    PosY: +Number(point.y).toFixed(4),
    PosZ: +Number(point.z || 0).toFixed(4),
    AngleYaw: +Number(point.yaw || 0).toFixed(5),
    PointInfo: kind,
    Gait: gait,
    Speed: speed,
    Manner: 0,
    ObsMode: point.obsMode === 1 ? 1 : 0,
    NavMode: navMode,
  }
}

// A connection on which the robot has been silent for this long is dead, even if nothing closed it
const QUIET_MS = 15000
// A stop does not wait that long. Without any reaction it goes out again on a new connection.
const STUCK_MS = 2000
// Nobody expects a Soft E-stop any more after this time. It could drop the robot while someone drives it.
const SOFT_MS = 5000

export function createNavClient({
  host = DEFAULT_ROBOT_HOST,
  port = DEFAULT_TCP_PORT,
  quietMs = QUIET_MS,
  softMs = SOFT_MS,
  stuckMs = STUCK_MS,
  // Gets everything the robot says, also what nobody asked for
  onFrame = null,
} = {}) {
  if (!net.isIPv4(host)) throw new Error('Robot navigation host must be an IPv4 address.')
  let sock = null
  let connecting = null
  let connections = 0
  let nextId = Math.floor(Math.random() * 1000)
  const pending = new Map()

  // Without a socket: every request
  function failAll(err, s) {
    for (const p of [...pending.values()]) if (!s || p.s === s) p.reject(err)
  }

  // Closes a connection on which the robot does not answer. A reset also throws away what was not delivered yet, so
  // an old command cannot reach the robot later. The next request opens a new connection.
  function drop(s, ms) {
    if (sock === s) sock = null
    s.resetAndDestroy()
    const text = `no answer from the robot for ${Math.round(ms / 1000)} seconds`
    failAll(Object.assign(new Error(text), { dropped: true }), s)
  }

  function handleFrame(m) {
    onFrame?.(m)
    if (!m.ok) return
    let key = m.id
    let p = pending.get(key)
    if (!p || p.type !== m.type || p.command !== m.command) {
      // Some M20 firmware builds send the final 1003/1 arrival reply asynchronously with a new header ID.
      if (m.type === 1003 && m.command === 1 && !isCallStatus(m)) {
        const val = num(m.items?.Value)
        for (const [k, cand] of pending.entries()) {
          if (cand.type === 1003 && cand.command === 1 && (val === null || cand.value === val)) {
            key = k
            p = cand
            break
          }
        }
      }
      if (!p || p.type !== m.type || p.command !== m.command) return
    }
    if (isCallStatus(m)) {
      const code = num(m.items.ErrorCode)
      if (code !== null && code !== 0) {
        clearTimeout(p.to)
        pending.delete(key)
        p.resolve({ statusError: m.items, code })
        return
      }
      if (p.acceptCallStatus) {
        clearTimeout(p.to)
        pending.delete(key)
        p.resolve({ callStatus: m.items, code: 0 })
      }
      return
    }
    if (p.want && !p.want(m.items)) return
    clearTimeout(p.to)
    pending.delete(key)
    p.resolve({ msg: m })
  }

  async function ensureOpen(timeoutMs = 3000) {
    if (sock && !sock.destroyed) return sock
    if (connecting) return connecting
    const own = new Promise((resolve, reject) => {
      const df = new Deframer()
      const s = net.createConnection({ host, port })
      s.setNoDelay(true)
      // When the oldest request was sent to which the robot has not reacted in any way
      s.asked = 0
      const to = setTimeout(() => {
        s.destroy()
        reject(new Error(`Could not connect to robot protocol ${host}:${port}.`))
      }, timeoutMs)
      s.once('connect', () => {
        clearTimeout(to)
        sock = s
        connections++
        settled()
        resolve(s)
      })
      s.on('data', (chunk) => {
        s.asked = 0
        for (const frame of df.push(chunk)) handleFrame(frame)
      })
      s.on('error', (err) => {
        clearTimeout(to)
        if (sock === s) sock = null
        settled()
        failAll(err, s)
        reject(err)
      })
      s.on('close', () => {
        if (sock === s) sock = null
        settled()
        failAll(new Error('Robot protocol connection closed.'), s)
      })
    })
    // An old connection can close late, while the next one is being made
    const settled = () => {
      if (connecting === own) connecting = null
    }
    return (connecting = own)
  }

  async function sendRequest(
    type,
    command,
    items = {},
    {
      timeoutMs = 2500,
      want = null,
      acceptCallStatus = false,
      allowTimeout = false,
      signal = null,
      // Takes the command back when the robot has not reacted in any way for this long
      lateMs = 0,
      // The last look in the same step that sends the command. Any text it returns keeps the command back.
      check = null,
    } = {},
  ) {
    const s = await ensureOpen(Math.min(3000, timeoutMs))
    // A long walk can outlast all 65536 numbers, and its own number must stay free for its answer
    do nextId = (nextId + 1) & 0xffff
    while (pending.has(nextId))
    const id = nextId
    const frame = encode(type, command, id, items)
    return new Promise((resolve, reject) => {
      const done = (fn, val) => {
        clearTimeout(to)
        signal?.removeEventListener('abort', onAbort)
        pending.delete(id)
        fn(val)
      }
      const onAbort = () => done(reject, Object.assign(new Error('Cancelled'), { aborted: true }))
      const to = setTimeout(() => {
        if (allowTimeout) done(resolve, { timedOut: true })
        else done(reject, new Error(`No response from robot for command ${type}/${command}.`))
        if (s.asked && performance.now() - s.asked >= quietMs) drop(s, quietMs)
      }, timeoutMs)
      if (signal) {
        if (signal.aborted) return onAbort()
        signal.addEventListener('abort', onAbort, { once: true })
      }
      const held = check?.()
      if (held) return done(reject, Object.assign(new Error(held), { held }))
      pending.set(id, {
        s,
        type,
        command,
        value: num(items?.Value),
        want,
        acceptCallStatus,
        to,
        resolve: (v) => done(resolve, v),
        reject: (e) => done(reject, e),
      })
      const sentAt = performance.now()
      s.asked ||= sentAt
      s.write(frame)
      if (lateMs)
        setTimeout(() => {
          if (s.asked && s.asked <= sentAt && !s.destroyed) drop(s, lateMs)
        }, lateMs).unref()
    })
  }

  // Makes the robot send its reports over this connection. Nobody waits for the answer.
  async function heartbeat() {
    const s = await ensureOpen()
    nextId = (nextId + 1) & 0xffff
    s.write(encode(100, 100, nextId, {}))
  }

  async function queryPose(timeoutMs = 1500) {
    const r = await sendRequest(1007, 2, {}, { timeoutMs, want: isPoseItems })
    if (r.statusError) throw new Error('Robot refused pose query.')
    const now = Date.now() / 1000
    return poseRecord({ msg: r.msg, tSend: now, tRecv: now })
  }

  async function queryNavState(timeoutMs = 1500) {
    const r = await sendRequest(
      1007,
      1,
      {},
      { timeoutMs, want: (it) => it && 'Status' in it && !('ErrorMessage' in it) },
    )
    if (r.statusError) throw new Error('Robot refused navigation state query.')
    const it = r.msg.items
    const point = num(it.Value)
    const status = num(it.Status)
    const err = describeNavError(it.ErrorCode)
    return {
      point,
      status,
      statusName: NAV_STATUS[status] ?? `status ${status}`,
      errorCode: err.code,
      error: err.hex,
      errorName: err.name,
    }
  }

  async function initLocation({ x, y, z = 0, yaw = 0 }, timeoutMs = 3000) {
    const r = await sendRequest(
      2101,
      1,
      {
        PosX: +Number(x).toFixed(4),
        PosY: +Number(y).toFixed(4),
        PosZ: +Number(z || 0).toFixed(4),
        Yaw: +Number(yaw || 0).toFixed(5),
      },
      {
        timeoutMs,
        acceptCallStatus: true,
        want: (it) => it && 'ErrorCode' in it,
      },
    )
    if (r.statusError) {
      throw new Error(`Robot refused localization (${r.statusError.ErrorMessage || r.code}).`)
    }
    const code = num(r.msg?.items?.ErrorCode ?? r.callStatus?.ErrorCode ?? 0)
    if (code !== 0) throw new Error(`Robot localization failed (code ${code}).`)
    return { ok: true, errorCode: 0 }
  }

  async function setNavigationMode(timeoutMs = 1500) {
    const r = await sendRequest(
      1101,
      5,
      { Mode: 1 },
      { timeoutMs, acceptCallStatus: true, allowTimeout: true },
    )
    if (r.statusError) {
      throw new Error(
        `Could not switch robot to Navigation Mode (${r.statusError.ErrorMessage || r.code}).`,
      )
    }
    return { ok: true }
  }

  async function issuePoint(
    point,
    value,
    { timeoutMs = 180000, signal = null, check = null } = {},
  ) {
    const items = buildNavTaskItems(point, value)
    const r = await sendRequest(1003, 1, items, {
      timeoutMs,
      signal,
      check,
      want: (it) => it && ('Status' in it || 'ErrorCode' in it) && !('ErrorMessage' in it),
    })
    if (r.statusError) {
      const err = describeNavError(r.code)
      return {
        ok: false,
        cancelled: err.code === 0x2302,
        value,
        status: null,
        errorCode: err.code,
        error: err.hex,
        errorName: r.statusError.ErrorMessage || err.name,
      }
    }
    const it = r.msg.items
    const err = describeNavError(it.ErrorCode)
    const status = num(it.Status)
    return {
      ok: err.code === 0x2300,
      cancelled: err.code === 0x2302,
      value: num(it.Value) ?? value,
      status,
      statusName: NAV_STATUS[status] ?? `status ${status}`,
      errorCode: err.code,
      error: err.hex,
      errorName: err.name,
    }
  }

  async function cancelTask(timeoutMs = 2500) {
    const send = () =>
      sendRequest(
        1004,
        1,
        {},
        {
          timeoutMs,
          acceptCallStatus: true,
          allowTimeout: true,
          want: (it) => it && 'ErrorCode' in it,
          lateMs: stuckMs,
        },
      )
    const r = await send().catch(again(send))
    if (r.timedOut) return { ok: false, timedOut: true }
    if (r.statusError) return { ok: false, errorCode: r.code }
    const code = num(r.msg?.items?.ErrorCode ?? r.callStatus?.ErrorCode ?? 0)
    return { ok: code === 0, errorCode: code }
  }

  // Sends a stop once more when its connection was given up
  const again = (send) => (e) => {
    if (e.dropped) return send()
    throw e
  }

  // The Soft E-stop goes first and waits for nothing. The cancel follows, so that the robot does not walk on to its
  // point once somebody stands it up.
  async function softStop(timeoutMs = 2500) {
    const until = performance.now() + softMs
    const send = async () => {
      const lateMs = until - performance.now()
      if (lateMs <= 0) return { timedOut: true }
      return sendRequest(
        2,
        22,
        { MotionParam: MOTION_PARAM.SOFT_ESTOP },
        { timeoutMs, acceptCallStatus: true, allowTimeout: true, lateMs },
      )
    }
    const sent = send()
      .catch(again(send))
      .catch(() => ({ timedOut: true }))
    const cancel = cancelTask(timeoutMs).catch(() => ({ ok: false }))
    const [r, { ok: cancelled }] = await Promise.all([sent, cancel])
    return { ok: !r.timedOut && !r.statusError, cancelled }
  }

  function close() {
    if (sock && !sock.destroyed) sock.destroy()
    sock = null
    connecting = null
    failAll(new Error('Navigation client closed.'))
  }

  return {
    // How often the connection was opened. What the robot said before the last time may be old.
    get connections() {
      return connections
    },
    heartbeat,
    queryPose,
    queryNavState,
    initLocation,
    setNavigationMode,
    issuePoint,
    cancelTask,
    softStop,
    close,
  }
}

// Local kinematics simulator for --practice mode and automated unit/browser tests.
// Continues stepping server-side even if the browser closes or loses network access.
export function practiceNavClient({
  speedMps = 0.85,
  tickMs = 100,
  startPose = { x: 0, y: 0, z: 0, yaw: 0 },
  failAtValue = null,
  failCode = 0xa34b,
  locLost = false,
} = {}) {
  const pose = { x: startPose.x, y: startPose.y, z: startPose.z || 0, yaw: startPose.yaw || 0 }
  let isLocLost = !!locLost
  let relocState = 1
  let navState = {
    point: 0,
    status: 0,
    statusName: 'idle',
    errorCode: 0,
    error: null,
    errorName: 'none',
  }
  let active = null

  function cancelActive() {
    if (!active) return
    clearInterval(active.timer)
    const finish = active.finish
    const value = active.value
    active = null
    navState = {
      point: value,
      status: 0,
      statusName: 'idle',
      errorCode: 0x2302,
      error: '0x2302',
      errorName: NAV_ERROR[0x2302],
    }
    finish({
      ok: false,
      cancelled: true,
      value,
      status: 0,
      statusName: 'idle',
      errorCode: 0x2302,
      error: '0x2302',
      errorName: NAV_ERROR[0x2302],
    })
  }

  return {
    async queryPose() {
      return {
        t: +(Date.now() / 1000).toFixed(4),
        rtt: 1.0,
        x: +pose.x.toFixed(4),
        y: +pose.y.toFixed(4),
        z: +pose.z.toFixed(4),
        roll: 0,
        pitch: 0,
        yaw: +pose.yaw.toFixed(5),
        loc: isLocLost ? 1 : 0,
        conf: isLocLost ? 0.1 : 0.98,
        reloc: relocState,
        rtime: new Date().toISOString().slice(0, 19).replace('T', ' '),
      }
    },
    async queryNavState() {
      return { ...navState }
    },
    async initLocation({ x, y, z = 0, yaw = 0 }) {
      pose.x = Number(x) || 0
      pose.y = Number(y) || 0
      pose.z = Number(z) || 0
      pose.yaw = Number(yaw) || 0
      isLocLost = false
      relocState = 2
      return { ok: true, errorCode: 0 }
    },
    async setNavigationMode() {
      return { ok: true }
    },
    issuePoint(point, value, { signal = null, check = null } = {}) {
      const held = check?.()
      if (held) return Promise.reject(Object.assign(new Error(held), { held }))
      if (active) {
        return Promise.resolve({
          ok: false,
          cancelled: false,
          value,
          status: 3,
          statusName: 'navigating',
          errorCode: 0xa341,
          error: '0xA341',
          errorName: NAV_ERROR[0xa341],
        })
      }
      navState = {
        point: value,
        status: 3,
        statusName: 'navigating',
        errorCode: 0,
        error: null,
        errorName: 'none',
      }
      return new Promise((resolve, reject) => {
        const onAbort = () => {
          cancelActive()
          reject(Object.assign(new Error('Cancelled'), { aborted: true }))
        }
        if (signal) {
          if (signal.aborted) return onAbort()
          signal.addEventListener('abort', onAbort, { once: true })
        }
        const finish = (res) => {
          signal?.removeEventListener('abort', onAbort)
          resolve(res)
        }
        const speedMult = point.speed === SPEED.LOW ? 0.6 : point.speed === SPEED.HIGH ? 1.35 : 1.0
        const stepDist = Math.max(0.05, speedMps * speedMult * (tickMs / 1000))
        let steps = 0
        const timer = setInterval(() => {
          steps++
          const dx = point.x - pose.x
          const dy = point.y - pose.y
          const dist = Math.hypot(dx, dy)
          if (failAtValue === value && steps >= 2) {
            clearInterval(timer)
            active = null
            const err = describeNavError(failCode)
            navState = {
              point: value,
              status: 0,
              statusName: 'idle',
              errorCode: err.code,
              error: err.hex,
              errorName: err.name,
            }
            return finish({
              ok: false,
              cancelled: false,
              value,
              status: 0,
              statusName: 'idle',
              errorCode: err.code,
              error: err.hex,
              errorName: err.name,
            })
          }
          if (dist <= stepDist) {
            pose.x = point.x
            pose.y = point.y
            pose.z = point.z || 0
            pose.yaw = Number.isFinite(point.yaw) ? point.yaw : pose.yaw
            clearInterval(timer)
            active = null
            navState = {
              point: value,
              status: 0,
              statusName: 'idle',
              errorCode: 0x2300,
              error: '0x2300',
              errorName: NAV_ERROR[0x2300],
            }
            return finish({
              ok: true,
              cancelled: false,
              value,
              status: 0,
              statusName: 'idle',
              errorCode: 0x2300,
              error: '0x2300',
              errorName: NAV_ERROR[0x2300],
            })
          }
          pose.yaw = Math.atan2(dy, dx)
          pose.x += (dx / dist) * stepDist
          pose.y += (dy / dist) * stepDist
        }, tickMs)
        active = { timer, finish, value }
      })
    },
    async cancelTask() {
      cancelActive()
      return { ok: true, errorCode: 0 }
    },
    async softStop() {
      cancelActive()
      return { ok: true, cancelled: true }
    },
    close() {
      cancelActive()
    },
  }
}
