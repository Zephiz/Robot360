# Measuring check and new maps

## Check the ruler with a tape

This takes one person about half an hour on site. Use a visit whose QA report passed, on a floor that has not changed since it was mapped.

1. Open the visit in **360** and press **D**. Leave **Snap to edges** on.
2. Measure six things that are easy to tape. Use two door widths, two distances between walls (one over 5 m), one floor to ceiling height and one object such as a table. Name each one in the list.
3. Open **Measurements → Tape check → Tape sheet** and print it. Each line has a picture and a blank.
4. Tape each one between the same two points. Write the length to the nearest centimetre.
5. Type the lengths into **Tape check**. Press **Report** and save the PDF in the team's shared folder.

**Pass:** at least five of the six differences are within the ± shown beside them. If every length is off by the same share, or the camera height looks wrong, **Tape check** offers a correction. Keep the report from before and after you use it.

If one length is metres off, a click probably went past an edge or through a gap in the point cloud. Measure it again before you count it.

## Undo, saving and heights

- **Ctrl+Z** takes back one thing at a time: a new measurement, a moved end, a name, a tape length or a correction. **Ctrl+Y** or **Ctrl+Shift+Z** puts it back. While you are still dragging, **Ctrl+Z** or **Esc** cancels the drag.
- Everything is saved as you go. If a save fails, the list says **Not saved yet, trying again** and keeps trying. Your changes also stay in that browser, so they come back and are saved when you open the visit there again. If someone else has changed the same measurement in the meantime, theirs stays.
- If two people measure on the same visit at the same moment, the first save counts. The other page says so and keeps a copy of its own measurements in that browser, so nothing is replaced without a word.
- In a top view, one click can land on the floor and the other on something high up. The line then slopes and reads too long. Robot360 tells you when the ends are at different heights and shows the distance across. **Make it level** measures across at the height of the first point.

## When a floor gets a new map

Every map has its own origin and direction, so a position only means something together with its map. Robot360 stores the map's name with each position. It never rewrites a stored position because the map changed.

1. Open the site. A visit on a map that is not lined up yet is listed like the others, with a warning, and shows its own floor plan.
2. Choose **Line up the maps** in the warning. It takes about a minute.
3. Look at the picture. Accept it only if the pink walls sit on the black ones. A wrong match can be taken back later.

This works on the host computer, for any two maps the site's visits were made on, also when a map is not in the map library. **Wizard → Map a floor** still offers **Line them up** for maps in the library.

| Item | With an accepted alignment | Without one |
| --- | --- | --- |
| Notes | Shown at the same place in the building. The card names the earlier map. | Shown on the picture they were made on. |
| Visits | On one floor plan. **Compare** and **Another date** work between them. | Listed with a warning, each on its own plan. |
| Stops, rooms and the design model | Shown at the same place. | Kept, and shown again once a visit on their map is on the plan. |
| Measurements in a visit processed again on the new map | Drawn dashed at the same place in 360, the cloud and the floor plan, and listed under the earlier map. | Listed with their lengths and the reason they are not drawn. Clicking one goes to the moment it was measured. |

An older measurement shows the length that was measured on its own map, with that map's tape correction. Lining maps up only turns and shifts it, so the length does not change. What can be slightly off is its place: the list says how closely the two maps match, often a few centimetres, and an end can sit that far from the wall. If something was moved or rebuilt since, the line shows how it was. Measure again to get today's length.

Older measurements can be moved, renamed and deleted like the others, with **Undo**. On a touch screen, tap one on the plan first and then drag it, so that moving the plan never moves a line. Moving the whole line keeps its length. Moving an end measures it again, so it becomes a measurement of the new map. **Reset ends** puts either back. **Clear** deletes only what was measured on the new map. A measurement that is not drawn can be deleted from the list. The CSV gives their positions on the earlier map.

The newest map that shows the whole floor becomes the floor plan, once it is lined up. A map of only a part of the floor does not replace the plan. Moving a pin on the new map stores the new position with the new map's name, and the note's history keeps the old one. Processing a visit on its first map again restores its original positions and measurements.

**Sites made before December 2026** did not record which map each visit used. Press **Refresh runs** once on each site to add the names from the processed visits. Visits on a map that is not lined up are then listed with the warning.

The alignment turns and shifts the floor plan and corrects the floor height. It does not correct a tilted or bent map.

A combined map made with [Add a section](map-sections.md) counts as the same map. It stores how each walk in it lines up, and saving it to the map library accepts those alignments, so findings follow it. For now it is still for review only.

## When a visit is cut again

Notes stay on the picture they were made on. If that moment is not in the new cut, the note opens at the nearest picture and says so, on its card, in the list and on the Site page. Include that part in the cut again and the note goes back to it.

## Benchmark

`npm run bench:cloud` measures the point cloud viewer and the ruler on a made-up building with known sizes. It takes about a minute and needs a browser. On the cloud container that ran it on 23 December 2026, which has no graphics card:

| | Before | After |
| --- | --- | --- |
| Point at the second end, 1.2 million points | 84 ms | 4 ms |
| Point at the second end, 4.4 million points | 248 ms | 4 ms |
| Draw the cloud from the robot, 4.4 million points | 399 ms | 176 ms |
| Door 0.90 m wide, **Snap to edges** on | up to 25 cm short, or the click went through the door | 0.89 m |

- With **Snap to edges** on, half of the readings were within 0.6 cm and the worst was 4 cm off.
- With it off, a click three pixels past a door frame goes through the opening and reads metres too long. The shown ± does not cover that.
- Clicks can pass through a wall where the map is thin. With map points 2 cm apart, 0.8 % of clicks did. With points 5 cm apart, 16 % did. Check how dense the robot's own maps are before changing how clicks are matched.
- The viewer keeps the map within 45 m of the robot's path, on a 3 cm grid. Process now prints how much lies further away. The LAS export has every point.
