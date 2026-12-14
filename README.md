# Robot360
Automated Site Inspection Robot

Review a stitched 360° walkthrough, follow the robot’s route, compare visits and leave findings where you saw them. The application runs on your computer. The team can use a shared Drive folder for sessions and feedback. This is an exploratory release. The operator controls movement with the vendor controller and starts recording explicitly.

[Quick start](#open-the-inspection-workspace) · [Training example](#training-and-standalone-recordings) · [Verified behavior](PROGRESS.md) · [Roadmap](#roadmap) · [Starting prompt for a new chat](STARTING_PROMPT.md)

## Open the inspection workspace

Install Node.js 22 LTS (22.5+ or 24 LTS) and FFmpeg with **ffprobe** and **libx264** on PATH. Use a current Edge or Chrome with H.264 playback. On Windows, double-click **Robot360.cmd**. From a terminal inside this folder you can also run

```sh
npm start
```

Open **What's new** in Wizard for [release notes](WHATS_NEW.md), recent Git commits and the original viewer history back to 8 December 2026. **Update & restart** shows the new release notes after an update.

During **Collect the files** or **Collect the map**, follow the timestamped log in Wizard or the Robot360 terminal. It lists what the session already contains, what is still needed and where the search is running. **Save notes** remains available separately.

**Robot360.cmd opens Wizard** for both new and existing projects. Keep the terminal open. If you used npm, open [Wizard](http://127.0.0.1:8370/wizard.html) on the port printed in the terminal. Use **Quit** in Wizard when finished. You can also use the command below to open the browser.

```sh
node app.mjs serve --open
```

**Set up a team workspace** — on first start, Robot360 automatically looks for your shared workspace across Google Drive (My Drive, streamed Drive letters, shared-folder shortcuts and Shared drives). If your folder lives in a different path, click **Choose folder…** or **Find on Google Drive** under **Wizard → Visits & file checks → Working folder**, or drop the folder containing `sessions`, `sites` and `feedback` onto `Robot360.cmd` once on each computer. Robot360 refuses the original app's `Legacy/Robot360_Data` and never reads the original app's code or folders. For multiple sites, select one by name from the terminal.

```sh
node app.mjs workspace "path/to/team-folder" SITE
node app.mjs serve --open
```

This selects the shared files directly. Edits and **Feedback → Team feedback** use that folder. Wait for Drive sync between computers. One person should edit a given visit or process a session at a time. If Drive is offline, reopen Wizard and choose **Try again** after sync. If the folder moved, use **Choose folder**, then **Quit** and reopen Robot360.cmd. The previous local copy stays available with `node app.mjs serve --local --open`. See [field setup, device requirements and sharing](docs/field.md).

To assign a follow-up, use the number beside the status in **Team feedback**, such as **Feedback #12**. After Drive syncs, reopen the list on both PCs. If a number has a suffix, include it too.

1. In **Site**, select an inspection time. The map, stop pictures and review count follow that visit. A missed stop can show a labelled image from another visit.
2. Choose **Open 360**. Drag to look around and press Space to play. Hover over the path on the floor plan or the timeline to preview a moment without moving playback. **Display → Stops on floor plan** shows reached stops in blue and missed stops in red. Each visit opens with the numbers hidden. Jump to a reached stop in **Inspection** with either setting.

   The viewer checks both `thumbs` and `thumbs (1)` in the visit’s data folder. Leave synced folders in place. If a picture is missing, the viewer tries to make that preview from video.

   With two camera recordings, choose **Both** and click the small picture to swap the main view. Saving a new note turns **Show on view** back on. You can hide outlines again in **Notes**. On phones and tablets, tap the speech bubble above the right end of the timeline for **Feedback**. **P** switches between the panorama and point cloud. **D** starts a measurement. Check the mapping date before relying on the surface.
3. **Review unchecked** opens the inspection list. Select **Next unchecked** to visit the highest severity outstanding items first. Mark what you can see. Closing an issue is a separate named action.
4. **Compare** opens two visits. If one missed the stop, its first frame is labeled as a preview. **Linked → Play** starts the visit that reached the stop and syncs the other by position. A warning appears when the nearest match is over 0.5 m away. A shorter clip holds its last frame. Drag either timeline to move both, unlink to play independently, or use **Reveal**.
5. **Report** can print to PDF or download a self-contained HTML report. It includes private photographs and comments. Review it before sharing.
6. **Wizard → Visits & file checks** includes route endpoints, frame timing and QA. **Refresh runs** on Site rebuilds the index after sync.
7. On trusted Wi-Fi, **Site → Share** immediately shows a QR code for view-only access to the whole site. Anyone on the network with the link can browse until you choose **Stop phone sharing** or quit Robot360. Closing the dialog keeps the link active. **Outside this network** requires a separate action.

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

**Inspection workspace.** Robot360.cmd opens Wizard on the host PC. Use **Share** in Site or 360 to enable a separate view-only Wi-Fi link for a phone. Scan the QR code or use **Copy link** below it. That link can show the whole site, including reports. The [sharing guide](docs/field.md#work-together) covers outside links and editing permissions.

**Map a floor.** In step 2, use **Connect → Start mapping**. Wait for **Building map** before walking the route with the controller. Choose **Stop mapping** and wait for a verified new map before collection. These controls have been tested offline and still need a supervised robot check. See [mapping and recovery](docs/field.md#mapping-and-recovery).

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

**Phase 0 is active.** The team is checking the migration through its own daily workflows. Work in this phase is limited to regression fixes and small improvements. Route timing starts after the team accepts the migration, except the exact route cut (no margins), which the team asked for on 13 Dec for the landmark test.

Use the [migration review checklist](PROGRESS.md#phase-0-migration-review) to record what needs retesting. The [engineering practices from the T3 Code study](docs/engineering.md#engineering-practices) apply throughout the roadmap. Each phase still needs its own evidence.

| Phase | What we want to verify |
| --- | --- |
| **0. Migration review · current** | Compare familiar workflows and saved evidence on both PCs. Reproduce reported differences, make small fixes and retest before sign-off. |
| 1. Route timing and evidence | Verify the first and last frames against landmarks. Keep camera views, notes, measurements and stop IDs aligned after a new cut. |
| 2. Field workflow and recovery | Separate mapping from recording. Resume the right visit after a disconnect and make the active visit clear before an edit. |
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

The check runs a source build, lint, type checks, unit and recovery tests, compatibility suites, browser journeys and a benchmark. Browser tests use installed Edge on Windows and Chrome on Linux. Set `BROWSER_CHANNEL` to an installed Playwright channel if needed. The main app uses Node built-ins. The optional IFC importer uses web-ifc from the lockfile.

See [engineering notes and measurements](docs/engineering.md), [acceptance status](PROGRESS.md) and [source origins](NOTICE.md). To contribute, use synthetic data and a short branch. Include the command that proves the change and what an operator should see. Keep recordings, addresses, device configuration, vendor software, logs and credentials out of Git. Check both ordinary playback and recovery for changes to import or storage.

When a workflow or priority changes, update the relevant instructions and roadmap here. Record what was actually tested in [acceptance status](PROGRESS.md). Keep private field observations in the team's shared handoff.
