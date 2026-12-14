# Field and workshop guide

## Work together

On each PC, Robot360 automatically looks for the shared workspace across Google Drive (home `My Drive`, streamed Drive letters, shared-folder shortcuts and Shared drives), even if a teammate syncs it under a different directory name. To pick or switch folders manually, use **Choose folder…** or **Find on Google Drive** inside **Wizard → Visits & file checks → Working folder**, or drop the trusted team folder onto **Robot360.cmd**. Choose the folder that directly contains `sessions`, `sites` and `feedback`. The original app keeps its own data in `Legacy/Robot360_Data`. Robot360 refuses any folder inside a `Legacy` folder, any folder named `Robot360_Data` and any folder the original app marked as its own, even after it moves. On first start Robot360 marks its workspace with `.robot360-workspace.json`, so the original app refuses it too. Pick the local path shown by Drive for that account. For a folder with multiple indexed sites, run `node app.mjs workspace "path/to/team-folder" SITE` first. The choice lives under `R360_HOME` in `workspace.json`. The launcher opens **Wizard** on every start. Check that it says **Shared workspace** before working on a team session.

- **Route capture** and **Map a floor** use the integrated Wizard. Choose **Continue** to resume a session. Use the top bar to review a processed visit. **Visits & file checks** opens the preparation and timing tools.
- Use **Feedback → Team feedback** to read submissions and replies from everyone in the workspace. Enter your name when submitting. Drafts and kept snips stay on the device until submitted. Reopen the list after Drive sync. Earlier local-only feedback stays in the separate local workspace.
- Refer to an item by its number, such as **Feedback #12**. The list shows newest first. Older items get numbers from submission filenames, including reserved places for deleted items. New items save their number. If two PCs used the same number before sync, quote the suffix shown on each item, such as **#12-abcd**. The full ID remains at the bottom of the item.
- Finish syncing before changing machines. Coordinate edits to the same visit. Avoid simultaneous processing, cleanup or changes to the same shared file. Keep a backup. Processing markers cannot prevent conflicting updates while either computer is offline.
- **What's new** shows recent commits. **Update & restart** uses the current Robot360 branch and its configured upstream, with a fast-forward-only pull. Commit local edits first. **Quit** stops the application. Both release shared links. Finish recording, processing and copies first.
- On trusted Wi-Fi, **Site → Share** starts a view-only link to the whole site and shows its QR code immediately. Scan it on the same network to open the selected floor and visit. Closing the dialog leaves the link active. Reopening **Share** reuses the link or starts a new one if you stopped it. Choose **Stop phone sharing** or quit Robot360 to end access.
- In **360**, choose **Share → Share on Wi-Fi or outside** to start the view-only Wi-Fi link and show its QR code for the current frame and direction. The link gives access to the whole site. Switch to **Outside this network** in the same panel to start outside access separately. Switching tabs leaves existing links active. **All share options** returns to picture and PDF exports.
- Outside sharing uses cloudflared. Robot360 looks in `R360_HOME/tools`, then on PATH, and otherwise downloads it once from Cloudflare's GitHub releases (Windows checks Cloudflare's signature). Set `R360_CLOUDFLARED` to use another copy. A temporary link routes viewer traffic through Cloudflare while this PC is running. Only share material you are authorized to disclose. Anyone with an unprotected link can see the site and reports. Use a password, especially when granting edits. Treat the link and any downloaded reports as sensitive. The guest pages cannot launch capture, view the team's feedback or administer the host.

## Keep an independent local copy

Use `node app.mjs connect "path/to/Robot360_Data" SITE` on a trusted data folder, then run `node app.mjs serve --local --open`. A site needs `sites/SITE/site.json` and the corresponding `sessions/RUN` folders with processed viewer data and media. Wait for the capture station to finish indexing the run and the source to finish syncing first. Make files available offline if necessary.

The first copy preserves the site index, issues and snapshots. It includes viewer data, media, per-run measurements, QA and the referenced relative master export when available. It skips raw capture folders, the capture software and separate map libraries. Reconnecting copies missing runs only. Existing local runs, issue decisions and stop names are left in place. After a command-line reconnect with additions, select **Refresh runs**. New issue edits from other computers and regenerated versions of existing runs require manual reconciliation.

