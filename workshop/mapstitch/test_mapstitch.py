"""Checks on a made-up building. Run from workshop/: python -m unittest mapstitch.test_mapstitch"""

import contextlib
import io
import shutil
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np
from scipy.spatial.transform import Rotation

from . import __main__ as cli
from .solve import exp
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

    def test_removes_only_the_box_that_is_gone(self):
        sections, removed = CombinedMap(self.map).load(2)
        self.assertEqual(len(removed), 1, removed)
        gone = sections[0].points[~sections[0].kept]
        self.assertTrue(((gone[:, :2] > [4.9, 0.6]) & (gone[:, :2] < [5.8, 1.5])).all())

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

    def test_rejects_a_walk_from_somewhere_else(self):
        info = (self.map / 'map.json').read_bytes()
        code, text = run('add', self.map, self.root / 'elsewhere')
        self.assertEqual(code, 2, text)
        self.assertEqual((self.map / 'map.json').read_bytes(), info)

    def test_goes_back_and_restores(self):
        copy = self.root / 'copy'
        shutil.copytree(self.map, copy)
        self.assertEqual(run('restore', copy, 'R0001')[0], 0)
        store = CombinedMap(copy)
        self.assertEqual(store.info['current'], 3)
        self.assertTrue(store.load()[0][0].kept.all())
        self.assertEqual(run('use', copy, 1)[0], 0)
        self.assertEqual(len(CombinedMap(copy).load()[0]), 1)
        self.assertTrue((copy / 'revisions' / '0003').exists())
        self.assertEqual(run('use', copy, 9)[0], 1)

    def test_changed_originals_are_noticed(self):
        copy = self.root / 'changed'
        shutil.copytree(self.map, copy)
        path = copy / 'walks' / 'first' / 'full_cloud.pcd'
        data = bytearray(path.read_bytes())
        data[-20] ^= 1
        path.write_bytes(data)
        with self.assertRaises(StitchError):
            CombinedMap(copy).load()

    def test_refuses_a_combined_map_as_a_walk(self):
        copy = self.root / 'export'
        shutil.copytree(self.first, copy)
        (copy / 'alignment.json').write_text('{}')
        with self.assertRaises(StitchError):
            read_walk(copy)


if __name__ == '__main__':
    unittest.main()
