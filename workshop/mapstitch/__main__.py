"""Command line: python -m mapstitch new | add | show | use | remove | restore | rebuild."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import numpy as np

from .add import fit, gone_objects
from .store import CombinedMap, Section
from .walk import StitchError, sha256


class Teller:
    """Reports in plain text, or as one JSON object per line for a program that runs this tool."""

    def __init__(self, as_json):
        self.as_json = as_json

    def say(self, *lines):
        if not self.as_json:
            print(*lines, sep='\n', flush=True)

    def step(self, key, text):
        if self.as_json:
            print(json.dumps(dict(step=key)), flush=True)
        else:
            print(text, flush=True)

    def result(self, **values):
        if self.as_json:
            print(json.dumps(dict(result=values)), flush=True)


def new(args, tell):
    if len(args.at) > len(args.walk) - 1:
        raise StitchError('Give one position file for each walk after the first.')
    if len(args.walk) > 1 and len(args.at) != len(args.walk) - 1:
        raise StitchError('To start from several walks, give each later walk its accepted position with --at.')
    places = [np.eye(4)] + [np.loadtxt(path).reshape(4, 4) for path in args.at]
    store = CombinedMap.create(args.map, args.name or Path(args.map).name, list(zip(args.walk, places)))
    tell.say(f'Created {store.info["name"]}, revision 1.')
    tell.result(revision=1)


def add(args, tell):
    store = CombinedMap(args.map)
    sections, removed = store.load()
    same = next(store.duplicate(args.walk, sections), None)
    if same:
        tell.say(f'{Path(args.walk).name} is already in this map as {same}. Nothing was changed.')
        tell.result(verdict='already there', section=same)
        return 0
    walk = store.take(args.walk)
    guess = None
    if args.near:
        guess = (args.near[0], args.near[1], np.radians(args.near[2]))
    pieces, report = fit(sections, walk, guess, tell.step)
    section = Section(walk, store.describe(walk, pieces=pieces.tolist()))
    if report['verdict'] == 'poor':
        # A walk in the wrong place would look through half the map
        found, notes = [], ['The match is poor, so this did not look for objects that are gone.']
    else:
        tell.step('gone', 'Looking for objects that are gone ...')
        found, notes = gone_objects(sections, section)
    report['removal_notes'] = notes
    if any(sorted(np.ptp(old.points[index], axis=0))[1] > 1.5 for old, index in found):
        report['verdict'] = 'weak'
        report['reasons'].append('Something as large as a wall seems to be gone. Check that the walk is in the right place.')
    tell.say(*lines(report), *notes)
    removed = [dict(item) for item in removed]
    folder = store.folder / 'removals'
    folder.mkdir(exist_ok=True)
    for old, index in found:
        name = f'R{len(removed) + 1:04d}'
        while (folder / f'{name}.npy').exists():
            name = f'R{int(name[1:]) + 1:04d}'
        np.save(folder / f'{name}.npy', index)
        box = old.points[index].astype(float)
        # It stays in the map, like a restored object, until somebody approves the removal.
        removed.append(dict(
            id=name, sha256=sha256(folder / f'{name}.npy'), section=old.name, seen_gone_by=walk.name, points=len(index),
            restored=True, waiting=True, centre=box.mean(0).round(2).tolist(), size=np.ptp(box, axis=0).round(2).tolist(),
        ))
        tell.say(f'  {name}: an object of {" x ".join(f"{v:.1f}" for v in np.ptp(box, axis=0))} m at '
                 f'{box[:, 0].mean():.1f}, {box[:, 1].mean():.1f} from {old.name} seems to be gone.')
    if found:
        tell.say('They stay in the map until you remove them with: remove')
    tell.step('save', 'Saving ...')
    accept = report['verdict'] == 'good' or (report['verdict'] == 'weak' and args.accept_weak)
    number = store.publish([*sections, section], removed, f'Added {walk.name} ({report["verdict"]})', report, accept)
    tell.result(revision=number, **report)
    if accept:
        tell.say(f'Revision {number} is now the current map. Revision {store.recipe(number)["based_on"]} is still there.')
        return 0
    if report['verdict'] == 'poor':
        tell.say('Warning: this walk may be in the wrong place on the map.')
    tell.say(f'Revision {number} was saved as a draft. The current map is still revision {store.info["current"]}.',
             f'Inspect it, then accept it with: use {number}')
    return 3


def lines(report):
    out = [f'Result: {report["verdict"]}', *(f'  {reason}' for reason in report['reasons'])]
    for key, label in (
        ('matched_pieces', f'of the {report["pieces_on_map"]} pieces on the map match it ({report["pieces"]} in the whole walk)'),
        ('expected_error_cm', 'cm possible error at the least certain part of the walk'), ('place_spread_m', 'm between the farthest matches'),
        ('match_gap_cm', 'cm typical gap at the matches'), ('hidden_match_cm', 'cm typical error on hidden matches'),
        ('hidden_place_cm', 'cm typical error with one whole place hidden'),
    ):
        if report[key] is not None and (report['matched_pieces'] or key == 'matched_pieces'):
            out.append(f'  {report[key]} {label}')
    return out


def show(args, tell):
    store = CombinedMap(args.map)
    for item in store.info['revisions']:
        mark = '*' if item['number'] == store.info['current'] else ' '
        tell.say(f'{mark} {item["number"]}  {item["created"]}  {item["summary"]}{"" if item["accepted"] else "  draft"}')
    for item in store.recipe()['removed']:
        state = 'waits for approval' if item.get('waiting') else 'restored' if item['restored'] else 'removed'
        tell.say(f'  {item["id"]}  {state}  {item["points"]} points at {item["centre"]}')


def use(args, tell):
    store = CombinedMap(args.map)
    store.use(args.revision)
    tell.say(f'Revision {args.revision} is now the current map.')


def change_objects(args, tell, restored, done):
    """Save a new revision in which the named objects are in the map, or left out of it."""
    store = CombinedMap(args.map)
    sections, removed = store.load(args.revision)
    if getattr(args, 'all', False):
        args.id = [item['id'] for item in removed if item.get('waiting')]
        if not args.id:
            raise StitchError('No removed object waits for approval.')
    chosen = [item for item in removed if item['id'] in args.id and (item['restored'] != restored or item.get('waiting'))]
    if not args.id or len(chosen) != len(set(args.id)):
        raise StitchError('One of those objects is not on the removal list of this map.')
    for item in chosen:
        item['restored'] = restored
        item.pop('waiting', None)
    tell.step('save', 'Saving ...')
    number = store.publish(sections, removed, f'{done} ' + ', '.join(args.id), store.recipe(args.revision)['checks'] if args.revision else {})
    tell.say(f'Revision {number} is now the current map.')
    tell.result(revision=number)


def rebuild(args, tell):
    tell.step('save', 'Rebuilding ...')
    done = CombinedMap(args.map).rebuild(args.revision)
    tell.say(f'Revision {args.revision} was made again from the original walks.' if done else f'Revision {args.revision} is not damaged. Nothing was changed.')
    tell.result(revision=args.revision, rebuilt=done)


def main():
    parser = argparse.ArgumentParser(prog='mapstitch', description=__doc__)
    parser.add_argument('--json', action='store_true', help='report as one JSON object per line')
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
    command = commands.add_parser('remove', help='approve the removal of objects that are gone')
    command.add_argument('map')
    command.add_argument('id', nargs='*')
    command.add_argument('--all', action='store_true', help='every object that waits for approval')
    command.add_argument('--revision', type=int, help='start from this revision instead of the current one')
    command.set_defaults(run=lambda args, tell: change_objects(args, tell, False, 'Removed'))
    command = commands.add_parser('restore', help='put removed objects back, or keep ones that wait for approval')
    command.add_argument('map')
    command.add_argument('id', nargs='+')
    command.add_argument('--revision', type=int, help='start from this revision instead of the current one')
    command.set_defaults(run=lambda args, tell: change_objects(args, tell, True, 'Restored'))
    command = commands.add_parser('rebuild', help='make a damaged revision again from the original walks')
    command.add_argument('map')
    command.add_argument('revision', type=int)
    command.set_defaults(run=rebuild)
    args = parser.parse_args()
    tell = Teller(args.json)
    try:
        return args.run(args, tell) or 0
    except StitchError as error:
        if args.json:
            print(json.dumps(dict(error=str(error))), flush=True)
        else:
            print(error, file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
