"""How often a decision model answers correctly: the question from config.json, and three about helmets. The scenes and the right answers are made by this program.
python3 quiz_decision_model.py <port> <name> <scenes for each right answer> [first number of the scenes]"""
import http.client
import json
import os
import random
import sys
import time
import urllib.request

os.chdir(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, 'watch')
from decide import Decider, care
from words import scene_text

port, name, n = int(sys.argv[1]), sys.argv[2], int(sys.argv[3])
with open('config.json') as f:
    cfg = dict(json.load(f)['decision'], url='http://127.0.0.1:%d/v1/systemone' % port)
rnd = random.Random(int(sys.argv[4]) if len(sys.argv) > 4 else 11)
near = lambda: rnd.choice(['close', 'at middle distance', 'far away'])


def view():
    people = [dict(how_near=near(), where=rnd.choice(['left', 'in front', 'right']), helmet=rnd.choice(['yes', 'no', 'not clear'])) for _ in range(rnd.choice([0, 1, 1, 2, 3]))]
    for p in people:
        p['helmet'] = p['helmet'] if p['how_near'] != 'far away' else 'not clear'  # as in the real program
    return dict(people=people, vehicles=[dict(kind=rnd.choice(['car', 'truck']), how_near=near(), where=rnd.choice(['left', 'in front', 'right'])) for _ in range(rnd.choice([0, 0, 1]))],
                animals=[dict(kind='dog', how_near=near(), where=rnd.choice(['left', 'in front', 'right'])) for _ in range(rnd.choice([0, 0, 0, 0, 1]))])


everybody = lambda s: [p for v in s.values() for p in v['people']]


def yes_or_no(ask, text):
    body = json.dumps({'state': text, 'questions': {'it': {'type': 'noul', 'instructions': ask}}}).encode()
    a = json.load(urllib.request.urlopen(urllib.request.Request(cfg['url'], body, {'Content-Type': 'application/json'}), timeout=60))['answers']['it']['noul']
    return 'Yes' if a >= .5 else 'No', a


for left in range(30, -1, -1):  # the model is only loaded when somebody asks, so the first questions get no answer
    try:
        yes_or_no('Is this a test?', 'This is a test.')
        break
    except (OSError, http.client.HTTPException):
        if not left:
            raise
        time.sleep(2)
QUIZ = {'decision': (cfg['ask'], cfg['answers'], lambda s: list(cfg['answers'])[care(s)]),
        'somebody bare': ('Is there a person without a helmet?', None, lambda s: any(p['helmet'] == 'no' for p in everybody(s))),
        'close and bare': ('Is a person close to the robot and not wearing a helmet?', None, lambda s: any(p['helmet'] == 'no' and p['how_near'] == 'close' for p in everybody(s))),
        'all with helmet': ('Is every person in view wearing a helmet?', None, lambda s: bool(everybody(s)) and all(p['helmet'] == 'yes' for p in everybody(s)))}
for title, (ask, answers, truth) in QUIZ.items():
    model, table, t = Decider(dict(cfg, ask=ask, answers=answers), None), {}, time.time()
    for i in range(20000):
        if len(table) == (3 if answers else 2) and min(map(len, table.values())) == n:
            break
        s = {c: view() for c in rnd.choice([['front'], ['front', 'rear']])}
        right = truth(s) if answers else 'Yes' if truth(s) else 'No'
        if len(table.setdefault(right, [])) < n:
            table[right].append(model.ask(scene_text(s)) if answers else yes_or_no(ask, scene_text(s)))
    asked = sum(map(len, table.values()))
    count = lambda right: dict(sorted((a, sum(x[0] == a for x in table[right])) for a in {x[0] for x in table[right]}))
    print('%-10s %-16s %3d of %d right, %.1f s each |' % (name, title, sum(x[0] == k for k, v in table.items() for x in v), asked, (time.time() - t) / asked),
          '; '.join('%s was right: %s' % (k, count(k)) for k in sorted(table)), flush=True)
