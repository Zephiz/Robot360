"""One camera: pictures in, boxes and warnings out. Each camera has its own program, because the AI chip's library crashed with several detectors in one.
Nothing in here can move, stop or steer the robot, and nothing is saved."""
import collections
import os
import queue
import re
import subprocess
import threading
import time

import cv2
import numpy as np

import rules
from detect import NAMES, make
from track import Tracker

EMPTY = {'people': [], 'vehicles': [], 'animals': []}
STARTS = 'The camera is starting'
REST, WORDS, PICTURES = 0, 1, 2  # what the main program wants from a camera
now = time.monotonic  # never jumps, unlike the clock on the wall, and it is the same in every program on this computer


class Lateness:
    """How late a picture comes. The camera's own time and the clock here differ by a fixed amount, so the quickest picture so far counts as not late."""
    def __init__(self):
        self.least, self.before = 1e18, None

    def of(self, read, taken):
        """read: when it came in. taken: the camera's own time. Pictures may come unevenly or in bursts."""
        passed = 0 if self.before is None else max(0, taken - self.before)
        self.least, self.before = min(self.least + .001 * passed, read - taken), taken  # goes up by 1 ms a second, because two clocks never run the same
        return read - taken - self.least


class Eye:
    def __init__(self, cfg, name, out, want):
        """out: gets (result, picture or None) after each check. want: a shared number, one of REST, WORDS and PICTURES."""
        self.cfg, self.name, self.out, self.want, self.near = cfg, name, out, want, cfg['close']
        self.lock, self.ffmpeg, self.asked, self.heads = threading.Lock(), None, None, (None, [])
        self.wake()

    def wake(self):
        """Starts from nothing, so nobody from before a rest is followed any further."""
        with self.lock:
            self.raw, self.late, self.last_raw, self.heads = None, 0, -1e9, (None, [])
        self.tracker, self.episodes = Tracker(self.cfg['watch'], self.cfg['detector']['sure']), rules.Episodes(self.cfg['quiet_s'])
        self.sight, self.answer, self.said, self.comes = rules.Sight(), rules.Answer(), 'none', None
        self.awake, self.next_picture = now(), 0

    def run(self):
        d, h = self.cfg['detector'], self.cfg.get('helmet')
        of = lambda c: {x: c[x] for x in ('threads', 'cores') if x in c}
        find = make(d['kind'], d['file'], **dict(of(d), **of(self.cfg['cameras'][self.name])))
        if not any(NAMES[k] == 'person' and s >= d['sure'] for _, k, s in find(cv2.imread(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'person.jpg')), d['least'])):  # a detector that finds nothing would look like an empty yard
            raise RuntimeError('the detector does not find the person in person.jpg')
        if h:
            time.sleep(self.cfg.get('load_gap_s', 0))  # large models that load in the same moment held up the robot's LiDAR program
            threading.Thread(target=self.forever, args=(self.helmets, make('helmet', h['file'], **of(h))), daemon=True).start()
        threading.Thread(target=self.forever, args=(self.camera,), daemon=True).start()
        threading.Thread(target=self.forever, args=(self.mind_camera,), daemon=True).start()
        self.awake = now()  # loading has taken a while
        self.out.send(('ready', None))
        self.forever(self.detect, find)

    def forever(self, f, *a):
        fails = 0
        while True:
            t = now()
            try:
                f(*a)
                fails = 0
            except BrokenPipeError:  # the main program is gone
                self.gone()
            except Exception as e:
                fails, t = 1 if now() - t > 30 or not self.want.value else fails + 1, now()
                print(self.name, f.__name__, 'failed and starts again:', repr(e), flush=True)
                time.sleep(.2)
                while now() - t < min(2 ** (fails - 1), 15) and self.want.value:  # somebody who switches off and on again doesn't wait
                    time.sleep(.05)

    # camera
    def camera(self):
        while not self.want.value:
            time.sleep(.03)
        cores = self.cfg.get('pin', {}).get('video')
        # Every picture comes through at once. A fixed rate set here (fps=) would hold pictures back and send them out in bursts.
        p = self.ffmpeg = subprocess.Popen((['taskset', '-c', ','.join(map(str, cores))] if cores else []) + [
            'ffmpeg', '-hide_banner', '-nostats', '-loglevel', 'level+info', '-nostdin', '-threads', '1', '-rtsp_transport', 'tcp', '-fflags', 'nobuffer', '-flags', 'low_delay', '-fpsprobesize', '0',
            '-i', self.cfg['cameras'][self.name]['url'], '-map', '0:v:0', '-vf', 'showinfo=checksum=0', '-fps_mode', 'passthrough', '-autoscale', '0', '-enc_time_base', '-1', '-f', 'rawvideo', '-pix_fmt', 'bgr24', '-flush_packets', '1', '-'],
            stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        coming, lateness, t, late_since = queue.Queue(), Lateness(), 0, None
        threading.Thread(target=self.read_times, args=(p.stderr, coming), daemon=True).start()
        try:
            while self.want.value:
                about = coming.get()
                b = p.stdout.read(about[1] * about[2] * 3) if about else b''
                if not about or len(b) < about[1] * about[2] * 3:
                    if not self.want.value:
                        return
                    raise RuntimeError('the camera stream ended')
                # A picture can wait in a queue on its way here. How late it is shows when it comes later than the camera's own time says.
                (taken, w, h), read = about, now()
                late = self.late if taken is None else lateness.of(read, taken)
                late_since = None if late < 2 else late_since or read
                if late_since and read - late_since > 5:
                    raise RuntimeError('the pictures come %.1f s late' % late)
                t = max(t + .001, read - late)
                with self.lock:
                    if self.want.value:
                        self.late, self.last_raw, self.raw = late, read, (t, np.frombuffer(b, np.uint8).reshape(h, w, 3))
        finally:
            threading.Thread(target=self.let_go, daemon=True).start()
            while p.stdout.read(1 << 20):  # it only says goodbye to the camera while somebody takes its last pictures
                pass
            p.wait()

    def read_times(self, lines, coming):
        """ffmpeg says the camera's own time and the size of each picture just before it sends the picture."""
        for line in lines:
            m = re.search(rb'pts_time:(\S+).* s:(\d+)x(\d+)', line)
            if m:
                coming.put((None if m[1] == b'NOPTS' else float(m[1]), int(m[2]), int(m[3])))  # one for each picture, also when the camera gave no time
            elif self.want.value and (b'[error]' in line or b'[fatal]' in line):
                print('camera:', line.decode(errors='replace').strip()[:200], flush=True)
        coming.put(None)

    def let_go(self):
        """Asks ffmpeg to end, and ends it when it doesn't within 0.2 seconds."""
        p = self.ffmpeg
        if p and p.poll() is None:
            if p is not self.asked:  # a second time would cut the goodbye short
                self.asked = p
                p.terminate()
            try:
                p.wait(.2)
            except subprocess.TimeoutExpired:
                p.kill()

    def gone(self):
        self.let_go()
        os._exit(1)

    def mind_camera(self):
        """Lets go of the camera at once when nobody looks, and starts it again after 4 seconds without a picture, or 15 for the first one."""
        since, before, parent = now(), None, os.getppid()
        while True:
            time.sleep(.1)
            if os.getppid() != parent:
                self.gone()
            if self.ffmpeg is not before:
                since, before = now(), self.ffmpeg
            if not self.want.value or now() - max(since, self.last_raw) > (4 if self.last_raw > since else 15):
                self.let_go()

    # detection and rules
    def detect(self, find):
        done = resting = told = rested = 0
        while True:
            want = self.want.value
            if not want:
                resting = 1
                if now() - rested > 1:  # says again and again that it has noticed, because a short look can come and go in between
                    rested = now()
                    self.out.send(('rests', None))
                time.sleep(.03)
                continue
            if resting:
                resting = 0
                self.wake()
            with self.lock:
                raw = self.raw
            if raw is None or now() - self.last_raw > 2.5:
                if now() - told > .5:
                    told, starts = now(), raw is None and now() - self.awake < 15  # give the camera time to start
                    self.tell(None, EMPTY, STARTS if starts else 'No camera picture', {}, starts)
                time.sleep(.02)
                continue
            if raw[0] == done:
                time.sleep(.005)
                continue
            done, im = raw
            why = self.sight.why(cv2.cvtColor(cv2.resize(im, (200, 150), interpolation=cv2.INTER_AREA), cv2.COLOR_BGR2GRAY), done)
            found = [(tuple(float(v) for v in b), NAMES[k], s) for b, k, s in find(im, self.cfg['detector']['least'])]
            h, w = im.shape[:2]
            tracks = self.tracker.update([f for f in found if rules.real(f[1], f[0], h, self.tracker.group, self.near)], done)
            scene, age = rules.scene_of(tracks, w, h, self.near), now() - done
            if age > 2.5:  # what it shows may be long gone
                scene, why = EMPTY, why or 'Picture is %d s late' % round(age)
            known = {x['no']: x for g in scene.values() for x in g}
            with self.lock:
                close = lambda k: known.get(k.no, {}).get('how_near') == 'close'
                self.heads = (im, [(k, k.box, close(k)) for k in tracks if k.group == 'people' and (close(k) or k.box[3] - k.box[1] > h * .3)])
            self.said = self.answer.step(EMPTY if why == rules.HANGS else scene)
            self.tell(raw, scene, why, {k.no: k for k in tracks if k.no in known})

    def tell(self, raw, scene, why, tracks, starts=False):
        """Hands the main program what is true now, with the picture that was checked if somebody wants to see it."""
        for a in self.episodes.step([] if starts else rules.holds(scene, why, self.name), now()):
            if self.cfg.get('log'):
                print('ALERT', self.name, a['level'], a['title'], '|', a['more'], flush=True)
        cars = {x['no']: x for x in scene['vehicles']}
        comes = next((n for n, x in cars.items() if x['coming']), None)
        if comes is None and 'vehicle' in self.episodes.on and cars.get(self.comes, {}).get('how_near') == 'close':
            self.episodes.on.pop('coming', None)  # it has arrived, and "close" says so
        self.comes = comes or self.comes
        on = sorted(self.episodes.on.values(), key=lambda a: (a['level'] != 'now', {'blind': 0, 'hangs': 0, 'part': 0, 'coming': 1}.get(a['key'], 2), a['t']))
        r = {'t': None, 'size': None, 'why': why, 'warnings': [{k: a[k] for k in ('level', 'title', 'more')} for a in on], 'scene': scene, 'said': self.said if raw else 'none', 'boxes': []}
        jpg = None
        if raw:
            (t, im), (h, w) = raw, raw[1].shape[:2]
            r.update(t=t, size=[w, h])
            for group, x in ((g, x) for g in scene for x in scene[g]):
                k = tracks[x['no']]
                r['boxes'].append({'box': [round(v / s, 4) for v, s in zip(k.box, (w, h, w, h))], 'name': k.name, 'score': round(k.score, 2), 'id': k.no, 'level': rules.level(group, x),
                                   'more': {'no': 'no helmet', 'yes': 'helmet'}.get(x['helmet']) if k.group == 'people' else None})
            if self.want.value == PICTURES and t >= self.next_picture:
                self.next_picture = t + self.cfg['pictures']['gap_s']
                jpg = cv2.imencode('.jpg', im, [cv2.IMWRITE_JPEG_QUALITY, self.cfg['pictures']['quality']])[1].tobytes()
        self.out.send((r, jpg))

    def helmets(self, helmet):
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
            r = helmet(im, box)
            if r:
                k.votes.append(r[1])
            time.sleep(self.cfg['helmet']['every_s'])


def start(cfg, name, out, want):
    """The first thing that the new program does."""
    os.setsid()  # so that the main program can end it together with its ffmpeg
    if 'pin' in cfg:  # the robot keeps these processor cores free, and nothing moves there by itself
        os.sched_setaffinity(0, cfg['pin']['rest'])
    cv2.setNumThreads(1)
    Eye(cfg, name, out, want).run()
