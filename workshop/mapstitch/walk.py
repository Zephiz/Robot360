"""Read a saved M20 map folder (one walk) and write clouds and floor grids."""

from __future__ import annotations

import ast
import hashlib
import os
import re
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np
from scipy.spatial import cKDTree
from scipy.spatial.transform import Rotation

UNKNOWN, WALL, FREE = 128, 0, 255
PIECE_LENGTH = 2.5  # metres walked per piece
MAX_PIECES = 120  # longer walks get longer pieces
PIECE_RANGE = 25.0  # metres of cloud per piece when a walk has no separate scans
BLEND_RANGE = 12.0  # and how far such a piece decides where points go
JUMP = 2.0  # a larger step between two saved positions means tracking broke
CORES = len(os.sched_getaffinity(0)) if hasattr(os, 'sched_getaffinity') else os.cpu_count() or 1
THREADS = min(4, CORES)


class StitchError(Exception):
    """A problem the operator can act on."""


def sha256(path):
    digest = hashlib.sha256()
    with open(path, 'rb') as handle:
        for block in iter(lambda: handle.read(1 << 20), b''):
            digest.update(block)
    return digest.hexdigest()


def apply(transform, points):
    return points @ transform[:3, :3].T + transform[:3, 3]


def read_pcd(path):
    """Return the x, y, z and intensity columns of a binary PCD file as float32."""
    data = Path(path).read_bytes()
    end = data.find(b'DATA binary\n')
    if end < 0:
        raise StitchError(f'{path} is not a binary PCD file.')
    header = dict(
        line.split(None, 1) for line in data[:end].decode('ascii', 'replace').splitlines() if ' ' in line and line[0] != '#'
    )
    names, count = header['FIELDS'].split(), int(header['POINTS'])
    if set(header['SIZE'].split()) != {'4'} or set(header['TYPE'].split()) != {'F'} or set(header['COUNT'].split()) != {'1'}:
        raise StitchError(f'{path} has a point layout this tool does not know.')
    if len(data) - end - 12 < 4 * count * len(names):
        raise StitchError(f'{path} is cut short. Copy it again.')
    table = np.frombuffer(data, '<f4', count * len(names), end + 12).reshape(count, len(names))
    out = np.zeros((count, 4), '<f4')
    for column, name in enumerate(('x', 'y', 'z', 'intensity')):
        if name in names:
            out[:, column] = table[:, names.index(name)]
        elif column < 3:
            raise StitchError(f'{path} has no {name} values.')
    return out


def write_pcd(path, clouds):
    count = sum(map(len, clouds))
    header = (
        '# .PCD v0.7 - Point Cloud Data file format\nVERSION 0.7\nFIELDS x y z intensity\nSIZE 4 4 4 4\n'
        f'TYPE F F F F\nCOUNT 1 1 1 1\nWIDTH {count}\nHEIGHT 1\nVIEWPOINT 0 0 0 1 0 0 0\nPOINTS {count}\nDATA binary\n'
    )
    with open(path, 'wb') as handle:
        handle.write(header.encode())
        for cloud in clouds:
            handle.write(cloud.astype('<f4').tobytes())


def read_grid(folder):
    """Return the floor grid with row 0 at the lowest y, and its lower-left corner."""
    data = (folder / 'occ_grid.pgm').read_bytes()
    match = re.match(rb'P5\s+(?:#[^\n]*\n\s*)*(\d+)\s+(\d+)\s+(\d+)\s', data)
    if not match:
        raise StitchError(f'{folder / "occ_grid.pgm"} is not a floor grid this tool can read.')
    width, height = int(match[1]), int(match[2])
    image = np.frombuffer(data, np.uint8, width * height, match.end()).reshape(height, width)[::-1]
    text = (folder / 'occ_grid.yaml').read_text()
    if abs(float(re.search(r'resolution:\s*(\S+)', text)[1]) - 0.1) > 1e-6:
        raise StitchError('The floor grid must use 10 cm cells.')
    return image, np.array(ast.literal_eval(re.search(r'origin:\s*(\[.*?\])', text)[1])[:2], float)


def write_grid(folder, image, origin):
    rows, columns = image.shape
    (folder / 'occ_grid.pgm').write_bytes(b'P5\n%d %d\n255\n' % (columns, rows) + image[::-1].tobytes())
    (folder / 'occ_grid.yaml').write_text(
        f'image: occ_grid.pgm\nresolution: 0.1\norigin: [{origin[0]:.1f}, {origin[1]:.1f}, 0.0]\n'
        'negate: 0\noccupied_thresh: 0.65\nfree_thresh: 0.196\n',
        newline='\n',
    )


def thin(points, size):
    """Keep one original point per cube."""
    keys = np.floor(points / size).astype(np.int64)
    keys -= keys.min(0)
    span = keys.max(0) + 1
    _, first = np.unique((keys[:, 0] * span[1] + keys[:, 1]) * span[2] + keys[:, 2], return_index=True)
    return points[np.sort(first)]


def surfaces(points, neighbours=12):
    """Return a search tree, unit normals and a flatness value (0 is a perfect plane)."""
    tree = cKDTree(points)
    _, index = tree.query(points, min(neighbours, len(points)), workers=-1)
    normals, flat = np.empty((len(points), 3)), np.empty(len(points))
    for start in range(0, len(points), 200_000):  # a whole site at once would need gigabytes
        part = slice(start, start + 200_000)
        near = points[index[part]]
        near = near - near.mean(1, keepdims=True)
        values, vectors = np.linalg.eigh(np.einsum('nki,nkj->nij', near, near))
        normals[part], flat[part] = vectors[:, :, 0], values[:, 0] / np.maximum(values.sum(1), 1e-12)
    return tree, normals, flat


