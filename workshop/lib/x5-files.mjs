// The X5 closes its file every 29 min 59 s and goes on in a new one, but names only one of them when it stops.
// Insta360 numbers its files, and a file name holds the start time by the camera's own clock. So the other files of a
// recording have the neighbouring numbers, and start at the same time or whole steps of 29 min 59 s apart.
const STEP_S = 29 * 60 + 59
const SLACK_S = 6
const NAME = /^VID_(\d{4})(\d\d)(\d\d)_(\d\d)(\d\d)(\d\d)_(\d\d)_(\d{3})\.(?:insv|mp4)$/i

export const isX5Clip = (name) => typeof name === 'string' && NAME.test(name)

function parse(name) {
  const [, y, mo, d, h, mi, s, lens, number] = NAME.exec(name) || []
  return y && { t: Date.UTC(+y, +mo - 1, +d, +h, +mi, +s) / 1000, lens, number: +number }
}

// `seconds` is how long the recording took by the robot's clock, `names` what is on the card, and `taken` the clips
// that belong to other recordings. Returns the files in recording order. `complete` is false when their number does
// not fit the length, so the operator has to look.
export function recordingFiles(named, seconds, names, taken = new Set()) {
  const from = parse(named)
  if (!from) return { files: [named], complete: false }
  const card = new Map()
  for (const name of names) {
    const clip = parse(name)
    if (clip && clip.lens === from.lens && !taken.has(name))
      card.set(clip.number, { name, ...clip })
  }
  const files = [named]
  for (const way of [-1, 1])
    for (let k = 1; seconds > STEP_S - SLACK_S; k++) {
      const next = card.get(from.number + way * k)
      const apart = next && Math.abs(next.t - from.t)
      const fits = next && (apart <= SLACK_S || Math.abs(apart - k * STEP_S) <= SLACK_S * k)
      // The order of the numbers and of the times must agree
      if (!fits || (apart > SLACK_S && Math.sign(next.t - from.t) !== way)) break
      if (way < 0) files.unshift(next.name)
      else files.push(next.name)
    }
  // Close to a whole step, the recording may or may not have started one more file
  const least = Math.max(1, Math.ceil((seconds - SLACK_S) / STEP_S))
  const most = Math.max(1, Math.ceil((seconds + SLACK_S) / STEP_S))
  return { files, complete: files.length >= least && files.length <= most }
}
