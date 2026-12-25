"""Asks the decision model the plain-word questions from config.json. It may only add notes. It can't stop, change or hide a fixed rule."""
import json
import threading
import time
import urllib.request

from words import scene_text


class Decider(threading.Thread):
    def __init__(self, cfg, tell):
        super().__init__(daemon=True)
        self.cfg, self.tell, self.scene, self.fresh = cfg, tell, None, threading.Event()
        self.state = {'ok': False, 'took_s': None, 'text': '', 'answers': []}
        self.twice = {}

    def show(self, scene, t):
        key = json.dumps([sorted((p['how_near'], p['helmet']) for p in scene['people']), sorted((v['kind'], v['how_near']) for v in scene['vehicles'])])
        if key != getattr(self, 'key', None):
            self.key, self.scene, self.t = key, scene, t
            self.fresh.set()

    def ask(self, text):
        q = {str(i): {'type': 'noul', 'instructions': w['ask']} for i, w in enumerate(self.cfg['watch_for'])}
        r = urllib.request.Request(self.cfg['url'], json.dumps({'state': text, 'questions': q}).encode(), {'Content-Type': 'application/json'})
        a = json.loads(urllib.request.urlopen(r, timeout=20).read().decode())['answers']
        return [float(a[k]['noul']) for k in q]

    def run(self):
        while True:
            self.fresh.wait(5)
            self.fresh.clear()
            if self.scene is None or not self.cfg['watch_for']:
                continue
            text, seen, t = scene_text(self.scene), self.t, time.time()
            try:
                p = self.ask(text)
                self.state = {'ok': True, 'took_s': round(time.time() - t, 2), 'text': text,
                              'answers': [{'say': w['say'], 'sure': round(v, 2)} for w, v in zip(self.cfg['watch_for'], p)]}
                now = []
                for w, v in zip(self.cfg['watch_for'], p):
                    self.twice[w['say']] = self.twice.get(w['say'], 0) + 1 if v >= self.cfg['sure'] else 0
                    if self.twice[w['say']] >= 2:  # sure two times in a row
                        now.append((w['say'], v))
                self.tell(now, seen)
                time.sleep(self.cfg.get('rest_s', 1))
            except Exception as e:  # the rules go on without it
                self.state = dict(self.state, ok=False, why=str(e)[:80])
                self.tell([], seen)
                time.sleep(2)
