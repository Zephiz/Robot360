# Field and workshop guide

## Move safely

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

To roll back, stop the new app and reopen the old one with its original data. The two systems do not synchronize edits. The review library imports video, track, task events and selected labels. Existing issues, attached images, measurements, map alignment, cloud, IFC, camera streams and reports stay with the workshop or original. Back up new findings separately as `RUN_ID/findings.json` together with the capture. Archive hides a run and is reversible. For permanent removal, close the app, confirm the ID against `capture.json`, back up anything required and remove only that ID directory. Separately check the inbox, workshop, temporary `.partial-*` and `.incoming-*` copies and backups. Removing staging data discards resume progress.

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

4. The workshop writes to its working copy. Supply an untrimmed export for Studio mode. An independently licensed Windows SDK may be used by setting `INSTA360_MEDIASDK` to its trusted directory and selecting `--stitch 4k` or `--stitch 8k`. There is no SDK search on shared drives. An 8K master still needs the 4K playback copy for review. Allow several times the input size for exports, scratch space and the independent verified library copy.
5. Inspect `qa/report.html` and `qa/cloud.json`. Review sync turns, clock fit, camera height, exposure, map overlay and route endpoints. The route cut affects playback. Keep the full master and use `--no-cut` if uncertain. Use `--redo all` after changes to inputs or calibration. Old workshop caches use file metadata with time tolerance. Only the new import uses full content hashing.
6. Open **Import run** and select the processed folder. For cloud measurements and advanced annotations, use the workshop viewer directly.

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
| `R360_NO_SAMPLE=1` | Start with an empty library. |
| `INSTA360_MEDIASDK` | Optional directory containing MediaSDKTest.exe. |
| `FFMPEG_PATH` and `FFPROBE_PATH` | Workshop overrides. Keep FFmpeg and FFprobe on PATH for review. |

Use absolute local paths outside Git. Never use a live sync folder or a production repository for these settings. The read-only navigation recorder is separate from the web servers. Test with `node workshop/test/navlog-fake.mjs` on loopback. Do not use telemetry as a control or safety signal. No remote control, tunnel, automatic deletion, clock adjustment or live recording operation is part of the review app.
