"""Checks of the fixed rules, without a camera or a model: python3 test_rules.py"""
import os
import sys
import time
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'watch'))
import numpy as np

import rules
from decide import Decider
from eye import Lateness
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
        self.assertEqual(out[0][1:], ('now', 'Vehicle coming closer in front'))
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
        self.assertIn("The robot looks back with its rear camera. This camera can't see anything now.", scene_text({'front': scene(), 'rear': None}))

    def test_rear_words(self):
        self.assertEqual(titles(scene([('close', 'in front', 'no')]), camera='rear'), [('now', 'Person close behind'), ('look', '1 person without a helmet behind')])
        self.assertEqual(titles(scene([('close', 'left', 'yes')]), camera='rear'), [('look', 'Person close behind, left in the picture')])
        self.assertEqual(titles(scene(vehicles=[('far away', 'in front', 'coming')]), camera='rear'), [('now', 'Vehicle coming closer behind')])
        self.assertEqual(titles(scene(), rules.STOPPED, 'rear'), [('now', "Rear camera isn't watched")])

    def test_decision_never_plays_down_a_red_warning(self):
        now = [{'front': scene()}]
        d = Decider({'answers': {'Go on': '', 'Slow down': '', 'Wait': ''}}, lambda: (now[0], 0))
        self.assertIsNone(d.answer(False))
        for word, red, shown in (('Go on', False, True), ('Go on', True, False), ('Slow down', True, False), ('Wait', True, True)):
            d.said = word, .6, time.monotonic() - 3
            self.assertEqual(bool(d.answer(red)), shown, (word, red))
        d.said, now[0] = ('Go on', .6, time.monotonic() - 3), {'front': None, 'rear': scene([('close', 'left', 'yes')])}
        self.assertIsNone(d.answer(False))  # somebody has come close since
        d.about = 2
        self.assertEqual(d.answer(False)['text'], 'Go on')  # it knew that, so its mistake may be seen
        d.said = 'Wait', .6, time.monotonic() - 21
        self.assertIsNone(d.answer(False))


unittest.main()
