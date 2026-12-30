#!/usr/bin/env python3
"""Answers Field like the detection program, without models, cameras or Docker. It needs only Python 3 and plays front.r3a and rear.r3a from its folder in a loop.
python3 stand-in.py                        on port 8091, for this computer only
python3 stand-in.py --bind 0.0.0.0         also for other computers
python3 stand-in.py --bad old --after 10   behaves well for the first 10 seconds of each connection, then badly. The ways to be bad:
  loading  the models are still loading         blind    the camera can't see, with its red warning
  both     a red and a yellow warning at once   old      frames that get older and older
  cut      stops in the middle of a frame       silent   stays open and says nothing more
  many     more boxes and longer texts than the agreement allows. The real program never does that.
No program at all: end it. Record new files with look.py. They show people, so keep them private."""
import argparse
import json
import os
import secrets
import select
import struct
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
p.add_argument('--port', type=int, default=8091)
p.add_argument('--bind', default='127.0.0.1')
p.add_argument('--folder', default=os.path.dirname(os.path.abspath(__file__)))
p.add_argument('--bad', choices=['loading', 'blind', 'both', 'old', 'cut', 'silent', 'many'])
p.add_argument('--after', type=float, default=0)
a = p.parse_args()
NAME, BEGIN, places = secrets.token_hex(6), time.monotonic(), threading.BoundedSemaphore(8)
RED, YELLOW = {'level': 'now', 'title': 'Person close in front', 'more': '1 close, 2 in view'}, {'level': 'look', 'title': '1 person without a helmet', 'more': 'Checked only for people who are close'}


def load(camera):
    path, out = os.path.join(a.folder, camera + '.r3a'), []
    if os.path.exists(path):
        with open(path, 'rb') as f:
            while True:
                head = f.read(8)
                if len(head) < 8:
                    break
                x, y = struct.unpack('<II', head)
                out.append((json.loads(f.read(x)), f.read(y)))
        out = out[next(i for i, (w, jpg) in enumerate(out) if jpg):]  # without the camera's start
    return out


PLAY = {c: x for c in ('front', 'rear') for x in [load(c)] if x}


def misbehave(w, jpg, bad_s):
    if a.bad in ('loading', 'blind'):
        why = 'The AI is starting' if a.bad == 'loading' else 'No camera picture'
        red = [] if a.bad == 'loading' else [{'level': 'now', 'title': "%s camera can't see" % w['camera'].capitalize(), 'more': why}]
        return dict(w, why=why, age_ms=None, size=None, boxes=[], warnings=red, decision=None, rate=0), b''
    if a.bad == 'both':
        w = dict(w, warnings=[RED, YELLOW], decision=w['decision'] and dict(w['decision'], text='Wait'))
    if a.bad == 'old':
        w = dict(w, age_ms=(w['age_ms'] or 0) + int(bad_s * 1000))
    if a.bad == 'many':
        w = dict(w, boxes=[{'box': [.1, .1, .2, .3], 'name': 'person' * 20, 'score': .9, 'id': i, 'level': 'now', 'more': '<b>helmet</b>' * 9} for i in range(99)], warnings=[dict(RED, title='<b>%d</b>' % i * 40) for i in range(20)])
    return w, jpg


class Answer(BaseHTTPRequestHandler):
    timeout = 5

    def log_message(self, *x):
        pass

    def head(self, status, kind):
        self.send_response(status)
        for k, v in (('Content-Type', kind), ('Cache-Control', 'no-store'), ('Connection', 'close')):
            self.send_header(k, v)
        self.end_headers()

    def do_GET(self):
        url = urlsplit(self.path)
        q = {k: v[0] for k, v in parse_qs(url.query).items()}
        if url.path != '/live' or q.get('camera') not in PLAY:
            self.head(404, 'application/json')
            return self.wfile.write(b'{"error":"Not found"}')
        if not places.acquire(blocking=False):
            self.head(503, 'application/json')
            return self.wfile.write(b'{"error":"Too many connections"}')
        print(time.strftime('%H:%M:%S'), q['camera'], 'opened', flush=True)
        try:
            self.head(200, 'application/octet-stream')
            self.play(PLAY[q['camera']], q.get('pictures') != '0')
        except OSError:
            pass
        finally:
            places.release()
            print(time.strftime('%H:%M:%S'), q['camera'], 'closed', flush=True)

    def play(self, frames, pictures):
        first, long, opened = frames[0][0]['at'], frames[-1][0]['at'] - frames[0][0]['at'] + .2, time.monotonic()
        count, numbers = frames[-1][0]['n'] - frames[0][0]['n'] + 1, frames[0][0]['n']
        loop, at = divmod(opened - BEGIN, long)
        i = next((i for i, (w, _) in enumerate(frames) if w['at'] - first >= at), None)
        if i is None:  # just after the last frame
            i, loop = 0, loop + 1
        while True:
            w, jpg = frames[i]
            wait = BEGIN + loop * long + w['at'] - first - time.monotonic()
            if wait > 0:
                time.sleep(wait)
            w = dict(w, name=NAME, clock_ms=int((time.monotonic() - BEGIN) * 1000), n=int(w['n'] - numbers + 1 + loop * count))
            w.pop('at')
            if w['decision'] and w['decision']['text'] == 'Go on':  # what older recordings say
                w['decision'] = dict(w['decision'], text='Nobody close')
            bad_s = time.monotonic() - opened - a.after
            if a.bad and bad_s >= 0:
                if a.bad == 'silent':
                    select.select([self.connection], [], [])  # until Field closes it
                    return
                w, jpg = misbehave(w, jpg, bad_s)
            text = json.dumps(w, separators=(',', ':')).encode()
            jpg = jpg if pictures else b''
            out = struct.pack('<II', len(text), len(jpg)) + text + jpg
            if a.bad == 'cut' and bad_s >= 0:
                return self.wfile.write(out[:len(out) // 2])
            self.wfile.write(out)
            i += 1
            if i == len(frames):
                i, loop = 0, loop + 1


if not PLAY:
    raise SystemExit('No front.r3a or rear.r3a in ' + a.folder)
ThreadingHTTPServer.daemon_threads = True
print('http://%s:%d/live?camera=%s' % (a.bind, a.port, ' or '.join(PLAY)), '| bad: %s after %g s' % (a.bad, a.after) if a.bad else '', flush=True)
ThreadingHTTPServer((a.bind, a.port), Answer).serve_forever()
