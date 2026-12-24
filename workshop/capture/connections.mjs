import { existsSync } from 'node:fs'
import { run } from '../lib/util.mjs'
import net from 'node:net'

// Robot and X5 connections (capture/devices.mjs); R360_OFFLINE=1 switches them off (tests, review-only PCs)
const device =
  process.env.R360_OFFLINE !== '1'
    ? await import(new URL('./devices.mjs', import.meta.url).href)
    : null
const unavailable = async () => {
  throw new Error('Device access is off on this PC (R360_OFFLINE=1).')
}
const { robotHost, robotProtocolHost, robotLogin, withX5, wlanSsid, LOCK, ble, cams, ssh } =
  device || {
    robotHost: () => null,
    robotProtocolHost: () => null,
    robotLogin: () => null,
    ssh: unavailable,
    withX5: unavailable,
    wlanSsid: async () => null,
    LOCK: '',
    ble: {
      op: unavailable,
      wifiOn: async () => ({ ok: false, skipped: true }),
      hold: async () => ({ ok: false }),
    },
    cams: {},
  }
const hostOf = () => robotHost() || null
const protocolHostOf = () => robotProtocolHost() || null
// ---------- connection watch ----------
// The robot carries its own Wi-Fi, so the laptop loses it as soon as the robot walks off on its route. That is
// expected: the pose recording and both robot cameras run on the robot, the X5 records on its card, and none of them
// needs the laptop. This watch only tells the page whether the robot answers right now (a 2.5 s TCP connect to its SSH
// port, no login), and while a run is recording it puts the laptop back on the robot Wi-Fi when Windows has moved it
// to another network and the robot Wi-Fi is in range again. It never touches the Wi-Fi during an X5 hop (lock file).
const reach = (host = hostOf(), port = 22, ms = 2500) =>
  new Promise((res) => {
    if (!device || !host) return res(false)
    const s = net.connect({ host, port })
    const done = (ok) => {
      s.destroy()
      res(ok)
    }
    s.setTimeout(ms, () => done(false))
    s.once('connect', () => done(true))
    s.once('error', () => done(false))
  })
const CONN = {
  robot: null,
  ssid: null,
  hop: false,
  since: Date.now(),
  lastSeen: null,
  checked: null,
  robotSsid: null,
  recording: null,
  rejoin: null,
}
let connBusy = false,
  lastRejoin = 0
async function connPass() {
  if (connBusy) return
  connBusy = true
  try {
    CONN.hop = existsSync(LOCK)
    if (!CONN.hop) {
      CONN.ssid = await wlanSsid()
      const ok = await reach()
      if (ok !== CONN.robot) CONN.since = Date.now()
      CONN.robot = ok
      if (ok) CONN.lastSeen = Date.now()
      if (ok && CONN.ssid) CONN.robotSsid = CONN.ssid
      // back in range but Windows joined another network meanwhile: rejoin the robot Wi-Fi (at most every 20 s)
      if (
        !ok &&
        CONN.recording &&
        CONN.robotSsid &&
        CONN.ssid !== CONN.robotSsid &&
        Date.now() - lastRejoin > 20000
      ) {
        lastRejoin = Date.now()
        const seen = (
          await run('netsh', ['wlan', 'show', 'networks'], { timeoutMs: 15000 })
        ).out.includes(CONN.robotSsid)
        if (seen && !existsSync(LOCK)) {
          await run(
            'netsh',
            [
              'wlan',
              'connect',
              `name="${CONN.robotSsid}"`,
              `ssid="${CONN.robotSsid}"`,
              'interface="Wi-Fi"',
            ],
            { verbatim: true, timeoutMs: 15000 },
          )
          CONN.rejoin = `${new Date().toLocaleTimeString('en-GB')}: asked Windows to rejoin ${CONN.robotSsid}`
        }
      }
    }
    CONN.checked = Date.now()
  } catch (e) {
    CONN.error = e.message
  }
  connBusy = false
}
let watch
export function watchDevices() {
  if (device && !watch) {
    watch = setInterval(connPass, 5000)
    watch.unref()
    connPass()
  }
}

// Last X5 contact, for the top bar: the result of the last X5 command (any button, Start/Stop all, Copy), not a live
// check. Bluetooth first (lib/x5ble.mjs: no Wi-Fi hop, the laptop stays on the robot Wi-Fi); the Wi-Fi hop is the fallback
// and the way files download. Every X5 hop goes through withX5s.
const X5S = { ok: null, at: null, battery: null, recording: null, err: null, via: null }
// X5 over Bluetooth: status | start | stop. Returns the helper's answer; not ok = the caller falls back to the Wi-Fi hop.
async function bleX5(op) {
  const r = await ble.op(op)
  if (r.ok) {
    Object.assign(X5S, { ok: true, at: Date.now(), err: null, via: 'Bluetooth' })
    if (Number.isFinite(r.battery)) X5S.battery = r.battery / 100
    if (r.recording === false) X5S.recording = null
    else if (r.recording && !X5S.recording) X5S.recording = Date.now()
  }
  return r
}
// is Bluetooth control set up on this computer (Python + bleak)? Checked once at start; step 1 shows the setup if not
const BLE_SETUP = device
  ? ble.available()
  : { ok: false, why: 'Device support is not configured on this PC.' }

