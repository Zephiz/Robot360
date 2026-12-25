"""Checks on a made-up building. Run from workshop/: python -m unittest mapstitch.test_mapstitch"""

import contextlib
import io
import json
import os
import shutil
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import numpy as np
from scipy.spatial.transform import Rotation

from . import __main__ as cli
from . import add
from .solve import Patches, exp
from .store import CombinedMap
from .walk import FREE, UNKNOWN, WALL, StitchError, apply, read_pcd, read_walk, thin, write_grid, write_pcd

# Upright walls as x1, y1, x2, y2. An L-shaped ring of corridors with uneven rooms.
WALLS = [
    (0, 0, 0, -1), (0, -1, 9, -1), (9, -1, 9, 0), (9, 0, 24, 0), (24, 0, 24, 5), (24, 5, 26, 5), (26, 5, 26, 18), (26, 18, 12, 18), (12, 18, 12, 20), (12, 20, 0, 20), (0, 20, 0, 11), (0, 11, -2, 11), (-2, 11, -2, 6),
    (-2, 6, 0, 6), (0, 6, 0, 0), (3, 3, 8, 3), (8, 3, 8, 6), (8, 6, 10, 6), (10, 6, 10, 3), (10, 3, 17, 3), (17, 3, 17, 4), (17, 4, 21, 4), (21, 4, 21, 15),
    (21, 15, 7, 15), (7, 15, 7, 13), (7, 13, 3, 13), (3, 13, 3, 3),
]
BOX = [(5, 0.7, 5.7, 0.7), (5.7, 0.7, 5.7, 1.4), (5.7, 1.4, 5, 1.4), (5, 1.4, 5, 0.7)]
FAR = [(0, 0, 9, 0), (9, 0, 9, 4), (9, 4, 5, 4), (5, 4, 5, 9), (5, 9, 0, 9), (0, 9, 0, 0)]
TOP = 2.6


def scan(position, walls, rng):
    turn, tilt = np.meshgrid(np.radians(np.arange(0, 360, 1.0)), np.radians(np.linspace(-40, 40, 26)))
    rays = np.c_[(np.cos(tilt) * np.cos(turn)).ravel(), (np.cos(tilt) * np.sin(turn)).ravel(), np.sin(tilt).ravel()]
    with np.errstate(divide='ignore', invalid='ignore'):
        reach = np.where(rays[:, 2] < 0, -position[2] / rays[:, 2], (TOP - position[2]) / rays[:, 2])
        reach[~np.isfinite(reach)] = 40
        for x1, y1, x2, y2 in walls:
            along, start = np.array([x2 - x1, y2 - y1]), np.array([x1, y1]) - position[:2]
            cross = rays[:, 0] * along[1] - rays[:, 1] * along[0]
            distance = (start[0] * along[1] - start[1] * along[0]) / cross
            part = (start[0] * rays[:, 1] - start[1] * rays[:, 0]) / cross
            height = position[2] + distance * rays[:, 2]
            low = 1.4 if (x1, y1, x2, y2) in BOX else TOP
            reach = np.where((distance > 0) & (part >= 0) & (part <= 1) & (height < low) & (distance < reach), distance, reach)
    keep = reach < 25
    return rays[keep] * (reach[keep] + rng.normal(0, 0.008, keep.sum()))[:, None]


