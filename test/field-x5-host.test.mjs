// The two Python programs for the robot computer with the Bluetooth adapter, against made-up btmgmt and bleak.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { helperLink, x5Camera } from '../field/x5.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const skip =
  process.platform === 'win32' || spawnSync('python3', ['--version']).status !== 0
    ? 'needs Python on Linux or macOS'
    : false
const load = (name) => `
import importlib.machinery, importlib.util, sys
sys.dont_write_bytecode = True
loader = importlib.machinery.SourceFileLoader('program', ${JSON.stringify(join(root, 'field/host', name))})
spec = importlib.util.spec_from_loader('program', loader)
m = importlib.util.module_from_spec(spec)
`
function folder(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'robot360-x5-host-')))
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }))
  return dir
}

test('the wake signal matches the bench record and always leaves the air', { skip }, (t) => {
  const dir = folder(t)
  // One USB adapter with the expected ID beside another one
  for (const [name, vendor, product] of [
    ['hci0', '1234', 'abcd'],
    ['hci3', '0bda', 'c820'],
  ]) {
    mkdirSync(join(dir, 'usb', name, 'interface'), { recursive: true })
    mkdirSync(join(dir, 'bluetooth', name), { recursive: true })
    writeFileSync(join(dir, 'usb', name, 'idVendor'), vendor + '\n')
    writeFileSync(join(dir, 'usb', name, 'idProduct'), product + '\n')
  }
  const code = `${load('robot360-x5-wake')}
import json, os
from pathlib import Path
loader.exec_module(m)
base = Path(${JSON.stringify(dir)})
for name in ('hci0', 'hci3'):
    os.symlink(base / 'usb' / name / 'interface', base / 'bluetooth' / name / 'device')
out = dict(index=m.controller(base / 'bluetooth'))
advert, answer = m.packets(m.camera_id('X5 ABC123'))
out.update(advert=advert.hex(), answer=answer.hex())
def scene(active, sent=True, stuck=False):
    calls, state = [], dict(n=active)
    def btmgmt(index, *args):
        calls.append(args[0])
        if args[0] == 'advinfo': return True, 'Max instances: 5\\nInstances list with %d items\\n' % state['n']
        if args[0] == 'add-adv': state['n'] = 1 if sent else 0; return sent, ''
        if args[0] == 'rm-adv': state['n'] = 0; return True, ''
    def pause(seconds):
        if seconds == m.SECONDS and not stuck: state['n'] = 0
    m.btmgmt = btmgmt
    try: m.wake('3', b'ABC123', pause); end = 'sent'
    except SystemExit: end = 'stopped'
    return [end, state['n'], 'add-adv' in calls, 'rm-adv' in calls]
sys.stdout = sys.stderr
out['scenes'] = [scene(0), scene(2), scene(0, sent=False), scene(0, stuck=True)]
try: m.camera_id('X5 abc; id'); out['bad'] = 'accepted'
except SystemExit: out['bad'] = 'refused'
sys.stdout = sys.__stdout__
print(json.dumps(out))`
  const r = spawnSync('python3', ['-I', '-c', code], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  const out = JSON.parse(r.stdout)
  assert.equal(out.index, '3')
  assert.equal(
    out.advert,
    ('0201051bff4c000215' + '094f5242495409ff0f00' + '414243313233' + '00000000e401').toLowerCase(),
  )
  assert.equal(out.advert.length / 2, 31)
  assert.equal(out.answer, '031980011409' + Buffer.from('Insta360 GPS Remote').toString('hex'))
  assert.deepEqual(out.scenes, [
    ['sent', 0, true, false],
    ['stopped', 2, false, false], // someone else's advertisement is left alone
    ['stopped', 0, true, false],
    ['sent', 0, true, true],
  ])
  assert.equal(out.bad, 'refused')
})

test(
  'Field wakes a sleeping camera through the helper, then starts and stops it',
  { skip },
  async (t) => {
    const dir = folder(t)
    mkdirSync(join(dir, 'bleak'))
    // A made-up X5 that answers the packets x5ble.py sends once it is awake
    writeFileSync(
      join(dir, 'bleak', '__init__.py'),
      `
import os, struct
awake = lambda: os.path.exists(${JSON.stringify(join(dir, 'awake'))})
state = dict(rec=0)
class Services:
    def get_characteristic(self, _):
        return type('C', (), dict(properties=['write-without-response']))()
class BleakScanner:
    @staticmethod
    async def find_device_by_filter(f, timeout): return object() if awake() else None
class BleakClient:
    services = Services()
    def __init__(self, dev, **kw): self.is_connected, self.data = False, b''
    async def connect(self): self.is_connected = True
    async def disconnect(self): self.is_connected = False
    async def start_notify(self, _, cb): self.cb = cb
    async def read_gatt_char(self, _): return bytes([76])
    def say(self, body): self.cb(None, bytearray(struct.pack('<I', 4 + len(body)) + body))
    async def write_gatt_char(self, _, data, response=False):
        self.data += bytes(data)
        while len(self.data) >= 4 and len(self.data) >= struct.unpack_from('<I', self.data)[0]:
            n = struct.unpack_from('<I', self.data)[0]
            f, self.data = self.data[4:n], self.data[n:]
            if f[0] == 6: self.say(f)
            if f[0] != 4: continue
            code, body = struct.unpack_from('<H', f, 3)[0], b''
            if code == 4: state['rec'] = 1
            if code == 5: state['rec'] = 0; body = b'\\x0a\\x25/DCIM/VID_20261222_141500_00_007.insv'
            if code == 15: body = b'\\x0a\\x02\\x08' + bytes([state['rec']])
            self.say(b'\\x04\\0\\0' + struct.pack('<H', 200) + b'\\x02' + f[6:9] + b'\\x80\\0\\0' + body)
`,
    )
    const start = (wake) => `${load('robot360-x5')}
import asyncio
sys.path[:0] = [${JSON.stringify(dir)}, ${JSON.stringify(join(root, 'workshop/lib'))}]
loader.exec_module(m)
m.WAKE = ${JSON.stringify(wake)}
m.WIFI = ('/bin/echo', '{"battery": 64, "card": "pass", "free": 5, "total": 9, "back": false}')
asyncio.run(m.x5ble.serve('X5 ABC123', m.RobotX5))`
    const open = (...wake) => {
      const link = helperLink({
        command: ['python3', '-I', '-u', '-c', start(wake)],
        canWake: true,
        canRead: true,
      })
      t.after(() => link.close())
      return x5Camera(link, { staleMs: 0, settleMs: 0 })
    }
    await assert.rejects(open('/bin/echo', 'busy').wake(), /did not wake up/)
    await assert.rejects(
      open('/bin/sh', '-c', 'echo The adapter is busy.; exit 1').wake(),
      /The adapter is busy/,
    )
    const x5 = open('/usr/bin/touch', join(dir, 'awake'))
    await assert.rejects(x5.check(), /not found over Bluetooth/)
    // Start wakes the camera first
    await x5.start(() => {})
    await x5.readDetails()
    assert.match(x5.snapshot().details.problem, /not recording/)
    assert.deepEqual([x5.snapshot().recording, x5.snapshot().battery], [true, 76])
    assert.equal((await x5.stop()).file, 'VID_20261222_141500_00_007.insv')
    await x5.readDetails()
    assert.equal(x5.snapshot().details.battery, 64)
    assert.match(x5.snapshot().details.problem, /did not get back on the office Wi-Fi/)
  },
)

test('the X5 is read over its Wi-Fi and the office connection always comes back', { skip }, (t) => {
  const dir = folder(t)
  for (const [name, vendor, product] of [
    ['eth0', '1234', 'abcd'],
    ['wlan0', '0bda', 'c820'],
    ['other', '0bda', 'c820'],
  ]) {
    mkdirSync(join(dir, 'usb', name, 'interface'), { recursive: true })
    mkdirSync(join(dir, 'net', name), { recursive: true })
    writeFileSync(join(dir, 'usb', name, 'idVendor'), vendor + '\n')
    writeFileSync(join(dir, 'usb', name, 'idProduct'), product + '\n')
  }
  const code = `${load('robot360-x5-wifi')}
import json, os
from pathlib import Path
loader.exec_module(m)
base = Path(${JSON.stringify(dir)})
for name in ('eth0', 'wlan0'):
    os.symlink(base / 'usb' / name / 'interface', base / 'net' / name / 'device')
# The real adapter shows up twice
(base / 'net' / 'wlan1').mkdir()
os.symlink(base / 'usb' / 'wlan0' / 'interface', base / 'net' / 'wlan1' / 'device')
def adapters(*usb):
    root = base / ('net' + str(len(usb)))
    for i, name in enumerate(usb):
        (root / ('wlan%d' % i)).mkdir(parents=True)
        os.symlink(base / 'usb' / name / 'interface', root / ('wlan%d' % i) / 'device')
    try: return m.adapter(root)
    except m.Problem as e: return str(e)
m.PROFILE = base / 'run' / 'x5.nmconnection'
m.time.sleep = lambda s: None
OFFICE, SSID = '11111111-2222-3333-4444-555555555555', 'X5 ABC123.OSC'
def ask(path, body):
    if path == '/osc/state': return {'state': {'batteryLevel': 0.64, '_cardState': 'pass'}}
    if body['name'] == 'camera.listFiles': return {'results': {'entries': CARD[body['parameters']['startPosition']:][:15]}}
    return {'results': {'options': {'remainingSpace': 1000, 'totalSpace': 2000}}}
CARD = [dict(name=n % i, size=s) for i in range(20, 0, -1) for n, s in
        (('VID_20261222_1500%02d_00_001.insv', 5000), ('LRV_20261222_1500%02d_01_001.lrv', 100))]
CARD.append(dict(name='../../evil.insv', size=1))
def silent(path, body): raise OSError()
def scene(before=OFFICE, near=True, joins=True, busy=False, returns=True, ask=ask):
    state = dict(on=before, timer=busy, left=False, saved='')
    def run(*args, seconds=45):
        if args[0] == 'systemd-run':
            if state['timer']: return False, ''
            state['timer'] = True; return True, ''
        if args[0] == 'systemctl': state['timer'] = False; return True, ''
        if 'GENERAL.CON-UUID' in args: return True, state['on']
        if 'list' in args: return True, 'Office' + (chr(10) + SSID if near else '')
        if 'load' in args:
            state['saved'] = m.PROFILE.read_text(); state['mode'] = oct(m.PROFILE.stat().st_mode & 0o777)
        if 'delete' in args: state['on'] = ''
        if 'up' in args:
            target = args[args.index('uuid') + 1]
            assert state['timer'], 'left without the safety timer'
            if target == m.UUID:
                state['left'] = True
                if not joins: return False, ''
            elif not returns: return False, ''
            state['on'] = target
        return True, ''
    m.run = run
    try: out = m.visit(SSID, 'pass word'.replace(' ', chr(92)), 'wlan0', lambda: m.details(ask))
    except m.Problem as e: out = str(e)
    return dict(out=out, on=state['on'], timer=state['timer'], left=state['left'], file=m.PROFILE.exists(),
                mode=state.get('mode'), escaped='psk=pass' + chr(92) * 2 + 'word' in state['saved'])
m.LOOK_S = 0
def big(path, body):
    if body.get('name') == 'camera.getOptions': return {'results': {'options': {'remainingSpace': 1, 'totalSpace': 128e9}}}
    return ask(path, body)
def refused(text):
    try: m.settings(text); return False
    except m.Problem: return True
real_in_range = m.in_range
m.in_range = lambda ssid, device: real_in_range(ssid, device, 0, lambda s: None)
print(json.dumps(dict(device=m.adapter(base / 'net'), none=adapters('eth0'), two=adapters('wlan0', 'other'), good=scene(), field=scene(before=''), far=scene(near=False),
    slow=m.clips(ask, 0), bytes=m.details(big)['total'], nojoin=scene(joins=False), silent=scene(ask=silent), busy=scene(busy=True), stuck=scene(returns=False),
    bad=[refused('{}'), refused(json.dumps(dict(ssid=SSID + chr(10), password='12345678'))),
         refused(json.dumps(dict(ssid=SSID, password='1234567' + chr(10) + 'x')))])))`
  const r = spawnSync('python3', ['-I', '-c', code], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  const out = JSON.parse(r.stdout)
  const office = '11111111-2222-3333-4444-555555555555'
  const read = { battery: 64, card: 'pass', free: 1024000, total: 2048000 }
  assert.equal(out.device, 'wlan0')
  assert.match(out.none, /was not found/)
  assert.match(out.two, /was not found/)
  const { good, field, far, nojoin, silent, busy, stuck } = out
  const { clips, ...rest } = good.out
  assert.deepEqual(rest, { ...read, back: true })
  // All pages, newest first, each with the size of its preview file
  assert.equal(clips.length, 20)
  assert.deepEqual(clips[0], {
    name: 'VID_20261222_150020_00_001.insv',
    bytes: 5000,
    preview: 100,
  })
  assert.deepEqual(out.slow, [[], false])
  assert.equal(out.bytes, 128e9)
  assert.deepEqual([good.mode, good.escaped], ['0o600', true])
  assert.equal(field.out.back, true)
  // The office connection is left only for a camera in range
  assert.match(far.out, /was not found/)
  assert.equal(far.left, false)
  assert.match(nojoin.out, /could not join/)
  assert.match(silent.out, /did not answer/)
  assert.match(busy.out, /still ending/)
  assert.equal(busy.left, false)
  for (const s of [good, far, nojoin, silent, busy]) assert.equal(s.on, office)
  for (const s of [good, field, nojoin, silent]) assert.equal(s.timer, false)
  for (const s of Object.values(out).filter((s) => s.out)) assert.equal(s.file, false)
  // Not back yet: Field says so and the timer stays to try again
  assert.deepEqual([stuck.out.back, stuck.timer], [false, true])
  assert.deepEqual(out.bad, [true, true, true])
})
