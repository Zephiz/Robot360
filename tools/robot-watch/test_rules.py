"""Checks of the fixed rules, without a camera or a model: python3 test_rules.py"""
import json
import os
import socket
import sys
import threading
import time
import unittest
import urllib.request
from types import SimpleNamespace

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'watch'))
import numpy as np

import eye
import rules
import server
from decide import Decider, care
from detect import judge
from eye import EMPTY, PICTURES, REST, STARTS, Eye, Lateness
from main import LOADS, Hub
from track import Tracker
from words import scene_text

NEAR = {'person_height': .45, 'person_feet': .7, 'vehicle_height': .28, 'vehicle_bottom': .72}


def scene(people=(), vehicles=(), animals=()):
    return {'people': [dict(how_near=n, where=w, helmet=h) for n, w, h in people],
            'vehicles': [dict(kind='car', how_near=v[0], where=v[1], coming=len(v) > 2) for v in vehicles], 'animals': list(animals)}


GROUPS = {'people': ['person'], 'vehicles': ['car']}
titles = lambda s, why=None, camera='front': [(r[1], r[2]) for r in rules.holds(s, why, camera)]


def cv2_noise(rng):
    """A made-up picture with as much detail as a real one."""
    return np.kron(rng.normal(120, 45, (75, 100)), np.ones((2, 2))) + rng.normal(0, 8, (150, 200))


class Late(unittest.TestCase):
    def run_it(self, pictures):
        late = Lateness()
        return [late.of(read, taken) for read, taken in pictures]

    def test_uneven_pictures_are_not_late(self):  # like the robot's rear camera: 14 a second, two close together after a gap of half a second
        rng, t, out = np.random.default_rng(0), 0, []
        for i in range(800):
            t += .5 if i % 50 == 0 else float(rng.uniform(.03, .1))
            out.append((1000 + t + .08 + float(rng.uniform(0, .06)), t))
        self.assertLess(max(self.run_it(out)), .1)

    def test_a_queue_shows(self):
        out = self.run_it([(5 + i / 30 + (3 if i > 300 else 0), i / 30) for i in range(600)])
        self.assertLess(max(out[:300]), .01)
        self.assertAlmostEqual(out[-1], 3, delta=.05)

    def test_clocks_that_run_apart_are_not_late(self):  # half a millisecond a second, for three hours
        self.assertLess(max(self.run_it([(i * 1.0005, i) for i in range(10800)])), .01)