def record(folder, route, walls, start, drift=0.0, when=1000.0, seed=0):
    """Save a walk the way the M20 does, in its own axes and with a slowly growing tilt and turn."""
    rng, route = np.random.default_rng(seed), np.array(route, float)
    points = [route[0]]
    for a, b in zip(route, route[1:]):
        points += [a + (b - a) * t for t in np.linspace(0, 1, int(np.linalg.norm(b - a) / 0.8) + 1)[1:]]
    session = folder / '.sessions' / 'session_0'
    (session / 'lidar_cloud').mkdir(parents=True)
    own = np.linalg.inv(start)
    lines, imu, cloud, saved, last = [], [], [], None, None
    for index, spot in enumerate(points):
        true = np.eye(4)
        true[:3, 3] = *spot, 0.6
        step = np.r_[np.radians([0.04, 0.02, 0.05]) * drift, 0, 0, 0]
        saved = own @ true if index == 0 else saved @ np.linalg.inv(last) @ true @ exp(step)
        last = true
        hits = scan(true[:3, 3], walls, rng)
        write_pcd(session / 'lidar_cloud' / f'{index}.pcd', [np.c_[hits, np.ones(len(hits))]])
        cloud.append(apply(saved, hits))
        lines.append(f'{when + index} ' + ' '.join(f'{v:.9f}' for v in (*saved[:3, 3], *Rotation.from_matrix(saved[:3, :3]).as_quat())))
        imu.append(f'{index} 0 0 0 1')
    cloud = thin(np.vstack(cloud), 0.05)
    write_pcd(folder / 'full_cloud.pcd', [np.c_[cloud, np.ones(len(cloud))]])
    (session / 'poses.txt').write_text('\n'.join(lines) + '\n')
    (session / 'imu_quat.txt').write_text('\n'.join(imu) + '\n')
    low = np.floor(cloud[:, :2].min(0) * 10) / 10 - 0.2
    image = np.full(np.ceil((cloud[:, 1::-1].max(0) - low[::-1]) * 10).astype(int) + 3, UNKNOWN, np.uint8)
    for value, part in ((FREE, cloud[cloud[:, 2] < cloud[:, 2].min() + 0.3]), (WALL, cloud[abs(cloud[:, 2] - lines_height(lines)) < 0.3])):
        cells = np.floor((part[:, :2] - low) * 10).astype(int)
        image[cells[:, 1], cells[:, 0]] = value
    write_grid(folder, image, low)
    return np.array(points)


def lines_height(lines):
    return np.median([float(line.split()[3]) for line in lines])


def run(*words):
    out, before = io.StringIO(), sys.argv
    sys.argv = ['mapstitch', *map(str, words)]
    try:
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
            code = cli.main()
    finally:
        sys.argv = before
    return code, out.getvalue()


