"""The fixed rules. They decide what is urgent, in plain code. No AI model can switch one of these off."""


def place(box, w, h, group, near):
    """How near and where. It is judged from the size in the picture and from where the feet or wheels are. It is not a measured distance."""
    x0, y0, x1, y1 = box
    tall, low = (y1 - y0) / h, y1 / h
    a, b = ('person_height', 'person_feet') if group == 'people' else ('vehicle_height', 'vehicle_bottom')
    how = 'close' if tall >= near[a] or low >= near[b] else 'at middle distance' if tall >= .18 else 'far away'
    c = (x0 + x1) / 2 / w
    return how, 'left' if c < 1 / 3 else 'right' if c > 2 / 3 else 'in front'


def scene_of(tracks, w, h, near):
    s = {'people': [], 'vehicles': [], 'animals': []}
    for k in sorted(tracks, key=lambda k: k.box[1] - k.box[3]):
        if k.seen < 2:  # one single picture is not enough
            continue
        how, where = place(k.box, w, h, k.group, near)
        s[k.group].append({'no': k.no, 'kind': k.name, 'how_near': how, 'where': where, 'helmet': k.helmet})
    return s


def blind(im_small_grey, sharp):
    """Says why the camera can't see, or None."""
    m, d = float(im_small_grey.mean()), float(im_small_grey.std())
    if m < 14:
        return 'The picture is dark'
    if d < 9:
        return 'The camera looks covered'
    if m > 244:
        return 'The picture is too bright'
    if sharp < 12:
        return 'The picture is blurred'


def holds(scene, why_blind):
    """Every rule that is true right now: key, level, words, seconds it must last."""
    if why_blind:
        return [('blind', 'now', "Camera can't see", why_blind, 1.0)]
    out, close = [], [p for p in scene['people'] if p['how_near'] == 'close']
    front = [p for p in close if p['where'] == 'in front']
    if front:
        out.append(('person', 'now', 'Person close in front', '%d close, %d in view' % (len(close), len(scene['people'])), .4))
    elif close:
        out.append(('person', 'look', 'Person close on the ' + close[0]['where'], '%d close, %d in view' % (len(close), len(scene['people'])), .8))
    bare = [p for p in close if p['helmet'] == 'no']
    if bare:
        out.append(('helmet', 'look', '%s without a helmet' % ('1 person' if len(bare) == 1 else '%d people' % len(bare)), 'Checked only for people who are close', 1.0))
    v = [x for x in scene['vehicles'] if x['how_near'] == 'close']
    if v:
        out.append(('vehicle', 'now' if any(x['where'] == 'in front' for x in v) else 'look', '%s close %s' % (v[0]['kind'].capitalize(), v[0]['where'] if v[0]['where'] == 'in front' else 'on the ' + v[0]['where']), '%d in view' % len(scene['vehicles']), .8))
    if scene['animals']:
        out.append(('animal', 'look', scene['animals'][0]['kind'].capitalize() + ' in view', scene['animals'][0]['how_near'].capitalize(), .8))
    return out


class Episodes:
    """Turns 'true right now' into one alert with a beginning and an end."""
    def __init__(self, quiet=15, gap=3):
        self.quiet, self.gap, self.on, self.since, self.ended = quiet, gap, {}, {}, {}

    def step(self, now_true, t):
        """Returns the alerts that start now. self.on holds the open ones."""
        start, keys = [], set()
        for key, level, title, more, hold in now_true:
            keys.add(key)
            self.since.setdefault(key, t)
            if key in self.on:
                a = self.on[key]
                a['last'] = t
                if level == 'now' and a['level'] != 'now':  # it got worse: tell it again
                    a['end'] = t
                    self.on[key] = a = {'key': key, 'level': level, 'title': title, 'more': more, 't': t, 'last': t}
                    start.append(a)
                else:
                    a['title'], a['more'] = title, more
                    if level != 'now':
                        a['level'] = level
            elif t - self.since[key] >= hold and (level == 'now' or t - self.ended.get(key, -1e9) >= self.quiet):
                a = self.on[key] = {'key': key, 'level': level, 'title': title, 'more': more, 't': t, 'last': t}
                start.append(a)
        for key in list(self.since):
            if key not in keys and (key not in self.on or t - self.on[key]['last'] >= self.gap):
                del self.since[key]
        for key in list(self.on):
            if t - self.on[key]['last'] >= self.gap:
                a = self.on.pop(key)
                a['end'] = self.ended[key] = a['last']
        return start