The Wizard reads the configured source only when asked. A paused transfer can resume on the next copy. If stopped after a run was installed but before the index updated, use **Refresh runs**. Keep the working folder outside both Git and the source tree. To inspect a fresh copy of changed runs, use a different empty `R360_PROJECT` folder and connect there. Keep your previous folder as a rollback copy.

Open **Wizard → Visits & file checks → Check timing** before a review. Check that the panorama's frame count matches the route track, then verify motion against known landmarks at the beginning and end. A matched count alone cannot establish correct sync. A route measurement uses the map as it was scanned. Check important dimensions against a physical reference.

**Wizard → Visits & file checks → Save stop files** creates `stops.json` in the selected run and full panorama JPEGs in `stop-stills/`. The index includes the zero-based viewer frame, source frame, heading, offset from the stop and image hash. Missed stops have no picture. Use the current index to identify the corresponding files. Previous images can remain after a new export. The files contain private evidence.

## What stays on each PC

Only local, disposable files and installed tools stay on a PC. `R360_HOME` (default `~/.robot360`) holds `workspace.json` (which workspace this PC opens), `settings.json` (an optional temp drive or SDK override), `cache/` (picture previews), `feedback-kept/` (snips kept for a note) and `tools/` (cloudflared). Process writes large in-between files to `R360_HOME/tmp` or the temp drive chosen in Wizard. Installed tools are Node, FFmpeg, Windows ssh and netsh, and Python with bleak for X5 Bluetooth. The standalone review library (`node app.mjs review`) and the `--local` copy also live under `R360_HOME`.

The original app (repo Veridian_Robotic) runs beside Robot360 without sharing anything with it: its ports are 8460–8479 (Robot360 uses 8360–8379 and checks that a server answering there is Robot360), and it keeps its own temp folders, `%LOCALAPPDATA%\Robot360` and `ROBOT360_*` settings. Robot360 uses `R360_*` names. Both apps record into the same robot folders and X5 card, so run the robot from one app at a time. The Wi-Fi switching lock is shared on purpose so the two never move the laptop's Wi-Fi at once.

## Capture equipment

The Wizard has its own session, recording, collection, stitching and processing steps for route runs, and a dedicated map-only flow (**Map a floor**) with no camera recording or stitching. The robot and X5 code is in this repository, as in the original app (`workshop/capture/devices.mjs`, `workshop/lib/x5*.mjs`, `workshop/lib/frontcam.mjs`). The repository is public, so all robot addresses, credentials and camera stream URLs stay out of Git in the team workspace at `Tools/Robot360/robot.local.json`, X5 Wi-Fi details at `Tools/Robot360/x5.local.json`, and the licensed Insta360 MediaSDK at `Tools/Insta360_SDK`. Robot360 reads them from there, so a new PC needs only the repository, Drive sync and the workspace choice. **Check** says when any file or field is missing. `R360_ROBOT_CONF`, `R360_X5_CONF`, `R360_TOOLS` and `INSTA360_MEDIASDK` point elsewhere for testing. X5 over Bluetooth needs Python with bleak (`winget install Python.Python.3.12`, then `python -m pip install bleak`); without it the Wizard uses the X5's Wi-Fi, as the original app does. Set `R360_OFFLINE=1` to disable device access. Do not run two capture operators against the same devices. The vendor controller remains responsible for motion.

Use **Check** before a recording and confirm the map and device status. A reconnect alone does not establish that a recording has ended. Check acknowledgements before collecting files. Some field actions can remove recordings from the devices or shared workspace. Review the selected files and verify backups before using cleanup. Keep the original installation available until the complete hardware workflow has been checked.

## Mapping and recovery

Use one capture PC. Start a new **Map a floor** session and check the floor. Connect to the robot Wi-Fi. **Check robot** reads the position and current map. **Connect** verifies SSH access with the private robot settings. Both checks are read-only.

1. Keep the robot stationary and confirm **Start mapping**. Wait for **Building map**. Keep the PC connected during the walk. All movement stays with the operator.
2. When the walk is complete, confirm **Stop mapping**. The new map becomes active on the robot. The Wizard waits for the command to finish, then looks for a new active map for this floor with a nonempty grid, metadata and point cloud that stay unchanged across two checks.
3. Verify the new active map on the controller. **Collect the map** copies the verified folder for this attempt. Older maps stay in place.

