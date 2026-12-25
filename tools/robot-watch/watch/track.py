"""Follows each person and vehicle from picture to picture, so one person is not reported again and again."""
import collections
import math


def iou(a, b):
    w, h = min(a[2], b[2]) - max(a[0], b[0]), min(a[3], b[3]) - max(a[1], b[1])
    if w <= 0 or h <= 0:
        return 0
    return w * h / ((a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - w * h)


def same(a, b):
    """How well two boxes fit as one thing a moment later: over 1 when they overlap, 0 to 1 when it has only moved, 0 for no."""
    v = iou(a, b)
    if v >= .2:
        return 1 + v
    ha, hb = a[3] - a[1], b[3] - b[1]
    alike = min(ha, hb) / max(ha, hb, 1)
    moved = math.hypot((a[0] + a[2] - b[0] - b[2]) / 2, (a[1] + a[3] - b[1] - b[3]) / 2) / max(a[2] - a[0], b[2] - b[0], .4 * max(ha, hb), 1)
    return alike * (1 - moved / 1.5) if alike >= .6 and moved < 1.5 else 0


class Track:
    def __init__(self, no, group, name, box, score, t):
        self.no, self.group, self.name, self.box, self.score, self.last, self.seen = no, group, name, box, score, t, 1
        self.votes, self.looks, self.heights = collections.deque(maxlen=7), 0, collections.deque([(t, box[3] - box[1])], maxlen=20)

    def take(self, box, name, score, t):
        if t - self.last > .6 and iou(self.box, box) < .5:  # it was away for a moment, so it may be somebody else
            self.votes.clear()
        if iou(self.box, box) < .2:  # it jumped, so its size before says nothing about how fast it comes
            self.heights.clear()
        self.box, self.name, self.score, self.last, self.seen = box, name, score, t, self.seen + 1
        self.heights.append((t, box[3] - box[1]))

    @property
    def helmet(self):
        """Needs two clear looks that agree, or a two thirds majority of three or more. Otherwise it says it is not clear."""
        yes, n = self.votes.count('helmet'), len(self.votes)
        return 'not clear' if n < 2 else 'not clear' if n == 2 and yes == 1 else 'yes' if yes * 3 >= n * 2 else 'no' if yes * 3 <= n else 'not clear'

    @property
    def here_in(self):
        """Seconds until it is here if it goes on growing in the picture like in the last second, or None. No distance is needed for this."""
        p = [(t, math.log(max(h, 1))) for t, h in self.heights if self.last - t <= 2.5]
        p = [q for i, q in enumerate(p) if self.last - q[0] <= 1.2 or i >= len(p) - 3]  # at least three checks, also when they come slowly
        if len(p) < 3 or p[-1][0] - p[0][0] < .4:
            return None
        mt, mh = sum(t for t, _ in p) / len(p), sum(h for _, h in p) / len(p)
        a, b, c = sum((t - mt) * (h - mh) for t, h in p), sum((t - mt) ** 2 for t, _ in p), sum((h - mh) ** 2 for _, h in p)
        return b / a if a / b > .05 and a * a / b > .8 * c else None  # steady growth only, not a box that jumps about


class Tracker:
    def __init__(self, groups, sure=.5, forget=1.5):
        self.group = {n: g for g, names in groups.items() for n in names}
        self.sure, self.forget, self.tracks, self.no, self.t = sure, forget, [], 0, None

    def update(self, found, t):
        """found: (box, name, score). Boxes that are less than sure may only carry on something that was there a moment ago. Returns the tracks seen in this picture."""
        kept = []
        for f in sorted(found, key=lambda f: -f[2]):  # one pickup is often found twice, as a car and as a truck
            if f[1] in self.group and not any(self.group[f[1]] == self.group[g[1]] and iou(f[0], g[0]) > .6 for g in kept):
                kept.append(f)
        found, live, lost = kept, [k for k in self.tracks if k.last == self.t], [k for k in self.tracks if k.last != self.t]
        sure, unsure = {j for j, f in enumerate(found) if f[2] >= self.sure}, {j for j, f in enumerate(found) if f[2] < self.sure}
        for some, free, least in ((live, sure, 0), (lost, sure, 0), (live, unsure, 1)):
            some, taken = [k for k in some if k.last != t], set()
            for v, i, j in sorted(((same(k.box, found[j][0]), i, j) for i, k in enumerate(some) for j in free if k.group == self.group[found[j][1]]), reverse=True):
                if v > least and i not in taken and j in free:
                    taken.add(i), free.discard(j)
                    some[i].take(*found[j], t)
        for j in sorted(sure):
            self.no += 1
            self.tracks.append(Track(self.no, self.group[found[j][1]], found[j][1], found[j][0], found[j][2], t))
        self.tracks, self.t = [k for k in self.tracks if t - k.last <= self.forget], t
        return [k for k in self.tracks if k.last == t]
