import { panel, view, button, control, body, el, line, error } from './panel-view.js'
import { fmtElapsed, getRouteApi, postRouteApi } from './route-api.js'
import { runDetail, x5Text } from './run-panel.js'

const size = (n) => (n < 1e9 ? Math.round(n / 1e6) + ' MB' : (n / 1e9).toFixed(1) + ' GB')

// The name holds the start time by the camera's own clock, which can be minutes off.
function clipTime(name) {
  const [, y, mo, d, h, mi] = /_(\d{4})(\d\d)(\d\d)_(\d\d)(\d\d)/.exec(name) || []
  return y
    ? new Date(+y, mo - 1, +d, +h, +mi).toLocaleString([], {
        dateStyle: 'medium',
        timeStyle: 'short',
      })
    : name
}

// What is on the X5 card. The camera shows it only over its own Wi-Fi, so the list is from the last reading.
export function x5Clips(parent) {
  const here = () => x5Clips(parent)
  view('X5 clips', parent, async (token) => {
    let info = await getRouteApi('x5clips')
    if (token !== panel.generation) return
    const status = el('p')
    const read = button('Read the card', async () => {
      read.disabled = true
      try {
        const { x5 } = await postRouteApi({ op: 'readX5' })
        info = { ...info, x5 }
        paint()
      } catch (e) {
        error(e)
        read.disabled = false
      }
    })
    const rows = el('div', '', 'rows')
    body.append(
      status,
      control(read),
      rows,
      el('p', 'Times are by the X5 clock. Clips stay on the card. Field does not change them.'),
    )

    let shown = ''
    function paint() {
      const { x5, clips, active } = info
      status.textContent = x5Text(x5)
      read.hidden = !x5.canRead
      read.disabled = active || x5.reading || !x5.contact || x5.recording !== false
      const key = JSON.stringify([clips, active])
      if (key === shown) return
      shown = key
      rows.replaceChildren()
      for (const clip of clips || []) {
        const open = clip.run && (() => runDetail(clip.run.runId, here))
        const row = open ? button('', open, 'item') : el('div', '', 'item')
        row.append(
          el('strong', clipTime(clip.name)),
          el(
            'small',
            [
              clip.run
                ? clip.run.name + (clip.run.part > 1 ? `, part ${clip.run.part}` : '')
                : 'Not linked to a run',
              clip.seconds > 0 ? fmtElapsed(clip.seconds) : '',
              clip.bytes ? size(clip.bytes) : 'Empty file',
            ]
              .filter(Boolean)
              .join(' · '),
          ),
          el('small', clip.name),
        )
        rows.append(line(row))
      }
      if (!clips) rows.append(el('p', 'The card has not been read yet.'))
      else if (!clips.length) rows.append(el('p', 'No clips on the card.'))
      if (active) rows.prepend(el('p', 'The card can be read after the run.', 'caution'))
    }
    async function tick() {
      if (token !== panel.generation) return
      const next = await getRouteApi('x5clips').catch(() => null)
      if (token !== panel.generation) return
      if (next) {
        info = next
        paint()
      }
      panel.timer = setTimeout(tick, 3000)
    }
    paint()
    panel.timer = setTimeout(tick, 1500)
  })
}
