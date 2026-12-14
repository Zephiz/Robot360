# Robot360

Capture a site visit with a robot and a 360° camera, inspect the recording against a floor plan, compare visits and export a report. Robot360 runs on the operator’s PC. Two teammates can work from a shared Google Drive workspace.

**Phase 0 · Migration review** · The team has verified the mapping controls. The current review covers recording and map integrity, timing, playback and sharing across devices. [See the checks still open](PROGRESS.md#phase-0-migration-review).

[Quick start](#open-the-inspection-workspace) · [Capture and mapping](#capture-and-mapping) · [Review a visit](#review-a-visit) · [What’s new](WHATS_NEW.md) · [Field guide](docs/field.md) · [Roadmap](#roadmap) · [New chat](STARTING_PROMPT.md)

## Choose how to start

| Goal | Open | What you need |
| --- | --- | --- |
| Capture, process or review team visits | **Robot360.cmd** → **Wizard** | A Windows PC and the team workspace. Live capture also needs the private device settings. |
| Explore without team data or equipment | [Standalone training example](#training-and-standalone-recordings) | Run `node app.mjs review --open` for a local practice visit. |
| Test a change | [Development](#development) | A Git checkout, dependencies and disposable data. |

## Open the inspection workspace

1. Use a Git clone for **Update & restart**. Install Node.js 22.5+ or 24 LTS and make sure `ffmpeg` and `ffprobe` are on PATH. FFmpeg needs `libx264`. Use Edge or Chrome with H.264 and WebGL 2.
2. Double-click **Robot360.cmd**. Keep the terminal open. The launcher opens **Wizard**. For a manual launch, run `node app.mjs serve --open` from the project folder. With `npm start`, append `/wizard.html` to the local origin printed in the terminal, for example `http://127.0.0.1:8370/wizard.html`.
3. Confirm **Shared workspace** and the expected visits before editing. Open **What’s new** for [release notes](WHATS_NEW.md) and recent commits. Finish recording, mapping and transfers before **Update & restart** or **Quit**.

**Set up a team workspace** — on first start, Robot360 automatically looks for your shared workspace across Google Drive (My Drive, streamed Drive letters, shared-folder shortcuts and Shared drives). If your folder lives in a different path, click **Choose folder…** or **Find on Google Drive** under **Wizard → Visits & file checks → Working folder**, or drop the folder containing `sessions`, `sites` and `feedback` onto `Robot360.cmd` once on each computer. Robot360 refuses the original app's `Legacy/Robot360_Data` and never reads the original app's code or folders. For multiple sites, select one by name from the terminal.

```sh
node app.mjs workspace "path/to/team-folder" SITE
node app.mjs serve --open
```

This selects the shared files directly. Edits and **Feedback → Team feedback** use that folder. Wait for Drive sync between computers. One person should edit a given visit or process a session at a time. If Drive is offline, reopen Wizard and choose **Try again** after sync. If the folder moved, use **Choose folder**, then **Quit** and reopen Robot360.cmd. The previous local copy stays available with `node app.mjs serve --local --open`. See [field setup, device requirements and sharing](docs/field.md).

To assign a follow-up, use the number and any suffix beside the status in **Team feedback**. Reopen the list after Drive syncs. Use **Notes** in the viewer for findings tied to a location in an inspection.

## Capture and mapping

Choose **Route capture** or **Map a floor** first. **Continue** lists all sessions for that tab and **Recent sessions** shows the latest four. Each tab remembers its own selection. Check the session, site and floor before you start.

| Wizard tab | Workflow |
| --- | --- |
| **Route capture** | Select the saved route, create a session and check the robot and X5. Start recording in Wizard, run the route from the controller, then stop and confirm the recordings. Collect the files, stitch, process and open **QA report**. |
| **Map a floor** | Choose a floor, connect and start mapping. Wait for **Building map** before moving with the controller. Stop mapping, wait for verification, collect the map and check the library save. Mapping uses no camera recording or stitching. [Mapping and recovery](docs/field.md#mapping-and-recovery) |

During collection, the timestamped log in Wizard and the terminal shows what is present and what is still missing. **Save notes** is available separately.

**Check the timing before relying on a location.** A playable viewer can still have failed timing checks. Read the [QA guide](docs/field.md#review-the-qa-report) before using a visit for comparison, measurements or reports.

## Review a visit

If Wizard says the selected session has no viewer, the top links open the other visit named in the banner. Confirm the date and floor before adding evidence.

1. In **Site**, select an inspection from the **Inspections** list (grouped by calendar day, filtered to **This floor** by default with an **All floors** toggle and route pills when a floor has multiple routes). The map, stop pictures and review count follow that visit. A missed stop can show a labelled image from another visit.
2. Choose **Open 360**. Drag to look around and press Space to play. Click anywhere on the blue floor path to jump there (adjust its opacity and width in **Display**), or hover over the floor plan or timeline to preview a moment without moving playback. Drag the floor plan's bottom-left corner to resize it (double-click to reset). Use the bottom-bar date picker to switch between runs on the same floor, **ⓘ** for floating run info, and **Notes** (`Notes` | `Inspect` tabs) for findings and optional stop jumps.

   The viewer checks both `thumbs` and `thumbs (1)` in the visit’s data folder. Leave synced folders in place. If a picture is missing, the viewer tries to make that preview from video.

   With two camera recordings, choose **Both** and click the small picture to swap the main view. Saving a new note turns **Show on view** back on. You can hide outlines again in **Notes**. On phones and tablets, tap the speech bubble above the right end of the timeline for **Feedback**. **P** switches between the panorama and point cloud. **D** starts a measurement. Check the mapping date before relying on the surface.
3. **Review unchecked** opens the **Inspect** tab of the unified drawer. Select **Next unchecked** to visit the highest severity outstanding items first. Mark what you can see. Closing an issue is a separate named action.
4. **Compare** opens two visits of the same floor, route and map alignment (including routes with 0 stops), with a **Route** selector in the header when a floor has multiple comparable routes. If one missed the stop, its first frame is labeled as a preview. **Linked → Play** starts the visit that reached the stop and syncs the other by position. A warning appears when the nearest match is over 0.5 m away. A shorter clip holds its last frame. Drag either timeline to move both, unlink to play independently, or use **Reveal**.
5. **Report** can print to PDF or download a self-contained HTML report. It includes private photographs and comments. Review it before sharing.
6. **Wizard → Visits & file checks** includes route endpoints, frame timing and QA. **Refresh runs** on Site rebuilds the index after sync.
7. On trusted Wi-Fi, choose **Site → Share** for a visit or **360 → Share → Share on Wi-Fi or outside** for the current moment and direction. Scan the QR code or choose **Copy link**. Both links allow viewing the whole site, including reports. Closing the panel or switching tabs leaves the link active. Choose **Stop phone sharing** or quit Robot360 to end it. [Outside sharing](docs/field.md#work-together) requires a separate start.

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
- For X5 originals, robot bags, maps, calibration, reports, point clouds, measurement, site issues and IFC, see the [field and workshop guide](docs/field.md). Robot and X5 connection code is in this repository; Wizard reads private robot/X5 configuration (`robot.local.json`, `x5.local.json`) and the licensed Insta360 SDK from the workspace's `Tools` folder.

**All runs → Archive** hides a run. Restore it from the same list. The original installation remains independent. [Migration and rollback](docs/field.md#move-safely) describes what moves, what stays and how to remove a copy.

## What to expect


**Standalone review library.** The `node app.mjs review` server accepts connections only from this PC. It has no device controls or phone sharing. It accepts upright 2:1 equirectangular H.264 MP4, 8-bit 4:2:0, constant 1–60 fps, up to 4096 pixels wide, 216,000 frames and 240 stops. Keep the full-resolution master separately. Use a trusted single-user computer. Any local program with access to the account can read the library.

**Windows** is the primary operator platform. Linux CI uses synthetic workflows. WebGL 2 enables the interactive sphere and comparison. The standalone library has a flat video fallback. The mobile layout was checked at phone width in a desktop browser. Physical phone delivery, position accuracy and nearest-visit matches still need field checks.

## When something goes wrong

| Symptom | Action |
|---|---|
| Tools missing or no demo | Run `node -v`, `ffmpeg -version` and `ffprobe -version` in a fresh terminal. Check `ffmpeg -encoders` for libx264. Then try `node app.mjs sample` with the server closed. |
| Video rejected | Use the processed playback copy. Check that the video and track belong to the same export. Variable rate, missing frames, nonzero start and drift can invalidate locations. |
| Unfinished or full disk | Free space on the library drive. Keep the original input unchanged. Retry from Import run. Check both the recording and working volumes for raw processing. |
| Library in use | Use the original server window or stop it before starting a second writer. Never delete lock files while running. |
| Damaged record | Stop the server. Preserve the run folder and restore it from a verified backup. A retry refuses to overwrite damage. |
| No matching visit | Verify site, floor and map identifiers and shared coordinates. A gap or a nearest frame over half a metre away has no match. |

## Roadmap

**Phase 0 is active.** The team is testing the migration through everyday work and addressing regressions and small improvements. The exact route cut is already implemented. Phase 1 begins after team sign-off and will verify timing against physical landmarks.

Use the [migration review checklist](PROGRESS.md#phase-0-migration-review) to record what needs retesting. The [engineering practices from the T3 Code study](docs/engineering.md#engineering-practices) apply throughout the roadmap. Each phase still needs its own evidence.

| Phase | What we want to verify |
| --- | --- |
| **0. Migration review · current** | Compare familiar workflows and saved evidence on both PCs. Reproduce reported differences, make small fixes and retest before sign-off. |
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

The check runs a source build, lint, type checks, unit and recovery tests, compatibility suites, browser journeys and a benchmark. For minor fixes (labels, wording, small styling, one-file UI tweaks), run only the tests that cover the change and let GitHub CI run the full check on the pull request; see [AGENTS.md](AGENTS.md). Browser tests use installed Edge on Windows and Chrome on Linux. Set `BROWSER_CHANNEL` to an installed Playwright channel if needed. The main app uses Node built-ins. The optional IFC importer uses web-ifc from the lockfile.

See [engineering notes and measurements](docs/engineering.md), [acceptance status](PROGRESS.md) and [source origins](NOTICE.md). To contribute, use synthetic data and a short branch. Include the command that proves the change and what an operator should see. Keep recordings, addresses, device configuration, vendor software, logs and credentials out of Git. Check both ordinary playback and recovery for changes to import or storage.

When a workflow or priority changes, update the relevant instructions and roadmap here. Record what was actually tested in [acceptance status](PROGRESS.md). Keep private field observations in the team's shared handoff.
