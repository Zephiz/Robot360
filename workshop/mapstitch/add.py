"""Add one walk to a combined map. The map stays where it is and only the walk moves."""

from __future__ import annotations

import numpy as np
from scipy.spatial import cKDTree

from .match import Plan, gps_heading, locate
from .objects import find_gone
from .solve import RANGE, Patch, Patches, at, expected_error, inner_links, link, miss, solve
from .store import Section, compose
from .walk import apply, read_grid, thin

SPREAD = 8.0  # metres between two places that count as separate
NEAR = 8.0  # metres around the robot that decide whether a piece lies on the map
LOST = 100.0  # metres. A possible error above this means that nothing holds that part in place
AGREE = (0.15, 1.5)  # a match farther than this from the solution, in metres or degrees, was wrong


def expected_heading(sections, walk):
    """Use GPS on both walks to know which way the new one faces on the map."""
    new = gps_heading(walk.poses, walk.gps)
    for section in sections if new is not None else []:
        old = gps_heading(section.poses(), section.walk.gps)
        if old is not None:
            return new - old
    return None


def map_links(targets, patches, pieces, overlap, reach):
    """Match every piece of the walk against each accepted walk near it."""
    out = []
    for name, points, tree in targets:
        for index, piece in enumerate(pieces):
            centre = piece[:3, 3]
            near = tree.query_ball_point(centre[:2], RANGE)
            if len(near) < 2000 or not patches[index].size:
                continue
            found = link(Patch(points[near], centre), patches[index], at(-centre) @ piece, overlap, reach, 0.05)
            if found:
                out.append(dict(found, piece=index, centre=centre.copy(), section=name))
    return out


def on_map(cloud, walk, pieces):
    """Which pieces lie mostly on ground the map already covers, so they should match it."""
    known, out = {tuple(cell) for cell in np.unique(np.floor(cloud[:, :2]).astype(int), axis=0)}, []
    for index, centre in enumerate(walk.centres):
        own = walk.piece_cloud(index) - centre
        own = apply(pieces[index], own[np.linalg.norm(own[:, :2], axis=1) < NEAR])[:, :2]
        cells = np.unique(np.floor(own).astype(int), axis=0)
        out.append(len(cells) > 0 and np.mean([tuple(cell) in known for cell in cells]) > 0.5)
    return np.array(out)


def split_places(links, pieces):
    """Split matched pieces into the two places that are farthest apart."""
    index = np.array(sorted({item['piece'] for item in links}))
    if len(index) < 2:
        return 0.0, set(index), set()
    spots = pieces[index, :2, 3]
    gap = np.linalg.norm(spots[:, None] - spots[None], axis=2)
    a, b = np.unravel_index(gap.argmax(), gap.shape)
    first = set(index[gap[a] <= gap[b]].tolist())
    return float(gap.max()), first, set(index.tolist()) - first


def hidden_tests(walk, start, inner, links, first, second, up):
    """Solve again without some matches and see how well the rest predict them."""

    def predict(hide):
        kept = [item for item in links if item['piece'] not in hide]
        gone = [item for item in links if item['piece'] in hide]
        if not kept or not gone:
            return np.zeros((0, 2))
        return miss(solve(walk, start, inner, kept, up, 20), gone)

    order = sorted(first | second)
    some = np.vstack([predict(set(order[0::2])), predict(set(order[1::2]))])
    ends = np.vstack([predict(first), predict(second)]) if second else np.zeros((0, 2))
    return some, ends


def middle(values, share=50):
    return round(float(100 * np.percentile(values[:, 0], share)), 1) if len(values) else None


def verdict(report):
    """Good, weak or poor, with the reasons in plain words. A person decides what to do with a weak or poor match."""
    if not report['matched_pieces']:
        return 'poor', ['No part of the walk matched the map. Its place is only a guess.']
    bad, doubt = [], []
    if report['few_walls']:
        bad.append('There are too few walls to be sure of the place.')
    if report['loose_part']:
        bad.append('Tracking broke during this walk and one part does not meet the map. That part may be far off.')
    if report['matched_pieces'] < 3:
        bad.append('Too little of the walk overlaps the map.')
    if report['best_score'] <= 0 or report['next_score'] > 0.8 * report['best_score']:
        bad.append('The walk fits more than one place about equally well.')
    elif report['next_score'] > 0.6 * report['best_score']:
        doubt.append('Another place on the map looks similar.')
    if (report['clashing_walls'] or 0) > 0.25:
        bad.append('Too many walls of the walk stand in open floor on the map.')
    if report['matched_share'] < 0.1:
        bad.append('Almost none of the walk that lies on the map matches it.')
    elif report['matched_share'] < 0.3:
        doubt.append('Only a small part of the walk that lies on the map matches it.')
    if report['match_gap_cm'] is None or report['match_gap_cm'] > 8:
        bad.append('The matches disagree with each other.')
    if report['hidden_match_cm'] is not None and report['hidden_match_cm'] > 10:
        bad.append('Hidden matches were not predicted.')
    elif report['hidden_match_cm'] is None or report['hidden_match_cm'] > 5:
        doubt.append('Hidden matches were predicted only roughly.')
    if report['hidden_place_cm'] is None:
        doubt.append('The walk meets the map in only one place, so its far end can swing.')
    elif report['hidden_place_cm'] > 30:
        doubt.append('The two places where it meets the map do not confirm each other.')
    if report['expected_error_cm'] is None or report['expected_error_cm'] > 30:
        doubt.append('Part of the walk is so far from a match that its position is uncertain.')
    if report['largest_bend_deg'] > 1.5 or report['largest_stretch_cm'] > 8:
        doubt.append('The walk had to bend more than usual.')
    return ('poor' if bad else 'weak' if doubt else 'good'), bad + doubt


