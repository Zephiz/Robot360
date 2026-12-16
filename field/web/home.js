const address = document.getElementById('address')
const forget = document.getElementById('forget')
const key = 'field-address'
function privateIP(ip) {
  const parts = ip.split('.')
  return (
    parts.length === 4 &&
    parts.every((p) => /^(0|[1-9]\d{0,2})$/.test(p) && Number(p) <= 255) &&
    /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip)
  )
}
function refreshAddress() {
  let saved = ''
  try {
    saved = localStorage.getItem(key) || ''
  } catch {
    /* Storage is optional. */
  }
  forget.hidden = !privateIP(saved)
  address.value = forget.hidden ? '' : saved
  document.getElementById('error').hidden = true
}
window.addEventListener('pageshow', refreshAddress)
forget.onclick = () => {
  try {
    localStorage.removeItem(key)
  } catch {
    /* Storage is optional. */
  }
  refreshAddress()
  address.focus()
}
document.getElementById('robot').onsubmit = (event) => {
  event.preventDefault()
  const ip = address.value.trim()
  if (!privateIP(ip)) {
    document.getElementById('error').hidden = false
    address.focus()
    return
  }
  try {
    localStorage.setItem(key, ip)
  } catch {
    /* A direct visit still works. */
  }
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
