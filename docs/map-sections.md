# Add a section to a combined map

`mapstitch` joins a newly recorded walk to a map you already accepted. The accepted map stays exactly where it is and only the new walk moves. It never changes your original map folders. This page is for the command line. Field uses the same tool in a [draft that is not on the robot yet](../field/README.md#join-sections-into-one-map).

Results are for review. Field and the Wizard show them as **Preview only** and will not load them for navigation.

## Set up once

You need Python 3.10 or newer.

```
pip install numpy scipy small_gicp
cd workshop
```

## Use it

Walks are the original map folders from the robot, each with `full_cloud.pcd`, `occ_grid.pgm`, `occ_grid.yaml` and its saved path.

| To | Run |
| --- | --- |
| Start from one walk | `python -m mapstitch new MAP WALK` |
| Start from walks you already joined | `python -m mapstitch new MAP WALK1 WALK2 --at WALK2.txt` (one 4×4 position file for each walk after the first) |
| Add a walk | `python -m mapstitch add MAP WALK` |
| Add a walk with a rough start position | `python -m mapstitch add MAP WALK --near X Y DEGREES` |
| See revisions and removed objects | `python -m mapstitch show MAP` |
| Go back, or accept a draft | `python -m mapstitch use MAP REVISION` |
| Remove objects that are gone | `python -m mapstitch remove MAP R0001 R0002`, or `remove MAP --all` |
| Put a removed object back | `python -m mapstitch restore MAP R0001` |
| Repair a damaged revision | `python -m mapstitch rebuild MAP REVISION` |

`MAP` is a new folder that the tool manages. It keeps its own checked copy of each walk, so allow for that disk space.

## What the result means

| Result | What happens |
| --- | --- |
| **Good** | The new revision becomes the current map. |
| **Weak** | The new revision is saved as a draft, with the reasons. The current map stays the same until you accept the draft with `use`. |
| **Poor** | The same as weak, with a warning that the walk may be in the wrong place. You decide. Look at the draft first. |

No match is refused. A draft changes nothing until you accept it, and after that `use` still goes back to any earlier revision. `--accept-weak` accepts a weak match at once, but never a poor one.

A match is **Poor** when the walk fits two places about equally well, when too little of it overlaps the map, when its matches disagree, or when its walls stand in open floor on the map. It is also poor when less than a tenth of the part that lies on the map matches it, when there are few walls, or when tracking broke and one part does not meet the map. Below three tenths the result is **Weak**. A match that contradicts the others is dropped and does not count.

The result also gives a possible error for the least certain part of the walk. It grows with the distance from the nearest match. Above 30 cm the result is **Weak**. These limits come from two indoor walks and one outdoor site, so expect to adjust them.

To test a match, the tool hides some of the matching places and checks that the others predict them. A good score shows that the walks agree with each other. It does not prove the distances are correct, so check a known length on site.

For a dependable join, start the new walk inside the mapped area, and meet the map again at a second place at least 8 m away.

## What stays safe

- Every revision is built from the original walks. Exports are never moved or thinned again.
- Earlier revisions stay on disk. Going back does not rebuild or delete anything.
- The same recording is not added a second time, even if the folder was renamed or the recording was trimmed.
- If any stored file of a walk is missing or changed, or a section no longer lands on its accepted position, the tool names it and stops.
- A damaged earlier revision is not used. The current map stays as it is. `rebuild` makes its files again from the original walks and checks that they came out the same.
- If a save is interrupted, the accepted map stays current and the next save works. The unfinished folder stays in `revisions` and is not used.
- Maps made before 23 December 2026 have fewer stored checks. They still open, and new revisions get the full checks.

## Objects that are gone

When a later walk looks straight through a solid object, the tool lists that object. It stays in the map until you approve it with `remove`, which saves a new revision without it. Its points stay in the original walk, and `restore` brings it back. Glass, mesh and railings that let some beams through are kept. This check needs the separate scans in both walks (`lidar_cloud`). If something as large as a wall seems to be gone, the result is **Weak**, because the walk may be in the wrong place. After a **Poor** match the tool does not look for objects that are gone.

## Limits

- Open outdoor areas have few walls to match. A walk there often gets a poor match. When there is not a single wall to compare, there is no place to show and the map stays as it was. Give a rough start position with `--near`.
- The new walk may bend to fit the map. The accepted map never does, so an error already in it stays.
- Localizing the robot on a combined map has not been tested.
- Long walks take several minutes. Matching one substation walk to a map of 19.7 million points took 4 minutes and 2.9 GB of memory on two processor cores.

## Tests

`python -m unittest mapstitch.test_mapstitch` in `workshop` records walks through a made-up building and checks joining, the warning for a poor match, removing, restoring, repairing and going back. `node test/join-real.mjs` runs a whole join the way Field does.
