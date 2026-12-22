// One timeline over all parts. The time the robot stood stopped between parts is left out.
export function timeline(run) {
  let length = 0
  const spans = run.parts
    .filter((p) => (p.endedAt || Date.now()) > p.startedAt)
    .map((p) => {
      const span = { part: p.n, from: length, start: p.startedAt, end: p.endedAt || Date.now() }
      length += span.end - span.start
      return span
    })
  const spanAt = (at) => spans.findLast((s) => at >= s.from) || spans[0]
  return {
    spans,
    length,
    // Position on the timeline to robot clock, and back
    clock: (at) => {
      const s = spanAt(at)
      return s ? { part: s.part, t: Math.min(s.end, s.start + at - s.from) } : null
    },
    position: (t, part) => {
      const s = spans.find((x) => x.part === part)
      return s ? s.from + Math.max(0, Math.min(s.end - s.start, t - s.start)) : 0
    },
  }
}

// Where the robot was, between two saved positions of the same part
export function poseAt(track, part, t) {
  const rows = track.filter((r) => r[0] === part)
  if (!rows.length) return null
  const s = t / 1000
  let i = rows.findIndex((r) => r[1] >= s)
  if (i < 0) i = rows.length - 1
  const b = rows[i]
  const a = rows[Math.max(0, i - 1)]
  const f = b[1] > a[1] ? Math.max(0, Math.min(1, (s - a[1]) / (b[1] - a[1]))) : 1
  const turn = Math.atan2(Math.sin(b[4] - a[4]), Math.cos(b[4] - a[4]))
  return {
    x: a[2] + (b[2] - a[2]) * f,
    y: a[3] + (b[3] - a[3]) * f,
    yaw: a[4] + turn * f,
    loc: b[5],
  }
}
