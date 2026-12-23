import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'

const LASTS = 12 * 3600000
const MOST = 8

export function same(a, b) {
  if (typeof a !== 'string' || !b) return false
  const bytes = Buffer.from(a)
  return bytes.length === Buffer.byteLength(b) && timingSafeEqual(bytes, Buffer.from(b))
}

const digest = (token) => createHash('sha256').update(token).digest('hex')

// Who is signed in. One device controls. The others only watch, until someone takes control on one of them.
// `keep` saves this without the tokens, so nobody needs a password to stop the robot after Field restarts.
export function createAccess({ now = Date.now, keep = null } = {}) {
  const saved = keep?.read() || {}
  let devices = Array.isArray(saved.devices) ? saved.devices : []
  let controller = devices.find((d) => d.hash === saved.controller) || null
  let since = saved.since || 0
  // Changes with every new controller, so a screen can only take control from the device it showed
  let id = saved.id || 0
  function save() {
    try {
      keep?.write({ devices, controller: controller?.hash || null, since, id })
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

  return {
    find(token) {
      const hash = typeof token === 'string' && digest(token)
      const device = hash && devices.find((d) => same(hash, d.hash))
      if (!device || now() >= device.until) return null
      device.seen = now()
      return device
    },
    // The first device controls. Signing in never takes control away. Only the device itself gets to know its token.
    signIn(watch = false) {
      const token = randomBytes(32).toString('hex')
      const device = { hash: digest(token), until: now() + LASTS, seen: now() }
      devices = devices.filter((d) => now() < d.until)
      if (devices.length >= MOST) {
        const idle = devices.filter((d) => d !== current()).sort((a, b) => a.seen - b.seen)[0]
        devices = devices.filter((d) => d !== idle)
      }
      devices.push(device)
      if (!watch && !current()) give(device)
      save()
      return { token, device }
    },
    signOut(device) {
      devices = devices.filter((d) => d !== device)
      if (controller === device) {
        controller = null
        id++
      }
      save()
    },
    controls: (device) => !!device && device === current(),
    // Returns false when control changed hands after the person looked.
    take(device, seenId) {
      if (seenId !== id) return false
      const before = current()
      if (before === device) return true
      if (before) before.lostAt = now()
      delete device.lostAt
      give(device)
      save()
      return true
    },
    view(device) {
      const other = current()
      return {
        id,
        mine: other === device,
        // The device in control, when it is another one
        other: other && other !== device ? { since, seen: other.seen } : null,
        lostAt: device.lostAt || 0,
        now: now(),
      }
    },
  }
}
