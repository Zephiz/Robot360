;(() => {
  const api = async (action, edit) => {
    const response = await fetch(
      '/api/share',
      action
        ? {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action, edit }),
          }
        : { cache: 'no-store' },
    )
    const info = await response.json().catch(() => null)
    if (info?.error) throw new Error(info.error)
    if (!response.ok || !info) throw new Error('Sharing is available on the host computer.')
    return info
  }
  const available = async () => {
    try {
      return !!(await api()).outside
    } catch {
      return false
    }
  }
  // The Wi-Fi address of a page, with the key that lets a phone in.
  const onWifi = (base, path) => {
    const from = new URL(base), url = new URL(path, from)
    url.searchParams.set('join', from.searchParams.get('join'))
    return url.href
  }
  // Who can open a copied link, and the address that works for them: the outside link when it is on, else the Wi-Fi one.
  const reach = async () => {
    const state = location.protocol === 'https:' ? null : await api().catch(() => null)
    if (state?.outside?.phase === 'on') {
      const { url: origin, password, edit } = state.outside
      return { who: password ? 'password' : 'outside', edit, url: (path) => new URL(path, origin).href }
    }
    if (state?.urls?.length) return { who: 'wifi', edit: state.lanEdit, url: (path) => onWifi(state.urls[0], path) }
    const url = (path) => location.origin + path
    if (state?.visitor) return { who: 'guests', url }
    return { who: /^(127\.|localhost$|\[::1\]$)/.test(location.hostname) ? 'here' : 'anyone', url }
  }
  async function show(box, outside, path, layout = () => {}, action, edit) {
    const pending = document.createTextNode('Checking sharing…')
    box.replaceChildren(pending)
    let state
    try {
      state = await api(action, edit)
      // A tab switch can replace the panel before the Wi-Fi request finishes.
      if (!box.contains(pending)) return
      box.replaceChildren()
      if (outside) {
        R360Outside.mount(box, state, { link: (origin) => origin + path(), onLayout: layout })
        return
      }
      const add = (tag, text) => {
        const node = document.createElement(tag)
        if (text) node.textContent = text
        box.append(node)
        return node
      }
      add('strong', 'Open on a phone or tablet')
      add(
        'div',
        state.lan
          ? 'Scan on the same Wi-Fi. It opens what you see now, and the same link gives access to every visit, floor and report of this site. ' +
              (state.lanEdit
                ? 'Anyone with it can edit notes and send feedback'
                : 'Anyone with it can look and send feedback, but not change anything') +
              '. The link works until you stop sharing or quit Robot360.'
          : 'Share this whole site on the same Wi-Fi, view only unless you allow editing. The link stays active until stopped or Robot360 closes.',
      )
      if (state.outside?.phase === 'on')
        add('div', 'The outside link is still on. Stop it under Outside this network.').className = 'share-also'
      if (state.lan) {
        const access = R360Outside.modes(state.lanEdit, 'share-mode', (value) =>
          show(box, false, path, layout, 'start', value),
        )
        box.append(access)
        if (typeof edit === 'boolean') {
          add('div', 'This is a new QR code. The previous link has stopped.').setAttribute('role', 'status')
          access.querySelector(':checked').focus()
        }
        const select = state.urls.length > 1 ? add('select') : null
        select?.setAttribute('aria-label', 'Network address')
        for (const base of state.urls) select?.add(new Option(new URL(base).hostname, base))
        const qr = add('div'), row = add('div')
        row.className = 'phone-link'
        const input = document.createElement('input'), copy = document.createElement('button')
        row.append(input, copy)
        input.readOnly = true
        input.setAttribute('aria-label', 'Phone link')
        input.onclick = () => input.select()
        copy.setAttribute('aria-live', 'polite')
        copy.onclick = async (event) => {
          event.stopPropagation()
          const link = input.value
          try {
            await navigator.clipboard.writeText(link)
            if (input.value === link) copy.textContent = 'Copied'
          } catch {
            input.focus()
            input.select()
            copy.textContent = 'Press Ctrl+C'
          }
        }
        const update = () => {
          copy.textContent = 'Copy link'
          input.value = onWifi(select?.value || state.urls[0], path())
          qr.innerHTML = QR.svg(input.value)
          layout()
        }
        if (select) select.onchange = update
        update()
      }
      const button = add('button', state.lan ? 'Stop phone sharing' : 'Show QR code')
      button.onclick = (ev) => {
        ev.stopPropagation()
        show(box, false, path, layout, state.lan ? 'stop' : 'start')
      }
    } catch (e) {
      if (state || box.contains(pending)) box.textContent = e.message
    } finally {
      layout()
    }
  }
  function openPanel(panel, path, layout) {
    const tabs = document.createElement('div'), box = document.createElement('div')
    tabs.className = 'share-tabs'
    box.className = 'tl-phone'
    const phone = document.createElement('button'), outside = document.createElement('button')
    phone.type = outside.type = 'button'
    phone.dataset.phone = outside.dataset.outside = ''
    phone.textContent = 'Phone or tablet'
    outside.textContent = 'Outside this network'
    tabs.append(phone, outside)
    panel.replaceChildren(tabs, box)
    const select = (external, action) => {
      phone.setAttribute('aria-pressed', String(!external))
      outside.setAttribute('aria-pressed', String(external))
      show(box, external, path, layout, action)
    }
    for (const button of [phone, outside]) button.onclick = () => {
      if (button.getAttribute('aria-pressed') !== 'true') select(button === outside)
    }
    select(false, 'start')
  }
  window.R360Share = { available, openPanel, reach }
  const button = document.getElementById('siteShare')
  if (button)
    available().then((enabled) => {
      if (!enabled) return
      button.hidden = false
      const dialog = document.getElementById('shareDialog')
      button.onclick = () => {
        dialog.showModal()
        openPanel(dialog.querySelector('.share-panel'), () => location.pathname + location.search)
      }
    })
})()
