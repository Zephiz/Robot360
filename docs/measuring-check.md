# Measuring check and new maps

## Check the ruler with a tape

This takes one person about half an hour on site. Use a visit whose QA report passed, on a floor that has not changed since it was mapped.

1. Open the visit in **360** and press **D**. Leave **Snap to corners and edges** on. It is under **⋯** on the bar at the top.
2. Measure six things that are easy to tape. Use two door widths, two distances between walls (one over 5 m), one floor to ceiling height and one object such as a table. Name each one in the card that opens beside it.
3. Open **Notes → Measured → ⋯ → Tape check → Tape sheet** and print it. Each line has a picture and a blank.
4. Tape each one between the same two points. Write the length to the nearest centimetre.
5. Type the lengths into **Tape check**. Press **Report** and save the PDF in the team's shared folder.

**Pass:** at least five of the six differences are within the ± shown beside them. If every length is off by the same share, or the camera height looks wrong, **Tape check** offers a correction. Keep the report from before and after you use it.

If one length is metres off, a click probably went past an edge or through a gap in the point cloud. Measure it again before you count it.

## Undo, saving and heights

- **Ctrl+Z** takes back one thing at a time: a new measurement, a moved end, a name, a tape length or a correction. **Ctrl+Y** or **Ctrl+Shift+Z** puts it back. While you are still dragging, **Ctrl+Z** or **Esc** cancels the drag.
- Everything is saved as you go. If a save fails, a line above the play bar says **Measurements not saved yet, trying again**, and it keeps trying. Your changes also stay in that browser, so they come back and are saved when you open the visit there again. If someone else has changed the same measurement in the meantime, theirs stays.
- Two people can measure on the same visit. Each save keeps what the other added or changed.
- A line between two heights has three lengths. The card shows **Straight**, **Across** and **Height**, and the one you pick counts everywhere: in the list, on the views and in the spreadsheet. You can pick another one later. Seen from above, one click can land on the floor and the other on something high up, so **Across** is picked for you there. If you move an end, the picked length follows it.

## When a floor gets a new map

Every map has its own origin and direction, so a position only means something together with its map. Robot360 stores the map's name with each position. It never rewrites a stored position because the map changed.

1. In **Wizard → Map a floor**, choose **Line them up** for the older map. Accept it only if the pink walls sit on the black ones. For any other pair of maps, run `node workshop/maps.mjs align <site> <floor> --from <map> --to <map>`, check the picture and run the accept command it prints as `node workshop/maps.mjs accept …`.
2. Open the site again. Visits on either map now show on the floor's plan.

| Item | With an accepted alignment | Without one |
| --- | --- | --- |
| Notes | Shown at the same place in the building. The card names the earlier map. | Shown on the picture they were made on. |
| Stops, rooms and the design model | Shown at the same place. | A new visit is left out of the site, with the reason and the command to run. |
| Measurements in a visit processed again on the new map | Drawn dashed at the same place in 360, the cloud and the floor plan, and listed under the earlier map. | Listed with their lengths and the reason they are not drawn. Clicking one goes to the moment it was measured. |

An older measurement shows the length that was measured on its own map, with that map's tape correction. Lining maps up only turns and shifts it, so the length does not change. What can be slightly off is its place: the list says how closely the two maps match, often a few centimetres, and an end can sit that far from the wall. If something was moved or rebuilt since, the line shows how it was. Measure again to get today's length.

Older measurements can be moved, renamed and deleted like the others, with **Undo**. On a touch screen, tap one on the plan first and then drag it, so that moving the plan never moves a line. Moving the whole line keeps its length. Moving an end measures it again, so it becomes a measurement of the new map. **More details → Put the ends back** undoes either. **Delete all** deletes only what was measured on the new map. A measurement that is not drawn can be renamed and deleted from the list. The spreadsheet gives their positions on the earlier map.

The floor keeps the plan it started with while a visit still uses that map. Moving a pin on the new map stores the new position with the new map's name, and the note's history keeps the old one. Processing a visit on its first map again restores its original positions and measurements.

**Sites made before December 2026** did not record which map each visit used. The first **Refresh runs** adds the names from the processed visits. If such a site has visits on two maps that are not lined up, the refresh stops, changes nothing and names the visits and both maps. Line the maps up and refresh again. Until then the site opens as it did before, with those visits drawn in the wrong place on the plan.

The alignment turns and shifts the floor plan and corrects the floor height. It does not correct a tilted or bent map. **Compare** still needs two visits on the same map.

A combined map made with [Add a section](map-sections.md) keeps its accepted sections where they were. It is for review only and is not in the map library yet. When it is, save each section's position as an accepted alignment so that findings follow it.

## Benchmark

`npm run bench:cloud` measures the point cloud viewer and the ruler on a made-up building with known sizes. It takes about a minute and needs a browser. On the cloud container that ran it on 23 December 2026, which has no graphics card:

| | Before | After |
| --- | --- | --- |
| Point at the second end, 1.2 million points | 84 ms | 4 ms |
| Point at the second end, 4.4 million points | 248 ms | 4 ms |
| Draw the cloud from the robot, 4.4 million points | 399 ms | 176 ms |
| Door 0.90 m wide, **Snap to corners and edges** on | up to 25 cm short, or the click went through the door | 0.89 m |

- With **Snap to corners and edges** on, half of the readings were within 0.6 cm and the worst was 4 cm off.
- With it off, a click three pixels past a door frame goes through the opening and reads metres too long. The shown ± does not cover that.
- Clicks can pass through a wall where the map is thin. With map points 2 cm apart, 0.8 % of clicks did. With points 5 cm apart, 16 % did. Check how dense the robot's own maps are before changing how clicks are matched.
- The viewer keeps the map within 45 m of the robot's path, on a 3 cm grid. Process now prints how much lies further away. The LAS export has every point.
