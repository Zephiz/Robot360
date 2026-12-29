"""Keeps a photo and a short clip of every alert, and removes the oldest when the space is used up."""
import json
import os
import queue
import shutil
import subprocess
import threading
import time


class Store:
    def __init__(self, cfg, fps, cores=()):
        """cores: how to start ffmpeg on the processor cores for video, or nothing."""
        self.cfg, self.fps, self.cores, self.dir, self.jobs = cfg, fps, list(cores), cfg['folder'], queue.Queue()
        os.makedirs(self.dir, exist_ok=True)
        threading.Thread(target=self.work, daemon=True).start()

    def folders(self):
        """Oldest first, by the running number at the end of the name, because the clock of a robot can jump."""
        return sorted((n for n in os.listdir(self.dir) if n.rsplit('-', 1)[-1].isdigit()), key=lambda n: int(n.rsplit('-', 1)[-1]))

    def old(self, most):
        """The newest alerts from before a restart, newest first, and the last number that was used."""
        names, out = self.folders(), []
        for n in names[-most:]:
            try:
                with open(os.path.join(self.dir, n, 'alert.json')) as f:
                    out.insert(0, dict(json.load(f), clip=os.path.exists(os.path.join(self.dir, n, 'clip.mp4'))))
            except (OSError, ValueError):
                pass
        return out, int(names[-1].rsplit('-', 1)[-1]) if names else 0

    def save(self, a, frames):
        """frames: function(t0, t1) that gives the shown pictures between two times. The words are saved at once, the clip when it is over."""
        try:
            self.write(a)
        except OSError as e:
            print('could not save the alert:', e, flush=True)
        self.jobs.put((a, frames))

    def write(self, a):
        d = os.path.join(self.dir, a['id'])
        os.makedirs(d, exist_ok=True)
        with open(os.path.join(d, 'alert.json.part'), 'w') as f:
            json.dump({k: a[k] for k in ('id', 'key', 'level', 'title', 'more', 't', 'by')}, f)
        os.replace(os.path.join(d, 'alert.json.part'), os.path.join(d, 'alert.json'))
        return d

    def work(self):
        """One clip after the other, so many alerts at once can't use up the processor."""
        while True:
            a, frames = self.jobs.get()
            try:
                time.sleep(max(0, a['at'] + self.cfg['after_s'] + 1.5 - time.monotonic()))
                self.clip(a, frames(a['at'] - self.cfg['before_s'], a['at'] + self.cfg['after_s']))
                self.trim(a['id'])
            except Exception as e:
                print('could not save the clip:', repr(e), flush=True)

    def clip(self, a, pics):
        if not pics:
            return
        d = self.write(a)
        with open(os.path.join(d, 'photo.jpg'), 'wb') as f:
            f.write(min(pics, key=lambda p: abs(p[0] - a['at'] - .2))[1])
        part = os.path.join(d, 'clip.part.mp4')
        long = pics[-1][0] - pics[0][0]
        rate = '%.2f' % ((len(pics) - 1) / long) if long > 1 else str(self.fps)  # a slow camera gives fewer pictures, and the clip still runs at the right speed
        p = subprocess.run(self.cores + ['ffmpeg', '-v', 'error', '-y', '-f', 'mjpeg', '-r', rate, '-i', '-', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '27', '-threads', '1',
                            '-pix_fmt', 'yuv420p', '-movflags', '+faststart', part], input=b''.join(p[1] for p in pics), timeout=120)
        if p.returncode == 0:
            os.replace(part, os.path.join(d, 'clip.mp4'))
            a['clip'] = True

    def trim(self, keep):
        size = {n: sum(e.stat().st_size for e in os.scandir(os.path.join(self.dir, n))) for n in self.folders()}
        total = sum(size.values())
        for n in size:
            if total <= self.cfg['keep_mb'] * 1e6:
                break
            if n != keep:
                shutil.rmtree(os.path.join(self.dir, n), ignore_errors=True)
                total -= size[n]
