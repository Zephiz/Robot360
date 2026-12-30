"""Asks the decision model one question about what the cameras see now. Its answer is a line of text for people. It can't stop, change or hide a fixed rule."""
import json
import threading
import time
import urllib.request

from words import scene_text


KEEPS = 3000  # seconds that the server surely keeps the model in memory without a question. It puts it away after an hour, see serve.sh


def care(scenes):
    """How much there is to be careful about: 2 with a person, vehicle or animal close, 1 with one at middle distance ahead, else 0."""
    things = [(camera, x) for camera, s in scenes.items() if s for g in s.values() for x in g]
    if any(x['how_near'] == 'close' for _, x in things):
        return 2
    return int(any(camera == 'front' and x['where'] == 'in front' and x['how_near'] == 'at middle distance' for camera, x in things))


class Decider(threading.Thread):
    def __init__(self, cfg, look):
        """look: gives (what each watched camera sees, time of the oldest of those pictures), or (None, 0) when there is nothing to ask."""
        super().__init__(daemon=True)
        self.cfg, self.look, self.said, self.about, self.of, self.wary_at, self.trying, self.state = cfg, look, None, 0, set(), 0, 0, {'ok': None, 'took_s': None}

    def ask(self, text):
        q = {'do': {'type': 'choice', 'instructions': self.cfg['ask'], 'criteria': self.cfg['answers']}}
        r = urllib.request.Request(self.cfg['url'], json.dumps({'state': text, 'questions': q}).encode(), {'Content-Type': 'application/json'})
        a = json.loads(urllib.request.urlopen(r, timeout=20).read(20000).decode())['answers']['do']
        return a['choice'], float(a['probabilities'][a['choice']])

    def loads(self):
        """True while the first answer is still to come, because the model loads then. For at most a minute."""
        return 0 < time.monotonic() - self.trying < 60

    def run(self):
        before, rest, asked = None, 0, 0  # the last question with its answer, until when the model rests, and when it was asked last
        while True:
            scenes, t = self.look()
            if not scenes:
                self.said, self.trying = None, 0
                time.sleep(.2)
                continue
            text, t0 = scene_text(scenes), time.monotonic()
            if before and before[0] == text and t0 - asked < KEEPS:  # the same question gets the same answer, so it only gets a new time
                self.said, self.about, self.of = before[1] + (t,), care(scenes), set(scenes)
                time.sleep(.2)
                continue
            too_old = self.said and self.said[0] != list(self.cfg['answers'])[-1] and self.said[2] <= self.wary_at < t0 - 1.5  # something was wrong or close, and isn't any more
            if self.said and t0 < rest and care(scenes) <= self.about and not too_old:  # somebody who comes close is worth a question at once
                time.sleep(.1)
                continue
            self.trying = self.trying or (0 if self.state['ok'] and t0 - asked < KEEPS else t0)
            try:
                before, asked = (text, self.ask(text)), t0
                self.trying = 0
                self.said, self.about, self.of, self.state = before[1] + (t,), care(scenes), set(scenes), {'ok': True, 'took_s': round(time.monotonic() - t0, 1)}
            except Exception as e:  # the rules go on without it
                self.state = {'ok': False, 'took_s': None, 'why': str(e)[:80]}
                time.sleep(2)
                continue
            if self.cfg.get('log'):
                print('DECISION %s, %d%% sure, %.1f s |' % (*before[1][:1], round(before[1][1] * 100), time.monotonic() - t0), text, flush=True)
            rest = time.monotonic() + self.cfg['rest_s']

    def answer(self, wary):
        """The newest answer in the words for people, or None when it is too old, not about every camera that is watched now, or somebody has come nearer since.
        wary: something is wrong or close, so only the most careful answer may be shown, and later only an answer about newer pictures."""
        said, scenes, t = self.said, self.look()[0], time.monotonic()
        if wary or scenes and care(scenes) == 2:
            self.wary_at = t
        if not said or not scenes or not set(scenes) <= self.of or t - said[2] > 20 or said[0] != list(self.cfg['answers'])[-1] and (said[2] <= self.wary_at or care(scenes) > self.about):
            return None
        return {'text': self.cfg.get('show', {}).get(said[0], said[0]), 'sure': round(said[1], 2), 'age_ms': int((time.monotonic() - said[2]) * 1000)}
