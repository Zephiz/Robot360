# Add a section to a combined map

`mapstitch` joins a newly recorded walk to a map you already accepted. The accepted map stays exactly where it is and only the new walk moves. It runs offline on a PC. It never contacts the robot and never changes your original map folders.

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
| Put a removed object back | `python -m mapstitch restore MAP R0001` |

`MAP` is a new folder that the tool manages. It keeps its own checked copy of each walk, so allow for that disk space.

## What the result means

| Result | What happens |
| --- | --- |
| **Good** | The new revision becomes the current map. |
| **Weak** | The new revision is saved as a draft. The current map stays the same until you accept the draft with `use`. |
| **Not joined** | Nothing changes. The reasons are listed. |

A walk is refused when it fits two places about equally well, when too little of it overlaps the map, when its matches disagree, or when its walls stand in open floor on the map. It is also refused when less than a tenth of the part that lies on the map matches it. Below three tenths the result is **Weak**. A match that contradicts the others is dropped and does not count.

The result also gives a possible error for the least certain part of the walk. It grows with the distance from the nearest match. Above 30 cm the result is **Weak**. These limits come from two indoor walks and one outdoor site, so expect to adjust them.

To test a match, the tool hides some of the matching places and checks that the others predict them. A good score shows that the walks agree with each other. It does not prove the distances are correct, so check a known length on site.

For a dependable join, start the new walk inside the mapped area, and meet the map again at a second place at least 8 m away.

## What stays safe

- Every revision is built from the original walks. Exports are never moved or thinned again.
- Every revision stores how each walk lines up with the map. Notes, stops and measurements made on one of the walks can then follow it to the combined map.
- Earlier revisions stay on disk. Going back does not rebuild or delete anything.
- The same recording is refused the second time, even if the folder was renamed or the recording was trimmed.
- If any stored file of a walk is missing or changed, or a section no longer lands on its accepted position, the tool names it and stops.
- A damaged earlier revision is not used. The current map stays as it is.
- If a save is interrupted, the accepted map stays current and the next save works. The unfinished folder stays in `revisions` and is not used.
- Maps made before 23 December 2026 have fewer stored checks. They still open, and new revisions get the full checks.

## Objects that are gone

When a later walk looks straight through a solid object, the tool leaves that object out of the new revision and lists it. Its points stay in the original walk, and `restore` brings it back. Glass, mesh and railings that let some beams through are kept. This check needs the separate scans in both walks (`lidar_cloud`). If something as large as a wall seems to be gone, the result is **Weak**, because the walk may be in the wrong place.

## Limits

- Open outdoor areas have few walls to match. A walk there is often refused.
- The new walk may bend to fit the map. The accepted map never does, so an error already in it stays.
- Localizing the robot on a combined map has not been tested.
- Long walks take several minutes.

## Tests

`python -m unittest mapstitch.test_mapstitch` in `workshop` records walks through a made-up building and checks joining, refusing, removing, restoring and going back.