def fit(sections, walk, guess=None, say=lambda step, text: print(text)):
    """Find, solve and check the position of a walk. Returns pieces and a report.

    `say` is told which step has started, as a short key and as text.
    """
    say('place', 'Looking for the place on the map ...')
    clouds = [(section.name, thin(section.points[section.kept], 0.08)) for section in sections]
    everything = np.vstack([points for _, points in clouds])
    image, origin, _, _ = compose(sections)
    heading = None if guess is not None else expected_heading(sections, walk)
    placed, best, rival, clash, few = locate(
        everything, Plan(image, origin), walk, Plan(*read_grid(walk.folder)), heading, guess,
    )
    say('match', f'Best position scores {best}. The next different one scores {rival}.')
    centres, patches = walk.centres, Patches(walk)
    start = np.array([placed @ at(centre) for centre in centres])
    inner = inner_links(walk, patches)
    up = None
    if walk.up is not None:
        ups = [s.walk.up.mean(0) for s in sections if s.walk.up is not None]
        up = np.mean(ups, 0) / np.linalg.norm(np.mean(ups, 0)) if ups else np.array([0, 0, 1.0])
    say('match', f'Matching {len(centres)} pieces of the walk ...')
    targets = [(name, points, cKDTree(points[:, :2])) for name, points in clouds]
    pieces = start
    for overlap, reach in ((0.3, (1.0, 0.5, 0.25)), (0.3, (0.6, 0.3, 0.15)), (0.3, (0.3, 0.15))):
        links = map_links(targets, patches, pieces, overlap, reach)
        if not links:
            break
        pieces = solve(walk, start, inner, links, up)
    # The solver already ignores a match that contradicts the others. Drop it, so that it does not count as proof.
    found = len(links)
    while links:
        far = miss(pieces, links)
        agree = [item for item, (distance, angle) in zip(links, far) if distance < AGREE[0] and angle < AGREE[1]]
        if len(agree) == len(links):
            break
        links = agree
        pieces = solve(walk, start, inner, links, up) if links else start
    covered = on_map(everything, walk, pieces)
    report = dict(best_score=best, next_score=rival, clashing_walls=None if clash is None else round(clash, 2), used_gps_heading=heading is not None, matched_pieces=0, pieces=len(centres),
                  few_walls=few, loose_part=False, pieces_on_map=int(covered.sum()), matched_share=0.0, dropped_matches=found - len(links), expected_error_cm=None,
                  place_spread_m=0.0, match_gap_cm=None, hidden_match_cm=None, hidden_place_cm=None,
                  largest_bend_deg=0.0, largest_stretch_cm=0.0)
    if links:
        say('check', 'Hiding matches to test the result ...')
        spread, first, second = split_places(links, pieces)
        second = second if spread >= SPREAD else set()
        some, ends = hidden_tests(walk, start, inner, links, first, second, up)
        bends, stretches = [0.0], [0.0]
        for i in range(len(pieces) - 1):
            if i in walk.breaks:
                continue
            step = np.linalg.inv(pieces[i]) @ pieces[i + 1]
            bends.append(np.degrees(np.arccos(np.clip((np.trace(step[:3, :3]) - 1) / 2, -1, 1))))
            stretches.append(100 * np.linalg.norm(step[:3, 3] - (centres[i + 1] - centres[i])))
        matched = {k['piece'] for k in links}
        error = float(expected_error(walk, pieces, inner, links, up).max())
        report.update(
            matched_pieces=len(matched), links=len(links),
            loose_part=any({k['piece'] <= piece for k in links} != {True, False} for piece in walk.breaks),
            matched_share=round(len(matched) / max(len(matched | set(np.flatnonzero(covered).tolist())), 1), 2),
            expected_error_cm=round(100 * error, 1) if error < LOST else None,
            matched_sections=sorted({k['section'] for k in links}), place_spread_m=round(spread, 1),
            match_gap_cm=middle(miss(pieces, links)), hidden_match_cm=middle(some), hidden_match_worst_cm=middle(some, 90),
            hidden_place_cm=middle(ends), largest_bend_deg=round(float(max(bends)), 2), largest_stretch_cm=round(float(max(stretches)), 1),
        )
    report['verdict'], report['reasons'] = verdict(report)
    return pieces, report


def placed_scans(section):
    """Robot position and points of every original scan, in map axes."""
    walk, poses = section.walk, section.poses()
    return [
        (pose[:3, 3], apply(pose @ np.linalg.inv(raw), walk.scan(index)).astype(np.float32))
        for index, (pose, raw) in enumerate(zip(poses, walk.poses))
    ]


def gone_objects(sections, section):
    """Objects that earlier walks saw and this later walk looked through. Nothing is removed here."""
    if not section.walk.scans:
        return [], ['This walk has no separate scans, so removed objects could not be checked.']
    scans, out, notes = placed_scans(section), [], []
    for old in sections:
        if old.record['recorded'] >= section.record['recorded']:
            notes.append(f'{old.name} was recorded later, so nothing is removed from it.')
        elif not old.walk.scans:
            notes.append(f'{old.name} has no separate scans, so nothing is removed from it.')
        else:
            index = np.flatnonzero(old.kept)
            found = find_gone(old.points[index], placed_scans(old), scans, section.points)
            out.extend((old, index[members]) for members in found)
    return out, notes
