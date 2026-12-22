import { setTimeout as wait } from 'node:timers/promises'

export const MAPS = '/var/opt/robot/data/maps'
// Field reads these locally. The desktop checks the same files over SSH.
export const MAP_FILES = Object.freeze(['occ_grid.yaml', 'occ_grid.pgm', 'full_cloud.pcd'])
export const REVIEW_CLOUD = 'stitched.pcd'
export const REVIEW_MARKER = 'Review only. Not a navigation map.'
export const REVIEW_MESSAGE =
  'Preview only. You can inspect the stitched plan and paths here. Use an original map for M20 navigation.'

// Keep validation in each UI. Field allows an omitted floor and names each section.
export function mapNamePart(value) {
  return String(value || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
}

export const inventory = `cd ${MAPS} && ls -1`
export const proof = `cd ${MAPS} || exit 1
dir=$(readlink -f active) || exit 1
[ -d "$dir" ] || exit 1
cd "$dir" || exit 1
echo "ACTIVE=\${dir##*/}"
stat -c '%s %Y' ${MAP_FILES.join(' ')}`

function completedMap(result, prefix, before) {
  if (result.code !== 0) return null
  const lines = result.out.trim().split(/\r?\n/).slice(-1 - MAP_FILES.length)
  const name = /^ACTIVE=([a-zA-Z0-9_-][.a-zA-Z0-9_-]*)$/.exec(lines[0])?.[1]
  if (!name?.startsWith(prefix + '-') || before.includes(name)) return null
  if (lines.length === 1 + MAP_FILES.length && lines.slice(1).every(line => /^[1-9]\d* \d+$/.test(line)))
    return name
  return null
}

// One operator, one mapping process. A page reload must not start a second command.
export function createMapping({ connect, delay = wait, startWait = 45000, attempts = 15 }) {
  let state = { phase: 'idle' }, ssh, attempt, pending = false
  const status = () => ({ ...state, pending })
  const set = (phase, message) => { state = { ...state, phase, message } }
  const active = () => !!attempt && !attempt.name
  async function list(prefix) {
    const result = await ssh(inventory)
    if (result.code !== 0) throw new Error('Check the robot Wi-Fi, SSH settings and map folder, then reconnect.')
    return result.out.split(/\r?\n/).filter(n => n.startsWith(prefix + '-'))
  }

  async function begin(prefix) {
    set('starting', 'Waiting for the robot to report Building map…')
    const current = attempt
    await new Promise(resolve => {
      const done = () => { clearTimeout(timer); resolve(undefined) }
      const uncertain = () => {
        if (attempt === current && ['starting', 'building'].includes(state.phase))
          set('uncertain', 'Mapping status unknown. Check the robot before moving. Use Stop mapping to finish or check the result after a manual stop.')
        done()
      }
      const timer = setTimeout(uncertain, startWait)
      // The command can stay open for the entire walk. A confirmation timeout
      // releases the UI, never the SSH process. Stop uses its own connection.
      ssh('SU drmap mapping -n ' + prefix, {
        elevated: true, timeoutMs: 0,
        onOutput(text) {
          if (attempt !== current || state.phase !== 'starting') return
          if (/(?:^|[，,：:])[ \t]*Building map[. …!\t]*\r?$/im.test(text)) {
            set('building', 'Building map. Walk the route with the controller.')
            done()
          }
        },
      }).then(r => {
        if (r.code !== 0 || state.phase === 'starting') uncertain()
      }, uncertain)
    })
  }

  async function verify(prefix, save) {
    set('checking', 'Waiting for the new active map, grid and point cloud to finish writing…')
    let previous
    for (let n = 0; n < attempts; n++) {
      if (n) await delay(2000)
      const result = await ssh(proof)
      if (result.code === 255) break
      const name = completedMap(result, prefix, attempt.before)
      if (name && previous === result.out) {
        save({ name })
        attempt = { name }
        ssh = null
        set('finished', name + ' is ready. Continue to Collect the map.')
        return
      }
      previous = name ? result.out : undefined
    }
    set('uncertain', 'No finished new map confirmed. Check the robot, then check the result again. Older maps will not be collected.')
  }

  async function act({ op, session, prefix, saved, save }) {
    if (pending) throw new Error('Wait for the current mapping command.')
    if (typeof prefix !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(prefix)) throw new Error('Check the site and floor.')
    if (active() && session !== state.session) throw new Error('Finish mapping in ' + state.session + ' first.')
    if (op !== 'connect' && (session !== state.session || prefix !== state.prefix || !ssh))
      throw new Error('Connect to the robot for this mapping session first.')
    pending = true
    try {
      if (op === 'connect') {
        if (active()) throw new Error('This session already has a mapping attempt.')
        state = { session, prefix, phase: 'connecting', message: 'Checking SSH and the map folder…' }
        ssh = connect()
        await list(prefix)
        attempt = saved
        if (saved?.name) set('finished', saved.name + ' is ready to collect.')
        else if (saved) set('uncertain', 'An earlier mapping attempt needs checking. Verify its result or stop it if still running.')
        else set('connected', 'Connected. Ready to map ' + prefix + '.')
      } else if (op === 'start' && state.phase === 'connected' && !saved) {
        const next = { before: await list(prefix) }
        save(next)
        attempt = next
        await begin(prefix)
      } else if (op === 'stop' && ['building', 'uncertain'].includes(state.phase)) {
        set('stopping', 'Stopping mapping. Keep the robot connected while it saves…')
        const result = await ssh('SU drmap stop_mapping', { elevated: true, timeoutMs: 180000 })
        if (result.code === 0) await verify(prefix, save)
        else set('uncertain', 'Stop was not confirmed. Check the result first. Only retry Stop if mapping is still running.')
      } else if (op === 'check' && state.phase === 'uncertain') await verify(prefix, save)
      else if (op === 'release' && state.phase === 'uncertain') {
        // Keep the unfinished attempt on disk so collection cannot select yesterday's map.
        attempt = null
        ssh = null
        set('idle', 'Disconnected. Reconnect to check the result or create a fresh session to map again.')
      } else throw new Error('That mapping action is unavailable. Check the current status.')
    } catch (error) {
      if (state.phase === 'connecting') { ssh = null; set('idle', 'Connection failed. Check Wi-Fi and robot.local.json.') }
      if (['starting', 'checking', 'stopping'].includes(state.phase)) set('uncertain', 'Check the robot and verify the result before continuing.')
      throw error
    } finally { pending = false }
    return status()
  }
  return { act, status, active }
}

const VALID_MAP = /^[a-zA-Z0-9_-][.a-zA-Z0-9_-]*$/

export async function loadRobotMap({ name, confirmed, connect }) {
  if (confirmed !== true) throw new Error('Confirm loading this map first.')
  if (typeof name !== 'string' || !VALID_MAP.test(name) || name === 'active')
    throw new Error('Choose a valid map on the robot.')
  const ssh = connect()
  const dir = `${MAPS}/${name}`
  // Only an explicit, successful preflight may reach the vendor command.
  const check = await ssh(`[ ! -L "${dir}" ] && cd "${dir}" || exit 1
if [ -e "${REVIEW_CLOUD}" ] || [ -L "${REVIEW_CLOUD}" ]; then echo PREVIEW; exit 1; fi
[ ! -L alignment.json ] || exit 1
if [ -e alignment.json ]; then
  [ -f alignment.json ] || exit 1
  grep -Fq '${REVIEW_MARKER}' alignment.json && { echo PREVIEW; exit 1; }
  [ "$?" = 1 ] || exit 1
fi
for f in ${MAP_FILES.join(' ')}; do
  [ -f "$f" ] && [ ! -L "$f" ] && [ -s "$f" ] || exit 1
done
echo READY`)
  if (check.code === 255)
    throw new Error('Robot not reachable. Check the robot Wi-Fi and SSH settings, then try again.')
  if (/^PREVIEW$/m.test(check.out)) throw new Error(REVIEW_MESSAGE)
  if (check.code !== 0 || !/^READY$/m.test(check.out))
    throw new Error(`Map ${name} is missing or incomplete on the robot (${dir}).`)
  const applied = await ssh(`SU drmap apply ${dir}`, { elevated: true, timeoutMs: 120000 })
  if (applied.code !== 0)
    return {
      ok: false,
      name,
      active: null,
      out: (applied.out || '').trim() || `drmap apply failed (exit ${applied.code}).`,
    }
  const verify = await ssh(`readlink -f ${MAPS}/active`)
  const active = (verify.out.trim().split(/\r?\n/).pop() || '').trim().split('/').pop() || null
  const ok = verify.code === 0 && active === name
  return {
    ok,
    name,
    active,
    out: [
      (applied.out || '').trim(),
      ok
        ? `Active map confirmed: ${active}`
        : `Expected active map ${name}, robot reports ${active || '?'}.`,
    ]
      .filter(Boolean)
      .join('\n'),
  }
}
