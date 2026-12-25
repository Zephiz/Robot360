"""Follows each person and vehicle from picture to picture, so one person is not reported again and again."""
import collections


def iou(a, b):
    w, h = min(a[2], b[2]) - max(a[0], b[0]), min(a[3], b[3]) - max(a[1], b[1])
    if w <= 0 or h <= 0:
        return 0
    return w * h / ((a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - w * h)


class Track:
    def __init__(self, no, group, name, box, score, t):
        self.no, self.group, self.name, self.box, self.score, self.first, self.last, self.seen = no, group, name, box, score, t, t, 1
        self.votes, self.looks = collections.deque(maxlen=7), 0

    @property
    def helmet(self):
        """Needs two clear looks that agree, or a two thirds majority of three or more. Otherwise it says it is not clear."""
        yes, n = self.votes.count('helmet'), len(self.votes)
        return 'not clear' if n < 2 else 'not clear' if n == 2 and yes == 1 else 'yes' if yes * 3 >= n * 2 else 'no' if yes * 3 <= n else 'not clear'


class Tracker:
    def __init__(self, groups, forget=1.5):
        self.group = {n: g for g, names in groups.items() for n in names}
        self.forget, self.tracks, self.no = forget, [], 0

    def update(self, found, t):
        """found: (box, name, score). Returns the tracks seen in this picture."""
        found = [f for f in found if f[1] in self.group]
        pairs = sorted(((iou(k.box, f[0]), i, j) for i, k in enumerate(self.tracks) for j, f in enumerate(found)
                        if k.group == self.group[f[1]]), reverse=True)
        used_t, used_f = set(), set()
        for v, i, j in pairs:
            if v < .2 or i in used_t or j in used_f:
                continue
            used_t.add(i), used_f.add(j)
            k, (k.box, name, k.score) = self.tracks[i], found[j]
            k.last, k.seen = t, k.seen + 1
        for j, (box, name, score) in enumerate(found):
            if j not in used_f:
                self.no += 1
                self.tracks.append(Track(self.no, self.group[name], name, box, score, t))
        self.tracks = [k for k in self.tracks if t - k.last <= self.forget]
        return [k for k in self.tracks if k.last == t]
