"""The fixed rules. They decide what is urgent, in plain code. No AI model can switch one of these off."""
import cv2
import numpy as np


def place(box, w, h, group, near):
    """How near and where. It is judged from the size in the picture and from where the feet or wheels are. It is not a measured distance."""
    x0, y0, x1, y1 = box
    tall, low = (y1 - y0) / h, y1 / h
    a, b = ('person_height', 'person_feet') if group == 'people' else ('vehicle_height', 'vehicle_bottom')
    how = 'close' if tall >= near[a] or low >= near[b] else 'at middle distance' if tall >= .18 else 'far away'
    c, middle = (x0 + x1) / 2 / w, (min(x1, w * 2 / 3) - max(x0, w / 3)) / (w / 3)
    if 1 / 3 <= c <= 2 / 3 or how == 'close' and (middle >= .35 or tall >= .7):  # up close, touching the middle is enough
        return how, 'in front'
    return how, 'left' if c < .5 else 'right'


def real(name, box, h, group, near):
    """The detector sometimes takes the ground and the robot's own edge for a car. A vehicle that near would reach far above the middle of the picture.
    A bicycle or motorcycle that lies there doesn't, so those always count."""
    return group.get(name) != 'vehicles' or name in ('bicycle', 'motorcycle') or box[3] < h * near['vehicle_bottom'] or box[1] < h * .5


def scene_of(tracks, w, h, near):
    s = {'people': [], 'vehicles': [], 'animals': []}
    for k in sorted(tracks, key=lambda k: k.box[1] - k.box[3]):
        how, where = place(k.box, w, h, k.group, near)
        if k.seen < 2 and not (how == 'close' and k.score >= .7):  # one single picture is not enough, unless it is close and clear
            continue
        soon = k.group == 'vehicles' and k.box[3] - k.box[1] >= h * .05 and (k.here_in or 99) < near.get('vehicle_here_in_s', 3)
        s[k.group].append({'no': k.no, 'kind': k.name, 'how_near': how, 'where': where, 'helmet': k.helmet, 'coming': soon})
    return s


def level(group, x):
    """How urgent one person, vehicle or animal of a scene is, as in the warnings below: now, look or None."""
    if group == 'animals':
        return 'look'
    return 'now' if x['coming'] or x['how_near'] == 'close' and x['where'] == 'in front' else 'look' if x['how_near'] == 'close' else None


# Reasons have at most 22 letters, because Field shows them on a phone after "Not checking."
STOPPED = 'The AI has stopped'
HANGS, PART = "Picture doesn't change", 'View is partly covered'


class Sight:
    """Says why the camera can't see, or None."""
    def __init__(self, still_s=8):
        self.still_s, self.kept, self.since, self.flat_since = still_s, None, 0, None

    def why(self, small, t):
        """small: the picture in grey, 200 x 150."""
        sharp = cv2.Laplacian(small, cv2.CV_64F)
        m, d = float(small.mean()), float(small.std())
        # A hung camera still gets encoded again and again, so its pictures differ a little. A real one changes far more.
        if self.kept is None or float(np.abs(small.astype(np.int16) - self.kept).mean()) >= .7:
            self.kept, self.since = small.astype(np.int16), t
        flat = sum(float(sharp[y:y + 30, x:x + 40].var()) < 30 for y in range(30, 120, 30) for x in range(0, 200, 40))  # of 15 parts, without sky and floor
        self.flat_since = None if flat < 6 else t if self.flat_since is None else self.flat_since
        if m < 14:
            return 'The picture is dark'
        if m > 244:
            return 'Picture is too bright'
        if d < 9:
            return 'Camera looks covered'
        if float(sharp.var()) < 12:
            return 'Picture is blurred'
        if t - self.since > self.still_s:
            return HANGS
        if self.flat_since is not None and t - self.flat_since > 3:
            return PART


SIDES = {'front': {'in front': 'in front', 'left': 'on the left', 'right': 'on the right'},
         'rear': {'in front': 'behind', 'left': 'at rear right', 'right': 'at rear left'}}  # the robot's own sides: the rear picture shows its left on the right