If confirmation fails, check the robot before moving or repeating a command. **Check result** only reads the map files. A reopened session may need **Connect** first. The **Manual SSH fallback** still has the original commands. After a manual stop, use **Check result** for a Wizard-started attempt. **Disconnect** only releases the Wizard once you have independently confirmed mapping has stopped. An unfinished attempt remains unverified. Use a fresh session for another walk.

Confirm the active map name and inspect the collected map before using it for routes.

## Move safely

For the separate `node app.mjs review` library, use the following commands.

Keep the original project, media and site records together and backed up. Work from a separate local copy. Close the server before running library-writing commands. The sample and CLI use the same import path.

```sh
node app.mjs preview "path/to/copied-run"
node app.mjs import "path/to/copied-run"
node app.mjs verify RUN_ID
node app.mjs archive RUN_ID
node app.mjs restore RUN_ID
```

Preview probes metadata and computes the track and stop summary without writing to the library. Import decodes every frame and prints a 64-character run ID. Verify rehashes the saved video, track, stops and stills. Keep originals until the result, field checks and backups are satisfactory. A different track, title or other retained metadata can create a distinct run from the same video.

The default library is `~/.robot360`. The inbox is `workshop/sessions` inside it. Copy one run at a time and wait for the copy to finish. Source metadata, photographs, identifiable voices, paths, site geometry, notes and models can all be sensitive. Keep the directory on a protected local disk with appropriate OS access and backup controls. Nothing expires automatically.

To roll back, stop the new app and reopen the old one with its original data. Edits to directly shared files persist in both. Independent local copies do not synchronize edits. The review library imports video, track, task events and selected labels. Existing issues, attached images, measurements, map alignment, cloud, IFC, camera streams and reports stay with the workshop or original. Back up new findings separately as `RUN_ID/findings.json` together with the capture. Archive hides a run and is reversible. For permanent removal, close the app, confirm the ID against `capture.json`, back up anything required and remove only that ID directory. Separately check the inbox, workshop, temporary `.partial-*` and `.incoming-*` copies and backups. Removing staging data discards resume progress.

## Simple recording format

Use one `pano.mp4` per folder. A minimal optional `poses.json` looks like this.

```json
{"version":1,"poses":[[0,2,1,179,0],[0.5,2.2,1,-179,0],[1,2.4,1,-176,0]]}
```

Each row gives video seconds, map x and y in metres, heading in degrees counterclockwise from +x, and the robot’s forward longitude in the panorama in degrees clockwise from image centre. Exported video frame zero is time zero. Do not supply raw epoch times or radians. Time must strictly increase. Angle interpolation takes the short path across ±180°. There is no pose extrapolation. Intervals over one second have unknown interior positions. Check an identifiable feature near the start and finish before relying on alignment.

An optional `session.json` can contain string fields `name`, `site`, `floor`, `route`, `map` and `start`. Keep the map identifier stable only for the same coordinate frame. Comparison finds the closest horizontal position within 0.5 m, then the closest video time on exact ties. It can choose a different pass at a crossing. The route plot shows track extent with positive y up. It does not estimate room coverage.

## From raw recordings

The advanced workshop expects **trusted, completed copies**. It can execute its own viewer scripts and read local file references. Do not open third-party bundles there. The ordinary review importer accepts only the expected media and parsed data.

1. Use the existing operator workflow for controller movement, camera start/stop and collection. Retain originals on the devices until independent verification. Confirm that all expected sources stopped and completed. Keep one recording per session.
2. The source folder can contain `session.json`, `x5/` with VID originals and matching LRV, `robot/` with maps, ROS 2 DB3 or older pose logs, `navstate.jsonl` and `cams.json`, optional `frontcam/` and `rearcam/`, and `export/` with the untrimmed Studio stitch. The map contains occupancy YAML and PGM, full_cloud.pcd and optionally `.sessions/*/poses.txt`.
3. Run the following against a copy. Replace the paths with your folders. Plan lists supported files, omissions and warnings. Stage copies supported raw data only, verifies SHA-256 and prints the workshop session path. It skips old generated viewers, cache, QA and site records. Inputs in session metadata must be relative to copied files. Reusing a name with different content stops. An interrupted stage can be retried.

