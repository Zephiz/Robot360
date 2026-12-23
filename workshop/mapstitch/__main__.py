"""Command line: python -m mapstitch new | add | show | use | restore."""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

import numpy as np

from .add import fit, gone_objects
from .store import CombinedMap, Section
from .walk import StitchError, sha256


def new(args):
    if len(args.at) > len(args.walk) - 1:
        raise StitchError('Give one position file for each walk after the first.')
    if len(args.walk) > 1 and len(args.at) != len(args.walk) - 1:
        raise StitchError('To start from several walks, give each later walk its accepted position with --at.')
    places = [np.eye(4)] + [np.loadtxt(path).reshape(4, 4) for path in args.at]
    store = CombinedMap.create(args.map, args.name or Path(args.map).name, list(zip(args.walk, places)))
    print(f'Created {store.info["name"]}, revision 1.')


def add(args):
    store = CombinedMap(args.map)
    sections, removed = store.load()
    same = next(store.duplicate(args.walk, sections), None)
    if same:
        print(f'{Path(args.walk).name} is already in this map as {same}. Nothing was changed.')
        return 0
    walk = store.take(args.walk)
    guess = None
    if args.near:
        guess = (args.near[0], args.near[1], np.radians(args.near[2]))
    pieces, report = fit(sections, walk, guess)
    if report['verdict'] == 'not joined':
        lines(report)
        print('Not joined. The map was not changed.')
        return 2
    section = Section(walk, store.describe(walk, pieces=pieces.tolist()))
    found, notes = gone_objects(sections, section)
    report['removal_notes'] = notes
    if any(sorted(np.ptp(old.points[index], axis=0))[1] > 1.5 for old, index in found):
        report['verdict'] = 'weak'
        report['reasons'].append('Something as large as a wall seems to be gone. Check that the walk is in the right place.')
    lines(report)
    print(*notes, sep='\n', end='\n' if notes else '')
    removed = [dict(item) for item in removed]
    folder = store.folder / 'removals'
    folder.mkdir(exist_ok=True)
    for old, index in found:
        name = f'R{len(removed) + 1:04d}'
        while (folder / f'{name}.npy').exists():
            name = f'R{int(name[1:]) + 1:04d}'
        np.save(folder / f'{name}.npy', index)
        box = old.points[index]
        removed.append(dict(
            id=name, sha256=sha256(folder / f'{name}.npy'), section=old.name, seen_gone_by=walk.name, points=len(index), restored=False,
            centre=box.mean(0).round(2).tolist(), size=np.ptp(box, axis=0).round(2).tolist(),
        ))
        print(f'  {name}: removed an object {" x ".join(f"{v:.1f}" for v in np.ptp(box, axis=0))} m at '
              f'{box[:, 0].mean():.1f}, {box[:, 1].mean():.1f} from {old.name}.')
    accept = report['verdict'] == 'good' or args.accept_weak
    number = store.publish([*sections, section], removed, f'Added {walk.name} ({report["verdict"]})', report, accept)
    if accept:
        print(f'Revision {number} is now the current map. Revision {store.recipe(number)["based_on"]} is still there.')
        return 0
    print(f'Revision {number} was saved as a draft. The current map is still revision {store.info["current"]}.')
    print(f'Inspect it, then accept it with: use {number}')
    return 3


def lines(report):
    print(f'Result: {report["verdict"]}')
    for reason in report['reasons']:
        print(f'  {reason}')
    for key, label in (
        ('matched_pieces', f'of the {report["pieces_on_map"]} pieces on the map match it ({report["pieces"]} in the whole walk)'),
        ('expected_error_cm', 'cm possible error at the least certain part of the walk'), ('place_spread_m', 'm between the farthest matches'),
        ('match_gap_cm', 'cm typical gap at the matches'), ('hidden_match_cm', 'cm typical error on hidden matches'),
        ('hidden_place_cm', 'cm typical error with one whole place hidden'),
    ):
        if report[key] is not None:
            print(f'  {report[key]} {label}')


def show(args):
    store = CombinedMap(args.map)
    for item in store.info['revisions']:
        mark = '*' if item['number'] == store.info['current'] else ' '
        print(f'{mark} {item["number"]}  {item["created"]}  {item["summary"]}{"" if item["accepted"] else "  draft"}')
    for item in store.recipe()['removed']:
        print(f'  {item["id"]}  {"restored" if item["restored"] else "removed"}  {item["points"]} points at {item["centre"]}')


def use(args):
    store = CombinedMap(args.map)
    store.use(args.revision)
    print(f'Revision {args.revision} is now the current map.')


def restore(args):
    store = CombinedMap(args.map)
    sections, removed = store.load()
    chosen = [item for item in removed if item['id'] in args.id and not item['restored']]
    if len(chosen) != len(set(args.id)):
        raise StitchError('One of those objects is not on the removal list of the current map.')
    for item in chosen:
        item['restored'] = True
    number = store.publish(sections, removed, 'Restored ' + ', '.join(args.id), {})
    print(f'Revision {number} is now the current map.')


def main():
    parser = argparse.ArgumentParser(prog='mapstitch', description=__doc__)
    commands = parser.add_subparsers(required=True)
    command = commands.add_parser('new', help='start a combined map')
    command.add_argument('map')
    command.add_argument('walk', nargs='+')
    command.add_argument('--name')
    command.add_argument('--at', action='append', default=[], help='4x4 position file for each walk after the first')
    command.set_defaults(run=new)
    command = commands.add_parser('add', help='add a walk without moving the map')
    command.add_argument('map')
    command.add_argument('walk')
    command.add_argument('--near', nargs=3, type=float, metavar=('X', 'Y', 'DEGREES'), help='rough start position on the map')
    command.add_argument('--accept-weak', action='store_true', help='make a weak join the current map')
    command.set_defaults(run=add)
    command = commands.add_parser('show', help='list revisions and removed objects')
    command.add_argument('map')
    command.set_defaults(run=show)
    command = commands.add_parser('use', help='go back to, or accept, a saved revision')
    command.add_argument('map')
    command.add_argument('revision', type=int)
    command.set_defaults(run=use)
    command = commands.add_parser('restore', help='put removed objects back')
    command.add_argument('map')
    command.add_argument('id', nargs='+')
    command.set_defaults(run=restore)
    args = parser.parse_args()
    try:
        return args.run(args) or 0
    except StitchError as error:
        print(error, file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
