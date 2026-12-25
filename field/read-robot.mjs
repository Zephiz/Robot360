#!/usr/bin/env node
// Writes down everything the robot says for some minutes: its reports, its task and its position, each with the time
// it arrived. For learning what the real robot reports. Sends heartbeats and questions only, never a command.
//   node field/read-robot.mjs <new file> [minutes]
import { closeSync, openSync, writeSync } from 'node:fs'
import { createNavClient } from './nav.mjs'

const [file, minutes = '10'] = process.argv.slice(2)
if (!file || !(Number(minutes) > 0)) {
  console.error('Usage: node field/read-robot.mjs <new file> [minutes]')
  process.exit(1)
}
// Never writes over an earlier recording
const out = openSync(file, 'ax')
let count = 0
const write = (what) => {
  writeSync(out, JSON.stringify({ at: Date.now(), ...what }) + '\n')
  count++
}
const nav = createNavClient({
  host: process.env.FIELD_ROBOT_HOST || undefined,
  port: process.env.FIELD_ROBOT_PORT ? Number(process.env.FIELD_ROBOT_PORT) : undefined,
  onFrame: (message) => write({ message }),
})
const failed = (question) => (e) => write({ question, error: e.message })
const ask = setInterval(() => {
  nav.heartbeat().catch(failed('heartbeat'))
  nav.queryNavState().catch(failed('task'))
  nav.queryPose().catch(failed('position'))
}, 500)
function end() {
  clearInterval(ask)
  nav.close()
  closeSync(out)
  console.log(`${count} lines in ${file}`)
  process.exit(0)
}
setTimeout(end, Number(minutes) * 60000)
process.on('SIGINT', end)
console.log(`Listening for ${minutes} minutes. Ctrl+C ends it earlier.`)