const bleNote = (r) =>
  r.unavailable
    ? `(Bluetooth not set up on this computer: ${r.error})`
    : `Bluetooth: ${r.error}. Trying the X5 Wi-Fi instead.`
async function withX5s(fn, opts = {}) {
  const {
    onStage,
    ble: bleImpl = ble,
    withX5: wifiImpl = withX5,
    hotspotWaitMs = 8000,
    ...wifiOpts
  } = opts
  const stage = (s) => {
    try {
      onStage?.(s)
    } catch {}
  }
  // the X5 hotspot switches itself off ~2 min after the last Bluetooth session: switch it on first and hold the link for
  // the whole hop (a download takes minutes), then let it go
  stage('Waking X5 Wi-Fi over Bluetooth…')
  const b = await bleImpl.wifiOn()
  if (b.ok) {
    stage('Waiting for X5 hotspot…')
    await new Promise((r) => setTimeout(r, hotspotWaitMs)) // the hotspot takes a few seconds to appear
  }
  stage('Joining X5 Wi-Fi…')
  try {
    const r = await wifiImpl(
      async (osc) => {
        const out = await fn(osc)
        try {
          const st = await osc.state()
          if (Number.isFinite(st.state?.batteryLevel)) X5S.battery = st.state.batteryLevel
        } catch {}
        return out
      },
      { ...wifiOpts, onStage: stage },
    )
    Object.assign(X5S, { ok: true, at: Date.now(), err: null, via: 'Wi-Fi' })
    if (b.ok) r.log.unshift(b.out)
    return r
  } catch (e) {
    if (!/busy with another X5 command/.test(e.message))
      Object.assign(X5S, { ok: false, at: Date.now(), err: e.message })
    if (b.ok) e.message += ' (X5 Wi-Fi was switched on over Bluetooth first)'
    throw e
  } finally {
    if (b.ok) bleImpl.hold(0)
  }
}

// Free space on the robot where a run is recorded (~/robot360_cams and ~/robot360_bags; the smaller of the two).
// About 20 MB per minute: front camera ~13, rear ~5.5 (7 Dec camera test), pose recording ~1 (7 Dec run: 5.4 MB).
const MB_PER_MIN = 20,
  MIN_FREE_MB = 1024
async function robotSpace() {
  const r = await ssh(
    `mkdir -p ~/robot360_cams ~/robot360_bags; df -Pk ~/robot360_cams ~/robot360_bags | tail -n +2 | awk '{print $4}' | sort -n | head -1`,
    30000,
  )
  const kb = Number((r.out.trim().split(/\r?\n/).pop() || '').trim())
  if (r.code !== 0 || !Number.isFinite(kb) || !kb)
    return {
      freeMB: null,
      text: `free space unknown (${r.out.trim().split(/\r?\n/).pop() || 'no answer'})`,
    }
  const freeMB = Math.round(kb / 1024)
  return {
    freeMB,
    text: `${(freeMB / 1024).toFixed(1)} GB free, room for about ${Math.floor(freeMB / MB_PER_MIN)} min of recording`,
  }
}

// The robot checks wait while the laptop is on the X5 Wi-Fi (Check X5 pressed at the same time), instead of failing.
async function afterHop(maxMs = 150000) {
  const t = Date.now()
  while (existsSync(LOCK) && Date.now() - t < maxMs) await new Promise((r) => setTimeout(r, 1000))
}

function deviceStatus() {
  return {
    devices: !!device,
    login: robotLogin(),
    ble: BLE_SETUP,
    conn: { ...CONN, now: Date.now() },
    x5: { ...X5S, now: Date.now() },
  }
}

const recording = {
  active() {
    return Boolean(CONN.recording || X5S.recording)
  },
  x5StartedAt() {
    return X5S.recording
  },
  setX5(active) {
    X5S.recording = active ? Date.now() : null
  },
  robot() {
    return CONN.recording
  },
  setRobot(session) {
    CONN.recording = session
  },
  async rememberNetwork() {
    CONN.robotSsid = (await wlanSsid()) || CONN.robotSsid
  },
}

export {
  device,
  unavailable,
  wlanSsid,
  ble,
  cams,
  ssh,
  hostOf,
  protocolHostOf,
  reach,
  bleX5,
  bleNote,
  withX5s,
  MIN_FREE_MB,
  robotSpace,
  afterHop,
  deviceStatus,
  recording,
}