def holds(scene, why_blind, camera='front'):
    """Every rule that is true right now: key, level, words, seconds it must last."""
    side = SIDES[camera]
    out, close = [], [p for p in scene['people'] if p['how_near'] == 'close']
    if why_blind:
        sure = why_blind not in (HANGS, PART)  # a robot in a calm yard or in front of a wall can look like these two
        out.append(('blind', 'now', "%s camera %s" % (camera.capitalize(), "isn't watched" if why_blind == STOPPED else "can't see"), why_blind, 1.0) if sure else ('hangs' if why_blind == HANGS else 'part', 'look', 'Check the %s camera' % camera, why_blind, 1.0))
    front = [p for p in close if p['where'] == 'in front']
    if front:
        out.append(('person', 'now', 'Person close ' + side['in front'], '%d close, %d in view' % (len(close), len(scene['people'])), .3))
    elif close:
        out.append(('person', 'look', 'Person close ' + side[close[0]['where']], '%d close, %d in view' % (len(close), len(scene['people'])), .8))
    bare = [p for p in close if p['helmet'] == 'no']
    if bare:
        out.append(('helmet', 'look', ('%s behind, no helmet' if camera == 'rear' else '%s without a helmet') % ('1 person' if len(bare) == 1 else '%d people' % len(bare)), 'Checked only for people who are close', .3))
    cars = scene['vehicles']
    more = '%d vehicle%s in view' % (len(cars), '' if len(cars) == 1 else 's')
    coming = next((x for x in cars if x['coming'] and x['how_near'] != 'close'), None) or next((x for x in cars if x['coming']), None)
    if coming:  # its own warning, so that a parked vehicle nearby doesn't hide it
        out.append(('coming', 'now', 'Vehicle coming ' + side[coming['where']], more, .3))  # far away, a car is easily taken for a bus
    near = [x for x in cars if x['how_near'] == 'close' and x is not coming]
    if near:
        first = next((x for x in near if x['where'] == 'in front'), near[0])
        red = first['where'] == 'in front' or first['coming']
        out.append(('vehicle', 'now' if red else 'look', '%s close %s' % (first['kind'].capitalize(), side[first['where']]), more, .3 if red else .8))
    if scene['animals']:
        first = next((x for x in scene['animals'] if x['how_near'] == 'close'), scene['animals'][0])
        out.append(('animal', 'look', first['kind'].capitalize() + (' behind' if camera == 'rear' else ' in view'), first['how_near'].capitalize(), .8))
    return out


class Episodes:
    """Turns 'true right now' into one alert with a beginning and an end."""
    def __init__(self, quiet=15, gap=3, blink=.6):
        self.quiet, self.gap, self.blink, self.before = quiet, gap, blink, None
        self.on, self.since, self.true, self.red_since, self.red, self.told = {}, {}, {}, {}, {}, {}

    def step(self, now_true, t):
        """Returns the alerts to tell now. self.on holds the open ones, also those that were told a moment ago."""
        quiet = {'look': self.quiet, 'now': self.quiet / 3}
        tell, blink = [], max(self.blink, 2.2 * (t - self.before)) if self.before is not None else self.blink
        self.before = t
        for key in [k for k, a in self.on.items() if t - a['last'] >= self.gap]:
            del self.on[key]
        for since, true in ((self.since, self.true), (self.red_since, self.red)):  # a short miss doesn't start the waiting time again
            for key in [k for k in since if t - true[k] > blink]:
                del since[key]
        for key, level, title, more, hold in now_true:
            self.since.setdefault(key, t)
            self.true[key] = t
            if level == 'now':
                self.red_since.setdefault(key, t)
                self.red[key] = t
            red = level == 'now' and t - self.red_since[key] >= hold
            a = self.on.get(key)
            if a:
                a['last'] = t
                if red and a['level'] != 'now':  # it got worse
                    a['level'] = 'now'
                    if t - self.told.get((key, 'now'), -1e9) >= quiet['now']:
                        tell.append(a)
                elif a['level'] == 'now' and level != 'now':
                    if t - self.red[key] < self.gap:  # still red for a moment, so it doesn't jump between red and yellow
                        continue
                    a['level'] = level
                a['title'], a['more'] = title, more
            elif t - self.since[key] >= hold:
                a = self.on[key] = {'key': key, 'level': level, 'title': title, 'more': more, 't': t, 'last': t}
                if t - self.told.get((key, level), -1e9) >= quiet[level]:  # otherwise it is shown, but it is still the same event
                    tell.append(a)
            if key in self.on:
                self.told[(key, self.on[key]['level'])] = t
        return tell


class Answer:
    """What Field may read just before it sends a point: slower, wait or none. It is an answer, never a command, and only fixed rules make it."""
    def __init__(self):
        self.ahead = self.close = 0

    def step(self, scene):
        close = any(p['how_near'] == 'close' for p in scene['people'])
        ahead = close or any(x.get('coming') or x['how_near'] == 'close' or x['where'] == 'in front' and x['how_near'] != 'far away' for x in scene['people'] + scene['vehicles'])
        self.close, self.ahead = self.close + 1 if close else 0, self.ahead + 1 if ahead else 0
        return 'wait' if self.close >= 3 else 'slower' if self.ahead >= 3 else 'none'
