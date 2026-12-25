"""Find roughly where a new walk belongs on the map, without a starting guess."""

from __future__ import annotations

import numpy as np
from scipy.fft import irfft2, next_fast_len, rfft2
from scipy.ndimage import distance_transform_edt, maximum_filter
from scipy.spatial import cKDTree
from scipy.spatial.transform import Rotation

from .solve import align, Patch
from .walk import FREE, WALL, StitchError, apply, surfaces, thin

FEW = 200  # points on walls, below which the place is a guess
SECTORS = 6  # wall directions kept apart, so parallel walls do not match crossing ones
GPS_TURN = 6.0  # degrees searched around a GPS heading


def walls(points):
    """Points on upright surfaces, with their normals."""
    points = thin(points, 0.15)
    _, normals, flat = surfaces(points)
    keep = (abs(normals[:, 2]) < 0.25) & (flat < 0.04)
    return points[keep], normals[keep]


def shared_walls(base, tree, new, transform):
    """How many wall points land on a wall of the map that faces the same way."""
    distance, index = tree.query(apply(transform, new[0]), distance_upper_bound=0.25, workers=-1)
    near = np.isfinite(distance)
    return int((abs((base[1][index[near]] * (new[1][near] @ transform[:3, :3].T)).sum(1)) > 0.95).sum())


def gps_heading(poses, gps):
    """Angle from walk axes to east/north, or None when the GPS is too poor.

    The M20 stores GPS relative to the start of each walk, so it gives a heading but not a shared position.
    """
    if gps is None:
        return None
    gps = gps[gps[:, 0] < len(poses)]  # a trimmed walk can keep its full GPS file
    own, sky = poses[gps[:, 0].astype(int), :2, 3], gps[:, 1:3]
    if np.ptp(own, axis=0).max() < 15:
        return None
    keep = np.ones(len(own), bool)
    for _ in range(4):
        a, b = own[keep] - own[keep].mean(0), sky[keep] - sky[keep].mean(0)
        cross = a.T @ b
        angle = np.arctan2(cross[0, 1] - cross[1, 0], np.trace(cross))
        turn = Rotation.from_euler('z', angle).as_matrix()[:2, :2]
        shift = np.median(sky[keep] - own[keep] @ turn.T, axis=0)
        error = np.linalg.norm(sky - own @ turn.T - shift, axis=1)
        keep = error < max(3.0, 2.5 * np.median(error))
    return float(angle) if np.median(error) < 5 else None


def raster(points, facing, cell, shape, low):
    column = np.floor((points - low) / cell).astype(int)
    sector = np.floor((facing % np.pi) / np.pi * SECTORS).astype(int) % SECTORS
    ok = ((column >= 0) & (column < shape)).all(1)
    flat = (sector[ok] * shape[0] + column[ok, 0]) * shape[1] + column[ok, 1]
    count = np.bincount(flat, minlength=SECTORS * shape[0] * shape[1])
    return np.sqrt(np.minimum(count, 6)).reshape(SECTORS, *shape).astype(np.float32)


def seeds(base, new, heading=None):
    """Correlate wall plans over every heading. Returns the best (score, yaw, x, y)."""
    (a, fa), (b, fb) = [(p[:, :2], np.arctan2(n[:, 1], n[:, 0])) for p, n in (base, new)]
    if not min(len(a), len(b)):
        raise StitchError('There are no walls to match.')
    span = max(np.ptp(a, axis=0).max(), np.ptp(b, axis=0).max())
    cell = 0.25 if span < 150 else 0.4
    radius = np.linalg.norm(b - b.mean(0), axis=1).max()
    size = np.ceil((np.ptp(a, axis=0) + 2 * radius) / cell).astype(int) + 4
    shape = tuple(next_fast_len(int(n), True) for n in size)
    low = a.min(0)
    base_spectrum = rfft2(raster(a, fa, cell, shape, low), workers=-1)
    step = 2.0 if span < 150 else 1.0
    yaws = np.arange(-180, 180, step)
    if heading is not None:
        yaws = np.degrees(heading) + np.arange(-GPS_TURN, GPS_TURN + 0.1, step)
    middle, found = b.mean(0), []
    for yaw in np.radians(yaws):
        turn = Rotation.from_euler('z', yaw).as_matrix()[:2, :2]
        moved = (b - middle) @ turn.T
        spectrum = rfft2(raster(moved, fb + yaw, cell, shape, np.full(2, -radius)), workers=-1)
        score = irfft2((base_spectrum * spectrum.conj()).sum(0), shape, workers=-1)
        peaks = np.argwhere((score == maximum_filter(score, 9, mode='wrap')) & (score > 0.5 * score.max()))
        values = score[tuple(peaks.T)]
        for value, peak in sorted(zip(values, peaks.tolist()), key=lambda item: -item[0])[:40]:
            shift = np.where(np.array(peak) * cell > np.ptp(a, axis=0) + 1, np.array(peak) - shape, peak) * cell
            centre = low + shift + radius
            position = centre - turn @ middle
            found.append((float(value), float(yaw), *position.tolist()))
    found.sort(reverse=True)
    kept = []
    for item in found:
        if all(abs(np.sin((item[1] - k[1]) / 2)) > 0.06 or np.hypot(item[2] - k[2], item[3] - k[3]) > 1.0 for k in kept):
            kept.append(item)
        if len(kept) == 12:
            break
    return kept


