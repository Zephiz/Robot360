# Robot360 software and features

[Try the public demo](https://demo.robot360.dev/) · [Open Field](https://field.robot360.dev/) · [Setup](README.md) · [Test evidence](PROGRESS.md)

Robot360 turns a robot walk into a site inspection you can revisit. Follow the recorded route in 360°, switch to the LiDAR scan to inspect geometry, compare the same place on another date, then share the findings.

**For a five-minute demonstration**, open the public demo and start the guided tour. Jump to a point on the floor plan, switch from **360** to **Cloud**, and open **Split** to see the recording and scan together. Use **Compare → Reveal** to inspect a change across dates. Finish with a note and its report.

## What we have

| Software | Where to open it | Current capability |
| --- | --- | --- |
| [Wizard](#desktop-wizard) | Windows · `Robot360.cmd` | Capture, collect, process and check visits |
| [Site and Viewer](#site-and-viewer) | Desktop workspace or shared browser | Explore visits, 360° video, floor plans and point clouds |
| [Compare and Report](#compare-and-report) | Inspection workspace | Review changes across dates and export evidence |
| [Field](#field-on-the-robot) | Phone, tablet, G20 controller or laptop browser | Operate the onboard service without a laptop at the site |
| [Routes](#autonomous-routes) | Field → Routes | Implemented and tested in simulation. Physical navigation awaits supervised validation |
| [Demo and feedback](#sharing-and-feedback) | Public website or private workspace | Guided demonstrations and separate visitor and team feedback |
| [Map stitching](#partial-map-stitching) | Offline command line tool | Add a new walk to an accepted map without moving it, with revisions and rollback. Review only |
| [Wireless integration](#wireless-connections) | M20 onboard computers | Office access deployed. Direct X5 transfer tested with partial files |
| [Mobile companion](VISION.md#should-we-build-a-flutter-app) | Proposed Flutter app | No native app is included yet |

Wizard, Site, Viewer, Compare and Report share the desktop installation. Field runs on the M20. The public websites serve different purposes. The connection page opens the private robot address. The demo hosts selected inspection data independently of the robot.

## Desktop Wizard

Use **Route capture** to document an inspection or **Map a floor** to create a map. Each workflow remembers its own session. [Desktop operating guide](docs/desktop.md)

| Step | Features |
| --- | --- |
| Prepare | Select the site, floor and route. Create or resume a session. Check robot connectivity, X5 availability, storage and camera timing. |
| Capture | Coordinate X5 recording, front and rear robot cameras and trajectory logging. Run the route from the controller. |
| Map | Start and stop LiDAR mapping, verify the result, collect the map and check the library save. This workflow needs no video recording. |
| Collect | List today's files, transfer robot and camera data, verify copies and protect the last copy during cleanup. The Windows workflow can switch Wi-Fi for camera access. A run recorded with Field arrives as one session, including X5 recordings split into several files. That part is tested in simulation only. |
| Process | Stitch X5 video, prepare 4K playback, stills, previews and point clouds, then align the recording with the robot trajectory. |
| Check | Review QA warnings, first and last frames, timing, missed stops, decode checks and processing times. |
| Maintain | Choose the shared working folder, recover sessions, check device status, read **What's new**, **Update & restart** or **Quit**. |

For a local training visit without equipment, use [standalone review](README.md#training-and-standalone-recordings).

## Site and Viewer

**Site** organizes inspections by site, floor, route and date. Select a visit to update the floor plan, stop thumbnails and review counts. Missed stops stay visible. If an image comes from another visit, the viewer labels it.

| Tool | What you can do |
| --- | --- |
| **360** | Look around the panorama, follow the robot or face ahead. Adjust brightness, steady view and the robot cover. Play from 0.25× to 4×. Inspect high-resolution stills where available. |
| **Floor plan** | Follow the position, heading and path. Hover for a preview or click to jump. Resize or minimize the plan. Toggle stop numbers and adjust the floor ribbon. |
| **Timeline** | Preview before seeking, drag to browse, jump to findings and check timestamps, frames and keyframes. |
| **Robot cameras** | Watch the front, rear or both in sync. Tap the smaller inset to swap views. Minimize the panel when you need more space. |
| **Cloud** | Explore LiDAR geometry from robot, free or top views. Cut away layers such as the ceiling and export LAS data. |
| **Split** | Put the panorama and point cloud side by side, or stack them on portrait phones. Link the viewing directions or explore independently. |
| **Measure** | Measure distances and height differences, adjust endpoints and position, review accuracy indicators, check against a tape and export CSV. Verify the scan date and a known dimension before relying on a result. [Tape check](docs/measuring-check.md) |
| **Notes and Inspect** | Outline a defect, save its location and time, track severity and status, jump back to evidence and work through unchecked findings. Closing an issue is a separate action. |

**On a slow connection**, use **Display → Lower resolution** when the host has prepared smaller videos. **On a slower device**, use **Performance mode** to reduce rendering work while playing. Paused views and saved images retain full rendering detail. The viewer also caches repeated assets, preloads previews and keeps the previous frame visible while seeking. [Viewer operating guide](README.md#review-a-visit)

## Compare and Report

- **Compare** supports two visits on a compatible route and map, including routes without stops. Play linked by position or independently, drag either timeline, or use the touch-friendly **Reveal** divider.
- At a missed stop, the other recording can show a labeled first-frame preview while it waits for a positional match. A warning appears when the nearest match exceeds half a metre. A shorter clip holds its final frame.
- **Report** brings visit details, inspection findings, photographs and comments together. Print to PDF or download a self-contained HTML report with every comment and picture, marked with the visit and video time each finding came from. Check private evidence before sharing it.

## Field on the robot

Open [field.robot360.dev](https://field.robot360.dev/) online once to cache the connection page. Join the appropriate Wi-Fi, choose **Office Wi-Fi**, **Robot hotspot**, **Direct** or a private IP, then select **Open robot**. The browser remembers the last selection and up to eight custom addresses. Selecting an address does not switch Wi-Fi. Sign in only on the verified private HTTPS page. [Field operating guide](field/README.md)

- **Mapping** — Start, monitor, stop and verify a walk. Enter a site and optionally a floor and section. Outdoor sites can omit the floor. Starting a map changes the active map on the current firmware.
- **Sessions** — Divide a site into sections, add existing walks, rename or unlink sections and return later to fill a gap. Sessions preserve original map folders.
- **Files** — Search, filter by date, preview plans and paths, browse map files and download PGM grids or clouds. Move eligible inactive items to Trash and restore them. Moving to Trash does not reclaim storage.
- **Maps** — View the active plan separately from the last walk. Load eligible maps while stationary under operator supervision. Field blocks incomplete maps and flags tracking jumps. Confirm localization independently on the controller.
- **Capture** — Record the X5, both robot cameras and the path together, with or without a route. An alert names a recorder that drops out. **X5 clips** lists the camera's card and the run each clip belongs to. Tap **Mark location** to save a spot with a description, also while the phone has no connection. The X5 has only been tested with a stand-in camera.
- **Record** — Save front, rear or both robot cameras onboard. View periodic snapshots, preview completed clips and download originals. Stop recording separately from mapping. Clips recorded on the controller remain on that controller.
- **Paths** — Log a localized path against an existing map or review poses saved during mapping. View older Wizard tracks with a map when a verified association exists.
- **Recovery** — Reconnect to an interrupted session and check the result before retrying. A second device can sign in to watch. It shows the current run and can stop a route. Everything else needs **Take control** on it. The robot carries on, and the first device then only watches. **Let someone watch** makes a code for people who may never take control.

### Autonomous routes

Field includes waypoint editing, path import, position and heading initialization, localization status, route progress, **Soft E-stop** and a **Stop route** button at the top of every screen. Waypoints include pass, stop, timed stops and charge. The runner checks the active map, tracking warnings, mapping state and localization. A stop at the robot itself, such as the red button or manual mode, ends the route, and the screen says what the robot reported (pretend robot only so far). A route can record the path and robot cameras as it runs. Each run is saved with the points reached and its files, and a stopped run can **Continue** from where it left off.

**A route can continue when the browser disconnects.** If Field itself restarts or crashes, it stops the robot and does not start it again. Simulation and communication tests have passed. Physical route execution and charging still require supervised validation. Keep the physical controller available. [Route details](field/README.md#autonomous-onboard-routes)

### Partial map stitching

[Add a section](docs/map-sections.md) joins a new walk to an accepted map from the command line. The accepted map stays fixed and only the new walk moves. Unclear matches are refused or saved as drafts, and every earlier revision is kept. Objects that a later walk looks straight through are left out and listed. It has joined two indoor walks. In a first outdoor trial it refused the walks because too little matched. It is not connected to Field or the Wizard yet.

Offline trials used a custom initial alignment search, [RKO-SLAM](https://github.com/PRBonn/rko_slam) refinement and pose graph optimization. The team also tested trimming an unreliable tail from a derived map, combining trajectories and exporting transparent overlays. One experimental package could be activated on the M20. Its localization accuracy remains unverified.

Field can display a combined preview. Adding another section does not rebuild it. Preserve the original walks and section transforms for future joins. Reprocessing from these sources avoids repeatedly resampling a merged export. A preview image or merged cloud alone cannot be loaded for navigation.

## Wireless connections

| Connection | What has been verified | What remains |
| --- | --- | --- |
| Office Wi-Fi | The M20's GOS adapter scanned both bands and reconnected automatically. SSH to all three computers and private Field HTTPS worked from the setup PC. | Cold startup, another PC and a physical phone after certificate renewal |
| Robot hotspot | Operators mapped from a browser without a laptop. The gateway remains configured. | Repeat end-to-end access after the certificate change |
| Bluetooth wake | The M20 woke the X5 from standby without pairing it directly to GOS. The installed helper repeated this in 36.7 s. | Repeatability after long standby. The **Wake X5** button in Field with a real X5 |
| Bluetooth control in Field | The helper on GOS started and stopped a real X5 and got the clip's file name. The Field screens were tested with a stand-in camera. | The Field screens with a real X5 and range while walking |
| X5 battery, card space and clip list in Field | Field reads them over the X5's Wi-Fi and returns to the office Wi-Fi, against made-up network tools. | On the M20 with a real X5 |
| X5 Wi-Fi | GOS queried camera status, listed media and read matching video samples directly. Two larger 32 MiB reads averaged 2.17 MB/s combined. | Complete file validation, interrupted transfers and automatic reconnection |

The office link and direct X5 transfer share one GOS Wi-Fi adapter. Switching that adapter to the camera interrupts office SSH and Field access. The robot hotspot provides a separate access path. The measured sample speed is specific to those trials.

## Sharing and feedback

- **Private review** — Share a site or a viewing position through a QR code or link. Local Wi-Fi and outside sharing are separate actions. A link to a moment gives access to every visit, floor and report of that site. Links are view only unless you allow editing. Guests on Wi-Fi, and outside guests who can edit notes, can send feedback but cannot read the team's. They see the saved BIM position and design measurements read only, and no QA report. Stop sharing when finished.
- **Team feedback** — Two teammates use a shared Drive workspace for numbered submissions, replies and status updates. Drafts stay local. Inspection notes belong to the visit. Coordinate edits while Drive syncs.
- **[Public demo](https://demo.robot360.dev/)** — Five published visits, a six-step tour, original X5 audio, mobile playback, measurement, linked views, date comparison, notes and printable reports. The hosting PC can be off. Demo edits stay in the browser tab. Visitor feedback goes to a separate inbox. Published media is downloadable.

## Ideas and open checks

The longer-term goal is **schedule → navigate → capture → transfer → process → compare → inspect → report**. Operators still coordinate these steps.

1. **Proposed mobile companion.** Prove an Android phone and G20 can reach the existing Field UI through a Flutter WebView, including a hotspot with no internet and mobile data enabled. Keep a manual fallback. Evaluate iPhone support later.
2. **Field validation.** Verify cold startup, reconnection, moving recordings, full X5 transfers and supervised navigation before relying on unattended operation.
3. **Mapping and inspection.** Bring the add a section step into Field, so that maps can be joined from any device without a PC. Explore scheduled capture and automated change detection. AI defect detection, automated BIM comparison and a hosted production workspace remain ideas.

See the [product vision](VISION.md) for the proposed inspection workflow, the [roadmap](README.md#roadmap) for engineering priorities, [release notes](WHATS_NEW.md) for changes and the [engineering handoff](STARTING_PROMPT.md) for project context. Update this inventory when a capability ships or its evidence changes.
