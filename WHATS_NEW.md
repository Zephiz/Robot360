# What's new in Robot360

## 30 Dec 2026

- **Field → Live** has an **AI** button on a robot with the detection AI. It is off every time Live opens. While nobody has it on, the AI looks at no camera and decides nothing. Turned on, Live shows what the AI sees: boxes with names on the camera pictures, warnings such as **Person close in front**, and the AI's decision with how sure it is. The LiDAR and the front camera open together. View only: the AI never moves, slows or stops the robot, and nothing is saved. Only the button turns it off, so it also goes on while the robot walks or records. The first walk with the AI on has to be a measured one. **Nobody close** is only about people and vehicles that the AI found, not about walls, holes, steps or somebody it missed. Tried with the real AI program on the pretend robot, not on the robot itself.
- **Field: Stop robot** is at the top as soon as a phone has had no answer twice in a row, also when nothing was running before. Somebody can have started the robot from elsewhere meanwhile. The button also stays there while a stop waits for its answer.

## 29 Dec 2026

- **Field → Live** shows what the robot's LiDAR sees now, with the look of the 360 viewer: from the robot, freely or from above, with or without the ceiling. Drag to look around while the robot walks. The saved map can lie faintly behind it. The front and rear camera open beside it. Open one, two or all three, and enlarge any of them. The camera previews pause while the robot walks or Field makes a map, unless Field records that camera. **Stop route** stays on the screen. Nothing is saved, and it only runs while somebody looks. Everybody who is signed in can open it, also with a watch code. Tried on the pretend robot, with one minute of LiDAR recorded on the real one. It needs a Field update on the robot.
- **Field: Stop** also works while another finger rests on the screen, for example on a map or a LiDAR picture. It stays on the screen when a route on the controller goes on after a pause of more than three minutes. If the robot does not confirm a stop, every device goes on offering **Stop robot**, and the reason stays beside it on every screen until the next tap or until the robot says that it has no task. On an enlarged page, moving the page with a finger on Stop stops nothing. In **Live**, a lost connection now says what still stops the robot, and Stop gets through sooner after a gap in the Wi-Fi.

## 24 Dec 2026

- **Field: Stop route is at the top of every screen** while the robot walks, also on Runs, New route, a mark's description, the large map and a question. During a recording without a route it says **Stop recording**. Tested in simulation only, like the other changes of today. They need a Field update on the robot.
- **Field: every signed-in device can stop a route** with one tap, without taking control. Stop also keeps working for a day after you unpair or your 12 hours end, without the password.
- **Field → Start route** shows the map and warns when the robot is more than 1.5 m from point 1 or does not say that it stands still. Field looks at the robot again right before each point. If it was moved, lost its position or the map changed, it does not get the point and the screen says why.
- **Field** says when the robot does not answer and how old its position is. The arrow on the map then turns grey.
- **Field → Localize robot** is now **Change position**. It shows where the robot will be placed and asks before it sends the position.
- **Field: a start or recording that fails shows in red** with the reason. **Stop not confirmed** is red too, and ending such a run asks whether the robot stands still.
- **Field → Let someone watch** makes a code for somebody who should only look. They type it instead of the password. They can see the run, the map, the cameras and the files, and stop a route. They can never take control. A new code, or **Turn it off**, signs out everyone who used the old one.
- **Field → Mark location** works without a connection. The mark waits on the phone, with its description, and is sent when the robot answers again. The robot adds the place where it was when you tapped, also when the run is already finished.
- **Field → Finish** says that the run is saved and where to find it.
- **Field: Stop robot** also appears when the robot walks without a run in Field, for example after a crash or for another program. Every screen says it when the robot may still be walking after a stop. While you record, it says **Stop all**, and **Stop recording only** on the run lets the robot walk on.
- **Field → Continue** shows its warnings at once and does not wait for the map. A button that moves the robot works one second after it appeared or moved, so a quick second tap on something else never starts the robot.
- **Field: a stop tapped without a connection** no longer ends a run that somebody else started later. Tap **Stop** again to stop that one. The message stays beside Stop until you do. A stop tapped right after a slow start always counts.
- **Field → Live view**: the red alert about a recorder no longer covers Stop when you scroll.
- **Field: signing in again** works while somebody else on the same Wi-Fi types a wrong password. A new device may have to wait a minute.

## 23 Dec 2026

