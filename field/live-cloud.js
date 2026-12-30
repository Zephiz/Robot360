// Draws the live LiDAR with the look of the Robot360 viewer: the same height colours, views and ceiling cut.
// Every picture keeps the position the robot had when it was taken, so the last seconds fit together while it walks.
const KEEP_MS = 5000
const D2R = Math.PI / 180
const clamp = (v, a, b) => Math.max(a, Math.min(b, v))
const EYE_UP = 0.25 // the eye is a little above the LiDAR
const WALK_FOV = 75
const ORBIT_FOV = 55

const VERTEX = `#version 300 es
in vec3 p;
uniform mat4 u_mvp, u_model;
uniform float u_unit, u_low, u_high, u_z0, u_z1, u_size, u_most, u_mode, u_fade;
uniform vec4 u_col;
out vec4 v_col;
vec3 ramp(float t) { // floor blue, green, yellow, orange at the ceiling
  vec3 a = vec3(0.20, 0.25, 0.38), b = vec3(0.13, 0.55, 0.78), c = vec3(0.55, 0.82, 0.30);
  vec3 d = vec3(0.98, 0.80, 0.28), e = vec3(0.98, 0.45, 0.25);
  return t < .06 ? a : t < .25 ? mix(a, b, (t - .06) / .19) : t < .5 ? mix(b, c, (t - .25) / .25)
    : t < .75 ? mix(c, d, (t - .5) / .25) : mix(d, e, (t - .75) / .25);
}
void main() {
  vec4 w = u_model * vec4(p * u_unit, 1.0);
  gl_Position = u_mvp * w;
  float d = max(gl_Position.w, 0.1);
  if (u_mode > .5 && u_mode < 1.5) { gl_PointSize = 1.0; v_col = u_col; return; }
  if (w.z > u_high || w.z < u_low) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0; v_col = vec4(0.0); return;
  }
  gl_PointSize = clamp(u_size / d, 1.0, u_most);
  if (u_mode > 1.5) { v_col = u_col; return; }
  float fog = clamp(1.15 - d / 45.0, 0.45, 1.0);
  v_col = vec4(ramp(clamp((w.z - u_z0) / (u_z1 - u_z0), 0.0, 1.0)) * fog * u_fade, 1.0);
}`
const FRAGMENT = `#version 300 es
precision mediump float;
in vec4 v_col; out vec4 o;
void main() { o = v_col; }`

// x, y, z and a turn (quaternion) as a matrix, column by column
export function matrixOf([x, y, z, a, b, c, d]) {
  return new Float32Array([
    ...[1 - 2 * (b * b + c * c), 2 * (a * b + c * d), 2 * (a * c - b * d), 0],
    ...[2 * (a * b - c * d), 1 - 2 * (a * a + c * c), 2 * (b * c + a * d), 0],
    ...[2 * (a * c + b * d), 2 * (b * c - a * d), 1 - 2 * (a * a + b * b), 0],
    ...[x, y, z, 1],
  ])
}
export const headingOf = ([, , , a, b, c, d]) =>
  Math.atan2(2 * (d * c + a * b), 1 - 2 * (b * b + c * c))
const HERE = [0, 0, 0, 0, 0, 0, 1]
export const LEVEL = matrixOf(HERE)

// The points come as all x, then all y, then all z, each as the step from the point before. That is a third smaller.
export function unpack(buffer) {
  const steps = new Int16Array(buffer)
  const n = steps.length / 3
  const points = new Int16Array(steps.length)
  for (let axis = 0; axis < 3; axis++)
    for (let i = 0, v = 0; i < n; i++) points[i * 3 + axis] = v += steps[axis * n + i]
  return points
}

