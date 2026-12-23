import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'

const LASTS = 12 * 3600000
const MOST = 8
// A device whose sign-in ended can still stop the robot for this long
const STOPS = 24 * 3600000
const FORMER = 16
const WAIT = 60000

export function same(a, b) {
  if (typeof a !== 'string' || !b) return false
  const bytes = Buffer.from(a)
  return bytes.length === Buffer.byteLength(b) && timingSafeEqual(bytes, Buffer.from(b))
}

// Without letters and digits that look alike
const LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
const plain = (text) =>
  typeof text === 'string'
    ? text
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, '')
        .slice(0, 32)
    : ''

const digest = (token) => createHash('sha256').update(token).digest('hex')

// Slows down guessing. Each device has its own tries, so one that types it wrong does not lock out the others. Devices
// can share one address behind the robot's hotspot, so a device that was signed in before is known by its sign-in.
export function createTries({ now = Date.now, each = 5, all = 20 } = {}) {
  const wrong = new Map()
  const recent = (key) => (wrong.get(key) || []).filter((t) => now() - t < WAIT)
  return {
    wait: (key, known) => recent(key).length >= each || (!known && recent('').length >= all),
    failed(key, known) {
      for (const [k, times] of wrong) if (now() - times.at(-1) >= WAIT) wrong.delete(k)
      for (const k of known ? [key] : [key, '']) wrong.set(k, [...recent(k), now()])
    },
    passed: (key) => void wrong.delete(key),
  }
}

// Who is signed in. One device controls. The others only watch, until someone takes control on one of them.
// `keep` saves this without the tokens, so nobody needs a password to stop the robot after Field restarts.
export function createAccess({ now = Date.now, keep = null } = {}) {
  const saved = keep?.read() || {}
  let devices = Array.isArray(saved.devices) ? saved.devices : []
  let controller = devices.find((d) => d.hash === saved.controller) || null
  let since = saved.since || 0
  // Changes with every new controller, so a screen can only take control from the device it showed
  let id = saved.id || 0
  // Lets a device in that can never take control. Kept as it is, so the operator can read it out again.
  let watchCode = saved.watchCode || ''
  function save() {
    try {
      keep?.write({ devices, controller: controller?.hash || null, since, id, watchCode })
    } catch {
      // Everything still works. It only does not outlive a restart.
    }
  }

  const current = () => (controller && now() < controller.until ? controller : null)
  function give(device) {
    controller = device
    since = now()
    id++
  }

  const signedIn = (d) => now() < d.until
  function known(token) {
    const hash = typeof token === 'string' && digest(token)
    const device = hash && devices.find((d) => same(hash, d.hash))
    return device && now() < device.until + STOPS ? device : null
  }
  // Keeps the devices that are signed in and the latest ones that were
  function tidy() {
    const former = devices
      .filter((d) => !signedIn(d) && now() < d.until + STOPS)
      .sort((a, b) => b.until - a.until)
      .slice(0, FORMER)
    devices = [...devices.filter(signedIn), ...former]
  }

  return {
    // Also finds a device whose sign-in ended. It may only stop the robot.
    known,
    find(token) {
      const device = known(token)
      if (!device || !signedIn(device)) return null
      device.seen = now()
      return device
    },
    // The first device controls. Signing in never takes control away. Only the device itself gets to know its token.
    // A `viewer` came in with the watch code.
    signIn(watch = false, viewer = false) {
      const token = randomBytes(32).toString('hex')
      const device = { hash: digest(token), until: now() + LASTS, seen: now() }
      if (viewer) device.viewer = true
      const others = devices.filter(signedIn)
      if (others.length >= MOST) {
        const idle = others
          .filter((d) => d !== current())
          .sort((a, b) => !!b.viewer - !!a.viewer || a.seen - b.seen)[0]
        idle.until = now()
      }
      devices.push(device)
      tidy()
      if (!watch && !viewer && !current()) give(device)
      save()
      return { token, device }
    },
    signOut(device) {
      device.until = Math.min(device.until, now())
      tidy()
      if (controller === device) {
        controller = null
        id++
      }
      save()
    },
    // For a device that signs in again: its earlier sign-in is of no use any more
    replace(device) {
      this.signOut(device)
      devices = devices.filter((d) => d !== device)
    },
    controls: (device) => !!device && device === current(),
    // Returns false when control changed hands after the person looked.
    take(device, seenId) {
      if (device.viewer || seenId !== id) return false
      const before = current()
      if (before === device) return true
      if (before) before.lostAt = now()
      delete device.lostAt
      give(device)
      save()
      return true
    },
    watchCode: () => watchCode,
    opensWatching: (text) => !!watchCode && same(plain(text), watchCode),
    // A new code, or none. Everyone who came in with the old one is out.
    setWatchCode(on) {
      watchCode = on
        ? Array.from({ length: 8 }, () => LETTERS[randomInt(LETTERS.length)]).join('')
        : ''
      devices = devices.filter((d) => !d.viewer)
      save()
      return watchCode
    },
    viewers: () => devices.filter((d) => d.viewer && signedIn(d)).length,
    view(device) {
      const other = current()
      return {
        id,
        mine: other === device,
        viewer: !!device.viewer,
        // The device in control, when it is another one
        other: other && other !== device ? { since, seen: other.seen } : null,
        lostAt: device.lostAt || 0,
        now: now(),
      }
    },
  }
}
