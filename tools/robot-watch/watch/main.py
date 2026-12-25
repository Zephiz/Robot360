"""Camera in, alerts and a phone page out. Nothing in this program can move, stop or steer the robot."""
import bisect
import collections
import json
import os
import subprocess
import sys
import threading
import time

import cv2
import numpy as np

import rules
from decide import Decider
from detect import NAMES, make
from server import serve
from store import Store
from track import Tracker

COLOUR = {'people': (80, 220, 255), 'vehicles': (255, 190, 90), 'animals': (200, 140, 255)}  # blue, green, red order
RED = (70, 70, 255)


class Watch:
    def __init__(self, cfg):
        self.cfg, self.fps, self.near = cfg, cfg['video_fps'], cfg['close']
        d, h = cfg['detector'], cfg.get('helmet')
        k = lambda c: {x: c[x] for x in ('threads', 'cores') if x in c}
        self.find = make(d['kind'], d['file'], **k(d))
        self.helmet = make('helmet', h['file'], **k(h)) if h else None
        self.tracker, self.episodes, self.store = Tracker(cfg['watch']), rules.Episodes(cfg['alerts']['quiet_s']), Store(cfg['alerts'], self.fps)
        self.lock, self.new = threading.Lock(), threading.Condition()
        self.raw, self.waiting, self.shown = None, collections.deque(), collections.deque(maxlen=self.fps * 14)
        self.seen = collections.deque(maxlen=60)  # (time, boxes) of each checked picture
        self.scene, self.blind, self.alerts, self.ai_notes = {'people': [], 'vehicles': [], 'animals': []}, 'Waiting for the camera', collections.deque(maxlen=40), []
        self.seq, self.took, self.last_raw, self.started, self.checked, self.heads = 0, 0, 0, time.time(), collections.deque(maxlen=20), (None, [])
        self.decider = Decider(cfg['decision'], self.ai_says)
        for f in (self.camera, self.detect, self.draw) + ((self.heads_loop,) if h else ()):
            threading.Thread(target=self.forever, args=(f,), daemon=True).start()
        self.decider.start()

    def forever(self, f):
        while True:
            try:
                f()
            except Exception as e:
                print(f.__name__, 'failed and starts again:', repr(e), flush=True)
            time.sleep(1)

    # camera
    def camera(self):
        url = self.cfg['camera']
        size = subprocess.run(['ffprobe', '-v', 'error', '-rtsp_transport', 'tcp', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', url],
                              stdout=subprocess.PIPE, timeout=15).stdout.decode().strip().split('\n')[0].split(',')
        w, h = int(size[0]), int(size[1])
        p = subprocess.Popen(['ffmpeg', '-v', 'error', '-nostdin', '-rtsp_transport', 'tcp', '-fflags', 'nobuffer', '-flags', 'low_delay', '-i', url, '-vf', 'fps=%d' % self.fps,
                              '-f', 'rawvideo', '-pix_fmt', 'bgr24', '-'], stdout=subprocess.PIPE)
        lost = threading.Timer(1e9, p.kill)
        try:
            while True:
                lost.cancel()
                lost = threading.Timer(4, p.kill)  # no picture for 4 seconds: start the camera again
                lost.start()
                b = p.stdout.read(w * h * 3)
                if len(b) < w * h * 3:
                    raise RuntimeError('the camera stream ended')
                t, im = time.time(), np.frombuffer(b, np.uint8).reshape(h, w, 3)
                with self.lock:
                    self.raw, self.last_raw = (t, im), t
                    self.waiting.append((t, im))
                    while len(self.waiting) > self.fps * 5:
                        self.waiting.popleft()
        finally:
            lost.cancel()
            p.kill()
            p.wait()

    # detection and rules
    def detect(self):
        done, same, before, self.froze = 0, 0, None, time.time()
        while True:
            with self.lock:
                raw = self.raw
            now = time.time()
            if raw is None and now - self.started < 15:  # give the camera time to start
                time.sleep(.2)
                continue
            if raw is None or now - self.last_raw > 2.5:
                self.judge({'people': [], 'vehicles': [], 'animals': []}, 'No picture from the camera', now)
                time.sleep(.5)
                continue
            if raw[0] == done:
                time.sleep(.01)
                continue
            done, im = raw
            small = cv2.cvtColor(cv2.resize(im, (200, 150), interpolation=cv2.INTER_AREA), cv2.COLOR_BGR2GRAY)
            same = same + 1 if before is not None and np.array_equal(small, before) else 0
            before, why = small, rules.blind(small, cv2.Laplacian(small, cv2.CV_64F).var())
            if same and time.time() - self.froze > 5:
                why = 'The picture is frozen'
            if not same:
                self.froze = time.time()
            found = [(tuple(float(v) for v in b), NAMES[k], s) for b, k, s in self.find(im, self.cfg['detector']['least'])]
            tracks = self.tracker.update(found, done)
            h, w = im.shape[:2]
            with self.lock:
                self.heads = (im, [(k, k.box) for k in tracks if k.group == 'people' and k.box[3] - k.box[1] > h * .3])
            scene = rules.scene_of(tracks, w, h, self.near)
            boxes = {k.no: (k.box, k.group, k.name, rules.place(k.box, w, h, k.group, self.near)[0], k.helmet) for k in tracks if k.seen > 1}
            self.took = time.time() - now
            self.checked.append(done)
            with self.lock:
                self.seen.append((done, boxes))
            self.judge(scene, why, done)

    def heads_loop(self):
        """Checks one near person at a time, the least checked first, beside the main detector."""
        done, last = set(), None
        while True:
            with self.lock:
                im, people = self.heads
            if im is not last:
                done, last = set(), im
            people = [p for p in people if p[0].no not in done]
            if not people:
                time.sleep(.03)
                continue
            k, box = min(people, key=lambda p: (p[0].looks, -p[0].score))
            done.add(k.no)
            k.looks += 1
            r = self.helmet(im, box)
            if r:
                k.votes.append(r[1])
            time.sleep(max(0, self.cfg['helmet']['every_s'] - .001))

    def judge(self, scene, why, t):
        self.scene, self.blind = scene, why
        for a in self.episodes.step(rules.holds(scene, why), t):
            self.add(dict(a, by='rule'))
        if not why:
            self.decider.show(scene, t)

    def add(self, a):
        self.seq += 1
        a['id'] = time.strftime('%Y%m%d-%H%M%S', time.localtime(a['t'])) + '-%d' % self.seq
        self.alerts.appendleft(a)
        print('ALERT', a['level'], a['title'], '|', a['more'], flush=True)
        self.store.save(a, lambda t0, t1: [p for p in list(self.shown) if t0 <= p[0] <= t1])

    def ai_says(self, notes, t):
        old = {n for n, _ in self.ai_notes}
        self.ai_notes = notes
        for say, sure in notes:
            last = next((a for a in self.alerts if a['title'] == say), None)
            if say not in old and (not last or time.time() - last['t'] > 60):
                self.add({'key': 'ai', 'level': 'note', 'title': say, 'more': 'Decision model, %d%% sure' % round(sure * 100), 't': t, 'by': 'ai'})

    # picture for the page: each picture waits for the next check, so the boxes sit where the people are
    def draw(self):
        while True:
            with self.lock:
                last = self.seen[-1][0] if self.seen else 0
                item = self.waiting.popleft() if self.waiting and (self.waiting[0][0] <= last or time.time() - self.waiting[0][0] > 3) else None
                seen = list(self.seen)
            if not item:
                time.sleep(.02)
                continue
            t, im = item
            im = im.copy()
            i = bisect.bisect_right([s[0] for s in seen], t)
            a, b = seen[i - 1] if i else None, seen[i] if i < len(seen) else None
            for no, (box, group, name, how, helmet) in (a[1] if a and t - a[0] < 2 else {}).items():
                if b and no in b[1]:
                    f = (t - a[0]) / (b[0] - a[0])
                    box = [p + (q - p) * f for p, q in zip(box, b[1][no][0])]
                p0, p1 = (int(box[0]), int(box[1])), (int(box[2]), int(box[3]))
                c = RED if how == 'close' else COLOUR[group]
                cv2.rectangle(im, p0, p1, c, 2, cv2.LINE_AA)
                words = name + {'no': ', no helmet', 'yes': ', helmet'}.get(helmet if group == 'people' else '', '')
                (tw, th), _ = cv2.getTextSize(words, cv2.FONT_HERSHEY_SIMPLEX, .5, 1)
                y = max(p0[1], th + 8)
                cv2.rectangle(im, (p0[0], y - th - 8), (p0[0] + tw + 8, y), c, -1)
                cv2.putText(im, words, (p0[0] + 4, y - 5), cv2.FONT_HERSHEY_SIMPLEX, .5, (20, 20, 20), 1, cv2.LINE_AA)
            jpg = cv2.imencode('.jpg', im, [cv2.IMWRITE_JPEG_QUALITY, 80])[1].tobytes()
            with self.new:
                self.shown.append((t, jpg))
                self.new.notify_all()

    # for the page
    def next_picture(self, after):
        with self.new:
            self.new.wait_for(lambda: self.shown and self.shown[-1][0] > after, 5)
            return self.shown[-1] if self.shown and self.shown[-1][0] > after else (after, None)

    def rate(self):
        c = list(self.checked)
        return round((len(c) - 1) / (c[-1] - c[0]), 1) if len(c) > 2 and time.time() - c[-1] < 3 else 0

    def state(self):
        s, near = self.scene, lambda g: sum(x['how_near'] == 'close' for x in s[g])
        on = sorted(self.episodes.on.values(), key=lambda a: (a['level'] != 'now', a['t']))
        return {'note': self.cfg.get('source_note', ''), 'blind': self.blind, 'on': [{k: a[k] for k in ('key', 'level', 'title', 'more')} for a in on],
                'people': len(s['people']), 'people_close': near('people'), 'no_helmet': sum(p['how_near'] == 'close' and p['helmet'] == 'no' for p in s['people']), 'not_clear': sum(p['how_near'] == 'close' and p['helmet'] == 'not clear' for p in s['people']), 'vehicles': len(s['vehicles']), 'vehicles_close': near('vehicles'),
                'ai': {'ok': self.decider.state['ok'], 'notes': [n for n, _ in self.ai_notes]}, 'rate': self.rate(),
                'alerts': [{'id': a['id'], 'level': a['level'], 'title': a['title'], 'more': a['more'], 't': int(a['t']), 'by': a['by'], 'clip': bool(a.get('clip'))} for a in list(self.alerts)[:20]]}

    def health(self):
        return {'camera': time.time() - self.last_raw < 3, 'checks_a_second': self.rate(), 'decision_model': self.decider.state['ok'], 'up_s': int(time.time() - self.started)}


if __name__ == '__main__':
    with open(sys.argv[1] if len(sys.argv) > 1 else 'config.json') as f:
        cfg = json.load(f)
    code = os.environ.get('WATCH_CODE', '')
    if len(code) < 6:
        sys.exit('Set WATCH_CODE to an access code of at least 6 letters or numbers.')
    serve(Watch(cfg), cfg['page']['port'], code)
