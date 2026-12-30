"""Starts one program for each camera, asks the decision model, and tells Field what they see. Nothing in here can move, stop or steer the robot, and nothing is saved."""
import json
import multiprocessing
import os
import secrets
import signal
import socket
import sys
import threading
import time

import eye
import rules
from decide import Decider
from server import serve

LOADS = 'The AI is starting'
MOST = {'boxes': 40, 'warnings': 8}  # Field refuses more
now = time.monotonic


class Camera:
    """What the main program knows about one camera, and the program that watches it."""
    def __init__(self, cfg, name, always):
        self.cfg, self.name, self.always, self.viewers, self.new = cfg, name, always, {}, threading.Condition()
        self.n, self.starts, self.fails, self.again, self.program, self.newest, self.shown = 0, 0, 0, 0, None, None, None
        self.checked, self.ready, self.hung, self.started, self.since, self.heard, self.gone, self.left, self.want = [], False, False, 0, now(), 0, 0, None, None

    def start(self):
        ctx = multiprocessing.get_context('spawn')
        mine, its = ctx.Pipe(False)
        with self.new:
            self.ready, self.hung, self.left, self.newest, self.started, self.starts, self.want = False, False, None, None, now(), self.starts + 1, ctx.Value('i', self.wanted(), lock=False)
        self.program = ctx.Process(target=eye.start, args=(self.cfg, self.name, its, self.want), daemon=True)
        self.program.start()
        its.close()
        threading.Thread(target=self.listen, args=(mine, self.program), daemon=True).start()

    def bad(self):
        """Its program has ended, hangs, or takes too long to load."""
        silent = now() - max(self.since, self.heard)
        return self.hung or not self.program.is_alive() or self.ready and self.left and now() - self.left > 3 or (self.wanted() and silent > 30 if self.ready else now() - self.started > 180)

    def end(self, well=False):
        """Ends its program. After a failure it says when to try again: later after each one, because loading a model is work for the robot's computer."""
        self.fails = 0 if well else 1 if now() - self.started > 900 else self.fails + 1
        self.again = now() + min(5 * 2 ** (self.fails - 1), 300) if self.fails else 0
        self.ready = False
        try:
            os.killpg(self.program.pid, signal.SIGKILL)  # with its ffmpeg
        except ProcessLookupError:
            pass
        self.program.kill()
        self.program.join(5)
        self.program = self.shown = None  # a picture that waited is old by now

    def listen(self, pipe, program):
        try:
            while True:
                r, jpg = pipe.recv()
                if program is not self.program:
                    return
                self.heard = now()
                if r == 'ready':
                    self.left = self.left and now()  # somebody may have left while the models were loading
                    self.ready = True
                    print(self.name, 'camera: the models are loaded', flush=True)
                    continue
                if r == 'rests':
                    self.left = None
                    continue
                with self.new:
                    if r['t']:
                        self.n += 1
                        self.checked = [t for t in self.checked if self.heard - t < 3] + [self.heard]
                    r['n'], self.newest = self.n, r
                    if jpg:
                        self.shown = r, jpg
                    self.new.notify_all()
        except (EOFError, OSError):
            pass

    def wanted(self):
        return max([eye.WORDS if self.always else eye.REST, *self.viewers.values()])

    def watch(self, who, what):
        """who looks at this camera now, and what it wants to see. REST when it has gone. The camera itself is only read while somebody looks."""
        with self.new:
            before = self.wanted()
            self.viewers.pop(who, None)
            if what:
                self.viewers[who], self.shown = what, None  # it starts with a new picture, not with the last one of an earlier viewer
            if self.wanted() and not before:
                self.since, self.newest, self.checked = now(), None, []
            self.left = None if self.wanted() else self.left or now()
            self.gone = now()
            if before and not self.wanted() and self.ready and now() - max(self.since, self.heard) > 5:
                self.hung = True  # somebody who switches off and on again must not find it still hanging
            if self.want is not None:  # a shared 0 counts as nothing in an "if"
                self.want.value = self.wanted()

    def trouble(self):
        """Why there is nothing to tell, and if that deserves a warning. None when all is well."""
        if not self.ready:
            return rules.STOPPED if self.fails and not self.program else LOADS, self.fails > 0 or now() - self.since > 60
        silent = now() - max(self.since, self.heard)
        return (rules.STOPPED, True) if silent > 3 else (eye.STARTS, False) if not self.newest else None

    def result(self):
        """What is true now."""
        with self.new:
            no, newest = self.trouble(), self.newest
        if not no:
            return newest
        warnings = [{'level': level, 'title': title, 'more': more} for _, level, title, more, _ in rules.holds(eye.EMPTY, rules.STOPPED, self.name)] if no[1] else []
        return {'n': self.n, 't': None, 'size': None, 'why': no[0], 'warnings': warnings, 'boxes': [], 'scene': eye.EMPTY, 'said': 'none'}

    def next(self, after, pictures, wait):
        """The newest result, once it is newer than number `after` or `wait` seconds have passed, with its picture or None."""
        with self.new:
            fresh = lambda: (self.shown and self.shown[0]['n'] > after and not self.trouble()) if pictures else self.newest and self.newest['n'] > after
            self.new.wait_for(lambda: fresh() or not self.viewers, wait)
            return self.shown if pictures and fresh() else (self.result(), None)


