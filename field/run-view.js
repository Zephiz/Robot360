import { panel, view, button, body, el, line, zoomable, error } from './panel-view.js'
import { drawRobot, drawRouteOverlay } from './route-map.js'
import { fmtElapsed, getRouteApi, loadRouteGrid } from './route-api.js'
import { poseAt, timeline } from './run-time.js'

const videoUrl = (id, format) => '/routes?' + new URLSearchParams({ op: 'video', id, format })
const canPlayHevc = () =>
  !!document.createElement('video').canPlayType('video/mp4; codecs="hvc1.1.6.L93.B0"')

function drawTrack({ ctx, width, worldToPx }, track) {
  ctx.save()
  ctx.lineWidth = Math.max(2, width / 200)
  ctx.strokeStyle = '#f07c19'
  ctx.beginPath()
  let last = null
  for (const row of track) {
    const [x, y] = worldToPx(row[2], row[3])
    // No line across the gap between parts or while the position was lost
    if (!last || last[0] !== row[0] || last[5] || row[5]) ctx.moveTo(x, y)
    else ctx.lineTo(x, y)
    last = row
  }
  ctx.stroke()
  ctx.restore()
}

// Follows the shared clock. The clip changes as the run moves from one file to the next.
function cameraPlayer(name, onError) {
  const box = el('figure', '', 'run-camera')
  const video = el('video')
  video.muted = video.playsInline = true
  video.preload = 'auto'
  video.setAttribute('aria-label', name + ' camera')
  const note = el('p')
  box.append(video, note, el('figcaption', name === 'front' ? 'Front' : 'Rear'))
  let clips = []
  let shown = null
  const startOf = (clip) =>
    clip.start || (clip.end && clip.duration ? clip.end - clip.duration * 1000 : 0)

  video.onloadedmetadata = () => {
    if (!shown) return
    shown.duration = video.duration
    if (!shown.start) shown.start = startOf(shown)
  }
  video.onerror = () => {
    if (!shown || !video.getAttribute('src')) return
    // The browser said it plays H.265 but could not. Use the converted copy instead.
    if (shown.format === 'copy') load(shown, 'h264')
    else shown.problem = 'This browser cannot play the clip.'
  }

  async function load(clip, format) {
    clip.loading = true
    clip.problem = ''
    const token = panel.generation
    try {
      for (;;) {
        const state = await getRouteApi('clip', { id: clip.id, format })
        if (token !== panel.generation) return
        clip.progress = state.progress
        clip.format = state.format
        if (state.ready) break
        await new Promise((resolve) => setTimeout(resolve, 700))
        if (token !== panel.generation) return
      }
      clip.src = videoUrl(clip.id, clip.format)
      if (shown === clip) video.src = clip.src
    } catch (e) {
      clip.problem = e.message
      onError(e)
    } finally {
      clip.loading = false
    }
  }

  return {
    box,
    setClips(list) {
      // Keep what is already loaded when more clips appear
      clips = list.map((c) => clips.find((old) => old.id === c.id) || { ...c })
      box.hidden = !clips.length
    },
    // `playing` is the speed, or false when paused. Returns true while the picture catches up.
    follow(part, t, playing) {
      if (playing) video.playbackRate = playing
      const here = clips.filter((c) => c.part === part && startOf(c) - 500 <= t)
      const clip = here.at(-1) || clips.find((c) => c.part === part)
      if (clip !== shown) {
        shown = clip || null
        if (clip?.src) video.src = clip.src
        else {
          video.removeAttribute('src')
          video.load()
        }
      }
      if (clip && !clip.src && !clip.loading && !clip.problem)
        load(clip, canPlayHevc() ? 'copy' : 'auto')
      const at = clip ? (t - startOf(clip)) / 1000 : -1
      const covered = !!clip?.src && !!clip.duration && at >= -0.5 && at <= clip.duration + 0.5
      video.style.visibility = covered ? 'visible' : 'hidden'
      note.textContent = covered
        ? ''
        : !clip
          ? 'Not recorded in this part'
          : clip.problem
            ? clip.problem
            : clip.src && clip.duration
              ? 'No picture at this moment'
              : clip.progress
                ? `Preparing video… ${Math.round(clip.progress * 100)}%`
                : 'Preparing video…'
      if (!covered) {
        video.pause()
        return false
      }
      const target = Math.max(0, Math.min(at, clip.duration - 0.05))
      if (!video.seeking && Math.abs(video.currentTime - target) > (playing ? 0.35 : 0.04))
        video.currentTime = target
      if (playing && video.paused && target < clip.duration - 0.1) video.play().catch(() => {})
      if (!playing && !video.paused) video.pause()
      return video.seeking || video.readyState < 3
    },
  }
}

