"""Link pieces with point-to-plane alignment and solve the new walk as a flexible chain."""

from __future__ import annotations

from collections import OrderedDict

import numpy as np
import small_gicp
from scipy.spatial import cKDTree
from scipy.spatial.transform import Rotation

from .walk import THREADS, thin

VOXEL = 0.12
PROBE = 9000  # points used from the cloud being moved
RANGE = 18.0  # metres around a piece that take part in a link
NOISE = 0.03**2 * 50  # 3 cm surface noise, about 50 points share one error
FLOOR = np.diag([np.radians(0.1) ** 2] * 3 + [0.01**2] * 3)  # no link is trusted beyond this
CHAIN = np.linalg.inv(np.diag([np.radians(0.15) ** 2] * 3 + [0.01**2] * 3))  # robot's own step to step
GRAVITY = 1 / np.radians(0.6) ** 2


def log(transform):
    return np.r_[Rotation.from_matrix(transform[:3, :3]).as_rotvec(), transform[:3, 3]]


def exp(step):
    out = np.eye(4)
    out[:3, :3] = Rotation.from_rotvec(step[:3]).as_matrix()
    out[:3, 3] = step[3:]
    return out


def skew(v):
    return np.array([[0, -v[2], v[1]], [v[2], 0, -v[0]], [-v[1], v[0], 0]])


def adjoint(transform):
    out = np.zeros((6, 6))
    out[:3, :3] = out[3:, 3:] = transform[:3, :3]
    out[3:, :3] = skew(transform[:3, 3]) @ transform[:3, :3]
    return out


def at(position):
    out = np.eye(4)
    out[:3, 3] = position
    return out


class Patch:
    """A local cloud prepared for alignment, centred on its own origin."""

    def __init__(self, points, centre):
        near = np.linalg.norm(points[:, :2] - centre[:2], axis=1) < RANGE
        self.size = int(near.sum())
        if self.size < 400:
            self.size = 0
            return
        self.prepare(points[near] - centre, VOXEL)
        self.size = len(self.points)
        self.search = cKDTree(self.points)

    def prepare(self, points, voxel, most=PROBE):
        self.cloud, self.tree = small_gicp.preprocess_points(
            points, downsampling_resolution=voxel, num_neighbors=15, num_threads=THREADS
        )
        self.points = np.asarray(self.cloud.points())[:, :3]
        # The cloud being moved can be much coarser than the one it lands on.
        self.probe = self.cloud
        while self.probe.size() > most:
            voxel *= 1.4
            self.probe = small_gicp.voxelgrid_sampling(self.cloud, voxel, num_threads=THREADS)

    def covered(self, other, transform, limit):
        """Share of the other patch that lies on this one."""
        moved = np.asarray(other.probe.points())[:, :3] @ transform[:3, :3].T + transform[:3, 3]
        return float(np.isfinite(self.search.query(moved, distance_upper_bound=limit, workers=-1)[0]).mean())


class Patches:
    """The pieces of a walk, each prepared when it is needed. Only a few stay ready, because one takes about 50 MB."""

    def __init__(self, walk, ready=14):
        self.ready, self.most, self.points = OrderedDict(), ready, []
        for index, centre in enumerate(walk.centres):
            points = thin(walk.piece_cloud(index), 0.06) - centre
            self.points.append(points[np.linalg.norm(points[:, :2], axis=1) < RANGE].astype(np.float32))

    def __getitem__(self, index):
        if index not in self.ready:
            self.ready[index] = Patch(self.points[index].astype(float), np.zeros(3))
            if len(self.ready) > self.most:
                self.ready.popitem(last=False)
        self.ready.move_to_end(index)
        return self.ready[index]


def align(target, source, guess, limits):
    result = None
    for limit in limits:
        result = small_gicp.align(
            target.cloud, source.probe, target.tree, guess, registration_type='PLANE_ICP',
            max_correspondence_distance=limit, num_threads=THREADS, max_iterations=40,
        )
        guess = result.T_target_source
    return guess, result.H


def link(target, source, guess, overlap, reach=(0.6, 0.3, 0.15), back_overlap=None):
    """Align both ways. Return None unless both directions agree.

    `overlap` is the share of the source that must lie on the target, `back_overlap` the reverse.
    """
    back_overlap = overlap if back_overlap is None else back_overlap
    if not target.size or not source.size:
        return None
    back = np.linalg.inv(guess)
    close = max(0.4, reach[0] / 2)
    if target.covered(source, guess, close) < overlap * 0.8 or source.covered(target, back, close) < back_overlap * 0.8:
        return None
    forward, information = align(target, source, guess, reach)
    backward, _ = align(source, target, back, reach)
    loop = log(forward @ backward)
    if np.linalg.norm(loop[3:]) > 0.04 or np.degrees(np.linalg.norm(loop[:3])) > 0.4:
        return None
    shares = target.covered(source, forward, 0.15), source.covered(target, np.linalg.inv(forward), 0.15)
    if shares[0] < overlap or shares[1] < back_overlap:
        return None
    spread = np.linalg.inv(information / NOISE + np.eye(6) * 1e-3) + FLOOR
    return dict(measured=forward, weight=np.linalg.inv(spread), overlap=round(shares[0], 3))


