"""How often each decision model answers a yes or no question about a scene correctly. The scenes and the right answers are made by this program."""
import json, random, sys, time, urllib.request
sys.path.insert(0, 'watch')
from words import scene_text
random.seed(7)
QS = {'close': ('Is a person close to the robot?', lambda s: any(p['how_near'] == 'close' for p in s['people'])),
      'bare': ('Is there a person without a helmet?', lambda s: any(p['helmet'] == 'no' for p in s['people'])),
      'alone': ('Is exactly one person in view?', lambda s: len(s['people']) == 1),
      'crowd': ('Are four or more people in view?', lambda s: len(s['people']) >= 4),
      'car_near': ('Is a vehicle close to the robot?', lambda s: any(v['how_near'] == 'close' for v in s['vehicles'])),
      'both': ('Are people and vehicles in view at the same time?', lambda s: bool(s['people']) and bool(s['vehicles'])),
      'close_bare': ('Is a person close to the robot and not wearing a helmet?', lambda s: any(p['how_near'] == 'close' and p['helmet'] == 'no' for p in s['people'])),
      'nobody': ('Is the area free of people?', lambda s: not s['people'])}
near = lambda: random.choice(['close', 'at middle distance', 'far away'])
def scene():
    P = [dict(how_near=near(), where=random.choice(['left', 'in front', 'right']), helmet=random.choice(['yes', 'no', 'not clear'])) for _ in range(random.choice([0, 1, 1, 2, 3, 5]))]
    for p in P:
        if p['how_near'] == 'far away': p['helmet'] = 'not clear'
    return dict(people=P, vehicles=[dict(kind=random.choice(['car', 'truck']), how_near=near(), where=random.choice(['left', 'in front', 'right'])) for _ in range(random.choice([0, 0, 1, 2]))])
def ask(port, text):
    b = {'state': text, 'questions': {k: {'type': 'noul', 'instructions': q} for k, (q, _) in QS.items()}}
    r = urllib.request.Request('http://127.0.0.1:%d/v1/systemone' % port, json.dumps(b).encode(), {'Content-Type': 'application/json'})
    return {k: v['noul'] for k, v in json.load(urllib.request.urlopen(r, timeout=60))['answers'].items()}
port, name, n = int(sys.argv[1]), sys.argv[2], int(sys.argv[3])
t, right, by, wrong = time.time(), 0, {k: [0, 0, 0] for k in QS}, []
for i in range(n):
    s = scene(); text = scene_text(s); a = ask(port, text)
    for k, (q, f) in QS.items():
        ok = (a[k] >= .5) == bool(f(s)); by[k][0] += ok; by[k][1] += 1; by[k][2] += bool(f(s))
        if not ok and len(wrong) < 400: wrong.append((round(a[k], 2), q, text))
tot = sum(v[0] for v in by.values())
print(name, '%d of %d right (%.0f%%)' % (tot, n * len(QS), 100 * tot / n / len(QS)), '%.2f s a scene on this PC' % ((time.time() - t) / n), {k: '%d/%d' % (v[0], v[1]) for k, v in by.items()})
if len(sys.argv) > 4: [print('  wrong', w) for w in random.sample(wrong, min(6, len(wrong)))]