@dataclass
class Walk:
    folder: Path
    name: str
    cloud: np.ndarray
    times: np.ndarray
    poses: np.ndarray  # n x 4 x 4
    pose_lines: list
    up: np.ndarray | None  # measured up direction per pose, in walk axes
    gps: np.ndarray | None  # index, east, north
    scans: list  # paths, empty when the folder has none
    groups: list = field(default_factory=list)  # pose indices of each piece
    breaks: list = field(default_factory=list)  # pieces after which tracking broke

    @property
    def centres(self):
        return np.array([self.poses[group, :3, 3].mean(0) for group in self.groups])

    def scan(self, index):
        points = read_pcd(self.scans[index])[:, :3].astype(float)
        return apply(self.poses[index], points[np.isfinite(points).all(1)])

    def piece_cloud(self, index):
        if self.scans:
            return np.vstack([self.scan(i) for i in self.groups[index]])
        points = self.cloud[:, :3]
        near = np.linalg.norm(points[:, :2] - self.centres[index][:2], axis=1) < PIECE_RANGE
        return points[near].astype(float)


def session_folder(folder):
    inner = folder / '.sessions' / 'session_0'
    return inner if (inner / 'poses.txt').exists() else folder


def read_walk(folder):
    folder = Path(folder)
    session = session_folder(folder)
    for path in (folder / 'full_cloud.pcd', folder / 'occ_grid.pgm', folder / 'occ_grid.yaml', session / 'poses.txt'):
        if not path.exists():
            raise StitchError(f'{folder.name} has no {path.name}. Choose the original map folder of one walk.')
    if (folder / 'alignment.json').exists():
        raise StitchError(f'{folder.name} is already a combined map. Add the original walk instead.')
    cloud = read_pcd(folder / 'full_cloud.pcd')
    if not np.isfinite(cloud[:, :3]).all():
        raise StitchError(f'{folder.name} contains broken points.')
    lines = [line for line in (session / 'poses.txt').read_text().splitlines() if line.strip()]
    table = np.array([line.split() for line in lines], float)
    if len(table) < 6 or table.shape[1] != 8:
        raise StitchError(f'{folder.name} has too few saved positions.')
    poses = np.tile(np.eye(4), (len(table), 1, 1))
    poses[:, :3, :3] = Rotation.from_quat(table[:, 4:]).as_matrix()
    poses[:, :3, 3] = table[:, 1:4]
    scans = [session / 'lidar_cloud' / f'{i}.pcd' for i in range(len(table))]
    scans = scans if all(path.exists() for path in scans) else []
    up = None
    if (session / 'imu_quat.txt').exists():
        imu = np.loadtxt(session / 'imu_quat.txt', ndmin=2)
        if len(imu) == len(table):
            measured = Rotation.from_quat(imu[:, 1:5]).inv().apply([0, 0, 1])
            up = np.einsum('nij,nj->ni', poses[:, :3, :3], measured)
    gps = None
    for path in (session / 'gps.txt', folder / 'gps.txt'):
        if path.exists():
            rows = np.loadtxt(path, ndmin=2)
            rows = rows[np.linalg.norm(rows[:, 1:3], axis=1) > 0.1] if rows.size else rows
            if len(rows) >= 10:
                gps = rows[:, :3]
            break
    walk = Walk(folder, folder.name, cloud, table[:, 0], poses, lines, up, gps, scans)
    step = np.linalg.norm(np.diff(poses[:, :3, 3], axis=0), axis=1)
    piece_length = max(PIECE_LENGTH, step[step <= JUMP].sum() / MAX_PIECES)
    group, length = [0], 0.0
    for index, distance in enumerate(step, 1):
        broken = distance > JUMP
        if broken or (length + distance > piece_length and len(group) >= 2):
            walk.groups.append(np.array(group))
            if broken:
                walk.breaks.append(len(walk.groups) - 1)
            group, length = [], 0.0
        else:
            length += distance
        group.append(index)
    walk.groups.append(np.array(group))
    return walk


def blend_weights(walk):
    """For each piece, the cloud points it helps to place and its share in each of them."""
    points, centres = walk.cloud[:, :3].astype(float), walk.centres
    total, parts = np.zeros(len(points)), []
    for index, centre in enumerate(centres):
        distance = np.linalg.norm(points[:, :2] - centre[:2], axis=1)
        if walk.scans:
            seen = np.isfinite(cKDTree(walk.piece_cloud(index)).query(points, distance_upper_bound=0.08, workers=-1)[0])
        else:
            seen = distance < BLEND_RANGE
        used = np.flatnonzero(seen)
        share = 1 / (2 + distance[used]) ** 2
        total[used] += share
        parts.append((used, share))
    missing = np.flatnonzero(total == 0)
    nearest = cKDTree(centres[:, :2]).query(points[missing, :2])[1] if len(missing) else missing
    total[missing] = 1
    return [
        (np.r_[used, missing[nearest == index]], np.r_[share / total[used], np.ones((nearest == index).sum())])
        for index, (used, share) in enumerate(parts)
    ]


def place(points, weights, centres, pieces):
    """Move points from walk axes into map axes with a blend of piece positions."""
    out = np.zeros((len(points), 3))
    for (used, share), centre, piece in zip(weights, centres, pieces):
        out[used] += share[:, None] * apply(piece, points[used] - centre)
    return out