def inner_links(walk, patches):
    """Links between pieces of one walk, including places it passed twice.

    Without separate scans every piece is cut from the same finished cloud, so such links would say nothing.
    """
    if not walk.scans:
        return []
    centres, out = walk.centres, []
    for i in range(len(centres)):
        gap = np.linalg.norm(centres[i + 1:] - centres[i], axis=1)
        steps = [j for j in range(i + 1, min(i + 3, len(centres)))]
        again = [i + 1 + k for k in np.argsort(gap) if k >= 3 and gap[k] < 10][:8]
        for j in steps + again:
            guess = at(centres[j] - centres[i])
            found = link(patches[i], patches[j], guess, 0.35)
            if found and np.linalg.norm(found['measured'][:3, 3] - guess[:3, 3]) < 0.3:
                out.append(dict(found, i=i, j=j))
    return out


def equations(walk, pieces, inner, fixed, up):
    """The pull of every link on every piece: a matrix and a vector for one solving step."""
    centres, count = walk.centres, len(pieces)
    H, b = np.eye(6 * count) * 1e-9, np.zeros(6 * count)
    chain = []
    for index in range(count - 1):
        if index not in walk.breaks:
            chain.append(dict(i=index, j=index + 1, measured=at(centres[index + 1] - centres[index]), weight=CHAIN))
    for item in (*chain, *inner):
        i, j = item['i'], item['j']
        relative = np.linalg.inv(pieces[i]) @ pieces[j]
        error = log(np.linalg.inv(item['measured']) @ relative)
        left = -adjoint(np.linalg.inv(relative))
        weight = item['weight'] / (1 + (error @ item['weight'] @ error) / 9)
        a, c = slice(6 * i, 6 * i + 6), slice(6 * j, 6 * j + 6)
        H[a, a] += left.T @ weight @ left
        H[c, c] += weight
        H[a, c] += left.T @ weight
        H[c, a] += weight @ left
        b[a] -= left.T @ weight @ error
        b[c] -= weight @ error
    for item in fixed:
        c = slice(6 * item['piece'], 6 * item['piece'] + 6)
        error = log(np.linalg.inv(item['measured']) @ at(-item['centre']) @ pieces[item['piece']])
        weight = item['weight'] / (1 + (error @ item['weight'] @ error) / 9)
        H[c, c] += weight
        b[c] -= weight @ error
    if walk.up is not None and up is not None:
        for index, group in enumerate(walk.groups):
            own = walk.up[group].mean(0)
            own /= np.linalg.norm(own)
            error = pieces[index, :3, :3] @ own - up
            slope = -pieces[index, :3, :3] @ skew(own)
            weight = GRAVITY / (1 + (error @ error) * GRAVITY / 4)
            a = slice(6 * index, 6 * index + 3)
            H[a, a] += weight * slope.T @ slope
            b[a] -= weight * slope.T @ error
    return H, b


def solve(walk, start, inner, fixed, up=None, rounds=40):
    """Place every piece. `fixed` links tie pieces to the unmoving map. Returns n x 4 x 4 poses."""
    pieces = start.copy()
    for _ in range(rounds):
        step = np.linalg.solve(*equations(walk, pieces, inner, fixed, up))
        for index in range(len(pieces)):
            pieces[index] = pieces[index] @ exp(step[6 * index: 6 * index + 6])
        if abs(step).max() < 1e-6:
            break
    return pieces


def expected_error(walk, pieces, inner, fixed, up=None):
    """How far off each piece could still be, in metres. It grows with the distance to the nearest match."""
    spread = np.linalg.inv(equations(walk, pieces, inner, fixed, up)[0])
    places = [slice(6 * index + 3, 6 * index + 6) for index in range(len(pieces))]
    return np.array([2 * np.sqrt(np.trace(spread[place, place])) for place in places])


def miss(pieces, fixed):
    """Distance (m) and angle (deg) between each link and the solved position."""
    out = []
    for item in fixed:
        error = log(np.linalg.inv(item['measured']) @ at(-item['centre']) @ pieces[item['piece']])
        out.append((np.linalg.norm(error[3:]), np.degrees(np.linalg.norm(error[:3]))))
    return np.array(out).reshape(-1, 2)
