# Checks used for the combined branch test, 22 December 2026

These scripts run the real Process on made-up visits. They belong to this test branch only and are not meant for `main`.
Run each one from the repository root, for example `node test/combined-check/real.mjs "$PWD"`.

- `real.mjs`: a visit processed again with another cut and another map.
- `two-parts.mjs`: a stopped and continued run without the part list that Collect writes.
- `lost-part.mjs <repo> <1 or 2>`: a stopped run whose part 1 or 2 has no X5 clip.
- `lost-still.mjs <repo> <1 or 2> still`: the same, when the remaining part cannot be matched to the robot.
- `track.mjs <bodyshift.mjs>`: how well a tracker follows a made-up robot body with a known direction, in hard cases.
