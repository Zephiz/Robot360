# Robot360

Capture a site visit with a robot and a 360° camera, inspect the recording against a floor plan, compare visits and export a report. The inspection workspace runs on the operator’s PC. Field runs on the M20 and opens on a phone or controller without a laptop. Two teammates can work from a shared Google Drive workspace.

[Software and features](FEATURES.md) · [Product vision](VISION.md) · [Quick start](#open-the-inspection-workspace) · [Capture and mapping](#capture-and-mapping) · [Review a visit](#review-a-visit) · [What’s new](WHATS_NEW.md) · [Desktop guide](docs/desktop.md) · [Robot360 Field](field/README.md) · [Roadmap](#roadmap) · [New chat and engineering handoff](STARTING_PROMPT.md)

## Choose how to start

| Goal | Open | What you need |
| --- | --- | --- |
| Start a new engineering chat | [Robot360 handoff](STARTING_PROMPT.md) | Include your task. The handoff points to the relevant code, evidence and operating limits. |
| Map or record on the robot | [Open Field](https://field.robot360.dev/) · [Field guide](field/README.md) | Join the matching network. The connection page selects an address. The M20 runs the private controls. |
| Try a published visit | [Public demo](https://demo.robot360.dev/) | A browser and internet access. No robot or team workspace required. |
| Capture, process or review team visits | **Robot360.cmd** → **Wizard** | A Windows PC and the team workspace. Live capture also needs the private device settings. |
| Explore without team data or equipment | [Standalone training example](#training-and-standalone-recordings) | Run `node app.mjs review --open` for a local practice visit. |
| Test a change | [Development](#development) | A Git checkout, dependencies and disposable data. |

## Open the inspection workspace

1. Use a Git clone for **Update & restart**. Install Node.js 22.5+ or 24 LTS and make sure `ffmpeg` and `ffprobe` are on PATH. FFmpeg needs `libx264`. Use Edge or Chrome with H.264 and WebGL 2.
2. Double-click **Robot360.cmd**. Keep the terminal open. The launcher opens **Wizard**. For a manual launch, run `node app.mjs serve --open` from the project folder. With `npm start`, append `/wizard.html` to the local origin printed in the terminal, for example `http://127.0.0.1:8370/wizard.html`.
3. Confirm **Shared workspace** and the expected visits before editing. Open **What’s new** for [release notes](WHATS_NEW.md) and recent commits. Finish recording, mapping and transfers before **Update & restart** or **Quit**.

**Team workspace.** The data root is `Sync_Workspace` itself, the folder that directly contains `sessions`, `sites`, `feedback`, `maps` and `Tools`. On first start Robot360 finds it on Google Drive by itself. To pick or switch it, use **Wizard → Visits & file checks → Working folder**. Wait for Drive sync between computers, and let one person edit a visit or process a session at a time. [Work together](docs/desktop.md#work-together) covers the details, multiple sites and sharing.

To assign a follow-up, use the number and any suffix beside the status in **Team feedback**. Reopen the list after Drive syncs. Use **Notes** in the viewer for findings tied to a location in an inspection.

## Capture and mapping

**[Robot360 Field](field/README.md)** runs on the M20. Open [field.robot360.dev](https://field.robot360.dev/) once online to save the connection page. Join the matching Wi-Fi, select **Office Wi-Fi** (with the office relay configured), **Robot hotspot**, **Direct** or a saved private address, then choose **Open robot**. Sign in with the robot account password on the private robot page. For a new map, enter a **Site** and optionally a **Floor** and **Section**. Browse saved maps and paths in **Files** and use **Record** to save camera clips or log a localized path on the robot. Starting mapping immediately changes the active map on this firmware. Check the path and controller before relying on a map. An intact file can still contain a tracking error.

Use **Sessions** to map a site in parts. Start a session with a site and optional floor, then choose **New section** or **Add saved map**. Return later to add a missed area. Each section links to its original map. A **Combined preview**, when available, is a saved review image. Field does not automatically stitch new sections. On a PC, [add a section](docs/map-sections.md) joins a new walk to an accepted map for review.

The main Field preview follows the robot’s active map. **Last walk** identifies the most recent recording even after you switch maps. In **Files → Maps**, open a **Preview only** export to inspect its plan and paths. **Load map** changes robot localization and is unavailable for stitched review exports and incomplete maps.

The team has captured maps and tested stationary recording. Map switching on the controller, Trash recovery on hardware, recording a moving route and reboot recovery still need field checks. Use the desktop Wizard to collect and process visits. **Field preview.cmd** simulates mapping on this PC.

Choose **Route capture** or **Map a floor** first. **Continue** lists all sessions for that tab and **Recent sessions** shows the latest four. Each tab remembers its own selection. Check the session, site and floor before you start. Before processing, verify the selected map and filenames in the Wizard. If a saved input is missing, let Drive finish syncing or restore the specified file. [How the Wizard chooses files](docs/desktop.md#session-file-checks).

| Wizard tab | Workflow |
| --- | --- |
| **Route capture** | Select the saved route, create a session and check the robot and X5. Start recording in Wizard, run the route from the controller, then stop and confirm the recordings. Collect the files, stitch, process and open **QA report**. |
| **Map a floor** | Choose a floor, connect and start mapping. Wait for **Building map** before moving with the controller. Stop mapping, wait for verification, collect the map and check the library save. Mapping uses no camera recording or stitching. [Mapping and recovery](docs/desktop.md#mapping-and-recovery) |

Robot and X5 connection code is in this repository (`workshop/capture`, `workshop/lib`). Wizard reads the private robot and X5 settings (`Tools/Robot360/robot.local.json`, `Tools/Robot360/x5.local.json`) and the licensed Insta360 SDK (`Tools/Insta360_SDK`) from the workspace. **Check** names any missing file or field. See [Capture equipment](docs/desktop.md#capture-equipment).

During collection, the timestamped log in Wizard and the terminal shows what is present and what is still missing. Opening another session pauses collecting. Choose **Resume** at the top of the page to go on. Notes for the run are saved when you leave the step or the page.

**Check the timing before relying on a location.** A playable viewer can still have failed timing checks. Read the [QA guide](docs/desktop.md#review-the-qa-report) before using a visit for comparison, measurements or reports.

### Find a slow step

Open **QA report → Processing time** for the stage breakdown and reused steps. The terminal names the slowest stage. In the 360 viewer, expand **ⓘ → Playback timing** to check time to first picture, jump latency and dropped frames. No recording or statistics are uploaded by these diagnostics.

The [processing guide](docs/processing-performance.md) explains the local timing files, the synthetic benchmark and how to compare two copies of a processed visit, including saved notes and measurements.

## Review a visit

If Wizard says the selected session has no viewer, the top links open the other visit named in the banner. Confirm the date and floor before adding evidence.

1. In **Site**, select an inspection time. The map, stop pictures and review count follow that visit. A missed stop can show a labelled image from another visit.
2. Choose **Open 360**. A labelled **Preview** from the selected visit can appear while the video loads. Wait for the label to clear before adding notes, measuring or saving pictures. Existing visits work without reprocessing.

   Drag the panorama to look around and press Space to play. Hover over the map or timeline to preview a moment. Drag the timeline to browse and release to jump. If the video was playing, it resumes at your selection. Click the blue floor ribbon to jump there. The previous picture stays visible until the destination is ready.

   Drag the floor plan’s bottom-left corner to resize it or double-click to reset it. Use **Display** for floor path width, opacity and camera height, the date picker to switch runs, **ⓘ** for run info and **Notes** for findings and inspections.

   **Display → Performance mode** reduces the number of pixels drawn while playing on slower PCs. It is off by default and remembered in this browser. It keeps the selected video quality. Pausing or saving a picture restores full rendering detail.

   The viewer checks both `thumbs` and `thumbs (1)` in the visit’s data folder. Leave synced folders in place. If the opening preview is missing, playback loads directly. Pausing the pointer on a missing hover preview lets the viewer request it from video.

   With two camera recordings, choose **Both** and click the small picture to swap the main view. Saving a new note turns **Show on view** back on. You can hide outlines again in **Notes**. On phones and tablets, tap the speech bubble above the right end of the timeline for **Feedback**. **P** switches between the panorama and point cloud. **D** starts a measurement. Check the mapping date before relying on the surface. The [measuring guide](docs/measuring-check.md) has the tape check and explains what happens to notes and measurements when a floor gets a new map.
3. **Review unchecked** opens the **Inspect** tab of the unified drawer. Select **Next unchecked** to visit the highest severity outstanding items first. Mark what you can see. Closing an issue is a separate named action.
4. **Compare** opens two visits of the same floor, route and map alignment (including routes with 0 stops), with a **Route** selector in the header when a floor has multiple comparable routes. If one missed the stop, its first frame is labeled as a preview. **Linked → Play** starts the visit that reached the stop and syncs the other by position. A warning appears when the nearest match is over 0.5 m away. A shorter clip holds its last frame. Drag either timeline to move both, unlink to play independently, or use **Reveal**.

   On touchscreens, drag anywhere along the **Reveal** divider in Compare or **360 → Split → Another date**. Swipe away from it to turn the panorama. With a keyboard, focus the handle and use the arrow keys. Shift moves it in larger steps.

   **360 → Display → Lower resolution** streams smaller 360 videos on PC or phone. It starts on for phones and connections that report low bandwidth. It applies to both dates. The badge shows the source quality, such as **4K**, **800p** or **8K still**. Switch it off under **360 → Display** for full detail. The choice lasts for the tab. **Performance mode** reduces rendering work on your device. It does not change download size.

   To enable Lower resolution on a hosting PC, run `npm run prepare:mobile` from the Robot360 folder once and again after adding or reprocessing visits. For multiple sites, use `npm run prepare:mobile -- <site>`. The command needs FFmpeg and ffprobe. It skips failed visits and keeps verified 1600 × 800 copies under `R360_HOME/cache/mobile` (about 9 MB per minute), outside the shared workspace. Visits without a prepared copy use the original video. Point clouds and robot cameras still load at their usual detail when requested.

5. **Report** can print to PDF or download a self-contained HTML report. It includes private photographs and comments. Review it before sharing.
6. **Wizard → Visits & file checks** includes route endpoints, frame timing and QA. **Refresh runs** on Site rebuilds the index after sync.
7. On trusted Wi-Fi, **Site → Share** or **360 → Share → Share on Wi-Fi or outside** shows a QR code and **Copy link**. The link opens the view you shared and gives access to the whole site: every visit, floor, note and report. It is view only unless you choose **Can edit notes**, which also allows changes to measurements. Anyone with the link can send feedback, but only the team can read it. The link works until you choose **Stop phone sharing** or quit Robot360. Outside sharing starts separately. See [Work together](docs/desktop.md#work-together).

## Training and standalone recordings

Run `node app.mjs review --open` for the separate review library and synthetic training example. This keeps earlier imports and findings usable. The first launch of this command builds a synthetic service bay.

1. Drag the image to look around. Scroll to zoom, or focus the panorama and use arrow keys. **Recenter** faces the robot’s forward direction.
2. Select **Stop 2**. The dot on the route shows your position and the orange arrow shows the direction you are looking. Select the green or amber status for details.
3. Choose **Compare visits**, generate a return visit, then select **Service bay**. Look for the red panel beside the far door. Use **End comparison** to return.
4. Choose **Add finding**. Save a note, refresh, and open **Findings → Show view**. Resolve and reopen it to check your work.

### Import a standalone recording into the review library

Start with a **copy** of a completed session. Open **Import run** for the inbox location. Place the whole copied folder one level inside it, refresh the folder list, select **Preview import**, then **Save local copy**. Leave it in place until verification finishes. Retrying the same input after interruption reuses matching bytes. There is no cloud upload or automatic deletion.

- A processed session needs `viewer/media/pano_4k.mp4` and `viewer/data/track.js`. Keep `session.json` for site, floor, map, route and visit metadata. Imported scripts never run in the review workspace.
- A simple run needs `pano.mp4`. Add `poses.json` for a located track. Video alone stays explicitly unlocated.
- For X5 originals, robot bags, maps, calibration, reports, point clouds, measurement, site issues and IFC, see the [desktop and workshop guide](docs/desktop.md).

**All runs → Archive** hides a run. Restore it from the same list. [Move safely](docs/desktop.md#move-safely) describes how to remove a copy.

## What to expect

**Standalone review library.** The `node app.mjs review` server accepts connections only from this PC. It has no device controls or phone sharing. It accepts upright 2:1 equirectangular H.264 MP4, 8-bit 4:2:0, constant 1–60 fps, up to 4096 pixels wide, 216,000 frames and 240 stops. Keep the full-resolution master separately. Use a trusted single-user computer. Any local program with access to the account can read the library.

**Windows** is the primary operator platform. Linux CI uses synthetic workflows. WebGL 2 enables the interactive sphere and comparison. The standalone library has a flat video fallback. The mobile layout was checked at phone width in a desktop browser. Physical phone delivery, position accuracy and nearest-visit matches still need field checks.

## When something goes wrong

| Symptom | Action |
|---|---|
| Wizard says the folder belongs to the original app | Choose `Sync_Workspace` itself. Robot360 refuses anything inside `Legacy` and any folder named `Robot360_Data`. |
| Wizard cannot reach the workspace | Wait for Drive to sync, then choose **Try again**. If the folder moved, use **Choose folder…** or **Find on Google Drive**, then **Quit** and reopen Robot360.cmd. |
| **Check** reports a missing Tools file or field | Make sure Drive has synced `Tools/Robot360/robot.local.json`, `Tools/Robot360/x5.local.json` and `Tools/Insta360_SDK` on this PC. Check names the missing file or field, such as `protocolHost`. |
| **Host key verification failed** | On a PC that works with the robot, press **Update & restart**, then **Check robot**, and let Drive sync. That saves the robot's key in `Tools/Robot360/robot.local.json` for the other PCs. Without internet, or if the robot is new or was installed again, stand next to the robot on its own Wi-Fi. In PowerShell run `ssh-keygen -R <robot address>`, then connect once with `ssh` and answer yes. |
| **Check robot** works but **Connect** fails, or the reverse | They use different settings: `protocolHost` for Check robot, `host`, `user` and `password` for Connect. See [Check robot or Connect?](docs/desktop.md#check-robot-or-connect). |
| Tools missing or no demo | Run `node -v`, `ffmpeg -version` and `ffprobe -version` in a fresh terminal. Check `ffmpeg -encoders` for libx264. Then try `node app.mjs sample` with the server closed. |
| Video rejected | Use the processed playback copy. Check that the video and track belong to the same export. Variable rate, missing frames, nonzero start and drift can invalidate locations. |
| Unfinished or full disk | Free space on the library drive. Keep the original input unchanged. Retry from Import run. Check both the recording and working volumes for raw processing. |
| Library in use | Use the original server window or stop it before starting a second writer. Never delete lock files while running. |
| Damaged record | Stop the server. Preserve the run folder and restore it from a verified backup. A retry refuses to overwrite damage. |
| No matching visit | Verify site, floor and map identifiers and shared coordinates. A gap or a nearest frame over half a metre away has no match. |

## Roadmap

**Phase 0 is done** (signed off on 14 December 2026). UI refinements and field verification continue. The next planned phase checks timing against physical landmarks. The [product vision](VISION.md) describes possibilities beyond the agreed phases. The direction for work on site is Field, and the Wizard shrinks towards processing on a PC. The exact route cut is already implemented. Field checks still open from Phase 0 are listed in [acceptance status](PROGRESS.md#phase-0-migration-review). The [engineering practices from the T3 Code study](docs/engineering.md#engineering-practices) apply throughout the roadmap. Each phase still needs its own evidence.

| Phase | What we want to verify |
| --- | --- |
| 0. Migration review · done 14 Dec | Compare familiar workflows and saved evidence on both PCs. Reproduce reported differences, make small fixes and retest before sign-off. |
| 1. Route timing and evidence | Verify the first and last frames against landmarks. Keep camera views, notes, measurements and stop IDs aligned after a new cut. |
| 2. Field workflow and recovery | Test reconnecting and resuming a session in both capture modes. Make the active visit clear before an edit. |
| 3. 4K playback and Compare | Measure floor-plan jumps, panning and linked playback. Improve the largest delay and check both pictures still show the intended moment. |
| 4. Maps, point clouds and measurements | Keep historic findings fixed across approved map changes. Check cloud coverage, rendering cost and measurement accuracy. |
| 5. Processing and long sessions | Profile stitching, encoding, disk and sync time. Test interrupted saves, memory growth and sustained viewing on operator hardware. |
| 6. Sharing and reports | Check phone and outside access, link revocation and offline reports on a second device. Confirm that the report carries its evidence. |
| 7. Recording stop trial | Replay navigation logs offline and compare proposed stop times with operator decisions. Keep manual control throughout validation. |

## Development

```sh
npm ci --ignore-scripts
npm run check
```

The check runs a source build, lint, type checks, unit and recovery tests, compatibility suites, browser journeys and a benchmark. For minor fixes (labels, wording, small styling, one-file UI tweaks), run only the tests that cover the change and let GitHub CI run the full check on GitHub. See [AGENTS.md](AGENTS.md). Browser tests use installed Edge on Windows and Chrome on Linux. To include the robot file safety tests on Windows, make Git Bash and its GNU tools available on PATH. Run `node test/field-browser.mjs` separately for simulated Field workflows. Set `BROWSER_CHANNEL` to an installed Playwright channel if needed. The main app uses Node built-ins. The optional IFC importer uses web-ifc from the lockfile.

To try Field with the real installer but without the robot, use the [robot simulator](tools/robot-sim/README.md). It needs Docker.

Use the [task guide](STARTING_PROMPT.md) to find the code for Field, the Wizard and processing. See [engineering notes and measurements](docs/engineering.md), [acceptance status](PROGRESS.md) and [source origins](NOTICE.md). To contribute, use synthetic data and a short branch. Include the command that proves the change and what an operator should see. Keep recordings, addresses, device configuration, vendor software, logs and credentials out of Git. Check both ordinary playback and recovery for changes to import or storage.

When a workflow or priority changes, update the relevant instructions and roadmap here. Record what was actually tested in [acceptance status](PROGRESS.md). Keep private field observations in the team's shared handoff.
