"""Checks of the fixed rules, without a camera or a model: python3 test_rules.py"""
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'watch'))
import rules
from words import scene_text

NEAR = {'person_height': .45, 'person_feet': .7, 'vehicle_height': .4, 'vehicle_bottom': .72}


def scene(people=(), vehicles=(), animals=()):
    return {'people': [dict(how_near=n, where=w, helmet=h) for n, w, h in people],
            'vehicles': [dict(kind='car', how_near=n, where=w) for n, w in vehicles], 'animals': list(animals)}


titles = lambda s, why=None: [(r[1], r[2]) for r in rules.holds(s, why)]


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

    def test_blind_camera_says_only_that(self):
        self.assertEqual(titles(scene([('close', 'in front', 'no')]), 'The picture is dark'), [('now', "Camera can't see")])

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

    def test_getting_worse_is_told_again(self):
        e, side, front = rules.Episodes(), scene([('close', 'left', 'yes')]), scene([('close', 'in front', 'yes')])
        got = [a['level'] for t in range(4) for a in e.step(rules.holds(side, None), t)] + [a['level'] for a in e.step(rules.holds(front, None), 4)]
        self.assertEqual(got, ['look', 'now'])

    def test_words(self):
        self.assertIn('Person 1 is close, left, not wearing a helmet.', scene_text(scene([('close', 'left', 'no')])))


unittest.main()
