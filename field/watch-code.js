// A code for somebody who should only look. Only the device in control can see it, make it and turn it off.
import { body, button, el, error, line, panel, view } from './panel-view.js'

async function ask(op) {
  const r = await fetch('/watch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Field': 'mapping' },
    body: JSON.stringify({ op }),
    signal: AbortSignal.timeout(7000),
  })
  const data = await r.json()
  if (!r.ok) throw Error(data.error)
  return data
}

export function watchCode() {
  view('Let someone watch', null, async (token) => {
    const host = el('div')
    body.append(
      el(
        'p',
        'Give this code to somebody who should only watch. They open the same page and type it instead of the password. They can see the run, the map, the cameras and the files, and they can stop a route. They can never take control.',
      ),
      host,
    )
    const change = (text, op, look) =>
      button(
        text,
        async () => {
          try {
            const info = await ask(op)
            show(info)
            if (info.unsaved)
              error(Error('The robot could not save that. If it restarts now, it forgets it.'))
          } catch (e) {
            error(e)
          }
        },
        look,
      )
    function show({ code, viewers }) {
      if (token !== panel.generation) return
      if (!code)
        return host.replaceChildren(
          el('p', 'There is no code now.'),
          change('Make a code', 'new', ''),
        )
      host.replaceChildren(
        el('div', code.slice(0, 4) + ' ' + code.slice(4), 'watch-code'),
        el(
          'p',
          (viewers === 0
            ? 'Nobody uses it now. '
            : viewers === 1
              ? 'One device uses it. '
              : `${viewers} devices use it. `) +
            'It works until you turn it off or make a new one. Both sign out everyone who used it.',
        ),
        line(
          change('Make a new code', 'new', 'secondary'),
          change('Turn it off', 'off', 'secondary'),
        ),
      )
    }
    show(await ask('show'))
  })
}
