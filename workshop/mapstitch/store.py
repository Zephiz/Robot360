"""Combined maps on disk: original walks, immutable revisions and what was removed."""

from __future__ import annotations

import json
import os
import shutil
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
from scipy.spatial import cKDTree
from scipy.spatial.transform import Rotation

from .match import flat
from .walk import (
    FREE, UNKNOWN, WALL, StitchError, apply, blend_weights, place, read_grid, read_walk, session_folder, sha256, write_grid, write_pcd,
)

MARKER = 'Review only. Not a navigation map.'  # Field and Wizard look for these words
COPIED = ('full_cloud.pcd', 'occ_grid.pgm', 'occ_grid.yaml', 'occ_grid_id_map.toml', 'gps.txt')


def now():
    return datetime.now(timezone.utc).isoformat(timespec='seconds')


def write_json(path, value):
    temporary = path.with_name(path.name + '.part')
    temporary.write_text(json.dumps(value, indent=1) + '\n', encoding='utf-8', newline='\n')
    os.replace(temporary, path)


def prints(folder):
    """The SHA-256 of every file under a folder, by its path inside it."""
    return {path.relative_to(folder).as_posix(): sha256(path) for path in sorted(folder.rglob('*')) if path.is_file()}


def changed(folder, expected):
    """The first expected file that is missing or different, or None."""
    for name, value in expected.items():
        path = folder / name
        if not path.is_file() or sha256(path) != value:
            return name
    return None


def copy_walk(source, target):
    """Copy what stitching needs, then compare every file with the original."""
    part = target.with_name(target.name + '.part')
    if part.exists():
        shutil.rmtree(part)
    session = session_folder(source)
    files = [(source / name, part / name) for name in COPIED if (source / name).exists()]
    inner = part / '.sessions' / 'session_0'
    for path in sorted(session.rglob('*')):
        if path.is_file() and path.suffix in ('.txt', '.pose', '.pcd') and path.name != 'full_cloud.pcd':
            files.append((path, inner / path.relative_to(session)))
    for origin, copy in files:
        copy.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(origin, copy)
        if sha256(origin) != sha256(copy):
            raise StitchError(f'{origin.name} changed while it was copied. Try again.')
    os.replace(part, target)


class Section:
    """One walk with its accepted position. `record` is what a revision stores."""

    def __init__(self, walk, record):
        self.walk, self.record, self.name = walk, record, record['name']
        self.points = self._place_cloud()
        self.kept = np.ones(len(self.points), bool)
        self.cleared = np.zeros((0, 2))

    @property
    def rigid(self):
        return 'transform' in self.record

    def _place_cloud(self):
        points = self.walk.cloud[:, :3].astype(float)
        if self.rigid:
            placed = apply(np.array(self.record['transform']), points)
        else:
            placed = place(points, blend_weights(self.walk), self.walk.centres, np.array(self.record['pieces']))
        return placed.astype(np.float32)

    def poses(self):
        """Every saved robot position in map axes."""
        out = self.walk.poses.copy()
        if self.rigid:
            return np.array(self.record['transform']) @ out
        for group, centre, piece in zip(self.walk.groups, self.walk.centres, np.array(self.record['pieces'])):
            for index in group:
                local = out[index].copy()
                local[:3, 3] -= centre
                out[index] = piece @ local
        return out

    def cloud(self):
        """The section's points in map axes with their original intensity, before removals."""
        out = self.walk.cloud.copy()
        out[:, :3] = self.points
        return out

    def plan(self):
        """Known floor cells: positions in the map, plus a lookup from map back to cells."""
        image, origin = read_grid(self.walk.folder)
        points = self.walk.cloud[:, :2].astype(float)
        if self.rigid:
            turn, shift = flat(np.array(self.record['transform']))
            tree = moves = None
        else:
            a, b = points - points.mean(0), self.points[:, :2] - self.points[:, :2].mean(0)
            cross = a.T @ b
            angle = np.arctan2(cross[0, 1] - cross[1, 0], np.trace(cross))
            turn = Rotation.from_euler('z', angle).as_matrix()[:2, :2]
            shift = self.points[:, :2].mean(0) - turn @ points.mean(0)
            base = points @ turn.T + shift
            tree, moves = cKDTree(base), self.points[:, :2] - base
        rows, columns = np.where(image != UNKNOWN)
        known = ((np.c_[columns, rows] + 0.5) * 0.1 + origin) @ turn.T + shift
        if tree is not None:
            known = known + moves[tree.query(known, workers=-1)[1]]

        def value_at(cells):
            spot = cells
            if tree is not None:
                for _ in range(4):
                    spot = cells - moves[tree.query(spot, workers=-1)[1]]
            x, y = np.floor(((spot - shift) @ turn - origin) * 10).astype(int).T
            ok = (x >= 0) & (x < image.shape[1]) & (y >= 0) & (y < image.shape[0])
            out = np.full(len(cells), UNKNOWN, np.uint8)
            out[ok] = image[y[ok], x[ok]]
            return out

        return known, value_at