class Plan:
    """A floor grid prepared for counting agreement with another one."""

    def __init__(self, image, origin):
        self.image, self.origin = image, origin
        self.wall = distance_transform_edt(image != WALL)
        self.free = distance_transform_edt(image == FREE)
        rows, columns = np.where(image == WALL)
        self.points = (np.c_[columns, rows] + 0.5) * 0.1 + origin

    def judge(self, points):
        """Counts of wall cells that agree with a wall here, and that stand in open floor here."""
        index = np.floor((points - self.origin) * 10).astype(int)
        ok = ((index >= 0) & (index < self.image.shape[::-1])).all(1)
        x, y = index[ok].T
        return int((self.wall[y, x] <= 1.5).sum()), int((self.free[y, x] > 2).sum())


def flat(transform):
    yaw = np.arctan2(transform[1, 0], transform[0, 0])
    return Rotation.from_euler('z', yaw).as_matrix()[:2, :2], transform[:2, 3]


def plan_score(base, new, transform):
    turn, shift = flat(transform)
    hit, clash = base.judge(new.points @ turn.T + shift)
    back_hit, back_clash = new.judge((base.points - shift) @ turn)
    return hit + back_hit - clash - back_clash


def locate(map_cloud, map_plan, walk, walk_plan, heading=None, guess=None):
    """Return the best whole-walk position, its score, the next different score, the share of clashing walls, and
    whether there were too few walls to be sure."""
    own = walk.cloud[:, :3].astype(float)
    map_walls, own_walls = walls(map_cloud), walls(own)
    tree = cKDTree(map_walls[0])
    cloud, base = thin(own, 0.4), thin(map_cloud, 0.4)
    if guess is not None:
        starts = [(0.0, guess[2], guess[0], guess[1])]
    else:
        starts = seeds(map_walls, own_walls, heading)
    middle = cloud.mean(0)
    target, source = Whole(base - middle), Whole(cloud - middle)
    results = []
    for _, yaw, x, y in starts:
        start = np.eye(4)
        start[:3, :3] = Rotation.from_euler('z', yaw).as_matrix()
        start[:2, 3] = x, y
        moved = cloud @ start[:3, :3].T + start[:3, 3]
        # Height: compare lowest surfaces cell by cell, because floors dominate both clouds.
        start[2, 3] = height_offset(base, moved)
        local = shift_frame(start, middle)
        local, _ = align(target, source, local, (2.0, 0.8, 0.4))
        final = shift_frame(local, -middle)
        results.append((plan_score(map_plan, walk_plan, final), shared_walls(map_walls, tree, own_walls, final), final))
    if not results:
        raise StitchError('No place on the map resembles this walk.')
    # Rough outdoor ground makes floor plans disagree everywhere. Count matching walls there instead.
    column = 0 if max(item[0] for item in results) > 0 else 1
    results = sorted(((item[column], item[2]) for item in results), key=lambda item: -item[0])
    best, placed = results[0]
    rival = 0
    for score, other in results[1:]:
        gap = np.linalg.inv(placed) @ other
        centre = np.r_[walk.poses[:, :3, 3].mean(0), 1]
        if np.linalg.norm((gap @ centre - centre)[:2]) > 1.0 or abs(Rotation.from_matrix(gap[:3, :3]).magnitude()) > 0.1:
            rival = max(score, 0)
            break
    hit, clash = map_plan.judge(walk_plan.points @ flat(placed)[0].T + placed[:2, 3])
    sparse = guess is None and min(len(map_walls[0]), len(own_walls[0])) < FEW
    return placed, best, rival, clash / max(hit + clash, 1) if column == 0 else None, sparse


def height_offset(base, moved):
    """Median difference between the lowest points of shared 1 m cells."""

    def lowest(points):
        keys = np.floor(points[:, :2]).astype(np.int64)
        keys = keys[:, 0] * 1_000_003 + keys[:, 1]
        order = np.lexsort((points[:, 2], keys))
        unique, first = np.unique(keys[order], return_index=True)
        return unique, points[order][first, 2]

    a, za = lowest(base)
    b, zb = lowest(moved)
    _, i, j = np.intersect1d(a, b, return_indices=True)
    return float(np.median(za[i] - zb[j])) if len(i) >= 5 else 0.0


def shift_frame(transform, middle):
    out = transform.copy()
    out[:3, 3] = transform[:3, 3] + transform[:3, :3] @ middle - middle
    return out


class Whole(Patch):
    """A complete cloud, prepared the same way as a patch."""

    def __init__(self, points):
        self.prepare(points, 0.3, 60_000)
