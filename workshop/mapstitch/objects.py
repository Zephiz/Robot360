"""Find objects on the map that a later walk looked straight through."""

from __future__ import annotations

import numpy as np
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components
from scipy.spatial import cKDTree

REACH = 12.0  # metres from the robot
RAY = 0.12  # a beam this close to an old point should have hit it
BEHIND = 0.35  # and instead hit something at least this far behind
CLEAR = 0.25  # while nothing was hit this close to the point
VIEWS = 3  # in at least this many scans
JOIN = 0.25  # points this close belong to the same object
MIN_POINTS = 25
MIN_HEIGHT = 0.3
MIN_SHARE = 0.7  # most of an object must be gone, not just its edge
MAX_OPEN = 0.15  # share of an object that may let beams through


def look(old, scans):
    """Yield the old points each scan hit and the ones it saw straight past."""
    tree = cKDTree(old[:, :2])
    for origin, points in scans:
        rays = points - origin
        distance = np.linalg.norm(rays, axis=1)
        rays, distance = rays[distance > 0.4], distance[distance > 0.4]
        index = np.array(tree.query_ball_point(origin[:2], REACH), int)
        if len(rays) < 100 or not len(index):
            yield np.zeros(0, int), np.zeros(0, int)
            continue
        away = old[index] - origin
        reach = np.maximum(np.linalg.norm(away, axis=1), 1e-6)
        angle, beam = cKDTree(rays / distance[:, None]).query(away / reach[:, None], k=4, workers=-1)
        close = angle * reach[:, None] < RAY
        depth = np.where(close, distance[beam] - reach[:, None], np.inf)
        past = (close.sum(1) >= 2) & (depth.min(1) > BEHIND)
        hit = (close & (abs(depth) < 0.15)).any(1)
        yield index[hit], index[past]


def lets_beams_through(old, scans):
    """Points of railings, mesh and glass: hit in some scans and passed in others between them."""
    first, last = np.full(len(old), len(scans)), np.full(len(old), -1)
    seen = list(look(old, scans))
    for number, (hit, _) in enumerate(seen):
        first[hit] = np.minimum(first[hit], number)
        last[hit] = np.maximum(last[hit], number)
    passed = np.zeros(len(old), int)
    for number, (_, past) in enumerate(seen):
        passed[past[(first[past] < number) & (last[past] > number)]] += 1
    return passed >= 1


def find_gone(old, old_scans, scans, later):
    """Return a list of point-index arrays, one per solid object that is gone."""
    views = np.zeros(len(old), int)
    for _, past in look(old, scans):
        views[past] += 1
    candidate = views >= VIEWS
    candidate &= ~np.isfinite(cKDTree(later).query(old, distance_upper_bound=CLEAR, workers=-1)[0])
    index = np.flatnonzero(candidate)
    if len(index) < MIN_POINTS:
        return []
    points = old[index]
    pairs = cKDTree(points).query_pairs(JOIN, output_type='ndarray')
    graph = coo_matrix((np.ones(len(pairs)), (pairs[:, 0], pairs[:, 1])), shape=(len(points),) * 2)
    _, label = connected_components(graph, directed=False)
    everything, out = cKDTree(old), []
    for value in np.flatnonzero(np.bincount(label) >= MIN_POINTS):
        members = index[label == value]
        if np.ptp(old[members, 2]) < MIN_HEIGHT:
            continue
        around = {i for near in everything.query_ball_point(old[members], JOIN) for i in near}
        # The floor under an object stays, so leave it out of the comparison.
        low = old[members, 2].min() + 0.05
        around = np.array([i for i in around if old[i, 2] > low], int)
        if not len(around) or np.isin(around, members).mean() < MIN_SHARE:
            continue
        if lets_beams_through(old[members], old_scans).mean() > MAX_OPEN:
            continue
        out.append(np.sort(members))
    return out