```sh
node app.mjs plan "path/to/copied-session"
node app.mjs stage "path/to/copied-session"
node app.mjs cloud "path/to/full_cloud.pcd"
node workshop/process-session.mjs "printed/workshop/session/path" --stitch studio --no-wait
```

4. The workshop writes to its working copy. Supply an untrimmed export for Studio mode. For automatic stitching (`--stitch 4k` or `--stitch 8k`), Robot360 uses `INSTA360_MEDIASDK` (or the local saved SDK path) if set, and otherwise looks for the team's licensed Windows SDK under `<workspace>/Tools/Insta360_SDK`. An 8K master still needs the 4K playback copy for review. Allow several times the input size for exports, scratch space and the independent verified library copy.
5. Inspect `qa/report.html` and `qa/cloud.json`. Review sync turns, clock fit, camera height, exposure, map overlay and route endpoints. The route cut affects playback: it starts when the robot reaches point 1 and ends when it stops at the last point, with no margins. **Cut ends** in the report gives each end's distance from its event on the measured clocks; when the first pass is off by more than a frame, Process saves the measured clocks in `work/cut_clock.json` and cuts once more. Check the first and last frames against landmarks. Keep the full master and use `--no-cut` if uncertain. Use `--redo all` after changes to inputs or calibration. Old workshop caches use file metadata with time tolerance. Site copy and standalone import verify copied content with SHA-256.
6. For a processed session with a site and start time, launch `node app.mjs serve --site SITE`. Use **Refresh runs** for an existing site. For an ungrouped session use the single-session command below. **Import run** in the standalone library creates a separate copy.

## Advanced tools

```sh
node workshop/viewer-template/serve.mjs --session "copied/workshop/session"
node workshop/site.mjs list
node workshop/site.mjs build SITE
node workshop/site-viewer/serve.mjs --site SITE
node workshop/maps.mjs list
node workshop/maps.mjs save "copied/map" --site SITE --floor FLOOR
node workshop/maps.mjs align SITE FLOOR --from OLD --to NEW
node workshop/pcd-to-las.mjs "copied/cloud.pcd" "new-output.las"
node workshop/bim.mjs import "copied/design.ifc" --site SITE --floor FLOOR
```

Inspect the map overlay before `node workshop/maps.mjs accept SITE FLOOR OLD NEW`. Acceptance records an alignment in the map library. The ordinary viewer still requires a common map. The workshop supports multi-run site reports, comments, measurements, full LAS, floor rooms, issue history, screenshots, display controls and model placement. Use simple alphanumeric site and floor identifiers. Avoid concurrent edits to workshop documents. Keep them backed up.

The Node cloud check accepts float32 XYZ binary and ASCII up to 64 MiB for ASCII input. It reports extents, repeated origins and intensity range. For a top view, outliers and compressed PCD, the optional Python utility accepts `python workshop/pcd_check.py cloud.pcd --report` or `--save top.png`. Inspect uncompressed data before fitting. The processor keeps the decoded cloud in memory.

## Configuration

| Setting | Effect |
|---|---|
| `R360_HOME` | Private local library. Defaults to the user’s home directory under .robot360. |
| `R360_PROJECT` | Separate workshop data root. Defaults to the library’s workshop subdirectory. |
| `R360_INBOX` | Optional review input directory containing session folders. Defaults to the workshop sessions folder. |
| `R360_TEMP` | Workshop processing scratch directory. |
| `R360_NO_SAMPLE=1` | Skip automatic training content in the standalone review library. |
| `INSTA360_MEDIASDK` | Optional directory containing MediaSDKTest.exe. |
| `FFMPEG_PATH` and `FFPROBE_PATH` | Workshop overrides. Keep FFmpeg and FFprobe on PATH for review. |

Keep credentials, local settings, temporary processing files and the standalone library in private folders outside Git and Drive. Select the shared workspace explicitly. Test navigation logging with `node workshop/test/navlog-fake.mjs` on loopback. Do not use telemetry as a control or safety signal.