// Where the floor and the ceiling are, from how many points lie at each height. Outdoors there is no ceiling.
export function levels(points, unit, m) {
  const STEP = 0.1
  const LOW = -5
  const counts = new Uint32Array(150)
  let all = 0
  for (let i = 0; i < points.length; i += 9) {
    const [x, y, z] = [points[i] * unit, points[i + 1] * unit, points[i + 2] * unit]
    if (x * x + y * y > 225) continue
    const k = Math.floor((m[2] * x + m[6] * y + m[10] * z - LOW) / STEP)
    if (k < 0 || k >= counts.length) continue
    counts[k]++
    all++
  }
  if (all < 100) return null
  const two = (k) => counts[k] + (counts[k + 1] || 0)
  let floor = -1
  for (let k = 0; k < counts.length && floor < 0; k++) if (two(k) > all * 0.05) floor = k
  if (floor < 0) return null
  let top = -1
  for (let k = floor + 20; k < Math.min(counts.length, floor + 80); k++)
    if (two(k) > all * 0.05 && (top < 0 || two(k) > two(top))) top = k
  const z = (k) => m[14] + LOW + (k + 1) * STEP
  return { floor: z(floor), ceiling: top < 0 ? null : z(top) }
}

export function createCloud(canvas) {
  const cam = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, dist: 12, fov: WALK_FOV }
  let gl, prog, at, u, vao, spare
  let shots = []
  let map = null
  let view = 'robot'
  let noCeiling = true
  let mapOn = false
  let pose = null // where the newest picture was taken
  let shown = null // the same, moving smoothly
  let trail = []
  let last = '' // the frame that the positions count in
  let floor = -0.5
  let ceiling = null
  let dirty = true
  let running = true
  let moved = false // the top view was dragged away from the robot
  let before = performance.now()
  let onChange = () => {}

  function init() {
    gl = canvas.getContext('webgl2', { antialias: true })
    if (!gl)
      throw new Error('This browser cannot show the LiDAR in 3D. Try Chrome, Edge or Safari.')
    const shader = (type, text) => {
      const s = gl.createShader(type)
      gl.shaderSource(s, text)
      gl.compileShader(s)
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost())
        throw new Error(gl.getShaderInfoLog(s))
      return s
    }
    prog = gl.createProgram()
    gl.attachShader(prog, shader(gl.VERTEX_SHADER, VERTEX))
    gl.attachShader(prog, shader(gl.FRAGMENT_SHADER, FRAGMENT))
    gl.linkProgram(prog)
    at = gl.getAttribLocation(prog, 'p')
    u = Object.fromEntries(
      'mvp model unit low high z0 z1 size most mode fade col'
        .split(' ')
        .map((n) => [n, gl.getUniformLocation(prog, 'u_' + n)]),
    )
    vao = gl.createVertexArray()
    spare = []
    shots = []
    if (map) map.buffer = load(map.points)
    dirty = true
  }
  function load(points, buffer = gl.createBuffer()) {
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
    gl.bufferData(gl.ARRAY_BUFFER, points, gl.DYNAMIC_DRAW)
    return buffer
  }
  init()
  canvas.addEventListener('webglcontextlost', (e) => e.preventDefault())
  canvas.addEventListener('webglcontextrestored', init)

  // ---- The camera
  const smooth = () => shown || HERE
  function eyeAndAxes() {
    const p = smooth()
    let { yaw } = cam
    let [x, y, z] = [cam.x, cam.y, cam.z]
    let dist = 0
    if (view === 'robot') {
      yaw += headingOf(p)
      ;[x, y, z] = [p[0], p[1], p[2] + EYE_UP]
    } else if (view === 'top') {
      dist = cam.dist
      if (!moved) [x, y, z] = [p[0], p[1], floor]
    }
    const [cp, sp] = [Math.cos(cam.pitch), Math.sin(cam.pitch)]
    const [cy, sy] = [Math.cos(yaw), Math.sin(yaw)]
    const f = [cp * cy, cp * sy, sp]
    const r = [sy, -cy, 0]
    const up = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]]
    return { eye: [x - f[0] * dist, y - f[1] * dist, z - f[2] * dist], f, r, up, at: [x, y, z] }
  }
  function mvp({ eye, f, r, up }) {
    const t = 1 / Math.tan((cam.fov * D2R) / 2)
    const a = canvas.width / canvas.height
    // A tall phone would see only a narrow strip, so there the field of view counts across a square
    const s = a < 1 ? t * Math.max(a, 0.6) : t
    const [near, far] = [0.05, 400]
    const dot = (v) => v[0] * eye[0] + v[1] * eye[1] + v[2] * eye[2]
    const V = [
      ...[r[0], up[0], -f[0], 0, r[1], up[1], -f[1], 0],
      ...[r[2], up[2], -f[2], 0, -dot(r), -dot(up), dot(f), 1],
    ]
    const depth = [(far + near) / (near - far), (2 * far * near) / (near - far)]
    const M = new Float32Array(16)
    for (let c = 0; c < 4; c++) {
      M[c * 4] = (V[c * 4] * s) / a
      M[c * 4 + 1] = V[c * 4 + 1] * s
      M[c * 4 + 2] = V[c * 4 + 2] * depth[0] + V[c * 4 + 3] * depth[1]
      M[c * 4 + 3] = -V[c * 4 + 2]
    }
    return { M, focal: (canvas.height / 2) * s }
  }

  // ---- Drawing
  function points(buffer, count, model, unit) {
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
    gl.vertexAttribPointer(at, 3, gl.SHORT, false, 6, 0)
    gl.uniformMatrix4fv(u.model, false, model)
    gl.uniform1f(u.unit, unit)
    gl.drawArrays(gl.POINTS, 0, count)
  }
  let lineBuffer
  function lines(list, kind, colour) {
    if (list.length < 6) return
    lineBuffer = lineBuffer && gl.isBuffer(lineBuffer) ? lineBuffer : gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, lineBuffer)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(list), gl.DYNAMIC_DRAW)
    gl.vertexAttribPointer(at, 3, gl.FLOAT, false, 0, 0)
    gl.uniform1f(u.mode, 1)
    gl.uniform1f(u.unit, 1)
    gl.uniformMatrix4fv(u.model, false, LEVEL)
    gl.uniform4f(u.col, ...colour)
    gl.drawArrays(kind, 0, list.length / 3)
  }
  function draw() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const [w, h] = [Math.round(canvas.clientWidth * dpr), Math.round(canvas.clientHeight * dpr)]
    if (!w || !h || gl.isContextLost()) return
    if (canvas.width !== w || canvas.height !== h) [canvas.width, canvas.height] = [w, h]
    const axes = eyeAndAxes()
    const { M, focal } = mvp(axes)
    gl.viewport(0, 0, w, h)
    gl.clearColor(0.043, 0.051, 0.07, 1)
    gl.depthMask(true)
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT)
    gl.useProgram(prog)
    gl.bindVertexArray(vao)
    gl.enableVertexAttribArray(at)
    gl.uniformMatrix4fv(u.mvp, false, M)
    const top = ceiling ?? floor + 3
    gl.uniform1f(u.low, -1e9)
    gl.uniform1f(u.high, noCeiling ? (ceiling === null ? floor + 2.5 : ceiling - 0.3) : 1e9)
    gl.uniform1f(u.z0, floor)
    gl.uniform1f(u.z1, top)
    const near = view !== 'top'
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA)
    if (map && mapOn && map.model) {
      gl.disable(gl.DEPTH_TEST)
      gl.uniform1f(u.mode, 2)
      gl.uniform1f(u.size, map.grid * focal * (near ? 1 : 0.7))
      gl.uniform1f(u.most, (near ? 8 : 3) * dpr)
      gl.uniform4f(u.col, 0.62, 0.72, 0.82, 0.16)
      points(map.buffer, map.points.length / 3, map.model, map.unit)
    }
    gl.disable(gl.BLEND)
    gl.enable(gl.DEPTH_TEST)
    gl.uniform1f(u.mode, 0)
    const now = performance.now()
    for (const s of shots) {
      // Points far away lie further apart, so near ones are drawn as large as their grid and the rest as dots
      gl.uniform1f(u.size, 1.25 * s.grid * focal)
      gl.uniform1f(u.most, (near ? 11 : 5) * dpr)
      gl.uniform1f(u.fade, 1 - 0.12 * Math.min(1, (now - s.at) / KEEP_MS))
      points(s.buffer, s.count, s.model, s.unit)
    }
    if (view !== 'robot' && shown) {
      gl.disable(gl.DEPTH_TEST)
      lines(trail.flat(), gl.LINE_STRIP, [1, 0.7, 0.28, 0.9])
      const yaw = headingOf(shown)
      const spot = (ahead, side) => [
        shown[0] + ahead * Math.cos(yaw) - side * Math.sin(yaw),
        shown[1] + ahead * Math.sin(yaw) + side * Math.cos(yaw),
        shown[2],
      ]
      const [a, b, c, d] = [spot(0.55, 0), spot(-0.4, 0.3), spot(-0.2, 0), spot(-0.4, -0.3)]
      lines([a, b, c, a, c, d].flat(), gl.TRIANGLES, [0.31, 0.7, 1, 1])
    }
  }
  const turn = (a, b, k) => a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * k
  function loop(now) {
    if (!running) return
    requestAnimationFrame(loop)
    const dt = clamp(now - before, 1, 100)
    before = now
    if (shown && pose && shown !== pose) {
      const k = 1 - Math.exp(-dt / 140)
      const left = Math.hypot(pose[0] - shown[0], pose[1] - shown[1], pose[2] - shown[2])
      const yaw = turn(headingOf(shown), headingOf(pose), k)
      const near = [0, 1, 2].map((i) => shown[i] + (pose[i] - shown[i]) * k)
      const still = left < 0.002 && Math.abs(turn(0, headingOf(pose) - yaw, 1)) < 0.001
      shown = still ? pose : [...near, 0, 0, Math.sin(yaw / 2), Math.cos(yaw / 2)]
      dirty = true
    }
    if (coast.x || coast.y) {
      look(coast.x * dt, coast.y * dt)
      const k = Math.exp(-dt / 145)
      coast.x = Math.abs(coast.x * k) < 0.02 ? 0 : coast.x * k
      coast.y = Math.abs(coast.y * k) < 0.02 ? 0 : coast.y * k
    }
    if (keys.size) {
      const step = dt * 0.002
      const on = (...names) => names.some((n) => keys.has(n))
      const way = (a, b) => (on(...a) ? step : 0) - (on(...b) ? step : 0)
      if (view === 'free')
        walk(
          way(['arrowup', 'w'], ['arrowdown', 's']),
          way(['arrowright', 'd'], ['arrowleft', 'a']),
          way(['e'], ['q']),
        )
      else look(way(['arrowleft'], ['arrowright']) * 300, way(['arrowup'], ['arrowdown']) * 300)
    }
    // Old points leave the screen, also when no new ones come
    while (shots.length && performance.now() - shots.at(-1).at > KEEP_MS) drop()
    if (dirty) {
      dirty = false
      draw()
    }
  }
  function drop() {
    const old = shots.pop()
    if (gl.isBuffer(old.buffer)) spare.push(old.buffer)
    dirty = true
  }

  // ---- Looking around and moving
  const coast = { x: 0, y: 0 }
  const keys = new Set()
  function look(dx, dy) {
    const k = view === 'top' ? 0.3 * D2R : (cam.fov * D2R) / (canvas.clientHeight || 1)
    // Dragging pulls the picture along, as in the 360 view. From above it turns the model.
    cam.yaw += dx * k * (view === 'top' ? -1 : 1)
    cam.pitch += dy * k * (view === 'top' ? -1 : 1)
    cam.pitch =
      view === 'top' ? clamp(cam.pitch, -89.5 * D2R, 10 * D2R) : clamp(cam.pitch, -1.45, 1.45)
    dirty = true
  }
  function walk(ahead, side, up) {
    cam.x += ahead * Math.cos(cam.yaw) + side * Math.sin(cam.yaw)
    cam.y += ahead * Math.sin(cam.yaw) - side * Math.cos(cam.yaw)
    cam.z = clamp(cam.z + up, floor + 0.2, (ceiling ?? floor + 10) + 20)
    dirty = true
  }
  function slide(dx, dy) {
    if (view === 'robot') return
    if (view === 'free') return walk(0, -dx * 0.01, dy * 0.01)
    const { r, up, at: centre } = eyeAndAxes()
    if (!moved) [cam.x, cam.y, cam.z] = centre
    moved = true
    const k = (2 * cam.dist * Math.tan((cam.fov * D2R) / 2)) / (canvas.clientHeight || 1)
    cam.x -= (r[0] * dx - up[0] * dy) * k
    cam.y -= (r[1] * dx - up[1] * dy) * k
    dirty = true
    onChange()
  }
  // Below 1 is closer
  function zoom(k) {
    if (view === 'top') cam.dist = clamp(cam.dist * k, 1, 150)
    else cam.fov = clamp(cam.fov * k, 25, 100)
    dirty = true
  }
  function setView(next) {
    const was = eyeAndAxes()
    const from = view
    coast.x = coast.y = 0
    view = next
    moved = false
    cam.fov = next === 'top' ? ORBIT_FOV : WALK_FOV
    const heading = Math.atan2(was.f[1], was.f[0])
    if (next === 'robot') cam.yaw = cam.pitch = 0
    if (next === 'top') {
      // The robot looks up the screen
      cam.yaw = headingOf(smooth())
      cam.pitch = -89.5 * D2R
      cam.dist = 14
    }
    if (next === 'free' && from !== 'free') {
      const p = smooth()
      ;[cam.x, cam.y, cam.z] = [p[0], p[1], p[2] + EYE_UP]
      cam.yaw = from === 'robot' ? heading : headingOf(p)
      if (from !== 'robot') cam.pitch = 0
    }
    dirty = true
    onChange()
  }

  const fingers = new Map()
  let drag = null
  const spread = () => {
    const [a, b] = [...fingers.values()]
    return { d: Math.hypot(a.x - b.x, a.y - b.y), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
  }
  canvas.addEventListener('contextmenu', (e) => e.preventDefault())
  canvas.addEventListener('pointerdown', (e) => {
    coast.x = coast.y = 0
    fingers.set(e.pointerId, { x: e.clientX, y: e.clientY })
    canvas.setPointerCapture?.(e.pointerId)
    drag = { t: performance.now(), pan: e.button === 2 || e.shiftKey }
    if (fingers.size === 2) drag.two = spread()
  })
  canvas.addEventListener('pointermove', (e) => {
    const p = fingers.get(e.pointerId)
    if (!p || !drag) return
    const [dx, dy] = [e.clientX - p.x, e.clientY - p.y]
    ;[p.x, p.y] = [e.clientX, e.clientY]
    if (drag.two) {
      if (fingers.size !== 2) return
      const now = spread()
      zoom(drag.two.d / Math.max(10, now.d))
      slide(now.x - drag.two.x, now.y - drag.two.y)
      drag.two = now
      return
    }
    if (drag.pan) return slide(dx, dy)
    const now = performance.now()
    const dt = clamp(now - drag.t, 4, 40)
    drag.t = now
    coast.x = coast.y = 0
    drag.x = (drag.x || 0) * 0.45 + (dx / dt) * 0.55
    drag.y = (drag.y || 0) * 0.45 + (dy / dt) * 0.55
    look(dx, dy)
  })
  const lift = (e) => {
    if (!fingers.delete(e.pointerId) || !drag) return
    // The picture glides on for a moment after a quick drag, as in the viewer
    if (!fingers.size && !drag.two && !drag.pan && performance.now() - drag.t < 75)
      [coast.x, coast.y] = [clamp(drag.x || 0, -3, 3), clamp(drag.y || 0, -3, 3)]
    if (!fingers.size) drag = null
  }
  canvas.addEventListener('pointerup', lift)
  canvas.addEventListener('pointercancel', lift)
  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault()
      if (view === 'free') walk((e.deltaY > 0 ? -1 : 1) * 0.5, 0, 0)
      else zoom(e.deltaY > 0 ? 1.08 : 1 / 1.08)
    },
    { passive: false },
  )
  const KEYS = 'arrowup arrowdown arrowleft arrowright w a s d q e'.split(' ')
  canvas.addEventListener('keydown', (e) => {
    const key = e.key.toLowerCase()
    if (e.ctrlKey || e.metaKey || e.altKey || !KEYS.includes(key)) return
    e.preventDefault()
    keys.add(key)
  })
  canvas.addEventListener('keyup', (e) => keys.delete(e.key.toLowerCase()))
  canvas.addEventListener('blur', () => keys.clear())
  const resized = new ResizeObserver(() => (dirty = true))
  resized.observe(canvas)
  requestAnimationFrame(loop)

  return {
    // A new picture. Without a position the pictures cannot be fitted together, so only the newest one is shown.
    add(list, { pose: where, frame = '', unit, grid }) {
      if (gl.isContextLost()) return
      const jumped =
        frame !== last ||
        (where &&
          pose &&
          Math.hypot(where[0] - pose[0], where[1] - pose[1], where[2] - pose[2]) > 3)
      last = frame
      if (!where || jumped) while (shots.length) drop()
      if (jumped) {
        trail = []
        // The saved map belongs to the place before
        if (map) map.model = null
      }
      const model = matrixOf(where || HERE)
      shots.unshift({
        buffer: load(list, spare.pop()),
        count: list.length / 3,
        model,
        ...{ unit, grid, at: performance.now() },
      })
      const found = levels(list, unit, model)
      if (found) {
        const k = shown && !jumped ? 0.15 : 1
        floor += (found.floor - floor) * k
        ceiling =
          found.ceiling === null || ceiling === null
            ? found.ceiling
            : ceiling + (found.ceiling - ceiling) * k
      }
      pose = where || HERE
      // Somebody who looks around on their own stays as far from the robot as before
      if (jumped && shown && (moved || view === 'free')) {
        cam.x += pose[0] - shown[0]
        cam.y += pose[1] - shown[1]
        cam.z += pose[2] - shown[2]
      }
      if (!shown || jumped) shown = pose
      const end = trail.at(-1)
      if (!end || Math.hypot(pose[0] - end[0], pose[1] - end[1]) > 0.1) trail.push(pose.slice(0, 3))
      if (trail.length > 2000) trail.shift()
      dirty = true
    },
    setMap(next) {
      if (map) gl.deleteBuffer(map.buffer)
      map = next && { ...next, buffer: load(next.points) }
      dirty = true
    },
    // Where the saved map lies in the frame of the live pictures
    placeMap(model) {
      if (!map) return
      map.model = model && Float32Array.from(model)
      if (model)
        for (const i of [0, 1, 2])
          map.model[12 + i] += map.middle.reduce((n, v, k) => n + model[k * 4 + i] * v, 0)
      dirty = true
    },
    showMap(on) {
      mapOn = on
      dirty = true
    },
    setView,
    get view() {
      return view
    },
    get away() {
      return moved
    },
    setNoCeiling(on) {
      noCeiling = on
      dirty = true
    },
    zoom,
    onChange(fn) {
      onChange = fn
    },
    get state() {
      return {
        view,
        floor,
        ceiling,
        shots: shots.length,
        points: shots.reduce((n, s) => n + s.count, 0),
        pose,
        cam: { ...cam },
      }
    },
    close() {
      running = false
      resized.disconnect()
      gl.getExtension('WEBGL_lose_context')?.loseContext()
    },
  }
}
