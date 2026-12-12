export function check(condition, message) {
  if (!condition) throw new Error(message)
}

export function angle(degrees) {
  return ((((degrees + 180) % 360) + 360) % 360) - 180
}

export function legacyTour(text, video) {
  const match = /^(?:\s*\/\/[^\r\n]*[\r\n]+)*\s*window\.TOUR\s*=\s*(\{[\s\S]*\})\s*;?\s*$/.exec(
    text,
  )
  check(match, 'Expected a generated window.TOUR assignment.')
  const t = JSON.parse(match[1])
  check(
    t.frames === video.frames && Math.abs(t.fps - video.fps) * video.duration < 0.5,
    'Video and track differ by at least one frame or drift by half a frame. Copy a matched pair.',
  )
  check(
    Array.isArray(t.rows) &&
      t.rows.length === t.frames * 4 &&
      t.rows.every((n) => Number.isSafeInteger(n) && Math.abs(n) < 1e8),
    'Invalid packed track.',
  )
  const points = []
  for (let i = 0; i < t.frames; i++) {
    const j = i * 4
    points.push([
      t.rows[j] / 100,
      t.rows[j + 1] / 100,
      angle(t.rows[j + 2] / 10),
      angle(t.rows[j + 3] / 10),
    ])
  }
  const tasks = []
  for (const event of t.events ?? []) {
    const label = /^Task point (\d+) reached/.exec(event.label)
    if (label && Number.isFinite(event.t) && event.t >= 0 && event.t < video.duration)
      tasks.push({ t: event.t, tp: +label[1] })
  }
  return { points, tasks }
}

// Time is in the exported video clock. Never bridge lost telemetry.
export function sampleTrack(input, video) {
  const { poses } = input
  check(
    input.version === 1 && Array.isArray(poses) && poses.length <= 216000,
    'Expected version 1 and up to 216000 poses.',
  )
  let previous = -Infinity
  for (const row of poses) {
    check(
      Array.isArray(row) &&
        row.length === 5 &&
        row.every((v) => Number.isFinite(v) && Math.abs(v) < 1e6),
      'Use [seconds, x metres, y metres, heading degrees, forward degrees] for each pose.',
    )
    check(
      row[0] > previous,
      'Pose times must increase strictly. Check for duplicates or clock resets.',
    )
    previous = row[0]
  }
  let j = 0
  const points = Array.from({ length: video.frames }, (_, i) => {
    const t = i / video.fps
    while (j < poses.length && poses[j][0] < t - 1e-6) j++
    const b = poses[j],
      a = poses[j - 1]
    if (b && Math.abs(b[0] - t) < 1e-6) return b.slice(1)
    if (!a || !b || b[0] - a[0] > 1) return null
    const w = (t - a[0]) / (b[0] - a[0])
    return a.slice(1).map((v, k) => v + w * (k < 2 ? b[k + 1] - v : angle(b[k + 1] - v)))
  })
  return { points, tasks: [] }
}

export function summarize({ points, tasks }, fps) {
  const stops = [],
    gaps = []
  let start = -1,
    distance = 0,
    located = 0
  const w = Math.max(1, Math.round(fps / 2))
  function hold(end) {
    if (start >= 0 && (end - start) / fps >= 2) {
      const frame = Math.floor((start + end) / 2)
      const task = tasks.find((e) => e.t * fps >= start - fps && e.t * fps <= end)
      stops.push({ frame, t: frame / fps, from: start / fps, to: end / fps, tp: task?.tp ?? null })
    }
    start = -1
  }
  for (let i = 0; i < points.length; i++) {
    const p = points[i],
      last = points[i - 1]
    if (!p) {
      if (!i || last) gaps.push([i, i])
      else gaps.at(-1)[1] = i
      hold(i - 1)
      continue
    }
    located++
    if (last) distance += Math.hypot(last[0] - p[0], last[1] - p[1])
    const l = Math.max(0, i - w),
      r = Math.min(points.length - 1, i + w)
    const a = points[l],
      b = points[r],
      dt = (r - l) / fps
    if (
      a &&
      b &&
      Math.hypot(b[0] - a[0], b[1] - a[1]) < 0.04 * dt &&
      Math.abs(angle(b[2] - a[2])) < 4 * dt
    ) {
      if (start < 0) start = i
    } else hold(i - 1)
  }
  hold(points.length - 1)
  for (const { tp, t } of tasks) {
    if (!stops.some((s) => s.tp === tp)) {
      const frame = Math.min(points.length - 1, Math.round(t * fps))
      stops.push({ tp, frame, t: frame / fps, from: t, to: t, noHold: true })
    }
  }
  check(stops.length <= 240, 'More than 240 stops. Split this run into shorter visits.')
  stops.sort((a, b) => a.frame - b.frame)
  for (const stop of stops) [stop.x, stop.y, stop.heading, stop.forward] = points[stop.frame]
  return { distance, located, gaps, stops }
}