- **Process** joins a walk that the X5 saved in several files. The camera starts a new file about every 30 minutes. Copy all of them into the visit's `x5` folder. The view keeps facing the same way from one file to the next, and a stopped run continues with the files it had already stitched.
- **Process** shows a route that was stopped and continued as one run. The timeline marks each stop and how long it was, such as "Stopped for 5 min 6 s, then part 2". It needs the list of parts that Collect writes for such a route. A part without its robot path or X5 video is left out, and the QA report says so.
- **Process** is about three times as fast on the team's gaming PC. A visit that took 6 minutes takes 2. It makes the 4K copy once instead of twice and uses the graphics card for it.
- **Process** keeps track of which way the robot faces in the picture on long walks and through rooms with different light. It also measures the camera's position at places all over a long walk.
- **Process** follows the X5's real frame rate. On long recordings the robot's position ran up to a quarter of a second off for every 30 minutes. It also corrects a robot clock that slowly drifts from the camera's on walks over 15 minutes.
- **Process** no longer keeps large temporary picture files in the visit, so Google Drive has several gigabytes less to upload for a long visit. Processing an older visit again removes them there too.
- **Notes, stops and rooms stay in place when a floor gets a new map.** Accept the alignment between the two maps and visits on both show on the same plan. The original positions are kept. Without an accepted alignment, a note shows on its picture only. Press **Refresh runs** once on each site. If its visits are on two maps that are not lined up, it stops and names them. See [the guide](docs/measuring-check.md#when-a-floor-gets-a-new-map).
- **Measurements** made before a visit was processed on a new map are listed with their lengths under the earlier map and are not drawn on the new one.
- **Measure** saves new lengths on a visit that already has saved ones. They were refused with "Another tab saved this run". If that happened to you, open the visit again and use **Open draft**, then **CSV**.
- **Snap to edges** finds the side of a door at the frame. It could stop part way under the wall above the door and read the width up to 25 cm short. Measure door widths made with it again.
- **Measure** responds faster on large point clouds.
- **Process** now keeps notes, issues and measurements on the picture they were made on when a visit is cut again. The QA report names any that fall outside the new cut or whose place on the map changed. Close the visit's viewer first.
- **Site** counts the first and last stop as reached when a visit's video is cut exactly to the route. They were shown as missed. Choose **Refresh runs** to update the index.
- **Process** no longer loses track of the robot's direction when a visit is cut a second time. Such a visit could fail the QA report.
- **Add a section** no longer says **Good** when only a small part of a long walk matches the map. It also shows how far off the least certain part of the walk could be. Matches that contradict the others no longer count.
- **Add a section** now works after an interrupted save. It also notices any changed or missing stored file, and will not switch to a damaged earlier revision.
- **Robot simulator.cmd** in the top folder starts a pretend M20 on a PC with Docker Desktop. The real installer and Field run on it, with mapping, routes, cameras, the X5 and switchable faults. See [the guide](tools/robot-sim/README.md).

## 22 Dec 2026

- **Field → Capture** records the path, the robot cameras and the X5 together while you drive with the controller. If one recorder fails, the screen names it and the others keep going. The screens were tested in simulation only. **Wake X5** wakes the camera from standby. The X5 also needs a helper on the robot, which woke, started and stopped a real X5. **Check battery** reads the X5's battery and card space and briefly drops the office Wi-Fi. It has only run in simulation.
- **Field → Capture → X5 clips** lists what is on the X5 card, which run each clip belongs to, and whether a run's clip is really there. Before a run, Field warns about a low X5 battery or a nearly full card. During a run, a red alert names a recorder that drops out. Tested in simulation only.
- **Field** lets other devices watch while one controls. Sign in on the phone to see the live run, map and cameras. It cannot start, stop or move anything until you tap **Take control** and confirm. The run goes on, and the first device then only watches. A lost connection keeps the last screen with its age, and an unfinished run is offered before you start a second one. Tested in simulation only.
- **Field → Routes** shows **Stop not confirmed** until the robot confirms a stop. The screen says that the robot may still be walking, and Field keeps asking it to stop for 3 minutes. Tested in simulation only. Needs a Field update on the robot.
- **Field → Routes** stops the robot when Field itself is restarted or crashes during a route. The robot used to walk on to its point. **Stop** then works without signing in again. Tested in simulation only. Needs a Field update on the robot.
- **Field → Start route** no longer moves the robot when a weak connection delivers the tap late. **Cancel** works while the start is being sent. Start is also refused while Field reads the X5 battery.
- **Field → Stop route** keeps being sent until the robot answers, also when you tapped it without Wi-Fi. A red message says to use the controller meanwhile. A stop counts only after the robot has stood still for 2 seconds, and **Soft E-stop** is sent without waiting for anything.
- **Field → Mark location** saves the time and the robot's position with one tap during a run. Add a description then or later, and jump to it in **View run**.
- **Field → Routes** can record the path and robot cameras with a route. They start before the robot moves and stop with it.
- **Field → Routes → View run** plays the map, the walked path and the robot cameras together right after the robot stops. Tap a point to jump to it.
- **Field → Routes → Continue** finishes a stopped route from where it left off. **Runs** lists each run with the points reached and its recordings. Tested in simulation only. Needs a Field update on the robot.
- **Offline report** now includes every comment and larger pictures, and marks each finding with the visit and video time it came from. A picture saved with an earlier visit is found again. If one is missing, the page names the issue instead of showing an error code.
- **Share** says that a link opens the whole site, not only the current view, and tells you when the other link is still on. Reopen it after changing Wi-Fi to get a link that works on the new network.
- **Outside this network** opens the exact moment after the password page, and always uses the access and password you chose last. People with edit access can add comments in the 360 view.
- **Install Field on robot.cmd** in the top folder updates Field on the robot and installs the X5 helper with a double-click. It backs up the current version first and asks for the robot password. It installed Field and the X5 helper on the team's M20.
- **Collect** can take a run recorded with Field. Choose **Recorded with Field?** in the Collect step, and its map, paths, robot cameras and X5 clips arrive as one session. The robot keeps its copies. An X5 recording over 30 minutes is split into several files. Collect looks for all of them on the card and warns when one is missing. Tested in simulation only. Needs a Field update on the robot.
- **Collect** copies the X5 clip by the file name saved when the X5 stopped. A wrong clock on the X5 no longer matters for those runs.
- **Add a section** joins a new walk to a map you already accepted, from the command line on a PC. The accepted map does not move, unclear matches are refused, and you can go back to any earlier revision. The result is for review only. See [the guide](docs/map-sections.md).
- **Field** now warns about a tracking jump over 5 m instead of blocking the map. You can load it and set the robot's position. Starting a route shows the warning and asks you to accept it. Needs a Field update on the robot.
- **Collect** now asks what to do when a file path set for a session is missing. Fix the path and check again, or collect everything else now.
- **Map a floor** saves the map that session recorded, or the one with the newest date in its name. Google Drive changing a folder's date no longer affects the choice.
- **Wizard** checks the recordings and map that Process will use. Missing saved inputs are flagged. An X5 preview alone can no longer count as a successful Wi-Fi download.
- **Load map** in the Wizard now blocks stitched review exports, just as Field does. Field also checks for a review marker beyond the first page of a long alignment file.
- **Process** now matches the X5 to the robot path when the robot moves off right after the X5 starts. Such runs could be placed at the wrong moment and fail the QA report. Reprocess an affected visit to correct it.
- **Compare** now shows the picture of the moment you jump to. After a jump the timeline could move while the picture stayed on the old moment until you pressed Play.
- **Compare** and **360 → Split → Another date** make one catch-up jump at a time when the second visit falls behind. On a slow PC, Another date could stand still while the main view played.
- **360 → Split → Another date** follows the main view more closely. It used to trail by up to 25 cm. Dragging a timeline in Compare now shows pictures along the way.
- **360 → 8K still** now always replaces the paused video frame, also on a PC that draws slowly and when you save the 360 frame while the still is loading.
- **Robot's camera** shows a rear-only recording without an empty front box above it, and **Display** has its on/off switch. With two cameras, "no footage at this moment" appears on the camera it is about.
- **Notes → CSV** links open the note in its own visit instead of the site page.
- A copied viewer keeps running when FFmpeg is missing and shows paused frames from the video. Previewing a second session opens that session instead of the first one.
- **Notes** added by someone else while you have the same visit open are no longer deleted by your next save. If a save fails, the viewer tells you to copy the text, and an edit kept in this browser is saved the next time you open the visit.
- **360 on a phone** no longer stays on "Opening 360°…" when the smaller video fails to load. The timeline stays sharp, and the playhead stays where you click, when the date box appears.
- **Cloud** and **Split** tell you when the point cloud or the other date could not be loaded, and you can try again without reloading the page. Changing route quickly in **Compare** no longer mixes two visits' paths. One side of **Compare** no longer stays blank now and then on a busy phone or PC.
- **Process** removes the large temporary videos left by a run that was stopped. A full disk no longer leaves half a copy next to the old video.

## 21 Dec 2026

- **Wizard** uses the same sign-in helper for mapping, robot cameras and file transfers. It no longer writes the robot password to a temporary command file.

- **Field → Routes** points you to the configured navigation service if the robot position is unavailable.
- **Field** remembers office, hotspot, direct and custom addresses. Join the matching Wi-Fi network on your device before opening the robot.

## 18 Dec 2026

- **Field → Sessions** lets you map a site in sections and return later. Link existing walks, rename sections and open a combined preview when one is available. Unlinking keeps the original map.

- **Field** now updates the main floor plan after **Load map** and keeps the previous recording under **Last walk**.

- **Field → Files → Maps** marks stitched review exports as **Preview only**. Open the plan and toggle its paths without changing the active map. Field explains missing files before you try to load a map.

- **Field → Routes web localization:** Added live localization status (`Localized` / `Relocalizing…` / `Localization lost`) and two-tap **Localize robot** (plus **Localize at #1**) in both **New/Edit route** and the **Start route** screen using Lynx M20 `2101/1` location initialization, so you can relocalize right from the phone browser before starting a route.
- **Field on Android without turning off mobile data:** Added optional `FIELD_ALT_ADDRESS` support and multi-IP SAN certificates (`10.21.31.106` and `10.21.41.1`) so the M20 Wi-Fi gateway forwards `https://10.21.41.1:8388/` directly to Field on the same `10.21.41.0/24` Wi-Fi subnet. Open `10.21.41.1` on Android while keeping mobile data enabled.
- **Field → Routes (autonomous onboard routing):** Create routes by tapping waypoints on the floor plan or importing a recorded walk, then press **Start route** to run waypoint-by-waypoint directly on the robot host (`10.21.31.103:30001`). Once started, the robot keeps moving through all waypoints even if your phone or browser disconnects, with one-tap **Stop route**, **Soft E-stop**, tracking-jump/localization safety checks, and practice simulation in **Field preview.cmd**. Deployed to the M20 and verified stationary; supervised movement testing is pending.
- **Field → Set up a walk** now lets you name a map section with or without a floor. Leave Section blank to keep the usual map name.

## 17 Dec 2026

- **Field → Files** previews large maps, paths and camera clips. Check tracking warnings before loading a map. Deleted items can be restored from Trash.
- **Field → Record** saves front and rear video on the robot with live snapshots, or logs a path on an existing map. Sign in with the robot account password. You can leave Floor blank.

- **Field** is running on the team's M20. Pair over robot Wi-Fi and use **Check connection** before a supervised walk. Starting mapping immediately changes the active map on this firmware.

## 16 Dec 2026

- Open **field.robot360.dev** once online to save the robot connection page for use on Wi-Fi. Live mapping requires Field on the M20.

- **Field** now shows the floor plan after a verified walk. Tap to enlarge it, zoom and pan. Practice uses an example map. Live robot testing is pending.

- Try **Field preview.cmd** for a practice mapping walk with the new phone and controller layout. The preview runs locally without a robot.

- **Display** now explains how **Lower resolution** reduces downloads and **Performance mode** (formerly Lighter playback) reduces graphics work. Your settings stay the same.

- **Reveal** now responds to a finger anywhere along the divider in Compare and Another date. Swipe beside the divider to look around.
- The resolution badge uses short labels such as **4K** and **800p**. **Lower resolution** opens smaller videos on phones when the host has prepared them. Turn it off in **360 → Display** for full detail. Both dates keep their place when you switch.

## 15 Dec 2026

- **Load a map on the robot in Route capture:** Added a **Map on robot** picker (`Refresh maps`, dropdown tagging the active map and expected floor map, **Load map** with confirmation + active-symlink verification, and manual SSH fallback) on **Wizard → Route capture → Record the run**; clicking **Check robot** also populates the list automatically.
- **Phone sharing edit & Feedback access + mobile layout polish:** Same-Wi-Fi **Phone or tablet** sharing (and **Outside this network** when **Can edit notes** is chosen) now allows editing notes/measurements and using the **Feedback** button while keeping host capture/wizard routes private; matched the active **Outside this network** share card to **Phone or tablet**; and fixed mobile phone overlaps (`4K still` badge clear of the floor plan, minimized robot's camera showing its title, and robot's camera moving into the top 360 pane in portrait Split view so Point cloud / Date controls never cover it).
- **Consistent pan & scroll physics across 360, Point cloud, Split & Compare:** Fixed inverted horizontal dragging on the inline **Another date** right pane, added matching smooth inertial pan coasting (`145 ms` decay), 2-finger pinch zoom, pixel-1 drag response (removing the `4 px` dead-zone), and consistent `1.08×` wheel zoom (`30°–120°` FOV) across Point cloud, inline Date split, and Compare (Point cloud Free view keeps wheel-to-walk).
- **Unified Split menu with inline 360 vs 360 & Reveal curtain:** Turned **Split** on the left rail into a popover menu matching the rail's menu style (**Point cloud**, **Another date**, **BIM model**, and **Close split**). Choosing **Another date** opens a second date's 360 view inline on the same page, synced by position and compass heading with **🔒 Linked / 🔓 Free** and a **Reveal** wipe-curtain slider (`◀ ▶`) plus date stepper (`‹ date ›`, `Open ↗`).
- **No stop list in the Inspect tab:** The **Stops** drop-down under **Next unchecked** is gone. Stops still show as numbered dots on the floor plan, and Compare still opens at the nearest stop.
- **Minimize Floor Plan & Robot's Camera into slim bars:** Replaced header `×` buttons on the floor plan and robot's camera with **`−`** minimize buttons that fold each panel into a compact corner bar (showing **`▾`** / **`▴`** to unfold in one click, pausing hidden robot camera videos while folded, and remembering folded state across runs; **Display** or `M`/`C` still hides them completely).
- **Side-by-side 360 + Point Cloud Split view & cleaner navigation rail:** Added a **Split** button (`Shift+P`) under **Ahead** in the left rail (keeping the **360 | Cloud** switch clean and BIM-ready) that opens the 360 view on the left and the lidar point cloud on the right (top/bottom on portrait phones) with a center **🔒 Linked / 🔓 Free** camera lock and right-pane cloud controls (`Robot / Free / Top` and cut layers); moved the **Update** button off the left rail to sit right next to **?** on the bottom bar.
- **Faster processing and timing checks.** New 4K copies generate hover previews during the decode check. Long visits use bounded frame reads. See stage times in the QA report and playback timing under ⓘ.
- **Smoother 360 navigation.** See a labelled preview while 4K loads, drag the timeline to browse and release to jump. Floor jumps hold the last picture until the new one is ready. Try **Display → Lighter playback** on slower PCs. Paused views and saved pictures keep full detail.
- **Faster date switching with local caching & light hover preload:** Added `ETag` / `304 Not Modified` caching for run files, `data/track.js`, videos, and stills, shared viewer script/style URLs (`/_tpl/...`) across all runs so scripts aren't re-downloaded or re-compiled per date, immediate `#at=` target timestamp loading (skipping frame `0` on arrival), and debounced hover preloading on date buttons (1 run at a time).
- **4× playback speed:** The speed menu under the 360 view now offers 4× next to 0.25×, 0.5×, 1× and 2×, for skimming long runs.
- **Compare for a run that missed every stop:** a run that reached none of its route's stops now has Compare (in its Inspections row and the top bar) when the route has another run; it opens along the route instead of at a stop.
- **Site Inspections grouped by day:** The Inspections list on the site page now shows one box per date, with each floor (Level 2, Level 3…) as a heading inside it and that floor's runs under it, newest first.
- **Static precomputed floor ribbon:** Precomputed the smoothed floor ribbon centerline and corner curves once per run in world coordinates (instead of re-smoothing the visible slice on every frame) so corners stay completely rock-solid with zero wiggle as the robot approaches or the camera pans.
- **Stay near the same place when jumping between dates:** Switching runs via the Date & Run picker now stays at the closest matching position up to `3 m` away (instead of snapping back to the start whenever a route shifted more than `0.5 m`), keeps the exact building compass direction with Steady view active, and opens at the start only when there is a full location mismatch (`> 3 m` or different map).

## 14 Dec 2026

- **Smooth curved floor-ribbon corners:** Spatially decimated stationary turning-in-place jitter at corners and applied Chaikin corner-cutting with inner-edge fold-back guards so 90° hallway turns render as smooth, clean curves with no tangled self-intersecting lines.
- **Display camera height, 360 Update & restart button, and top-edge mobile layout:** Moved **Camera height above the floor** back into **Display** and replaced the **Settings** gear on the rail with **Update** (runs Update & restart directly from the 360 viewer on the host PC, hidden on guest links); on mobile, moved the Date pill to top-most left and the floor plan to top-most right without reserving a separate row for the `4K` badge.
- **Panel close (`×`) buttons & mobile alignment polish:** Added matching `×` close buttons to the right end of both the floor plan and robot camera headers, vertically centered all mobile bottom-rail icons/labels to the exact same height and baseline, and moved the mobile Date pill to top-left (below the `4K` badge, clear of the robot camera and `360 ▾` page menu).
- **Mobile viewer layout fixes:** Removed `‹ Back` and the Robot360 brand slot from the mobile bottom/side rail, matched the `360 ▾` page menu button height and vertical alignment to the rest of the mobile rail, and fixed the mobile floor plan canvas so it fills `#mapPanel` edge-to-edge without a blank right half.
- **Update & restart lists changes made on this computer:** when a fix was committed in this folder before you pressed Update & restart, it now says "Updated to …" and shows What's new, instead of "Already up to date."
- **Smooth inertial camera pan, one-click off-path jump & clean transition layering:** Dragging the 360 view now eases out smoothly with subtle momentum; clicking any active floor target ring (on or beside the ribbon) jumps straight there in one click without accidentally toggling Play at the end of a run; and the jump crossfade now stays strictly behind the floor plan and UI panels.
- **Floor target arrow sizing restored:** Restored the 3D floor-projected target arrow so it keeps its original shape and scales 1:1 with the floor ring at every distance instead of shrinking up close.
- **Update & restart works like the original wizard again:** it does a plain `git pull` and keeps local edits on this computer. It only stops when the update would overwrite one of those edited files, and then names the file.
- **Date picker one-click jump (#52):** Clicking a calendar date with a single run now opens that run immediately (no extra list below); the run list below the calendar only appears on dates with 2 or more runs.
- **Floor jump targeting & smooth forward glide (#51):** Off-path floor clicks now snap strictly perpendicularly to the nearest point on the blue ribbon (eliminating backward drift), shrink off-path jump reach to `0.85 m`, snap into a single ring near the ribbon (no overlapping circles), and glide with a smoother `550 ms` OpenSpace-style forward dolly-zoom crossfade toward the destination.
- **Floor plan rotation, saved map view & menu cleanup:** Replaced minimap `＋`/`−` buttons with a **Rotate (↻)** button (`90°` clockwise; wheel/pinch still zooms), tightened default floor-plan framing to the mapped building core, fixed extra right padding on the floor dropdown, persisted zoom/pan/rotation/size per floor across reloads, made **Steady view** always on by default, removed **Steady view** and **Cover the robot (logo)** from **Settings**, and renamed **Front camera (C)** to **Robot's camera (C)** in **Display**.
- **360 Viewer & Floor Plan polish (#47–#50):** Hovering off the floor ribbon shows a directional arrow pointing to a landing marker on the ribbon; calibrated the floor ribbon **Width** slider to a practical `20%–150%` range with a cleaner sky-blue tint; removed the redundant **Run info** checkbox from **Settings**; and made the 360 minimap and Site floor plan show the full mapped floor on partial/half-routes.
- **360 Viewer & Feedback polish (#39, #41–#46):** Floor plan canvas fills its panel edge-to-edge with locked 1:1 aspect ratio initially and during corner drag-resize; split **Display** and **Settings** into two compact menus on the left rail; upgraded the 3D floor path to a smooth perspective floor ribbon; detached the Date & Run picker into its own bottom-left pill; kept the floating **ⓘ** run info box translucent with tight padding; and truncated long metadata in Team feedback rows so **Open ›** stays on one line.
- **Compare half-route support:** **Compare** scopes runs strictly to the same floor, route and map alignment (so separate half-routes on the same floor are never paired together unless they genuinely overlap within `0.5 m` at a spot), adds a **Route** selector in Compare's header when a floor has multiple comparable routes, and supports comparing 0-stop routes. (Site's Inspections list remains unchanged.)
- **360 Viewer UI overhaul:** removed the second top-left run bar so the left rail stays pinned under the single navigation row; moved run switching to a bottom-left Date & Run calendar picker (supporting multiple runs and half-routes per day); moved run info to a floating **ⓘ** popover above the player bar (without duplicate clock time); combined **Notes** and **Inspect** into one tabbed left drawer with an unchecked-issue badge; added single-click jump on the 3D floor ribbon and a draggable bottom-left corner to resize the floor plan.

- **Continue** now shows only route sessions in **Route capture** and mapping sessions in **Map a floor**. Switch tabs to return to the last selection in each. All session folders stay where they are.

- The **QA report** shows its pictures again, and its tables fit the page: long results wrap, **What it means** keeps its room, and on a phone each check reads as a short card. Reports made earlier get the same fix when opened.
- Numbered stops show on the floor plan in 360 and Cloud again, reached in blue and missed in red. The Stops on floor plan switch in Display is gone.
- **Field guide** now covers choosing the right session, checking map conflicts and reading the QA report. This documentation update also clarifies earlier changes listed below.

### Sharing and comparison

- **360 → Share → Share on Wi-Fi or outside** shows the QR code immediately. Switch to **Outside this network** in the same panel, just like Site.
- **Site → Share** now shows the QR code immediately. Use **Stop phone sharing** to end view-only Wi-Fi access to the site.
- **Phone or tablet** has a clearer address field and a **Copy link** button beneath the QR code.
- **Outside this network** highlights the selected access level and shows when a password is required.
- **Linked Compare** shows the first frame for a missed stop and starts playback with the visit that reached it. The shorter video now holds its last frame without flashing back to the beginning.
- **Compare** keeps the picture visible during seeks and linked playback. It warns when the nearest route position is more than `0.5 m` away.
- Compare labels no longer say "4K export". Hover over the label to see where the picture comes from.

### Capture and floor maps

- **Map a floor** adds Connect, Start mapping and Stop mapping. The Wizard waits for the robot to report Building map and checks the new map before collection. Manual SSH remains available.
- **Map a floor** has four steps to select the floor, map it, collect the map and save it. It skips camera recording, stitching and 360 processing.
- **Check robot** and navigation logging use the inspection address (`protocolHost`). **Connect** uses the SSH address (`host`). Check both settings if only one connection works.
- **Collect the files** and **Collect the map** now show live search progress in Wizard and the terminal. The optional `notes.txt` row is gone. You can still save run notes.
- **Collect the files** now shows live X5 Wi-Fi transfer stages (waking X5 Wi-Fi over Bluetooth, waiting for the hotspot, joining X5 Wi-Fi, listing the card, downloading and reconnecting Wi-Fi) with a spinner instead of red "missing:" rows and "0% of 0.0 GB".
- Bluetooth wake-up of the X5 reads the camera's name from the workspace's Tools\Robot360\x5.local.json, not the original app's folder.
- Start today fresh deletes a card clip or robot file only when a session that stays holds a matching copy, and a session only while its recordings are still on the card and the robot. Anything without a verified copy is kept and listed.

### 360, Cloud and Site

- Floor plan and timeline hover pictures work again when sync creates a second thumbnail folder. A missing picture can come from the video, and a failed preview no longer switches off the others.
- Saving a new note makes its outline visible even if you previously hid notes. Turn off Show on view in Notes to hide them again.
- The camera panel lines up with the left edge. Choose Both and click the small picture to swap the front and rear views.
- The 4K and 4K still badges now use the same subtle styling as Feedback.
- The video quality stays at the top. Switching between 360 and Cloud keeps the timeline in place. Opening the clock details leaves the navigation buttons where they are.
- With the clock details open, the 360 button on the left works again.
- Issue pictures on the site page come from the run when the site's copy is missing. An issue with no picture now says "no picture" instead of showing an empty box.

### Navigation and team feedback

- **Team feedback** now shows a number on each submission, including older items. Use it to tell a teammate which issue to tackle.
- Every page (Wizard, Site, 360, Compare, Report) has ‹ Back in the same spot at the left of the bar when there is a page to go back to; otherwise the Robot360 name sits there, shrunk to the size of ‹ Back so the tabs never move.
- ‹ Back works like the browser's back: it no longer bounces between two pages, and the page you first opened shows the Robot360 name again.
- Feedback over a menu or a box such as What's new looks like the plain Feedback button, with no outline or glow.
- After you close Feedback with a menu still open, Feedback can be pressed again.
- Feedback can be pressed while a menu or box is open, such as Share on the site page or What's new in the wizard. The menu stays open, so it shows in your picture and is still there after you send.
- In the Feedback box, write your note first, then choose Something is wrong, Idea or Question under it. The note and name boxes line up their text properly.
- The Feedback icon stays centred when you tap it on a phone or tablet.
- In 360 and Cloud on phones and tablets, Feedback floats above the right end of the timeline, leaving more room for navigation.

### Workspace, processing and updates

- Robot360 now auto-locates your shared workspace across Google Drive folders (mirror, stream, shortcuts and Shared drives), and **Visits & file checks → Working folder** now includes **Choose folder…** and **Find on Google Drive** buttons to pick or switch folders on any PC.
- All robot addresses, camera stream URLs and SSH/sudo credentials now stay out of public Git in `<workspace>/Tools/Robot360/robot.local.json`, and Check flags any missing field.
- Robot360 no longer depends on the original app. The robot and X5 code is part of Robot360 again. It reads the robot password, the X5 Wi-Fi file and the Insta360 SDK from the workspace's Tools folder, downloads cloudflared by itself, and keeps its temp files in its own folder. Wizard's Check says what is missing on a new PC.
- Process targets the first route point and the final stop without extra seconds. Check **Cut ends**, timing confidence and coverage in the QA report before relying on the result.
- Process preserves the original frame rate when cutting 4K video and motion data on FFmpeg 7 and 8. This prevents a frame count mismatch with 24 fps recordings.
- Robot360, **Stitch**, **Process** and the review library work on Node.js 22.5–22.12 (such as 22.9.0): they turn on `--experimental-sqlite` by themselves and read robot recordings (`.db3`) without the SQLite iterator. Node 22.5+ is the baseline across docs, launcher and CI.
- **Stitch** and **Process** no longer fail with `replaceFile is not defined` when saving the finished 360 video or hover previews; linting now checks all workshop scripts for undefined identifiers.
- **What's new** and the restart summary now format emphasis and inline code.
- What's new includes the original viewer's history back to 8 December.

## 13 Dec 2026

- Robot360 opens in the Wizard. Site, 360, Compare, Report and shared feedback use the same workspace.
- Phone sharing starts on request. The original installation and its archive stay separate.

## 12 Dec 2026

- Import and verify a copy of a visit, review the panorama and compare visits offline.

# Original version

These entries describe the earlier installation. Its setup, network and sharing instructions apply only to that version.

## 13 Dec 2026
- The original Wizard and viewers moved to separate local ports so bookmarks open the right installation.
- Wizard and 360 viewer: Site, Compare and Report always open this app's own site viewer.
- The original installation now finds its sessions, sites, feedback and fixtures in its own archive. The two installations use separate data folders.

## 12 Dec 2026
- Process: a route run's viewer now starts when the robot reaches point 1, so its walk to point 1 is left out.
- Process: reprocessing no longer deletes the old 360 video first. The old one stays until the new one is saved, and if Google Drive is busy it tries again; if it still can't, the old viewer keeps working and the message says to close this run's viewers.

## 10 Dec 2026
- Notes and issues: add comments (typed name) and inspect the full change history on each note card in the 360 view and on the site page; comments also show in the notes list, printed reports, run reports and CSV exports.
- Wizard: Check X5 shows amber, not green, when the X5 answered over Bluetooth but its Wi-Fi could not be reached (battery and card unknown).
- Wizard: New session no longer stops half way when Google Drive drops the connection: the copy is tried again, and if Drive keeps failing it says to press New session again, which finishes the same folder.
- Feedback box: + Add area shows whenever the note has a picture, also when it opens from Note with kept snips and no main picture.
- Feedback box: Select area now always sets the note's main picture, also after keeping snips with + on the bar (it used to add one more kept snip); + Add area then shows.
- Feedback box: attached, pasted and dropped pictures have a ↺ too: it picks another file in that picture's place and keeps its caption.
- Feedback box: pictures attached, pasted or dropped in the note are kept like added areas: they count on the Feedback button, show in the bar's kept pictures and stay after Hide or on another page.
- Feedback box: click an added picture to see it large, with its caption (‹ › for the others); small areas are drawn up to fill the screen.
- Feedback box: Reselect (↺) and Remove (×) are round icons on the picture's corner, and every added area has its own ↺ to take just that picture again, keeping its caption.
- Feedback box: an area added with + Add area is kept like a snip kept with + on the bar: it counts on the Feedback button and stays after Hide or on another page.
- Feedback box: the picture buttons are renamed and moved. Reselect and Remove area (new: takes the picture off, your note stays) sit under the picture; + Add area (was + Snip), Attach image and paste are one Add pictures row; with no picture, Select area is there instead of + Add area. The pen is thinner and the same colour as the shapes.
- Feedback box: "Mark again" is now "Retake area" and "Mark a part" is "Highlight area", and both keep what you wrote (the note, its kind, your name and added pictures).
- Wizard: Update & restart and Quit no longer wait for a check (Check robot, file checks); they still wait for copying, collecting, creating, deleting, processing, recording and X5 commands, and say which one.
- Feedback: the picture of the wizard no longer shows hidden texts ("How it works", "change") drawn over the page, and the Thank-you box has no + Snip or Hide.
- A route run's 360 view and floor plan now end where the robot finishes its route, also on runs without a navigation log (9 Dec): driving the robot back afterwards is left out.
- Feedback: copied a picture (e.g. with the Snipping Tool)? A "Use copied picture" pill under the bar makes it the note's picture, no snip needed (Ctrl+V does it too). The new left-most button opens the note without a snip.
- Wizard: Open 360 viewer and Open site show "Starting…" with a spinner until the viewer is up, and What's new and the other buttons keep working meanwhile.
- Measuring: Free, Level and Vertical are one tidy joined row, like a note's Status. A new note's hint says "click points around the object".
- Feedback box: paste a picture (Ctrl+V, e.g. from the Snipping Tool) or drop one on the box; + Snip in its header adds another part of the screen to the same note; the highlighter has a box, ring, arrow and line; and the Feedback button still works while the box is open, to give feedback on the box itself.
- Feedback: write a caption under each kept snip and picture, so one note can list several changes, each with its own picture. You can change captions later in Sent earlier > Edit.
- Feedback box: Hide keeps your unfinished note while you play or look around; press Feedback (it says "draft") to carry on writing.
- A run's 360 view in the site shows its floor on the floor plan; with more floors, pick another there to open its newest run.
- A note's Status and Severity buttons are one tidy joined row again, with "In progress" on one line.
- Feedback is the small round button again, right after the page bar (Wizard · Site · 360 · Compare · Report), in the same place on every page and the run report.
- Compare: 360 and Report in the page bar work straight away, instead of staying grey until every run had loaded.
- Drop-down lists in the viewer, site page and Compare (stops, dates, categories, speed) open dark with readable text instead of white with pale grey.
- Feedback: + keeps snips in the wizard even when its data folder is not set yet (sending the note still needs it, and the message says where to set it). No empty gap in the Feedback bar before anything is kept.

## 9 Dec 2026
- Site page, Compare, run report and the wizard's top bar redesigned: the site page shows the floor (plan, stops, issues) first with the inspections beside it; Compare has Play and speed in the bottom bar; the run report has summary tiles and a Print button at the top; the wizard's top bar is two tidy rows (pages and actions, then capture mode, session and status). "On a phone" on the site page is now called Share.
- 360 clicks, notes and measurements land more steadily: the small sideways wobble of the camera direction with each step is smoothed out in processing (runs processed from now on).
- One layout everywhere: the page bar is buttons again on every page, with Feedback as its last button (also in the wizard). In the 360 view and the cloud the ruler and Note sit bottom right above zoom, full screen and Help are in the play bar, menus no longer cover the play bar, and repeated text (Floor plan, the time in the run box) is gone.
- Steady view (on by default, Display menu): the 360 view turns smoothly with the robot instead of shaking with every step. Measuring is not affected.
- Feedback bar is now icons (Snip, Add +, Whole screen, Note, Close, Sent earlier). With + you keep snips from several pages (wizard, site, 360, compare) and send them in one note.
- Sent earlier: edit an item you sent (note and pictures) or delete it.
- 360 view: the page bar is one "360 ▾" menu next to Back, so it covers less of the picture.
- Point cloud: the rail has the same buttons as the 360 view; Robot / Free / Top are in one View menu, what is drawn in a Show menu, and the LAS download is in Share.
- Ruler: Snap to edges is a button in the measuring bar, on by default. Clicking one door side then the other gives the door's width and height.
- Processing lines the 360 video up with the building's corners and door frames, so the picture and the point cloud agree better. The QA report shows how much each run was turned.
- One bar on every page, top left: ‹ Back · Wizard · Site · 360 · Compare · Report. Back returns to where you were, at the same moment and looking the same way. On a phone the places fold into one menu.
- The wizard shows what's new after Update & restart, and the whole list under "What's new" at the top.
- Share menu in the 360 viewer: a picked option shows on its own (‹ All share options goes back), so QR codes no longer stack up; "Share outside this network" is its own entry.
- Tape check (Measurements): type the tape length of each measurement to see how far off the viewer is, with a scale and camera-height fit.
- Feedback Sent earlier: click a picture to see it large, open an item to read it in full.
- Route runs start just before the robot sets off and end just after it stops.
- Process reads the robot path on the laptop's Node version too; a stopped stage says why.
- The wizard can log the robot's navigation state during a run (read-only).
- The run box sits top left, so its details no longer push the notes list down. Clear all measurements, with Undo.
- Site page: Back to run returns to the same moment and direction; Open 360 for each run and each stop.
- Share outside this network: a link people on any network can open, view only or with edit and a password.
- Feedback button on every page: mark part of the screen, write a note, add pictures; answers show under Sent earlier.
- Compare: unlinked sides turn, tilt and zoom on their own; both sides can play, each with its own date.
- Wizard: correct a run's site, floor or route after capture; free-space check for each drive Process writes to.
- Viewers open to phones and tablets on the same Wi-Fi by default (link and QR code).
- One ruler in the 360 view, the point cloud and the plan; the measurement stays when you switch.
- Point cloud mode with its own tools (360 | Cloud switch, Robot, Free and Top views, what is drawn).
- Map a floor: its own flow in the wizard, with a map library that never overwrites a map.

## 8 Dec 2026
- Point cloud opens in robot view, moving with the robot as the video plays.
- Wizard step 5: one list of checks that run by themselves; Process only when they pass; ⚠ badges explain warnings.
- Wizard starts minimised, with Update & restart and Quit at the top.
- Measurements: drag a measurement's middle; heights in the 360 view.
