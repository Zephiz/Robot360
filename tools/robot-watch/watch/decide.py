"""Asks the decision model the plain-word questions from config.json. It may only add notes. It can't stop, change or hide a fixed rule."""
import json
import threading
import time
import urllib.request

from words import scene_text


class Decider(threading.Thread):
    def __init__(self, cfg, tell):
        super().__init__(daemon=True)
        self.cfg, self.tell, self.now, self.fresh = cfg, tell, None, threading.Event()
        self.state, self.twice = {'ok': False, 'took_s': None, 'text': '', 'answers': []}, {}

    def show(self, scene, t):
        """The scene of the newest checked picture, or None when the camera can't see."""
        now = (scene_text(scene), t) if scene else None
        if (now and now[0]) != (self.now and self.now[0]):
            self.fresh.set()
        self.now = now

    def ask(self, text):
        q = {str(i): {'type': 'noul', 'instructions': w['ask']} for i, w in enumerate(self.cfg['watch_for'])}
        r = urllib.request.Request(self.cfg['url'], json.dumps({'state': text, 'questions': q}).encode(), {'Content-Type': 'application/json'})
        a = json.loads(urllib.request.urlopen(r, timeout=20).read(20000).decode())['answers']
        return [float(a[k]['noul']) for k in q]

    def run(self):
        asked = None
        while True:
            self.fresh.wait(5)
            self.fresh.clear()
            now = self.now
            if now is None:  # nothing to ask, and the old answers no longer count
                self.twice, asked = {}, None
                self.tell([], None)
                continue
            if now[1] == asked or not self.cfg['watch_for']:  # no new picture since the last question
                continue
            t0, asked = time.monotonic(), now[1]
            try:
                p = self.ask(now[0])
            except Exception as e:  # the rules go on without it
                self.state = dict(self.state, ok=False, why=str(e)[:80])
                time.sleep(2)
                continue
            if self.now is None:  # the camera went away while the model was thinking
                continue
            self.state = {'ok': True, 'took_s': round(time.monotonic() - t0, 2), 'text': now[0], 'answers': [{'say': w['say'], 'sure': round(v, 2)} for w, v in zip(self.cfg['watch_for'], p)]}
            sure = []
            for w, v in zip(self.cfg['watch_for'], p):
                self.twice[w['say']] = self.twice.get(w['say'], 0) + 1 if v >= self.cfg['sure'] else 0
                if self.twice[w['say']] >= 2:  # sure two times in a row, about two different pictures
                    sure.append((w['say'], v))
            self.tell(sure, now[1])
            time.sleep(self.cfg.get('rest_s', 1))