class AddSection(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.root = Path(tempfile.mkdtemp())
        cls.start = np.eye(4)
        cls.start[:3, :3] = Rotation.from_euler('z', 100, degrees=True).as_matrix()
        cls.start[:3, 3] = 23, 6, 0
        cls.first, cls.second = cls.root / 'first', cls.root / 'second'
        record(cls.first, [(1.5, 9), (1.5, 1.8), (12, 1.8), (22.5, 1.8), (22.5, 7)], WALLS + BOX, np.eye(4), seed=1)
        cls.route = record(cls.second, [(20, 1.6), (22.7, 2), (23, 16.5), (12, 16.5), (1.5, 16.5), (1.5, 2), (8, 1.7)],
                           WALLS, cls.start, 1.0, 5000.0, 2)
        record(cls.root / 'elsewhere', [(1.5, 1.5), (7.5, 1.5), (2.5, 2), (2.5, 7.5), (1.2, 4)], FAR, np.eye(4), when=6000.0, seed=3)
        shutil.copytree(cls.first, cls.root / 'renamed')
        cls.map = cls.root / 'map'
        cls.created = run('new', cls.map, cls.first)
        cls.before = (cls.map / 'revisions' / '0001' / 'stitched.pcd').read_bytes()
        cls.added = run('add', cls.map, cls.second)
        cls.links = json.loads((cls.map / 'revisions' / '0002' / 'recipe.json').read_text())['checks']['links']

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.root)

    def test_joins_and_straightens_the_new_walk(self):
        self.assertEqual(self.created[0], 0, self.created[1])
        self.assertEqual(self.added[0], 0, self.added[1])
        sections, _ = CombinedMap(self.map).load(2)
        error = np.linalg.norm(sections[1].poses()[:, :2, 3] - self.route, axis=1)
        self.assertLess(error.max(), 0.12)

    def test_existing_map_does_not_move(self):
        sections, _ = CombinedMap(self.map).load(2)
        old = read_pcd(self.map / 'revisions' / '0001' / 'stitched.pcd')
        new = read_pcd(self.map / 'revisions' / '0002' / 'stitched.pcd')
        kept = sections[0].kept
        np.testing.assert_array_equal(new[: kept.sum()], old[kept])
        self.assertEqual((self.map / 'revisions' / '0001' / 'stitched.pcd').read_bytes(), self.before)

    def test_finds_only_the_box_that_is_gone_and_waits_for_approval(self):
        copy = self.copy()
        sections, removed = CombinedMap(copy).load(2)
        self.assertEqual([item['waiting'] for item in removed], [True])
        self.assertTrue(sections[0].kept.all())
        self.assertIn('R0001', run('show', copy)[1])
        self.assertEqual(run('remove', copy, 'R0009')[0], 1)
        self.assertEqual(run('remove', copy, '--all')[0], 0)
        sections, removed = CombinedMap(copy).load()
        self.assertNotIn('waiting', removed[0])
        gone = sections[0].points[~sections[0].kept]
        self.assertGreater(len(gone), 0)
        self.assertTrue(((gone[:, :2] > [4.9, 0.6]) & (gone[:, :2] < [5.8, 1.5])).all())
        self.assertEqual(run('remove', copy, '--all')[0], 1)

    def test_removals_can_be_approved_on_a_draft(self):
        copy = self.copy()
        self.assertEqual(run('use', copy, 1)[0], 0)
        code, text = run('--json', 'remove', copy, 'R0001', '--revision', 2)
        self.assertEqual((code, json.loads(text.splitlines()[-1])), (0, {'result': {'revision': 3}}))
        store = CombinedMap(copy)
        self.assertEqual((store.recipe()['based_on'], store.recipe()['checks']['verdict']), (1, 'good'))
        self.assertFalse(store.load()[0][0].kept.all())

    def test_a_damaged_revision_is_made_again(self):
        for name in ('stitched.pcd', 'occ_grid.pgm', '.sessions/session_1/poses.txt'):
            copy = self.copy()
            path = copy / 'revisions' / '0002' / name
            whole = path.read_bytes()
            path.write_bytes(whole[:-9])
            self.assertEqual(run('use', copy, 2)[0], 1)
            code, text = run('rebuild', copy, 2)
            self.assertEqual(code, 0, text)
            self.assertEqual(path.read_bytes(), whole)
            self.assertEqual(run('use', copy, 2)[0], 0)
        self.assertIn('not damaged', run('rebuild', copy, 2)[1])
        self.assertEqual(sorted(p.name for p in (copy / 'revisions').iterdir()), ['0001', '0002'])
        (copy / 'revisions' / '0002' / 'recipe.json').write_text('{}')
        self.assertEqual(run('rebuild', copy, 2)[0], 1)

    def test_reports_each_step_to_another_program(self):
        copy = self.copy()
        self.assertEqual(run('use', copy, 1)[0], 0)
        shutil.copytree(self.second, self.root / 'json' / 'second')
        fresh = self.root / 'json' / 'map'
        self.assertEqual(run('new', fresh, self.first)[0], 0)
        code, text = run('--json', 'add', fresh, self.root / 'json' / 'second')
        self.assertEqual(code, 0, text)
        rows = [json.loads(line) for line in text.splitlines()]
        steps = list(dict.fromkeys(row['step'] for row in rows if 'step' in row))
        self.assertEqual(steps, ['place', 'match', 'check', 'gone', 'save'])
        self.assertEqual((rows[-1]['result']['verdict'], rows[-1]['result']['revision']), ('good', 2))
        code, text = run('--json', 'use', fresh, 9)
        self.assertEqual((code, json.loads(text)), (1, {'error': 'There is no revision 9.'}))

    def test_keeps_only_a_few_pieces_ready(self):
        walk = read_walk(self.second)
        few, all_of_them = Patches(walk, 2), Patches(walk, 99)
        for index in (0, 1, 2, 0):
            # The order of the points depends on which thread finished first.
            np.testing.assert_allclose(np.sort(few[index].points, axis=0), np.sort(all_of_them[index].points, axis=0), atol=1e-6)
        self.assertEqual(list(few.ready), [2, 0])

    def test_same_walk_is_added_once(self):
        folders = sorted(p.name for p in (self.map / 'revisions').iterdir())
        for name in ('second', 'renamed'):
            code, text = run('add', self.map, self.root / name)
            self.assertEqual(code, 0)
            self.assertIn('already in this map', text)
        self.assertEqual(sorted(p.name for p in (self.map / 'revisions').iterdir()), folders)

    def test_a_different_walk_with_a_used_name_is_refused(self):
        other = self.root / 'other' / 'second'
        shutil.copytree(self.root / 'elsewhere', other)
        code, text = run('add', self.map, other)
        self.assertEqual(code, 1)
        self.assertIn('Rename', text)

    def test_a_walk_from_somewhere_else_warns_and_waits_for_an_answer(self):
        copy = self.copy()
        before = {path: path.read_bytes() for path in (copy / 'revisions').rglob('*') if path.is_file()}
        code, text = run('add', copy, self.root / 'elsewhere', '--accept-weak')
        self.assertEqual(code, 3, text)
        self.assertIn('Result: poor', text)
        self.assertIn('Warning: this walk may be in the wrong place on the map.', text)
        # No answer, or a no: the accepted map is the same as before
        store = CombinedMap(copy)
        self.assertEqual(store.info['current'], 2)
        self.assertEqual([item['accepted'] for item in store.info['revisions']], [True, True, False])
        self.assertEqual({path: path.read_bytes() for path in before}, before)
        # Nothing is said to be gone by a walk that may be in the wrong place
        self.assertEqual(len(store.recipe(3)['removed']), len(store.recipe(2)['removed']))
        # A yes, and back again
        self.assertEqual(run('use', copy, 3)[0], 0)
        self.assertEqual(len(CombinedMap(copy).load()[0]), 3)
        self.assertEqual(run('use', copy, 2)[0], 0)
        self.assertEqual(len(CombinedMap(copy).load()[0]), 2)
        self.assertEqual({path: path.read_bytes() for path in before}, before)

    def test_a_walk_without_any_match_still_gets_a_place_to_look_at(self):
        copy = self.copy()
        self.assertEqual(run('use', copy, 1)[0], 0)
        with mock.patch('mapstitch.add.map_links', lambda *args: []):
            code, text = run('add', copy, self.root / 'elsewhere')
        self.assertEqual(code, 3, text)
        self.assertIn('Its place is only a guess.', text)
        self.assertEqual(CombinedMap(copy).info['current'], 1)

    def test_a_part_behind_broken_tracking_is_a_warning(self):
        sections, walk = CombinedMap(self.map).load(1)[0], read_walk(self.second)
        middle = len(walk.centres) // 2
        walk.breaks = [middle]
        real = add.map_links
        with (
            mock.patch('mapstitch.add.map_links', lambda *args: [k for k in real(*args) if k['piece'] <= middle]),
            mock.patch('mapstitch.add.inner_links', lambda *args: []),
        ):
            pieces, report = add.fit(sections, walk, say=lambda step, text: None)
        self.assertEqual(report['verdict'], 'poor')
        self.assertTrue(any('Tracking broke' in reason for reason in report['reasons']))
        self.assertIsNone(report['expected_error_cm'])
        self.assertTrue(np.isfinite(pieces).all())

    def test_too_few_walls_is_a_warning(self):
        sections, walk = CombinedMap(self.map).load(1)[0], read_walk(self.second)
        with mock.patch('mapstitch.match.FEW', 10 ** 9):
            _, report = add.fit(sections, walk, say=lambda step, text: None)
        self.assertEqual((report['verdict'], report['reasons']), ('poor', ['There are too few walls to be sure of the place.']))

    def test_goes_back_and_restores(self):
        copy = self.copy()
        self.assertEqual(run('remove', copy, 'R0001')[0], 0)
        self.assertFalse(CombinedMap(copy).load()[0][0].kept.all())
        self.assertEqual(run('restore', copy, 'R0001')[0], 0)
        store = CombinedMap(copy)
        self.assertEqual(store.info['current'], 4)
        self.assertTrue(store.load()[0][0].kept.all())
        self.assertEqual(run('use', copy, 1)[0], 0)
        self.assertEqual(len(CombinedMap(copy).load()[0]), 1)
        self.assertTrue((copy / 'revisions' / '0004').exists())
        self.assertEqual(run('use', copy, 9)[0], 1)

    def copy(self):
        copy = Path(tempfile.mkdtemp(dir=self.root)) / 'map'
        shutil.copytree(self.map, copy)
        return copy

    def damaged(self, name, change):
        """A copy of the map with one file changed. The next command must refuse it and leave map.json alone."""
        copy = self.copy()
        change(copy / name)
        return copy, (copy / 'map.json').read_bytes()

    def test_a_missing_or_changed_original_is_noticed(self):
        def flip(path):
            data = bytearray(path.read_bytes())
            data[-20] ^= 1
            path.write_bytes(data)

        def move(path):
            lines = path.read_text().splitlines()
            values = lines[3].split()
            lines[3] = ' '.join([values[0], str(float(values[1]) + 5), *values[2:]])
            path.write_text('\n'.join(lines) + '\n')

        session = 'walks/second/.sessions/session_0/'
        for name, change in (
            ('walks/first/full_cloud.pcd', flip), ('walks/first/occ_grid.pgm', flip), ('walks/first/.sessions/session_0/poses.txt', move),
            (session + 'lidar_cloud/3.pcd', flip), ('walks/second/full_cloud.pcd', Path.unlink), (session + 'poses.txt', Path.unlink),
            (session + 'lidar_cloud/3.pcd', Path.unlink), ('revisions/0002/recipe.json', flip),
        ):
            with self.subTest(name=name, change=change.__name__):
                copy, info = self.damaged(name, change)
                code, text = run('restore', copy, 'R0001')
                self.assertEqual(code, 1, text)
                self.assertIn(name.rsplit('/', 1)[1], text)
                self.assertEqual((copy / 'map.json').read_bytes(), info)

    def test_a_damaged_older_revision_is_not_used(self):
        for name in ('stitched.pcd', 'occ_grid.pgm', 'recipe.json'):
            for change in (lambda path: path.write_bytes(b''), Path.unlink):
                copy, info = self.damaged(f'revisions/0001/{name}', change)
                code, text = run('use', copy, 1)
                self.assertEqual(code, 1, text)
                self.assertIn(name, text)
                self.assertEqual((copy / 'map.json').read_bytes(), info)

    def test_a_map_from_the_first_version_still_opens(self):
        copy, _ = self.damaged('map.json', lambda path: None)
        info = json.loads((copy / 'map.json').read_text())
        for item in info['revisions']:
            del item['recipe_sha256']
            path = copy / 'revisions' / f'{item["number"]:04d}' / 'recipe.json'
            recipe = json.loads(path.read_text())
            del recipe['files']
            for record in (*recipe['sections'], *recipe['removed']):
                record.pop('files', None)
                record.pop('sha256', None)
            path.write_text(json.dumps(recipe))
        (copy / 'map.json').write_text(json.dumps(info))
        self.assertEqual(run('use', copy, 1)[0], 0)
        self.assertEqual(run('use', copy, 2)[0], 0)
        self.assertEqual(run('remove', copy, 'R0001')[0], 0)

    def test_a_changed_removal_is_noticed(self):
        copy = self.copy()
        self.assertEqual(run('remove', copy, 'R0001')[0], 0)
        (copy / 'removals' / 'R0001.npy').write_bytes(b'')
        code, text = run('restore', copy, 'R0001')
        self.assertEqual(code, 1, text)
        self.assertIn('R0001.npy', text)

    def test_an_interrupted_save_does_not_block_the_next_one(self):
        # Stop at every step that puts a file or folder in place, then try the same command again.
        replace, stopped = os.replace, 0
        for step in range(1, 9):
            copy, _ = self.damaged('map.json', lambda path: None)
            count = 0

            def stop(source, target):
                nonlocal count
                count += 1
                if count == step:
                    raise KeyboardInterrupt
                replace(source, target)

            with mock.patch('os.replace', stop):
                try:
                    run('restore', copy, 'R0001')
                    break
                except KeyboardInterrupt:
                    stopped += 1
            store = CombinedMap(copy)
            self.assertEqual(store.info['current'], 2)
            self.assertEqual(len(store.load()[0]), 2)
            self.assertEqual(run('restore', copy, 'R0001')[0], 0)
            self.assertTrue(CombinedMap(copy).load()[0][0].kept.all())
        self.assertEqual(stopped, 4)

    def test_a_few_matches_on_a_long_walk_are_not_good(self):
        report = json.loads((self.map / 'revisions' / '0002' / 'recipe.json').read_text())['checks']
        self.assertEqual(add.verdict(report), ('good', []))
        self.assertEqual(add.verdict(dict(report, matched_pieces=4, matched_share=4 / 114))[0], 'poor')
        self.assertEqual(add.verdict(dict(report, matched_pieces=20, matched_share=20 / 114))[0], 'weak')
        self.assertEqual(add.verdict(dict(report, expected_error_cm=150))[0], 'weak')

    def test_a_wrong_match_does_not_count(self):
        sections, _ = CombinedMap(self.map).load(1)
        real = add.map_links

        def with_mistake(*args):
            links = real(*args)
            links[-1] = dict(links[-1], measured=exp(np.array([0, 0, 0, 0.5, 0, 0])) @ links[-1]['measured'])
            return links

        with mock.patch('mapstitch.add.map_links', with_mistake):
            pieces, report = add.fit(sections, read_walk(self.second), say=lambda step, text: None)
        self.assertEqual(report['dropped_matches'], 1)
        self.assertEqual(report['links'] + 1, self.links)

    def test_refuses_a_combined_map_as_a_walk(self):
        copy = self.root / 'export'
        shutil.copytree(self.first, copy)
        (copy / 'alignment.json').write_text('{}')
        with self.assertRaises(StitchError):
            read_walk(copy)


if __name__ == '__main__':
    unittest.main()
