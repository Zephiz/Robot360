#!/usr/bin/python3
"""Stands in for the Insta360 X5 next to GOS. It holds the camera's state and answers over its own Wi-Fi (OSC).

The pretend Bluetooth library, btmgmt and nmcli beside this file ask this program, so the real X5 helpers run
unchanged on top of it. Times come from the bench records of 21 and 22 December 2026 where there are any.
"""
import json
import re
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

NAME = 'X5 SIM001'  # made up
KB = 1024
lock = threading.RLock()
settings = dict(
    reach=True,  # False: too far away for Bluetooth and Wi-Fi. A recording goes on.
    battery=76,
    free=84e9, total=128e9,
    card='pass',
    clock_s=-135,  # the camera's clock against the robot's. Measured on 22 December: about 2 minutes behind.
    wake_s=4.6,  # after the first wake signal
    stops_after_s=0,  # the camera ends every recording by itself after this long
    hide_newest=False,  # the newest clip is missing from the list
    office_returns=True,  # False: GOS does not get back on the office Wi-Fi
)
camera = dict(asleep=True, recording=False, wifi=False)
clips = []
began = 0.0
held = 0.0  # last time the Bluetooth link was in use. The camera's Wi-Fi goes off two minutes later.
count = 40


def say(t, form='%Y%m%d_%H%M%S'):
    return time.strftime(form, time.localtime(t + settings['clock_s']))


def finish():
    global count
    if not camera['recording']:
        return None
    camera['recording'] = False
    count += 1
    size = int((time.time() - began) * 15e6)
    stem = f'{say(began)}_%s_{count:03d}'
    clips.append({'name': f'VID_{stem % "00"}.insv', 'size': size, 'at': began})
    clips.append({'name': f'LRV_{stem % "01"}.lrv', 'size': size // 12, 'at': began})
    settings['free'] = max(0, settings['free'] - size * 13 / 12)
    return clips[-2]['name']


def tick():
    while True:
        time.sleep(0.2)
        with lock:
            limit = settings['stops_after_s']
            if camera['recording'] and ((limit and time.time() - began > limit) or settings['battery'] <= 0
                                        or settings['free'] <= 0):
                finish()
            if camera['wifi'] and time.time() - held > 120:
                camera['wifi'] = False


def bluetooth(op):
    """What a Bluetooth client may do. Raises when the camera would not answer."""
    global began, held
    with lock:
        if camera['asleep'] or not settings['reach']:
            raise LookupError('not found')
        held = time.time()
        if op == 'start':
            if camera['recording'] or settings['free'] <= 0 or settings['card'] != 'pass':
                return {'code': 0x1F4}
            camera['recording'], began = True, time.time()
        elif op == 'stop':
            name = finish()
            return {'code': 0xC8, 'file': 'DCIM/Camera01/' + name} if name else {'code': 0x1F4}
        elif op in ('wifi-on', 'wifi-off'):
            camera['wifi'] = op == 'wifi-on'
        return {'code': 0xC8, 'recording': camera['recording']}


def wake():
    def later():
        time.sleep(settings['wake_s'])
        with lock:
            if settings['reach']:
                camera['asleep'] = False
    threading.Thread(target=later, daemon=True).start()


def osc(path, body):
    name, asked = body.get('name'), body.get('parameters') or {}
    with lock:
        if path == '/osc/info':
            return {'manufacturer': 'Robot360 simulator', 'model': 'Insta360 X5', 'firmwareVersion': 'v0.0.0'}
        if path == '/osc/state':
            return {'fingerprint': 'sim', 'state': {'batteryLevel': settings['battery'] / 100,
                                                    '_cardState': settings['card'],
                                                    '_captureStatus': 'shooting' if camera['recording'] else 'idle'}}
        if name == 'camera.getOptions':
            # The real camera counts these in KB
            known = {'remainingSpace': settings['free'] // KB, 'totalSpace': settings['total'] // KB}
            return {'name': name, 'state': 'done', 'results': {
                'options': {k: known[k] for k in asked.get('optionNames', []) if k in known}}}
        if name == 'camera.listFiles':
            rows = sorted(clips, key=lambda c: (-c['at'], c['name'].startswith('LRV')))
            if settings['hide_newest']:
                rows = rows[2:]
            start = int(asked.get('startPosition', 0))
            page = rows[start:start + min(15, int(asked.get('entryCount', 15)))]  # never more than 15
            return {'name': name, 'state': 'done', 'results': {'totalEntries': len(rows), 'entries': [
                {'name': c['name'], 'size': c['size'], 'dateTimeZone': say(c['at'], '%Y:%m:%d %H:%M:%S+08:00'),
                 'fileUrl': 'http://192.168.42.1:80/DCIM/Camera01/' + c['name']} for c in page]}}
    return {'name': name, 'state': 'error', 'error': {'code': 'unknownCommand', 'message': 'Not simulated'}}


def handler(answers):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def do_GET(self):
            self.answer({})

        def do_POST(self):
            self.answer(json.loads(self.rfile.read(int(self.headers.get('Content-Length', 0))) or b'{}'))

        def answer(self, body):
            try:
                code, value = 200, answers(self.path, body)
            except (LookupError, ValueError) as e:
                code, value = 409, {'error': str(e)}
            data = json.dumps(value).encode()
            self.send_response(code)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(data)))
            self.end_headers()
            self.wfile.write(data)
    return Handler


def control(path, body):
    if path == '/bluetooth':
        return bluetooth(body['op'])
    if path == '/wake':
        wake()
        return {}
    with lock:
        for key, value in body.items():
            if key == 'camera' and value.keys() <= camera.keys():
                if value.get('recording') is False:
                    finish()
                camera.update(value)
            elif key == 'clips' and re.fullmatch(r'\d{1,3}', str(value)):
                for i in range(int(value)):  # old clips, to make the list long
                    at = time.time() - 86400 - i * 600
                    clips.append({'name': f'VID_{say(at)}_00_{i:03d}.insv', 'size': int(9e8), 'at': at})
                    clips.append({'name': f'LRV_{say(at)}_01_{i:03d}.lrv', 'size': int(7e7), 'at': at})
            elif key in settings:
                settings[key] = value
            else:
                raise ValueError('Unknown setting ' + key)
        return dict(camera, name=NAME, seconds=round(time.time() - began) if camera['recording'] else 0,
                    clips=[c['name'] for c in clips if c['name'].startswith('VID')][-5:], settings=settings)


if __name__ == '__main__':
    threading.Thread(target=tick, daemon=True).start()
    # Port 80 has an address to answer on only while nmcli has joined the camera's Wi-Fi.
    threading.Thread(target=ThreadingHTTPServer(('', 80), handler(osc)).serve_forever, daemon=True).start()
    ThreadingHTTPServer(('', 9100), handler(control)).serve_forever()