class Hub:
    def __init__(self, cfg):
        self.cfg, self.name, self.up = cfg, secrets.token_hex(6), now()  # the name is new at each start, so nobody takes an old number for a new one
        self.cameras = {n: Camera(cfg, n, bool(cfg['field'].get('ask')) and n == 'front') for n in cfg['cameras']}
        self.decider, self.free = Decider(cfg['decision'], self.scenes), 0  # free: when the next model may load

    def run(self):
        """Loads the models one after another once somebody looks, forgets them an hour after the last one has gone, and starts a camera's program again when it has ended, hangs or keeps failing."""
        links = lambda: any(name.startswith('eth') for _, name in socket.if_nameindex())  # the ones that Docker makes
        wired = links()
        self.decider.start()
        while True:
            for c in self.cameras.values():
                if c.program and c.bad():
                    print(c.name, 'camera: its program hangs or has ended', flush=True)
                    c.end()
                elif c.program and not c.wanted() and now() - c.gone > (self.cfg.get('forget_s', 3600) if c.ready else 15):  # a load that has begun goes on for some seconds, because a phone that was locked comes back
                    print(c.name, 'camera: nobody looks, so its models leave the memory', flush=True)
                    c.end(well=True)
            loading = [c for c in self.cameras.values() if c.program and not c.ready]
            if loading:
                self.free = now() + self.cfg.get('load_gap_s', 0)
            waiting = [c for c in self.cameras.values() if not c.program and now() >= c.again and c.wanted()]  # nothing loads while nobody looks
            if waiting and not loading and now() >= self.free and not self.decider.loads():
                waiting[0].start()
            if wired and not links():  # the network container was started again without this one
                print('the network is gone, and the program starts again', flush=True)
                for c in self.cameras.values():
                    if c.program:
                        c.end()
                os._exit(1)  # Docker starts it again
            time.sleep(.3)

    def scenes(self):
        """What the watched cameras see, for the decision model. A camera that can't see says so. Without one that sees there is nothing to ask."""
        seen = {c.name: c.result() for c in self.cameras.values() if c.wanted()}
        if now() < self.free or any(r['why'] in (LOADS, eye.STARTS) and not r['warnings'] for r in seen.values()):
            return None, 0  # soon the answer can be about all of them, and the decision model never loads together with the others
        good = [r['t'] for r in seen.values() if r['t'] and now() - r['t'] < 3 and r['why'] in (None, rules.PART)]
        return ({n: r['scene'] if r['t'] and r['why'] in (None, rules.PART) else None for n, r in seen.items()}, min(good)) if good else (None, 0)

    def frame(self, camera, r, jpg):
        """The words of one frame for Field, as the contract says."""
        seen = [c.result() for c in self.cameras.values() if c.wanted()] + [r]
        wary = any(not c.wanted() or now() - max(c.since, c.heard) > 1.5 for c in self.cameras.values()) or any(x['why'] or any(w['level'] == 'now' or w['more'] == 'Close' or ' close ' in w['title'] for w in x['warnings']) or any(b['level'] == 'now' for b in x['boxes']) or any(a['how_near'] == 'close' for a in x['scene']['animals']) for x in seen)
        checked = [t for t in camera.checked if now() - t < 3]
        return {'name': self.name, 'clock_ms': int((now() - self.up) * 1000), 'n': r['n'], 'camera': camera.name, 'age_ms': int((now() - r['t']) * 1000) if r['t'] else None, 'size': r['size'], 'why': r['why'],
                'boxes': r['boxes'][:MOST['boxes']], 'warnings': r['warnings'][:MOST['warnings']], 'decision': self.decider.answer(wary),
                'rate': round((len(checked) - 1) / (checked[-1] - checked[0]), 1) if len(checked) > 2 else 0}

    def ask(self):
        """The answer for "slower"."""
        c = self.cameras['front']
        r = c.result()
        age = now() - r['t'] if r['t'] else 99.999
        return {'answer': r['said'] if age < 2 else 'none', 'name': self.name, 'picture': r['n'], 'age_ms': int(age * 1000)}

    def health(self):
        each = {c.name: {'loaded': c.ready, 'starts': c.starts, 'fails': c.fails, 'watched': bool(c.wanted()), **({k: v for k, v in self.frame(c, c.result(), None).items() if k in ('why', 'rate', 'age_ms')} if c.wanted() else {})} for c in self.cameras.values()}
        return {'ok': not any(c.wanted() and c.trouble() and c.trouble()[1] for c in self.cameras.values()), 'up_s': int(now() - self.up), 'decision_model': self.decider.state, 'cameras': each}


def answer(hub, cfg):
    """Without its server the program is of no use, for example when the robot's network isn't there yet after a start. So it ends, and whatever watches it starts it again."""
    try:
        serve(hub, cfg)
    except OSError as e:
        print('nobody can connect:', repr(e), flush=True)
    os._exit(1)


if __name__ == '__main__':
    with open(sys.argv[1] if len(sys.argv) > 1 else 'config.json') as f:
        cfg = json.loads(os.path.expandvars(f.read()))  # addresses come from .env, so they stay out of this public repository
    if 'pin' in cfg:
        os.sched_setaffinity(0, cfg['pin']['rest'])
    signal.signal(signal.SIGTERM, lambda *a: os._exit(0))  # the camera programs end by themselves when this one is gone
    hub = Hub(cfg)
    threading.Thread(target=answer, args=(hub, cfg['field']), daemon=True).start()
    hub.run()
