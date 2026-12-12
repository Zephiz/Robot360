const $ = (q) => document.querySelector(q)
const json = async (path) => (await fetch(path)).json()
const { captures } = await json('/api/library')
const runs = $('#runs'),
  video = $('video')
for (const run of captures.filter((c) => !c.archived)) runs.add(new Option(run.title, run.id))
async function show() {
  const path = '/data/' + runs.value + '/'
  const data = await json(path + 'capture.json')
  const points = await json(path + 'track.json')
  $('h1').textContent = data.title
  video.src = path + 'pano.mp4'
  video.ontimeupdate = () => {
    const p = points[Math.min(points.length - 1, Math.round(video.currentTime * data.fps))]
    $('#position').textContent = p ? p[0] + ' m, ' + p[1] + ' m' : 'No location'
  }
  $('#stops').replaceChildren()
  for (const s of data.stops) {
    const b = document.createElement('button'),
      img = new Image()
    img.src = path + s.still
    b.append(img, 'Stop at ' + s.t + ' s')
    b.onclick = () => {
      video.currentTime = s.t
    }
    $('#stops').append(b)
  }
}
runs.onchange = show
if (runs.value) await show()
else $('h1').textContent = 'Import a run to start'