def compose(sections, only=None):
    """Merge floor grids. A wall wins over free floor, except where an object was removed."""
    plans = [section.plan() for section in sections]
    corners = np.vstack([known for known, _ in plans])
    low = np.floor(corners.min(0) * 10) - 6
    width, height = (np.ceil(corners.max(0) * 10) + 6 - low).astype(int)
    cells = (np.indices((height, width))[::-1].reshape(2, -1).T + 0.5) * 0.1 + low / 10
    layers = []
    for section, (_, value_at) in zip(sections, plans):
        layer = value_at(cells)
        if len(section.cleared):
            index = np.floor(section.cleared * 10 - low).astype(int)
            mask = np.zeros((height, width), bool)
            for dy in (-1, 0, 1):
                for dx in (-1, 0, 1):
                    y, x = np.clip(index[:, 1] + dy, 0, height - 1), np.clip(index[:, 0] + dx, 0, width - 1)
                    mask[y, x] = True
            layer[mask.ravel() & (layer == WALL)] = UNKNOWN
        layers.append(layer)
    stack = np.array(layers)
    merged = np.where((stack == WALL).any(0), WALL, np.where((stack == FREE).any(0), FREE, UNKNOWN)).astype(np.uint8)
    known = (stack != UNKNOWN).sum(0) > 1
    clash = known & (stack == WALL).any(0) & (stack == FREE).any(0)
    return merged.reshape(height, width), low / 10, int(known.sum()), int(clash.sum())


