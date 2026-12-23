# Desktop Wizard and workshop guide

For the phone and controller app on the M20, see [Robot360 Field](../field/README.md).

## Work together

On each PC, Robot360 automatically looks for the shared workspace across Google Drive (home `My Drive`, streamed Drive letters, shared-folder shortcuts and Shared drives), even if a teammate syncs it under a different directory name. To pick or switch folders manually, use **Choose folder…** or **Find on Google Drive** inside **Wizard → Visits & file checks → Working folder**, or drop the trusted team folder onto **Robot360.cmd**. Choose the folder that directly contains `sessions`, `sites` and `feedback`: normally `Sync_Workspace` itself. The original app keeps its own data in `Legacy/Robot360_Data`. Robot360 refuses any folder inside a `Legacy` folder, any folder named `Robot360_Data` and any folder the original app marked as its own, even after it moves. On first start Robot360 marks its workspace with `.robot360-workspace.json`, so the original app refuses it too. Pick the local path shown by Drive for that account. For a folder with multiple indexed sites, run `node app.mjs workspace "path/to/team-folder" SITE` first. The choice lives under `R360_HOME` in `workspace.json`. The launcher opens **Wizard** on every start. Check that it says **Shared workspace** before working on a team session.

- Choose **Route capture** or **Map a floor** first. **Continue** and **Recent sessions** show only sessions for that tab. Switch tabs to resume the other workflow. Each tab remembers its selection. The shared folders stay in place. If the selected session has no viewer, the banner names the processed visit that the top links will open.
- Use **Feedback → Team feedback** to read submissions and replies from everyone in the workspace. Enter your name when submitting. Drafts and kept snips stay on the device until submitted. Reopen the list after Drive sync. Earlier local-only feedback stays in the separate local workspace.
- Refer to an item by its number, such as **Feedback #12**. The list shows newest first. Older items get numbers from submission filenames, including reserved places for deleted items. New items save their number. If two PCs used the same number before sync, quote the suffix shown on each item, such as **#12-abcd**. The full ID remains at the bottom of the item.
- Finish syncing before changing machines. Coordinate edits to the same visit. Avoid simultaneous processing, cleanup or changes to the same shared file. Keep a backup. Processing markers cannot prevent conflicting updates while either computer is offline.
- **What's new** shows recent commits. **Update & restart** uses the current Robot360 branch and its configured upstream, with a fast-forward-only pull. Commit local edits first. **Quit** stops the application. Both release shared links. Finish recording, processing and copies first.
- On trusted Wi-Fi, **Site → Share** starts a link to the whole site and shows its QR code immediately. Scan it on the same network to open the selected floor and visit. The link is view only. Choose **Can edit notes** in the same panel to allow changes to notes and measurements. That makes a new QR code and ends the previous link, and so does going back to **View only**. Closing the dialog leaves the link active. Reopening **Share** reuses the link or starts a new one if you stopped it. If this PC has joined another network since, reopen **Share** and scan again. Choose **Stop phone sharing** or quit Robot360 to end access.
- In **360**, choose **Share → Share on Wi-Fi or outside** to start the Wi-Fi link and show its QR code for the current frame and direction. The link gives access to the whole site. Switch to **Outside this network** in the same panel to start outside access separately. Switching tabs leaves existing links active, and the panel says when the other one is still on. **All share options** returns to picture and PDF exports.
- **Outside this network** offers **View only** with an optional password or **Can edit notes** with a required password of at least eight characters. Editing also permits changes to measurements. Choose **Share outside this network** to start the temporary link. Keep the host awake and use **Stop sharing outside** to revoke it. Stop Wi-Fi access separately.
- Outside sharing uses cloudflared. Robot360 checks `R360_HOME/tools`, then PATH, then downloads it from Cloudflare’s GitHub releases if needed. Only share approved material. Anyone with an unprotected link can view the site and reports. Anyone on the Wi-Fi link can send feedback, and so can outside guests who can edit notes. Guests cannot read, change or delete the team's feedback. They see the BIM model where you placed it and its saved measurements, but cannot change either. The QA report stays closed to them and its links are hidden. No guest page can launch capture or administer the host. After you stop sharing, pages and files already loaded or downloaded stay on the other device. A note typed on the phone after that point is not saved here. To check sharing on real devices, follow the [sharing checks](sharing-checks.md).