export function viewRun(id, parent) {
  view('View run', parent, async (token) => {
    let info = await getRouteApi('view', { id })
    if (token !== panel.generation) return
    const { run } = info
    const line1 = timeline(run)
    const cameras = new Map()
    const cameraHost = el('div', '', 'run-cameras')
    const mapHost = el('div')
    const clock = el('strong', '', 'run-clock')
    const note = el('p')
    const slider = el('input')
    slider.type = 'range'
    slider.min = 0
    slider.max = Math.max(1, line1.length)
    slider.step = 100
    slider.value = 0
    slider.setAttribute('aria-label', 'Time in the run')
    let at = 0
    let playing = false
    let speed = 1

    const play = button(
      'Play',
      () => {
        if (!playing && at >= line1.length) at = 0
        playing = !playing
      },
      '',
    )
    const rate = button('1×', () => {
      speed = speed === 1 ? 2 : speed === 2 ? 4 : 1
      rate.textContent = speed + '×'
    })
    slider.oninput = () => {
      at = Number(slider.value)
    }
    const jumps = el('div', '', 'run-jumps')
    for (const v of run.visits)
      jumps.append(
        button(`Point ${v.index + 1}`, () => {
          at = line1.position(v.reachedAt, v.part)
        }),
      )
    body.append(cameraHost, clock, slider, line(play, rate), jumps, note, mapHost)

    function clipsOf() {
      return info.run.parts.flatMap((p) =>
        p.files
          .filter((f) => f.kind === 'camera' && f.state === 'saved' && f.id)
          .map((f) => ({ ...f, part: p.n })),
      )
    }
    function showClips() {
      const clips = clipsOf()
      for (const name of ['front', 'rear']) {
        const mine = clips.filter((c) => c.camera === name)
        if (mine.length && !cameras.has(name)) {
          cameras.set(name, cameraPlayer(name, error))
          cameraHost.append(cameras.get(name).box)
        }
        cameras.get(name)?.setClips(mine)
      }
      const closing = info.saving
      note.textContent = closing
        ? 'The recordings are still being saved. They appear here when ready.'
        : clips.length
          ? clips.some((c) => !c.start)
            ? 'The start time of a clip was not saved, so its picture can be a few seconds off the map.'
            : ''
          : 'This run has no camera clips to show.'
    }
    showClips()

    const grid = run.route && (await loadRouteGrid(run.map, token).catch(() => null))
    if (token !== panel.generation) return
    const base = document.createElement('canvas')
    if (grid) {
      const under = () => drawTrack(grid, info.track)
      drawRouteOverlay(grid, run.route.points, { done: run.done, under })
      base.width = grid.width
      base.height = grid.height
      base.getContext('2d').drawImage(grid.canvas, 0, 0)
      zoomable(grid.canvas, mapHost)
      mapHost.append(el('small', 'Orange line · where the robot walked'))
    } else mapHost.append(el('p', `Map preview unavailable for ${run.map}.`))

    let before = performance.now()
    let drawn = null
    const step = () => {
      if (token !== panel.generation) return
      const now = performance.now()
      const here = line1.clock(at)
      let waiting = false
      if (here)
        for (const camera of cameras.values()) {
          waiting = camera.follow(here.part, here.t, playing && speed) || waiting
        }
      // Hold the map while a picture loads so they stay together
      if (playing && !waiting) at = Math.min(line1.length, at + Math.min(500, now - before) * speed)
      if (at >= line1.length) playing = false
      before = now
      play.textContent = playing ? 'Pause' : 'Play'
      if (document.activeElement !== slider || playing) slider.value = at
      const spot = line1.clock(at)
      if (spot && drawn !== at) {
        drawn = at
        clock.textContent =
          `${fmtElapsed(at / 1000)} of ${fmtElapsed(line1.length / 1000)}` +
          (line1.spans.length > 1 ? ` · Part ${spot.part}` : '') +
          ` · ${new Date(spot.t).toLocaleTimeString()}`
        if (grid) {
          grid.ctx.drawImage(base, 0, 0)
          const pose = poseAt(info.track, spot.part, spot.t)
          if (pose) drawRobot(grid, pose)
        }
      }
      panel.timer = setTimeout(step, playing ? 66 : 120)
    }
    step()

    // Clips appear once the robot has closed them
    while (info.saving && token === panel.generation) {
      await new Promise((resolve) => setTimeout(resolve, 1500))
      if (token !== panel.generation) return
      const next = await getRouteApi('view', { id }).catch(() => null)
      if (!next || token !== panel.generation) continue
      info = next
      showClips()
    }
  })
}