class Rules(unittest.TestCase):
    def test_place(self):
        self.assertEqual(rules.place((350, 100, 450, 500), 800, 600, 'people', NEAR), ('close', 'in front'))
        self.assertEqual(rules.place((0, 200, 60, 330), 800, 600, 'people', NEAR), ('at middle distance', 'left'))
        self.assertEqual(rules.place((700, 280, 720, 330), 800, 600, 'people', NEAR), ('far away', 'right'))

    def test_urgent_only_in_front(self):
        self.assertEqual(titles(scene([('close', 'in front', 'yes')])), [('now', 'Person close in front')])
        self.assertEqual(titles(scene([('close', 'left', 'yes')])), [('look', 'Person close on the left')])
        self.assertEqual(titles(scene([('far away', 'in front', 'no')])), [])

    def test_helmet_only_when_clear(self):
        self.assertIn(('look', '1 person without a helmet'), titles(scene([('close', 'left', 'no'), ('close', 'right', 'not clear')])))
        self.assertEqual(len(titles(scene([('close', 'left', 'not clear')]))), 1)

    def test_blind_camera_does_not_hide_a_person(self):
        self.assertEqual(titles(scene([('close', 'in front', 'yes')]), 'The picture is dark'), [('now', "Front camera can't see"), ('now', 'Person close in front')])

    def test_ground_and_own_edge_are_no_car(self):
        group = Tracker(GROUPS).group
        self.assertFalse(rules.real('car', (310, 374, 634, 552), 600, group, NEAR))  # from the real recording
        self.assertTrue(rules.real('car', (200, 150, 600, 520), 600, group, NEAR))
        self.assertTrue(rules.real('person', (310, 400, 634, 552), 600, group, NEAR))  # somebody may lie there
        self.assertTrue(rules.real('bicycle', (310, 400, 634, 552), 600, {'bicycle': 'vehicles'}, NEAR))  # and so may a bicycle

    def test_a_parked_vehicle_does_not_hide_one_that_comes(self):
        self.assertEqual(titles(scene(vehicles=[('close', 'in front'), ('far away', 'left', 'coming')])), [('now', 'Vehicle coming on the left'), ('now', 'Car close in front')])

    def test_up_close_counts_as_in_front(self):
        self.assertEqual(rules.place((60, 20, 420, 600), 800, 600, 'people', NEAR), ('close', 'in front'))
        self.assertEqual(rules.place((0, 150, 150, 500), 800, 600, 'people', NEAR), ('close', 'left'))

    def test_one_alert_for_one_event(self):
        e, s, n = rules.Episodes(quiet=15, gap=3), scene([('close', 'in front', 'yes')]), 0
        for i in range(100):
            n += len(e.step(rules.holds(s, None), i / 10))
        self.assertEqual(n, 1)
        self.assertEqual(e.step([], 20), [])
        self.assertEqual(e.on, {})

    def test_short_flicker_gives_no_alert(self):
        e = rules.Episodes()
        self.assertEqual(e.step(rules.holds(scene([('close', 'in front', 'yes')]), None), 0), [])
        self.assertEqual(e.step([], .2), [])

    def test_short_miss_does_not_delay_the_alert(self):
        e, s = rules.Episodes(), scene([('close', 'in front', 'yes')])
        got = [len(e.step(rules.holds(s if i != 1 else scene(), None), i * .2)) for i in range(5)]
        self.assertEqual(sum(got[:3]), 1)

    def test_person_on_the_edge_between_front_and_left(self):
        e, n = rules.Episodes(), 0
        for i in range(300):
            s = scene([('close', 'in front' if i // 7 % 2 else 'left', 'yes')])
            n += len(e.step(rules.holds(s, None), i / 10))
        self.assertLessEqual(n, 3)

    def test_told_again_after_a_long_break_but_not_after_a_short_one(self):
        for away, times in ((5, 1), (20, 2)):
            e, n, s = rules.Episodes(), 0, scene([('close', 'left', 'yes')])
            for i in range(300):
                n += len(e.step(rules.holds(s if not 3 < i / 10 < 3 + away else scene(), None), i / 10))
            self.assertEqual(n, times, away)

    def follow(self, boxes, name='person', every=.2, score=.9):
        """Runs the boxes of one thing through the tracker and the rules, and gives back the alerts with their times, and the tracker."""
        t, e, out = Tracker(GROUPS), rules.Episodes(), []
        for i, b in enumerate(boxes):
            k = t.update([(b, name, score)] if b else [], i * every)
            out += [(round(i * every, 1), a['level'], a['title']) for a in e.step(rules.holds(rules.scene_of(k, 800, 600, NEAR), None), i * every)]
        return out, t

    def test_somebody_who_crosses_fast_gives_one_urgent_alert(self):
        out, t = self.follow([(x, 150, x + 130, 520) for x in range(-20, 780, 160)])
        self.assertEqual(t.no, 1)
        self.assertEqual([a[1] for a in out if a[1] == 'now'], ['now'])

    def test_vehicle_that_comes_closer_is_told_early(self):
        far = [30 / (3.2 - .2 * i) for i in range(15)]  # 9.6 m/s from far away: the height goes with 1 / time left
        out, _ = self.follow([(400 - 60 * h / 9, 300 - 30 * h / 9, 400 + 60 * h / 9, 300 + 45 * h / 9) for h in far], 'car')
        self.assertEqual(out[0][1:], ('now', 'Vehicle coming in front'))
        self.assertLessEqual(out[0][0], 1.6)  # at least 1.6 s before it is here

    def test_walking_towards_a_parked_vehicle_far_away_is_quiet(self):
        out, _ = self.follow([(400 - 525 / d, 280, 400 + 525 / d, 280 + 525 / d) for d in [20 - .24 * i for i in range(50)]], 'car')  # 1.2 m/s, from 20 m to 8 m
        self.assertEqual(out, [])

    def test_parked_vehicle_far_away_is_quiet(self):
        out, _ = self.follow([(300 + i % 3, 260, 380 + i % 2, 330) for i in range(50)], 'car')
        self.assertEqual(out, [])

    def test_unsure_boxes_only_carry_on(self):
        t, box = Tracker(GROUPS), (300, 200, 360, 400)
        self.assertEqual(t.update([(box, 'person', .4)], 0), [])
        t.update([(box, 'person', .8)], .2)
        self.assertEqual(len(t.update([(box, 'person', .4)], .4)), 1)
        self.assertEqual(t.no, 1)

    def test_one_pickup_is_one_vehicle(self):
        t = Tracker({'vehicles': ['car', 'truck']})
        self.assertEqual(len(t.update([((100, 200, 300, 330), 'car', .7), ((104, 196, 300, 330), 'truck', .6)], 0)), 1)

    def test_a_head_is_only_judged_when_all_of_it_is_in_the_picture(self):
        box, w = (100, 100, 300, 600), 800
        head = lambda yes, no, x=170, y=110: (yes, no, x, y, x + 60, y + 80)
        self.assertEqual(judge([head(.75, .03)], box, w), 'helmet')
        self.assertEqual(judge([head(.03, .7)], box, w), 'bare head')
        self.assertIsNone(judge([], box, w))
        self.assertIsNone(judge([head(.64, .02, y=4)], (100, 0, 300, 500), w))  # somebody close: the head ends at the top of the picture
        self.assertIsNone(judge([head(.75, .03, x=0)], (0, 100, 60, 600), w))
        self.assertIsNone(judge([head(.75, .03, x=740)], (740, 100, 800, 600), w))
        self.assertIsNone(judge([head(.6, .02)], box, w))  # a cap or dark hair looks like this
        self.assertIsNone(judge([head(.68, .3)], box, w))
        self.assertIsNone(judge([head(.05, .7), head(.75, .03, x=230)], box, w))  # two people in one box
        self.assertIsNone(judge([head(.75, .03, y=400)], box, w))  # in the hand

    def test_a_word_about_the_helmet_needs_looks_that_agree(self):
        k = next(iter(Tracker(GROUPS).update([((100, 100, 200, 500), 'person', .9)], 0)))
        for new, says in (('b', 'not clear'), ('b', 'not clear'), ('b', 'no'), ('h', 'not clear'), ('bb', 'no'), ('h', 'not clear'), ('hhhhhh', 'not clear'), ('h', 'yes')):
            k.votes.extend('helmet' if v == 'h' else 'bare head' for v in new)
            self.assertEqual(k.helmet, says, list(k.votes))

    def test_two_people_keep_their_own_helmets(self):
        t = Tracker(GROUPS)
        for i in range(12):
            a, b = (100 + 15 * i, 100, 200 + 15 * i, 500), (420, 90, 520, 510)
            for k in t.update([(a, 'person', .9), (b, 'person', .9)] if i not in (4, 5) else [(b, 'person', .9)], i * .2):
                k.votes.append('helmet' if k.box[1] == 90 else 'bare head')
        self.assertEqual(sorted(k.helmet for k in t.tracks), ['no', 'yes'])
        self.assertEqual(t.no, 2)

    def test_sight(self):
        rng, s = np.random.default_rng(1), rules.Sight()
        real = lambda: np.clip(cv2_noise(rng), 0, 255).astype(np.uint8)
        self.assertIsNone([s.why(real(), i * .2) for i in range(60)][-1])
        still = real()
        said = [s.why(np.clip(still + rng.normal(0, .5, still.shape), 0, 255).astype(np.uint8), 20 + i * .2) for i in range(60)]
        self.assertIsNone(said[20])
        self.assertEqual(said[-1], rules.HANGS)
        self.assertEqual(titles(scene(), rules.HANGS), [('look', 'Check the front camera')])
        covered = lambda: np.where(np.arange(200) < 110, 90, real()).astype(np.uint8)
        self.assertEqual([s.why(covered(), 40 + i * .2) for i in range(30)][-1], rules.PART)
        self.assertIn('dark', s.why(np.full((150, 200), 5, np.uint8), 60))

    def test_answer_for_field(self):
        a, near, ahead, none = rules.Answer(), scene([('close', 'left', 'yes')]), scene([('at middle distance', 'in front', 'yes')]), scene([('far away', 'in front', 'yes')])
        self.assertEqual([a.step(ahead) for _ in range(4)], ['none', 'none', 'slower', 'slower'])
        self.assertEqual([a.step(near) for _ in range(3)], ['slower', 'slower', 'wait'])
        self.assertEqual([a.step(none) for _ in range(2)], ['none', 'none'])
        self.assertEqual([a.step(scene(vehicles=[('far away', 'right', 'coming')])) for _ in range(3)][-1], 'slower')

    def test_getting_worse_is_told_again(self):
        e, side, front = rules.Episodes(), scene([('close', 'left', 'yes')]), scene([('close', 'in front', 'yes')])
        got = [a['level'] for t in range(4) for a in e.step(rules.holds(side, None), t)] + [a['level'] for t in (4, 4.2, 4.4) for a in e.step(rules.holds(front, None), t)]
        self.assertEqual(got, ['look', 'now'])

    def test_words(self):
        text = scene_text({'front': scene([('close', 'left', 'no')]), 'rear': scene([('close', 'in front', 'yes')])})
        self.assertIn('front camera. One person is in view. Person 1 is close, left, not wearing a helmet.', text)
        self.assertIn('rear camera. One person is in view. Person 1 is close, behind the robot, wearing a helmet.', text)
        self.assertTrue(text.endswith('The nearest is a person, close, left.'))
        self.assertIn("The robot looks back with its rear camera. This camera can't see anything now.", scene_text({'front': scene(), 'rear': None}))

    def test_rear_words(self):
        self.assertEqual(titles(scene([('close', 'in front', 'no')]), camera='rear'), [('now', 'Person close behind'), ('look', '1 person behind, no helmet')])
        self.assertEqual(titles(scene([('close', 'left', 'yes')]), camera='rear'), [('look', 'Person close at rear right')])
        self.assertEqual(titles(scene(vehicles=[('far away', 'in front', 'coming')]), camera='rear'), [('now', 'Vehicle coming behind')])
        self.assertEqual(titles(scene(), rules.STOPPED, 'rear'), [('now', "Rear camera isn't watched")])

    def test_box_colours_follow_the_warnings(self):
        at = lambda near, where, coming=False: dict(how_near=near, where=where, coming=coming)
        self.assertEqual([rules.level('people', at(*x)) for x in (('close', 'in front'), ('close', 'left'), ('at middle distance', 'in front'))], ['now', 'look', None])
        self.assertEqual([rules.level('vehicles', at(*x)) for x in (('far away', 'left', True), ('close', 'right'))], ['now', 'look'])
        self.assertEqual(rules.level('animals', at('close', 'in front')), 'look')

    def test_care(self):
        ahead, dog = scene([('at middle distance', 'in front', 'yes')]), scene(animals=[dict(kind='dog', how_near='close', where='left', helmet='not clear')])
        self.assertEqual([care(x) for x in ({'front': ahead}, {'rear': ahead}, {'front': dog}, {'front': None, 'rear': scene(vehicles=[('close', 'right')])}, {'front': scene([('far away', 'in front', 'yes')])})], [1, 0, 2, 2, 0])
        self.assertIn('One animal is in view. Animal 1 is a dog, close, left. The nearest is an animal, close, left.', scene_text({'front': dog}))

    def hub(self, front, rear):
        """The main program as if both cameras had just told it something. A camera without words isn't watched."""
        with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'config.json')) as f:
            h = Hub(json.load(f))
        for c, r in zip(h.cameras.values(), (front, rear)):
            if r is not None:
                c.watch('Field', PICTURES)
                r = dict(r)
                c.ready, c.since, c.heard = True, 0, time.monotonic() - r.pop('silent', 0)
                c.newest = dict(dict(n=1, t=time.monotonic(), size=[800, 600], why=None, warnings=[], scene=EMPTY, said='none', boxes=[]), **r)
        return h

    def test_go_on_is_only_shown_when_all_is_well(self):
        red, yellow, beside = ([{'level': level, 'title': title, 'more': ''}] for level, title in (('now', ''), ('look', ''), ('look', 'Person close on the left')))
        dog = lambda near: {'scene': scene(animals=[dict(kind='dog', how_near=near, where='left', helmet='not clear')])}
        box, close = [{'level': 'now'}], [{'level': 'look', 'title': 'Dog in view', 'more': 'Close'}]
        for front, rear, shown in (({}, {}, 1), ({}, None, 0), ({'warnings': yellow}, {}, 1), (None, {}, 0), ({'boxes': box}, {}, 0), ({}, {'boxes': box}, 0), ({'warnings': close}, {}, 0), ({'why': rules.PART}, {}, 0), ({}, {'why': rules.HANGS}, 0), ({}, {'warnings': red}, 0), ({'warnings': beside}, {}, 0), ({}, {'warnings': beside}, 0), ({'silent': 1.7}, {}, 0), ({}, {'silent': 1.7}, 0), ({'silent': 1.2, 't': time.monotonic() - 1.8}, {}, 1), (dog('far away'), {}, 1), ({}, {'why': 'The camera is starting', 't': None}, 0)):
            h = self.hub(front, rear)
            for text in ('Go on', 'Wait'):
                h.decider.said, h.decider.of, h.decider.wary_at = (text, .6, time.monotonic() - 1), {'front', 'rear'}, 0
                got = [h.frame(c, c.result(), None)['decision'] for c in h.cameras.values() if c.wanted()]
                starting = rear and rear.get('why') == 'The camera is starting'  # no answer at all, because it was about one camera only
                self.assertEqual([bool(d) for d in got], [bool(shown or text == 'Wait' and not starting)] * len(got), (front, rear, text))
        h = self.hub(dog('close'), {})
        h.decider.of, h.decider.about = {'front', 'rear'}, 2
        for text, shown in (('Go on', False), ('Wait', True)):
            h.decider.said = text, .6, time.monotonic() - 1
            self.assertEqual(bool(h.frame(h.cameras['rear'], h.cameras['rear'].result(), None)['decision']), shown)
        h = self.hub({}, {})
        h.decider.said, h.decider.of, front = ('Go on', .6, time.monotonic()), {'front', 'rear'}, h.cameras['front']
        self.assertIsNone(h.frame(front, dict(front.result(), boxes=box), None)['decision'])  # the picture that is sent shows somebody close, and the newest result doesn't
        h = self.hub({'scene': scene([('at middle distance', 'in front', 'yes')])}, {})
        h.decider.said, h.decider.of = ('Go on', .6, time.monotonic()), {'front', 'rear'}
        self.assertIsNone(h.frame(h.cameras['front'], h.cameras['front'].result(), None)['decision'])  # somebody has come nearer since the question

    def test_nothing_loads_while_nobody_looks(self):
        h, started = self.hub(None, None), []
        h.cfg['forget_s'] = 1
        for c in h.cameras.values():
            c.start = lambda c=c: (started.append(c.name), setattr(c, 'program', SimpleNamespace(pid=2 ** 30, is_alive=lambda: True, kill=lambda: None, join=lambda s: None)), setattr(c, 'started', time.monotonic()), setattr(c, 'ready', True))
        h.decider.start = lambda: None
        threading.Thread(target=h.run, daemon=True).start()
        time.sleep(.7)
        self.assertEqual(started, [])
        front = h.cameras['front']
        front.watch('Field', PICTURES)
        time.sleep(.7)
        self.assertEqual(started, ['front'])  # and not the rear one
        front.watch('Field', REST)
        front.hung = False
        time.sleep(1.7)
        self.assertIsNone(front.program)  # forgotten
        self.assertEqual((front.fails, front.trouble()), (0, (LOADS, False)))
        front.since -= 61
        self.assertEqual(front.trouble(), (LOADS, True))  # that takes too long
        front.watch('Field', PICTURES)
        time.sleep(.7)
        front.program.is_alive = lambda: False
        front.watch('Field', REST)
        time.sleep(.7)
        self.assertEqual((front.program, front.fails), (None, 1))
        front.again = 0
        time.sleep(.7)
        self.assertEqual(started, ['front', 'front'])  # not started again, because nobody looks

    def test_a_picture_that_waits_keeps_nobody_busy(self):
        c = self.hub({}, {}).cameras['front']
        c.shown = c.newest, b'jpg'
        self.assertEqual(c.next(0, True, .2)[1], b'jpg')
        for wrong in ({'ready': False}, {'ready': True, 'heard': time.monotonic() - 4, 'since': 0}):  # its program has ended, or hangs
            vars(c).update(wrong)
            t = time.monotonic()
            self.assertIsNone(c.next(0, True, .2)[1])
            self.assertGreater(time.monotonic() - t, .15)
        c.program = SimpleNamespace(pid=2 ** 30, kill=lambda: None, join=lambda s: None)
        c.end()
        self.assertIsNone(c.shown)

    def test_one_load_at_a_time(self):
        h, started = self.hub(None, None), []
        h.cfg['load_gap_s'] = 1
        for c in h.cameras.values():
            c.start = lambda c=c: (started.append(c.name), setattr(c, 'program', SimpleNamespace(pid=2 ** 30, is_alive=lambda: True, kill=lambda: None, join=lambda s: None)), setattr(c, 'started', time.monotonic()))
        h.decider.start = lambda: None
        threading.Thread(target=h.run, daemon=True).start()
        front, rear = h.cameras.values()
        front.watch('Field', PICTURES), rear.watch('Field', PICTURES)
        time.sleep(.7)
        self.assertEqual(started, ['front'])
        front.ready, front.heard, front.newest = True, time.monotonic(), dict(n=1, t=time.monotonic(), size=[8, 6], why=None, warnings=[], scene=EMPTY, said='none', boxes=[])
        rear.fails = 1  # its red warning doesn't let the decision model load in the pause
        time.sleep(.5)
        self.assertEqual((started, h.scenes()), (['front'], (None, 0)))
        h.decider.trying = time.monotonic()  # the decision model loads
        time.sleep(1)
        self.assertEqual(started, ['front'])
        h.decider.trying = 0
        time.sleep(.5)
        self.assertEqual(started, ['front', 'rear'])
        rear.watch('Field', REST)
        time.sleep(1.2)
        self.assertTrue(rear.program)  # a phone that was locked for a moment doesn't start the load again
        rear.gone -= 15
        time.sleep(.5)
        self.assertEqual((rear.program, rear.fails), (None, 0))  # everybody left while it was loading

    def test_the_pause_grows_with_each_failure(self):
        c, pauses = self.hub(None, None).cameras['front'], []
        for i in range(8):
            c.program, c.started = SimpleNamespace(pid=2 ** 30, kill=lambda: None, join=lambda s: None), time.monotonic() - (1000 if i == 7 else 0)
            c.end()
            pauses.append(round(c.again - time.monotonic()))
        self.assertEqual(pauses, [5, 10, 20, 40, 80, 160, 300, 5])

    def test_a_reader_on_another_computer_gets_its_first_frame(self):
        h, got = self.hub({}, {}), []
        for c in h.cameras.values():
            c.shown = c.newest, b'jpg'
        s = socket.socket()
        s.bind(('127.0.0.1', 0))
        port = s.getsockname()[1]
        s.close()
        before, slow = server.fcntl.ioctl, [40]  # how often the header is still on its way. Between two computers it always takes a moment

        def way(*a):
            slow[0] -= 1
            return (1 if slow[0] > 0 else 0).to_bytes(4, 'little')
        server.fcntl.ioctl = way
        try:
            threading.Thread(target=server.serve, args=(h, {'port': port, 'bind': '127.0.0.1', 'only_from': []}), daemon=True).start()
            time.sleep(.3)
            with urllib.request.urlopen('http://127.0.0.1:%d/live?camera=front' % port, timeout=5) as r:
                got = r.read(8)
        finally:
            server.fcntl.ioctl = before
        self.assertEqual(len(got), 8)

    def test_the_decision_model(self):
        seen, asked = [{'front': EMPTY, 'rear': EMPTY}], []
        d = Decider({'answers': {'Go on': '', 'Slow down': '', 'Wait': ''}, 'rest_s': 5}, lambda: (seen[0], time.monotonic()) if seen[0] else (None, 0))
        d.ask = lambda text: (asked.append(text), time.sleep(.3), ('Go on', .6))[2]
        d.start()
        time.sleep(.15)
        self.assertTrue(d.loads())
        time.sleep(.6)
        self.assertEqual((len(asked), d.loads()), (1, False))
        self.assertLess(time.monotonic() - d.said[2], .3)  # the same words get a new time at once, also while the model rests
        seen[0] = {'front': scene([('close', 'left', 'yes')]), 'rear': EMPTY}
        time.sleep(.7)
        self.assertEqual(len(asked), 2)  # somebody close is worth a question at once
        seen[0] = {'front': scene([('far away', 'left', 'yes')]), 'rear': EMPTY}
        time.sleep(.5)
        self.assertEqual(len(asked), 2)  # it rests
        d.wary_at = time.monotonic() - 1.6
        d.said = d.said[:2] + (d.wary_at - 1,)
        time.sleep(.5)
        self.assertEqual(len(asked), 3)  # its answer can't be shown any more

    def test_a_vehicle_that_comes_has_its_own_warning(self):
        car = lambda no, near, where, coming: dict(no=no, kind='car', how_near=near, where=where, coming=coming)
        s = lambda *cars: dict(scene(), vehicles=list(cars))
        self.assertEqual(titles(s(car(1, 'close', 'left', True), car(2, 'far away', 'right', True))), [('now', 'Vehicle coming on the right'), ('now', 'Car close on the left')])
        self.assertEqual(titles(s(car(1, 'close', 'left', False), car(2, 'far away', 'right', True))), [('now', 'Vehicle coming on the right'), ('look', 'Car close on the left')])
        self.assertEqual(titles(s(car(1, 'close', 'in front', True))), [('now', 'Vehicle coming in front')])
        got = []
        one = Eye({'close': NEAR, 'watch': GROUPS, 'detector': {'sure': .5}, 'quiet_s': 15}, 'front', SimpleNamespace(send=lambda x: got.append([w['title'] for w in x[0]['warnings']])), None)
        for i in range(30):  # one car that drives up and stops
            one.tell(None, s(car(1, 'far away' if i < 10 else 'close', 'in front', i < 15)), None, {})
            time.sleep(.05)
        self.assertEqual({tuple(x) for x in got}, {(), ('Vehicle coming in front',), ('Car close in front',)})  # never both for one car
        self.assertEqual(got[-1], ['Car close in front'])
        for i in range(12):  # another one comes while the first one stands there
            one.tell(None, s(car(1, 'close', 'left', False), car(2, 'far away', 'right', True)), None, {})
            time.sleep(.05)
        self.assertEqual(got[-1][0], 'Vehicle coming on the right')

    def test_a_detector_that_finds_nobody_is_not_trusted(self):
        eye.make, before = lambda *a, **k: lambda im, least: [], eye.make
        try:
            with self.assertRaises(RuntimeError):
                Eye({'close': NEAR, 'watch': GROUPS, 'detector': {'sure': .5, 'least': .3, 'kind': '', 'file': ''}, 'quiet_s': 15, 'cameras': {'front': {}}}, 'front', None, None).run()
        finally:
            eye.make = before

    def test_a_motorcycle_low_in_the_picture_counts(self):
        group, low = {'car': 'vehicles', 'motorcycle': 'vehicles'}, (100, 350, 300, 590)
        self.assertEqual([rules.real(name, low, 600, group, NEAR) for name in group], [False, True])

    def test_the_animal_that_is_close_is_named(self):
        self.assertEqual(rules.holds(scene(animals=[dict(kind='cow', how_near='at middle distance', where='left'), dict(kind='dog', how_near='close', where='left')]), None, 'front')[0][2:4], ('Dog in view', 'Close'))

    def test_titles_fit_on_a_small_phone(self):  # Field shows about 31 letters there
        long = max((t for camera in rules.SIDES for why in (None, rules.STOPPED, rules.PART) for side in ('in front', 'left', 'right') for coming in ((), (1,))
                    for _, t in titles(dict(scene([('close', side, 'no')] * 12, [('close', side, *coming)]), vehicles=[dict(kind='motorcycle', how_near='close', where=side, coming=bool(coming))]), why, camera)), key=len)
        self.assertLessEqual(len(long), 31, long)
        slope = np.tile(np.linspace(60, 190, 200).astype(np.uint8), (150, 1))
        blind = [rules.Sight().why(im, 0) for im in (np.full((150, 200), 5, np.uint8), np.full((150, 200), 250, np.uint8), np.full((150, 200), 90, np.uint8), slope)]
        for why in (LOADS, STARTS, rules.STOPPED, rules.HANGS, rules.PART, *blind):  # after "Not checking."
            self.assertLessEqual(len(why), 22, why)

    def test_decision_never_plays_down_a_red_warning(self):
        now = [{'front': scene()}]
        d = Decider({'answers': {'Go on': '', 'Slow down': '', 'Wait': ''}}, lambda: (now[0], 0))
        self.assertIsNone(d.answer(False))
        d.of = {'front'}
        for word, red, shown in (('Go on', False, True), ('Go on', True, False), ('Slow down', True, False), ('Wait', True, True)):
            d.said, d.wary_at = (word, .6, time.monotonic() - 3), 0
            self.assertEqual(bool(d.answer(red)), shown, (word, red))
        d.said, d.wary_at, now[0] = ('Go on', .6, time.monotonic() - 3), 0, {'front': None, 'rear': scene([('close', 'left', 'yes')])}
        self.assertIsNone(d.answer(False))
        d.about = 2
        self.assertIsNone(d.answer(False))  # the rear camera was opened since
        d.about, d.of = 0, {'front', 'rear'}
        self.assertIsNone(d.answer(False))  # somebody has come close since
        d.about = 2
        self.assertIsNone(d.answer(False))  # also when it knew that
        now[0] = {'front': scene(), 'rear': scene()}
        self.assertIsNone(d.answer(False))  # nobody is close any more, but this answer is from before that
        d.said = 'Go on', .6, time.monotonic()
        self.assertEqual(d.answer(False)['text'], 'Go on')
        d.cfg['show'] = {'Go on': 'Nobody close'}
        self.assertEqual(d.answer(False)['text'], 'Nobody close')
        d.said = 'Wait', .6, time.monotonic() - 21
        self.assertIsNone(d.answer(False))


unittest.main()
