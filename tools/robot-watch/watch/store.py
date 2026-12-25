"""Keeps a photo and a short clip of every alert, and removes the oldest when the space is used up."""
import json
import os
import shutil
import subprocess
import threading
import time


class Store:
    def __init__(self, cfg, fps):
        self.cfg, self.fps, self.dir = cfg, fps, cfg['folder']
        os.makedirs(self.dir, exist_ok=True)

    def save(self, alert, frames):
        """frames: function(t0, t1) that gives the saved pictures between two times."""
        threading.Thread(target=self._save, args=(alert, frames), daemon=True).start()

    def _save(self, a, frames):
        try:
            d = os.path.join(self.dir, a['id'])
            os.makedirs(d, exist_ok=True)
            time.sleep(self.cfg['after_s'] + 1.5)
            pics = frames(a['t'] - self.cfg['before_s'], a['t'] + self.cfg['after_s'])
            if pics:
                with open(os.path.join(d, 'photo.jpg'), 'wb') as f:
                    f.write(min(pics, key=lambda p: abs(p[0] - a['t'] - .2))[1])
                part = os.path.join(d, 'clip.part.mp4')
                p = subprocess.Popen(['ffmpeg', '-v', 'error', '-y', '-f', 'mjpeg', '-r', str(self.fps), '-i', '-', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '27',
                                      '-pix_fmt', 'yuv420p', '-movflags', '+faststart', part], stdin=subprocess.PIPE)
                for _, j in pics:
                    p.stdin.write(j)
                p.stdin.close()
                if p.wait() == 0:
                    os.replace(part, os.path.join(d, 'clip.mp4'))
                    a['clip'] = True
            with open(os.path.join(d, 'alert.json'), 'w') as f:
                json.dump({k: v for k, v in a.items()}, f)
            self.trim()
        except Exception as e:
            print('could not save the alert:', e, flush=True)

    def trim(self):
        size = {n: sum(os.path.getsize(os.path.join(self.dir, n, f)) for f in os.listdir(os.path.join(self.dir, n))) for n in sorted(os.listdir(self.dir))}
        total = sum(size.values())
        for n in size:
            if total <= self.cfg['keep_mb'] * 1e6:
                break
            shutil.rmtree(os.path.join(self.dir, n), ignore_errors=True)
            total -= size[n]
