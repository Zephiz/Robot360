// A half-metre match can only be in this cell or one of its eight neighbours.
// Break exact spatial ties by playback time, then frame, independent of bin order.
export function nearby(track, fps) {
  const bins = new Map()
  const cell = (x) => Math.floor(x * 2)
  for (let i = 0; i < track.length; i++) {
    const p = track[i]
    if (!p) continue
    const key = cell(p[0]) + ',' + cell(p[1])
    if (!bins.has(key)) bins.set(key, [])
    bins.get(key).push(i)
  }
  return (p, t) => {
    let best = 0.5,
      j = -1,
      dt = Infinity
    if (p) {
      const x = cell(p[0]),
        y = cell(p[1])
      for (let a = x - 1; a <= x + 1; a++)
        for (let b = y - 1; b <= y + 1; b++) {
          const bucket = bins.get(a + ',' + b)
          if (!bucket) continue
          for (const i of bucket) {
            const q = track[i],
              dist = Math.hypot(q[0] - p[0], q[1] - p[1]),
              gap = Math.abs(i / fps - t)
            if (dist < best || (dist === best && (gap < dt || (gap === dt && i < j)))) {
              best = dist
              j = i
              dt = gap
            }
          }
        }
    }
    return { j, best }
  }
}
