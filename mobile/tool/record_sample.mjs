// Saves answers of the real Field program, running with made-up data, as the sample inside the app.
// Run again after Field changes: node mobile/tool/record_sample.mjs [Field folder]
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { request } from 'node:https'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PASSWORD, startTestRobot } from './test_robot.mjs'

const out = join(dirname(fileURLToPath(import.meta.url)), '../assets/sample')
mkdirSync(out, { recursive: true })
const robot = await startTestRobot({ fieldDir: process.argv[2] })
const ca = readFileSync(robot.certificate)
let cookie = ''
const ask = (path, body) =>
  new Promise((resolve, reject) => {
    const headers = { cookie }
    if (body)
      Object.assign(headers, {
        origin: 'https://127.0.0.1:' + robot.port,
        'content-type': 'application/json',
        'x-field': 'mapping',
      })
    const r = request(
      { host: '127.0.0.1', port: robot.port, path, ca, headers, method: body ? 'POST' : 'GET' },
      (res) => {
        const chunks = []
        res.on('data', (c) => chunks.push(c))
        res.on('end', () => {
          const data = Buffer.concat(chunks)
          if (res.statusCode !== 200) return reject(Error(path + ': ' + data))
          resolve({ data, headers: res.headers })
        })
      },
    )
    r.on('error', reject)
    r.end(body && JSON.stringify(body))
  })
const json = async (path) => JSON.parse((await ask(path)).data)
const save = (name, value) => writeFileSync(join(out, name + '.json'), JSON.stringify(value) + '\n')

const signedIn = await ask('/pair', { code: PASSWORD })
cookie = signedIn.headers['set-cookie'][0].split(';')[0]
const { runs } = await json('/routes?op=runs')
const { files } = await json('/library?op=list&id=maps')
const views = {}
for (const run of runs) views[run.runId] = await json('/routes?op=view&id=' + run.runId)
const paths = {}
for (const map of files) paths[map.name] = await json('/library?op=mapTrace&id=' + map.id)
const active = files.find((f) => f.active).name
const grid = await ask('/routes?op=grid&map=' + active)

// Last, a route that is still going
await robot.startRoute()
await new Promise((done) => setTimeout(done, 2500))
save('status', await json('/status'))
const overview = await json('/routes?op=overview')
overview.recorders.free = 84e9 // the made-up robot has no disk
save('overview', overview)
save('runs', { runs })
save('views', views)
save('maps', { files })
save('paths', paths)
save('plan', {
  width: +grid.headers['x-grid-width'],
  height: +grid.headers['x-grid-height'],
  resolution: +grid.headers['x-grid-resolution'],
  origin: grid.headers['x-grid-origin'].split(',').map(Number),
  pixels: grid.data.toString('base64'),
})
await robot.close()
console.log(`Saved ${runs.length} runs and ${files.length} maps in ${out}`)
process.exit(0)
