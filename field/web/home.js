const destination = document.getElementById('destination')
const address = document.getElementById('address')
const custom = document.getElementById('custom')
const saved = document.getElementById('saved')
const error = document.getElementById('error')
const forget = document.getElementById('forget')
const presets = new Set([...destination.options].map((option) => option.value).filter(Boolean))
const key = 'field-address'
const historyKey = 'field-addresses'
const maxSaved = 8
let addresses = []
let last = ''

function privateIP(ip) {
  if (typeof ip !== 'string') return false
  const parts = ip.split('.')
  return (
    parts.length === 4 &&
    parts.every((p) => /^(0|[1-9]\d{0,2})$/.test(p) && Number(p) <= 255) &&
    /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip)
  )
}

function showSelection() {
  custom.hidden = address.disabled = Boolean(destination.value)
  error.hidden = true
  forget.hidden =
    !destination.value || (presets.has(destination.value) && destination.value !== last)
  forget.textContent = presets.has(destination.value) ? 'Forget selection' : 'Forget address'
}

function showAddresses() {
  saved.replaceChildren(...addresses.map((ip) => new Option(ip, ip)))
  saved.hidden = !addresses.length
  destination.selectedIndex = 0
  if (last) destination.value = last
  address.value = ''
  showSelection()
}

function save() {
  try {
    if (last) localStorage.setItem(key, last)
    else localStorage.removeItem(key)
    if (addresses.length) localStorage.setItem(historyKey, JSON.stringify(addresses))
    else localStorage.removeItem(historyKey)
  } catch {
    // Opening a robot also works with browser storage disabled.
  }
}

window.addEventListener('pageshow', () => {
  let history = []
  try {
    const previous = localStorage.getItem(key)
    last = privateIP(previous) ? previous : ''
    const list = JSON.parse(localStorage.getItem(historyKey))
    if (Array.isArray(list)) history = list
  } catch {
    // Keep a valid address from the single-address version.
  }
  addresses = [...new Set([last, ...history])]
    .filter((ip) => privateIP(ip) && !presets.has(ip))
    .slice(0, maxSaved)
  showAddresses()
})

destination.onchange = showSelection
address.oninput = () => {
  error.hidden = true
}
forget.onclick = () => {
  addresses = addresses.filter((ip) => ip !== destination.value)
  if (last === destination.value) last = ''
  save()
  showAddresses()
  destination.focus()
}

document.getElementById('robot').onsubmit = (event) => {
  event.preventDefault()
  const ip = destination.value || address.value.trim()
  if (!privateIP(ip)) {
    error.hidden = false
    address.focus()
    return
  }
  if (!presets.has(ip))
    addresses = [ip, ...addresses.filter((item) => item !== ip)].slice(0, maxSaved)
  last = ip
  save()
  location.assign('https://' + ip + ':8388/')
}

if ('serviceWorker' in navigator) {
  navigator.serviceWorker
    .register('/offline.js')
    .then(() => navigator.serviceWorker.ready)
    .then(() => {
      document.getElementById('foot').textContent = 'Connection page available offline'
    })
    .catch(() => {})
}