## Collect a Field run

A run recorded with Field can become one Wizard session. Create a session for it, open **Collect the files** and choose **Recorded with Field?**. The Wizard lists the runs on the robot. Pick one with **Collect this run**, then press **Collect the files**.

- The run's own record names every file, so the session gets its map, every path recording, the robot cameras and the X5 clips, and nothing from another run. A continued run stays one session.
- The robot keeps its copies, because Field shows them under **Runs**. Remove them in Field when you no longer need them.
- A run that can still be continued can be collected now. Collect again after it continues to add the new files.
- The X5 [starts a new file every 29 minutes 59 seconds](https://onlinemanual.insta360.com/x6/en-us/operating-tutorials/storage/segmented-recording-qa) and names only one when it stops. Collect finds the others on the card by their file number and start time. It warns when it cannot find them all. Check the card yourself in that case.
- A recorder that failed during the run is named in the warnings. Collect continues with the rest.

Stitching and processing a recording made of several files is not finished yet. This has only been tested against a simulated robot and card.

## Session file checks

The Wizard and Process use the same rules to find maps, cameras, path recordings and exports. A path in `session.json` under `inputs` takes precedence. If it is missing, **Collect** pauses and asks. Restore the file or correct the path and choose **Check again**, or choose **Collect everything else**. The missing file is never replaced by another one, and Process still needs it or a corrected path. Relative paths start in the session folder. Absolute paths must work on the PC doing the processing.

- Check the original X5 filename when the folder contains multiple attempts. Without an override the preferred original is the largest matching `VID_..._00_....insv`, followed by other INSV files and then Wi-Fi MP4 originals. The X5 starts a new file about every 30 minutes. Copy all files of a recording into `x5`, with their LRV previews. Process finds the ones that go on from each other and joins them. **X5 files** in the QA report lists what was used and **Other X5 recordings** what was not. A route that was stopped and continued has a robot recording, X5 files and camera files for each part, listed in `session.json` (`run.parts` and `run.x5Files`). Process matches each part to the robot on its own and shows them as one run. Without that list, only the recording with the largest X5 file is processed.
- Collect flags a missing LRV preview so you can recover it from the card. Process can run without that timing cross-check. Processing still needs the original even when there is a stitched export.
- A Wi-Fi download that finds only the preview fails. If a local file has a conflicting size, the Wizard leaves it in place. Check the two copies before retrying.
- The Wizard checks path files before processing. Process uses the recording times to choose among candidate paths. Check timing against physical landmarks before accepting the result.

## Keep an independent local copy

Use `node app.mjs connect "path/to/verified-copy" SITE` on a trusted, independent data folder. Then run `node app.mjs serve --local --open`. A site needs `sites/SITE/site.json` and the corresponding `sessions/RUN` folders with processed viewer data and media. Wait for indexing and sync to finish. Make files available offline if necessary.

The first copy preserves the site index, issues and snapshots. It includes viewer data, media, per-run measurements, QA and the referenced relative master export when available. It skips raw capture folders, the capture software and separate map libraries. Reconnecting copies missing runs only. Existing local runs, issue decisions and stop names are left in place. After a command-line reconnect with additions, select **Refresh runs**. New issue edits from other computers and regenerated versions of existing runs require manual reconciliation.

The Wizard reads the configured source only when asked. A paused transfer can resume on the next copy. If stopped after a run was installed but before the index updated, use **Refresh runs**. Keep the working folder outside both Git and the source tree. To inspect a fresh copy of changed runs, use a different empty `R360_PROJECT` folder and connect there. Keep your previous folder as a rollback copy.

Open **Wizard → Visits & file checks → Check timing** before a review. Check that the panorama's frame count matches the route track, then verify motion against known landmarks at the beginning and end. A matched count alone cannot establish correct sync. A route measurement uses the map as it was scanned. Check important dimensions against a physical reference.

**Wizard → Visits & file checks → Save stop files** creates `stops.json` in the selected run and full panorama JPEGs in `stop-stills/`. The index includes the zero-based viewer frame, source frame, heading, offset from the stop and image hash. Missed stops have no picture. Use the current index to identify the corresponding files. Previous images can remain after a new export. The files contain private evidence.

## What stays on each PC

The local `R360_HOME` folder (default `~/.robot360`) holds the workspace selection, local settings, cached pictures, kept feedback snips and tools. It can also contain the standalone review library and independent local copies. Back up any unique local work before moving or clearing this folder. Process writes scratch files to `R360_HOME/tmp` or the selected temp drive. Each capture PC uses Windows SSH and netsh. X5 Bluetooth also needs Python with bleak (see [Capture equipment](#capture-equipment)).

Robot360 and the original app (repo Veridian_Robotic) run independently and never share data or settings. Wizard tries ports 8370–8379 by default. Use the address in the terminal. Run only one capture operator against the robot and X5 at a time.

## Capture equipment

The Wizard has its own session, recording, collection, stitching and processing steps for route runs, and a dedicated map-only flow (**Map a floor**) with no camera recording or stitching. The robot and X5 code is in this repository (`workshop/capture/devices.mjs`, `workshop/lib/x5*.mjs`, `workshop/lib/frontcam.mjs`). The repository is public, so all robot addresses, credentials and camera stream URLs stay out of Git in the team workspace at `Tools/Robot360/robot.local.json`, X5 Wi-Fi details at `Tools/Robot360/x5.local.json`, and the licensed Insta360 MediaSDK at `Tools/Insta360_SDK`. Robot360 reads them from there, so a new PC needs only the repository, Drive sync and the workspace choice. **Check** says when any file or field is missing. `R360_ROBOT_CONF`, `R360_X5_CONF`, `R360_TOOLS` and `INSTA360_MEDIASDK` point elsewhere for testing. X5 over Bluetooth needs Python with bleak (`winget install Python.Python.3.12`, then `python -m pip install bleak`); without it the Wizard uses the X5's Wi-Fi. Set `R360_OFFLINE=1` to disable device access. Do not run two capture operators against the same devices. The vendor controller remains responsible for motion.

Use **Check** before a recording and confirm the map and device status. A reconnect alone does not establish that a recording has ended. Check acknowledgements before collecting files. Some field actions can remove recordings from the devices or shared workspace. Review the selected files and verify backups before using cleanup.

### Check robot or Connect?

**Check robot** reads the robot’s operating status through the inspection protocol. **Connect** checks SSH login and access to the map directory. One can succeed while the other fails. Check the private `protocolHost` for inspection status and navigation logging, and `host`, `user` and `password` for SSH. Keep the actual values out of screenshots, issues and commits.

## Mapping and recovery

Use one capture PC. Start a new **Map a floor** session and check the floor. Connect to the robot Wi-Fi. **Check robot** reads the position and current map. **Connect** verifies SSH access with the private robot settings. Both checks are read-only.

1. Keep the robot stationary and confirm **Start mapping**. Wait for **Building map**. Keep the PC connected during the walk. All movement stays with the operator.
2. When the walk is complete, confirm **Stop mapping**. The new map becomes active on the robot. The Wizard waits for the command to finish, then looks for a new active map for this floor with a nonempty grid, metadata and point cloud that stay unchanged across two checks.
3. Verify the new active map on the controller. **Collect the map** copies the verified folder for this attempt. Older maps stay in place.

If confirmation fails, check the robot before moving or repeating a command. **Check result** only reads the map files. A reopened session may need **Connect** first. The **Manual SSH fallback** still has the original commands. After a manual stop, use **Check result** for a Wizard-started attempt. **Disconnect** only releases the Wizard once you have independently confirmed mapping has stopped. An unfinished attempt remains unverified. Use a fresh session for another walk.

Confirm the active map name and inspect the collected map before using it for routes. The robot’s active map, the session copy and the saved library map are separate. Check the result of **Save the map** even when Stop succeeded.

If the library reports a **same-name conflict**, preserve both folders. Wait for sync to finish, then compare the session’s `robot/<map>` files with the library’s `maps/<site>/<floor>/<map>/map.json` manifest. Compare relative names, sizes and SHA-256 hashes. Include hidden map data. Extra Windows files such as `desktop.ini` can also trigger a difference. Record the discrepancy before deciding which copy to use. Avoid deleting or renaming a map referenced by an existing visit.

## Review the QA report

Open **Wizard → Route capture → Process and view → QA report** or the session’s `qa/report.html`. **Report** on the top bar is the inspection report for findings.

1. Read **X5 ↔ robot timing** and **Timing is unambiguous** first. If either fails, set the visit aside for timing review. A second plausible offset can put the right image at the wrong position.
2. Check recorded coverage, sync turns, gyro drift and camera timing. Verify that the X5 files, robot recording and untrimmed export belong to the same attempt. Keep the originals and the current QA report.
3. Check **Cut ends** against the start and end landmarks. Compare a turn in the middle with the floor-plan marker and camera views. A close endpoint or a matching frame count alone cannot establish sync.
4. For a second opinion that does not use turns, run `node tools/check-landmarks.mjs "path/to/session" "path/to/results"` on a processed copy. It compares the edges of the lidar map with the picture along the route and prints how many seconds the pictures run early or late, with a range. It also saves the first frame, the largest turn and the last frame with the map edges drawn on them. It only reads the session. A small error at a steady speed can look like a camera mounted further forward, so a measured landmark on site is still needed.
5. Read **Saved notes and measurements** after processing a visit again. When the cut starts at another frame, notes, issues and measurements move with it and open on the picture they were made on. The report names any that the new cut leaves out, and any whose place on the map changed. Close the visit's viewer before processing, because an open page can save the old frame numbers.
6. If a repeat is needed, work on a verified copy. Keep findings, measurements and reports tied to the original visit until the new timing has been checked.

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

The review library imports video, track, task events and selected labels. Existing issues, attached images, measurements, map alignment, cloud, IFC, camera streams and reports stay with the workshop or original. Back up new findings separately as `RUN_ID/findings.json` together with the capture. Archive hides a run and is reversible. For permanent removal, close the app, confirm the ID against `capture.json`, back up anything required and remove only that ID directory. Separately check the inbox, workshop, temporary `.partial-*` and `.incoming-*` copies and backups. Removing staging data discards resume progress.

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
5. Inspect `qa/report.html` and `qa/cloud.json`. Review sync turns, clock fit, camera height, exposure, map overlay and route endpoints. The route cut affects playback: it starts when the robot reaches point 1 and ends when it stops at the last point, with no margins. **Cut ends** in the report gives each end's distance from its event on the measured clocks. The clocks are measured before the 4K copy is made, so it is cut once. Check the first and last frames against landmarks. Keep the full master and use `--no-cut` if uncertain. Use `--redo all` after changes to inputs or calibration. Old workshop caches use file metadata with time tolerance. Site copy and standalone import verify copied content with SHA-256.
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
| `R360_PROJECT` | Explicit workshop data root. Overrides the configured workspace. Use a disposable root for tests. |
| `R360_OFFLINE=1` | Disables Wizard device access. Local and shared file writes are still possible. |
| `R360_TOOLS` | Overrides the workspace Tools directory. |
| `R360_ROBOT_CONF` and `R360_X5_CONF` | Override the private robot and X5 settings files on this PC. |
| `R360_INBOX` | Optional review input directory containing session folders. Defaults to the workshop sessions folder. |
| `R360_TEMP` | Workshop processing scratch directory. |
| `R360_NO_SAMPLE=1` | Skip automatic training content in the standalone review library. |
| `INSTA360_MEDIASDK` | Optional directory containing MediaSDKTest.exe. |
| `FFMPEG_PATH` and `FFPROBE_PATH` | Workshop overrides. Keep FFmpeg and FFprobe on PATH for review. |

Keep private settings out of Git. Restrict the team workspace and its device settings to authorized operators. For PC-specific credentials, use the configuration overrides above. Keep scratch files and the standalone library outside the shared folder. Test navigation logging with `node workshop/test/navlog-fake.mjs` on loopback. Do not use telemetry as a control or safety signal.