def sample(points):
    """A few hundred placed points, to prove later that a section still lands where it was accepted."""
    return points[:: max(len(points) // 400, 1)].astype(float).round(5)


class CombinedMap:
    def __init__(self, folder):
        self.folder = Path(folder)
        if not (self.folder / 'map.json').exists():
            raise StitchError(f'{self.folder} is not a combined map. Create one with "new" first.')
        self.info = json.loads((self.folder / 'map.json').read_text(encoding='utf-8'))
        if self.info.get('format') != 1:
            raise StitchError('This combined map was made by a newer version. Update Robot360.')

    @staticmethod
    def create(folder, name, walks):
        """Start from one walk, or from walks with already accepted positions."""
        folder = Path(folder)
        if folder.exists() and any(folder.iterdir()):
            raise StitchError(f'{folder} already has files in it. Choose a new folder.')
        (folder / 'walks').mkdir(parents=True, exist_ok=True)
        (folder / 'revisions').mkdir(exist_ok=True)
        write_json(folder / 'map.json', dict(format=1, name=name, current=0, revisions=[]))
        store, sections = CombinedMap(folder), []
        for source, transform in walks:
            if any(store.duplicate(source, sections)):
                raise StitchError(f'{Path(source).name} is listed twice.')
            walk = store.take(source)
            sections.append(Section(walk, store.describe(walk, transform=np.asarray(transform, float).tolist())))
        store.publish(sections, [], 'Started from ' + ', '.join(s.name for s in sections), {})
        return store

    def take(self, source):
        source = Path(source)
        read_walk(source)
        target = self.folder / 'walks' / source.name
        if not target.exists():
            copy_walk(source, target)
        elif sha256(target / 'full_cloud.pcd') != sha256(source / 'full_cloud.pcd'):
            raise StitchError(f'This map already keeps a different walk called {source.name}. Rename the new one first.')
        return read_walk(target)

    def describe(self, walk, **position):
        return dict(
            name=walk.name, recorded=float(walk.times[0]), cloud_sha256=sha256(walk.folder / 'full_cloud.pcd'),
            path_sha256=sha256(session_folder(walk.folder) / 'poses.txt'), points=len(walk.cloud), files=prints(walk.folder),
            **position,
        )

    def duplicate(self, source, sections):
        """Names of sections that hold the same recording, also when it was renamed or trimmed."""
        source = Path(source)
        times = read_walk(source).times
        cloud, path = sha256(source / 'full_cloud.pcd'), sha256(session_folder(source) / 'poses.txt')
        for section in sections:
            same_time = np.isin(times, section.walk.times).mean() > 0.2
            if same_time or section.record['cloud_sha256'] == cloud or section.record['path_sha256'] == path:
                yield section.name

    def revision_folder(self, number):
        return self.folder / 'revisions' / f'{number:04d}'

    def recipe(self, number=None):
        number = number or self.info['current']
        entry = next((item for item in self.info['revisions'] if item['number'] == number), None)
        if entry is None:
            raise StitchError(f'There is no revision {number}.' if number else 'This combined map was never finished. Start it again in a new folder.')
        path = self.revision_folder(number) / 'recipe.json'
        # Maps from the first version have no fingerprint of the recipe.
        if not path.is_file() or entry.get('recipe_sha256', sha256(path)) != sha256(path):
            raise StitchError(f'Revision {number} is damaged: recipe.json is missing or changed. Use another revision.')
        return json.loads(path.read_text(encoding='utf-8'))

    def load(self, number=None):
        """Return the sections and removals of a revision, checked against the originals."""
        recipe, sections = self.recipe(number), []
        for record in recipe['sections']:
            folder = self.folder / 'walks' / record['name']
            path = (session_folder(folder) / 'poses.txt').relative_to(folder).as_posix()
            files = record.get('files') or {'full_cloud.pcd': record['cloud_sha256'], path: record['path_sha256']}
            bad = changed(folder, files)
            if bad:
                raise StitchError(f'{bad} in the stored copy of {record["name"]} is missing or changed. Restore it before you continue.')
            walk = read_walk(folder)
            section = Section(walk, record)
            if abs(sample(section.points) - np.array(record['placed_sample'])).max() > 0.001:
                raise StitchError(f'{record["name"]} no longer lands on its saved position. Nothing was changed.')
            sections.append(section)
        self.use_removals(sections, recipe['removed'])
        return sections, recipe['removed']

    def use_removals(self, sections, removed):
        """Leave out the objects that were removed. One that waits for approval, or was put back, stays in the map."""
        by_name = {section.name: section for section in sections}
        for section in sections:
            section.kept[:] = True
            section.cleared = np.zeros((0, 2))
        for item in removed:
            if item['restored']:
                continue
            section = by_name[item['section']]
            name = f'{item["id"]}.npy'
            if 'sha256' in item and changed(self.folder / 'removals', {name: item['sha256']}):
                raise StitchError(f'removals/{name} is missing or changed. Restore it before you continue.')
            index = np.load(self.folder / 'removals' / name, allow_pickle=False)
            section.kept[index] = False
            section.cleared = np.vstack([section.cleared, section.points[index, :2]])

    def publish(self, sections, removed, summary, checks, current=True):
        """Write a complete new revision beside the old ones, then switch to it."""
        saved = [item['number'] for item in self.info['revisions']]
        # A folder that map.json does not list is left from a save that was interrupted. Keep it, but never reuse its number.
        saved += [int(path.name) for path in (self.folder / 'revisions').iterdir() if path.name.isdigit()]
        # Field numbers its versions itself, because this copy may not hold all of them.
        number = max(*saved, self.info.get('last', 0), 0) + 1
        final = self.revision_folder(number)
        part = final.with_name(final.name + '.part')
        if part.exists():
            shutil.rmtree(part)
        for section in sections:
            section.record['placed_sample'] = sample(section.points).tolist()
        checks = dict(checks, **self.write(part, sections, removed, number, summary))
        recipe = dict(
            format=1, map=self.info['name'], revision=number, based_on=self.info['current'], created=now(), summary=summary,
            sections=[section.record for section in sections], removed=removed, checks=checks,
            stitched_sha256=sha256(part / 'stitched.pcd'), files=prints(part),
        )
        write_json(part / 'recipe.json', recipe)
        os.replace(part, final)
        self.info['revisions'].append(dict(
            number=number, created=recipe['created'], summary=summary, accepted=current, recipe_sha256=sha256(final / 'recipe.json'),
        ))
        if current:
            self.info['current'] = number
        write_json(self.folder / 'map.json', self.info)
        return number

    def write(self, part, sections, removed, number, summary):
        """Write the files of a revision, except its recipe. Returns what was counted on the way."""
        part.mkdir(parents=True)
        self.use_removals(sections, removed)
        clouds = []
        for index, section in enumerate(sections):
            clouds.append(section.cloud()[section.kept])
            path = part / '.sessions' / f'session_{index}' / 'poses.txt'
            path.parent.mkdir(parents=True)
            rows = section.poses()
            turns = Rotation.from_matrix(rows[:, :3, :3]).as_quat()
            path.write_text(''.join(
                line.split()[0] + ' ' + ' '.join(f'{v:.9f}' for v in (*row[:3, 3], *turn)) + '\n'
                for line, row, turn in zip(section.walk.pose_lines, rows, turns)
            ), newline='\n')
        write_pcd(part / 'stitched.pcd', clouds)
        image, origin, shared, clash = compose(sections)
        write_grid(part, image, origin)
        write_json(part / 'alignment.json', dict(
            usage=MARKER, map=self.info['name'], revision=number, source_folders=[s.name for s in sections],
            points=[len(c) for c in clouds], summary=summary,
        ))
        return dict(points=sum(map(len, clouds)), shared_floor_cells=shared, disagreeing_floor_cells=clash)

    def rebuild(self, number):
        """Make the files of a damaged revision again from the original walks. Its recipe must still be whole."""
        folder = self.revision_folder(number)
        part, damaged = folder.with_name(folder.name + '.part'), folder.with_name(folder.name + '.damaged')
        if damaged.exists() and not folder.exists():  # an earlier rebuild was interrupted between its last two steps
            os.replace(damaged, folder)
        recipe = self.recipe(number)
        expected = recipe.get('files') or {'stitched.pcd': recipe['stitched_sha256']}
        if not changed(folder, expected):
            return False
        sections, removed = self.load(number)
        for path in (part, damaged):
            if path.exists():
                shutil.rmtree(path)
        self.write(part, sections, removed, number, recipe['summary'])
        bad = changed(part, expected)
        if bad:
            shutil.rmtree(part)
            raise StitchError(f'{bad} did not come out the same as before, so revision {number} was left as it is. Use another revision.')
        shutil.copyfile(folder / 'recipe.json', part / 'recipe.json')
        os.replace(folder, damaged)
        os.replace(part, folder)
        shutil.rmtree(damaged)
        return True

    def use(self, number):
        """Switch to a stored revision after checking its files. Nothing is rebuilt or deleted."""
        recipe = self.recipe(number)
        bad = changed(self.revision_folder(number), recipe.get('files') or {'stitched.pcd': recipe['stitched_sha256']})
        if bad:
            raise StitchError(f'Revision {number} is damaged: {bad} is missing or changed. The current map is still revision {self.info["current"]}.')
        self.load(number)
        for item in self.info['revisions']:
            if item['number'] == number:
                item['accepted'] = True
        self.info['current'] = number
        write_json(self.folder / 'map.json', self.info)
