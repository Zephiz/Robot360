"""Camera in, alerts and a phone page out. Nothing in this program can move, stop or steer the robot."""
import bisect
import collections
import json
import os
import queue
import re
import secrets
import socket
import subprocess
import sys
import threading
import time

import cv2
import numpy as np

import rules
from decide import Decider
from detect import NAMES, make
from server import answer_field, serve
from store import Store
from track import Tracker

COLOUR = {'people': (80, 220, 255), 'vehicles': (255, 190, 90), 'animals': (200, 140, 255)}  # blue, green, red order
RED = (70, 70, 255)
EMPTY = {'people': [], 'vehicles': [], 'animals': []}
now = time.monotonic  # never jumps, unlike the clock on the wall


class Lateness:
    """How late a picture comes. The camera's own time and the clock here differ by a fixed amount, so the quickest picture so far counts as not late."""
    def __init__(self):
        self.least, self.before = 1e18, None

    def of(self, read, taken):
        """read: when it came in. taken: the camera's own time. Pictures may come unevenly or in bursts."""
        passed = 0 if self.before is None else max(0, taken - self.before)
        self.least, self.before = min(self.least + .001 * passed, read - taken), taken  # goes up by 1 ms a second, because two clocks never run the same
        return read - taken - self.least


class Watch:
    def __init__(self, cfg):
        self.cfg, self.fps, self.near = cfg, cfg['video_fps'], cfg['close']
        d, h = cfg['detector'], cfg.get('helmet')
        k = lambda c: {x: c[x] for x in ('threads', 'cores') if x in c}
        self.video = ['taskset', '-c', ','.join(map(str, cfg['pin']['video']))] if 'video' in cfg.get('pin', {}) else []
        self.find = make(d['kind'], d['file'], **k(d))
        time.sleep(cfg.get('load_gap_s', 0))  # large models that load in the same moment held up the robot's LiDAR program
        self.helmet = make('helmet', h['file'], **k(h)) if h else None
        self.tracker, self.episodes, self.store = Tracker(cfg['watch'], d['sure']), rules.Episodes(cfg['alerts']['quiet_s']), Store(cfg['alerts'], self.fps, self.video)
        self.sight, self.answer, self.said = rules.Sight(), rules.Answer(), ('none', 0, 0)
        self.lock, self.judging, self.new = threading.Lock(), threading.RLock(), threading.Condition()
        self.raw, self.waiting, self.shown = None, collections.deque(), collections.deque(maxlen=self.fps * 30)
        self.seen = collections.deque(maxlen=60)  # (time, boxes) of each checked picture
        old, self.no = self.store.old(40)
        self.scene, self.blind, self.alerts, self.ai_notes, self.noted = EMPTY, 'Waiting for the camera', collections.deque(old, maxlen=40), [], {}
        self.name, self.number = secrets.token_hex(6), int.from_bytes(secrets.token_bytes(3), 'big')  # new at each start, so nobody takes an old number for a new one
        self.late, self.last_raw, self.started, self.checked, self.heads = 0, -1e9, now(), collections.deque(maxlen=20), (None, [])
        self.good = now()  # when the detector last checked a picture, or found out that the camera is gone
        self.decider = Decider(cfg['decision'], self.ai_says)
        for f in (self.camera, self.detect, self.draw, self.guard) + ((self.heads_loop,) if h else ()):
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
        # Every picture comes through at once. A fixed rate set here (fps=) would hold pictures back and send them out in bursts.
        p = subprocess.Popen(self.video + ['ffmpeg', '-hide_banner', '-nostats', '-loglevel', 'level+info', '-nostdin', '-threads', '1', '-rtsp_transport', 'tcp', '-fflags', 'nobuffer', '-flags', 'low_delay',
                              '-fpsprobesize', '0', '-i', url, '-map', '0:v:0', '-vf', 'showinfo=checksum=0', '-fps_mode', 'passthrough', '-enc_time_base', '-1', '-f', 'rawvideo', '-pix_fmt', 'bgr24', '-flush_packets', '1', '-'],
                             stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        times = queue.Queue()
        threading.Thread(target=self.read_times, args=(p.stderr, times), daemon=True).start()
        lost, lateness, t, late_since, show = threading.Timer(1e9, p.kill), Lateness(), 0, None, 0
        try:
            while True:
                lost.cancel()
                lost = threading.Timer(4, p.kill)  # no picture for 4 seconds: start the camera again
                lost.start()
                b = p.stdout.read(w * h * 3)
                if len(b) < w * h * 3:
                    raise RuntimeError('the camera stream ended')
                # A picture can wait in a queue on its way here. How late it is shows when it comes later than the camera's own time says.
                read, taken = now(), times.get(timeout=2)
                self.late = self.late if taken is None else lateness.of(read, taken)
                late_since = None if self.late < 2 else late_since or read
                if late_since and read - late_since > 5:
                    raise RuntimeError('the pictures come %.1f s late' % self.late)
                t, im = max(t + .001, read - self.late), np.frombuffer(b, np.uint8).reshape(h, w, 3)
                with self.lock:
                    self.raw, self.last_raw = (t, im), read
                    if t >= show:  # the page and the clips get video_fps pictures a second, the detector always the newest one
                        self.waiting.append((t, im))
                        show = max(show + 1 / self.fps, t)
                    while len(self.waiting) > self.fps * 5:
                        self.waiting.popleft()
        finally:
            lost.cancel()
            p.kill()
            p.wait()

    @staticmethod
    def read_times(lines, times):
        """ffmpeg says the camera's own time of each picture just before it sends the picture."""
        for line in lines:
            m = re.search(rb'pts_time:(\S+)', line)
            if m:
                times.put(None if m[1] == b'NOPTS' else float(m[1]))  # one for each picture, also when the camera gave no time
            elif b'[error]' in line or b'[fatal]' in line:
                print('camera:', line.decode(errors='replace').strip()[:200], flush=True)

    # detection and rules
    def detect(self):
        done = 0
        while True:
            with self.lock:
                raw = self.raw
            if raw is None and now() - self.started < 15:  # give the camera time to start
                time.sleep(.2)
                continue
            if raw is None or now() - self.last_raw > 2.5:
                self.good = now()
                self.judge(EMPTY, 'No picture from the camera', now())
                time.sleep(.5)
                continue
            if raw[0] == done:
                time.sleep(.01)
                continue
            done, im = raw
            why = self.sight.why(cv2.cvtColor(cv2.resize(im, (200, 150), interpolation=cv2.INTER_AREA), cv2.COLOR_BGR2GRAY), done)
            found = [(tuple(float(v) for v in b), NAMES[k], s) for b, k, s in self.find(im, self.cfg['detector']['least'])]
            h, w = im.shape[:2]
            tracks = self.tracker.update([f for f in found if rules.real(f[1], f[0], h, self.tracker.group, self.near)], done)
            close = {k.no: rules.place(k.box, w, h, k.group, self.near)[0] == 'close' for k in tracks}
            scene, age = rules.scene_of(tracks, w, h, self.near), now() - done
            red = {x['no'] for g in scene.values() for x in g if x['coming'] or x['how_near'] == 'close'}
            if why == rules.HANGS or age > 2.5:  # what it shows may be long gone
                scene, why = EMPTY, why or 'The picture comes %d seconds late' % round(age)
            with self.lock:
                self.heads = (im, [(k, k.box, close[k.no]) for k in tracks if k.group == 'people' and (close[k.no] or k.box[3] - k.box[1] > h * .3)])
                self.seen.append((done, {k.no: (k.box, k.group, k.name, k.no in red, k.helmet) for k in tracks if k.seen > 1 or k.no in red}))
                self.said = (self.answer.step(scene), self.said[1] + 1, done)
            self.good = now()
            self.checked.append(self.good)
            self.judge(scene, why, done)

    def guard(self):
        """Watches the detector from outside. A detector that hangs or keeps failing must never look like an empty road."""
        wired = len(socket.if_nameindex()) > 1
        while True:
            time.sleep(.5)
            silent = now() - self.good
            if silent > 3 and now() - self.started > 18:
                self.judge(EMPTY, rules.STOPPED, now())
            cut = wired and len(socket.if_nameindex()) < 2  # the network container was started again without this one
            if silent > 30 or cut:
                print('the network is gone' if cut else 'no check for 30 seconds', 'and the program starts again', flush=True)
                os._exit(1)  # Docker starts it again

    def heads_loop(self):
        """Checks one near person at a time, beside the main detector: close people first, then those with the fewest looks, with a head start for those who are not clear yet."""
        if 'pin' in self.cfg:
            os.sched_setaffinity(0, self.cfg['pin']['helmet'])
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
            k, box, _ = min(people, key=lambda p: (not p[2], p[0].looks - 4 * (len(p[0].votes) < 2), p[1][1] - p[1][3]))
            done.add(k.no)
            k.looks += 1
            r = self.helmet(im, box)
            if r:
                k.votes.append(r[1])
            time.sleep(self.cfg['helmet']['every_s'])

    def judge(self, scene, why, at):
        with self.judging:
            self.scene, self.blind = scene, why
            for a in self.episodes.step(rules.holds(scene, why), now()):
                self.add(a, 'rule', at)
        self.decider.show(None if why else scene, at)

    def add(self, a, by, at):
        """a: key, level, title, more. at: the time of the picture that it is about."""
        with self.judging:
            self.no += 1
            t = time.time()
            a = {'id': time.strftime('%Y%m%d-%H%M%S', time.localtime(t)) + '-%d' % self.no, 'key': a['key'], 'level': a['level'], 'title': a['title'], 'more': a['more'], 't': t, 'at': at, 'by': by}
            self.alerts.appendleft(a)
        print('ALERT', a['level'], a['title'], '|', a['more'], flush=True)
        self.store.save(a, lambda t0, t1: [p for p in list(self.shown) if t0 <= p[0] <= t1])

    def ai_says(self, notes, at):
        old, self.ai_notes = {n for n, _ in self.ai_notes}, notes
        for say, sure in notes:
            if say not in old and now() - self.noted.get(say, -1e9) > 60:
                self.noted[say] = now()
                self.add({'key': 'ai', 'level': 'note', 'title': say, 'more': 'Decision model, %d%% sure' % round(sure * 100)}, 'ai', at)

    # picture for the page: each picture waits for the next check, so the boxes sit where the people are
    def draw(self):
        while True:
            with self.lock:
                last = self.seen[-1][0] if self.seen else 0
                item = self.waiting.popleft() if self.waiting and (self.waiting[0][0] <= last or now() - self.waiting[0][0] > 3) else None
                seen = list(self.seen)
            if not item:
                time.sleep(.02)
                continue
            t, im = item
            im = im.copy()
            i = bisect.bisect_right([s[0] for s in seen], t)
            a, b = seen[i - 1] if i else None, seen[i] if i < len(seen) else None
            for no, (box, group, name, red, helmet) in (a[1] if a and t - a[0] < 2 else {}).items():
                if b and no in b[1]:
                    f = (t - a[0]) / (b[0] - a[0])
                    box = [p + (q - p) * f for p, q in zip(box, b[1][no][0])]
                p0, p1 = (int(box[0]), int(box[1])), (int(box[2]), int(box[3]))
                c = RED if red else COLOUR[group]
                cv2.rectangle(im, p0, p1, c, 2, cv2.LINE_AA)
                words = name + {'no': ', no helmet', 'yes': ', helmet'}.get(helmet if group == 'people' else '', '')
                (tw, th), _ = cv2.getTextSize(words, cv2.FONT_HERSHEY_SIMPLEX, .5, 1)
                y = max(p0[1], th + 8)
                cv2.rectangle(im, (p0[0], y - th - 8), (p0[0] + tw + 8, y), c, -1)
                cv2.putText(im, words, (p0[0] + 4, y - 5), cv2.FONT_HERSHEY_SIMPLEX, .5, (20, 20, 20), 1, cv2.LINE_AA)
            jpg = cv2.imencode('.jpg', im, [cv2.IMWRITE_JPEG_QUALITY, 80])[1].tobytes()
            with self.new:
                self.shown.append((t, jpg))
                self.number += 1
                self.new.notify_all()

    # for the page
    def next_picture(self, after):
        """The newest picture once there is a newer one than number `after`: number, how old it is in seconds, picture."""
        with self.new:
            if not self.new.wait_for(lambda: self.shown and self.number != after, 3):
                return after, 0, None
            return self.number, now() - self.shown[-1][0], self.shown[-1][1]

    def rate(self):
        c = list(self.checked)
        return round((len(c) - 1) / (c[-1] - c[0]), 1) if len(c) > 2 and now() - c[-1] < 3 else 0

    def state(self):
        with self.judging:
            s, blind, on = self.scene, self.blind, sorted(self.episodes.on.values(), key=lambda a: (a['level'] != 'now', a['key'] not in ('blind', 'hangs', 'part'), a['t']))
            on, alerts = [{k: a[k] for k in ('key', 'level', 'title', 'more')} for a in on], list(self.alerts)[:20]
        close = [p for p in s['people'] if p['how_near'] == 'close']
        return {'note': self.cfg.get('source_note', ''), 'blind': blind, 'on': on, 'people': len(s['people']), 'people_close': len(close),
                'no_helmet': sum(p['helmet'] == 'no' for p in close), 'not_clear': sum(p['helmet'] == 'not clear' for p in close),
                'vehicles': len(s['vehicles']), 'vehicles_close': sum(x['how_near'] == 'close' for x in s['vehicles']),
                'ai': self.decider.state['ok'], 'rate': self.rate(),
                'alerts': [{'id': a['id'], 'level': a['level'], 'title': a['title'], 'more': a['more'], 't': int(a['t']), 'by': a['by'], 'clip': bool(a.get('clip')), 'soon': now() - a.get('at', -1e9) < 60} for a in alerts]}

    def health(self):
        camera, checks = now() - self.last_raw < 3, now() - self.good < 3 and self.rate() > 0
        return {'ok': camera and checks, 'camera': camera, 'checks_a_second': self.rate(), 'decision_model': self.decider.state['ok'], 'age_ms': self.for_field()['age_ms'], 'up_s': int(now() - self.started)}

    def for_field(self):
        word, picture, t = self.said
        return {'answer': word if now() - t < 2 else 'none', 'name': self.name, 'picture': picture, 'age_ms': int((now() - t) * 1000) if picture else 99999}


if __name__ == '__main__':
    with open(sys.argv[1] if len(sys.argv) > 1 else 'config.json') as f:
        cfg = json.loads(os.path.expandvars(f.read()))  # addresses come from .env, so they stay out of this public repository
    code = os.environ.get('WATCH_CODE', '').strip()
    if len(code) < 6:
        sys.exit('Set WATCH_CODE to your own access code of at least 6 letters or numbers.')
    if 'pin' in cfg:  # the robot keeps these processor cores free, and nothing moves there by itself
        os.sched_setaffinity(0, cfg['pin']['rest'])
    cv2.setNumThreads(1)
    app = Watch(cfg)
    if cfg.get('ask', {}).get('on'):
        answer_field(app, **{k: cfg['ask'][k] for k in ('port', 'only_from')})
    serve(app, cfg['page']['port'], code)
