# Engineering notes

## Site workspace

The launcher opens Wizard on the site server. Device operations are local to the computer; the connection modules live in this repository and read private robot/X5 addresses and credentials from the workspace's `Tools` folder. Capture requests require the local browser origin and an explicit action header. Legacy links can enter through document navigation. Guest links use a separate viewer-only handler with an allowlist. Closing a guest link leaves the host application running.

Shared mode uses the selected workspace directly. Drive provides synchronization between machines. It cannot enforce mutual exclusion for simultaneous edits. The optional independent copy workflow uses a SHA-256 receipt and staged directory rename. The site index is installed last. Local edits take precedence on subsequent imports.

Comparison uses the map identifier and grid geometry. Unknown map identity disables cross-run matching. It checks linked route positions against a half-metre tolerance and only loads the selected tracks. Similar geometry is not proof of physical alignment. Keep field checks in the review procedure.

### What counts as a successful capture

- **Mapping.** The start command waits for the robot’s “Building map” message. A normal stop requires a successful command and two matching observations of the new active map’s grid and point cloud sizes and modification times. The stored list of pre-existing maps prevents collection of an older map for this attempt. A lost reply leaves an uncertain result. Recheck before retrying.
- **Library save.** A finished map on the robot and a verified library copy are separate outcomes. `saveMap` compares relative paths, sizes and SHA-256 hashes, including hidden files. The root `map.json` manifest is excluded. Check for filesystem metadata as well as changed map data when investigating conflicts.
- **Route timing.** A playable video can still be paired with the wrong part of the route. Check alignment confidence, coverage and endpoint offsets in the QA report before using location-dependent evidence. A linked player can hold a first or last frame while waiting for a position match. A preview cannot establish that a missed stop was visited.

### Updating the release notes

Wizard reads dated `##` headings and single-line bullets in [WHATS_NEW.md](../WHATS_NEW.md). Subheadings group changes on GitHub. The restart summary compares bullet text with the previous revision, so editing an old bullet can show it again. Keep the original-version archive separate.

The separate standalone review library and raw processor retain their own storage formats. The following notes describe those boundaries.

## Boundaries for two maintainers

The capture PC runs Wizard. It drives the robot and X5 (`workshop/capture`), collects the recordings into a session in the shared workspace, stitches and processes them (`workshop`), and serves Site, 360, Compare and Report. The standalone review library (`core/`, `web/`, `server.mjs`) is a separate, local-only reader of finished runs. Only the workshop needs to understand vendor formats.

| Choice | Reason and trade-off |
|---|---|
| Local Node server, browser and FFmpeg | Works without connectivity, a cloud account, an Electron distribution or a build step. The operator installs codecs and has a local copy to protect. |
| Immutable capture directory and JSON sidecars | Media dominates volume. Directory rename inside a single local filesystem gives a clear commit point. JSON is inspectable and easy to copy. Library enumeration is linear in run count. |
| One writer with a SQLite transaction as a process lock | The OS releases the owner after a process crash. A second importer receives a conflict and Stop stays available. There is no persistent task queue, daemon or database migration. A large library or many simultaneous editors would justify revisiting this. |
| Separate workshop | Keeps proven field algorithms, the original measurement UI and file formats. It adds maintenance cost and its own mutable stores. The simple reviewer never serves imported HTML or runs a session’s script. |
| Explicit identity and limited local access | Browser routes serve known files by 64-digit hex IDs. JSON writes require matching origin. The site server and the review library bind to loopback. Phone sharing opens a separate view-only listener on the local network only when started, and outside sharing runs a cloudflared tunnel only when started, with an optional password. There is no account authentication or disk encryption. Use trusted operator-owned OS accounts. |

## Where the code lives

| Folder | What it holds |
|---|---|
| `app.mjs`, `Robot360.cmd` | Entry point and Windows launcher. `serve` (the default) opens Wizard on the site server. An unknown command prints the list of commands. |
| `workshop/capture` | Wizard capture steps: robot and X5 control, recording, mapping and collection. |
| `workshop/lib` | Processing and device libraries: X5 (`x5*.mjs`, `insv.mjs`), robot bags and maps, sync, cut, stitch, calibration, QA, LAS and PCD, workspace paths (`paths.mjs`) and private settings (`setup.mjs`). |
| `workshop/process-session.mjs` | Stitch and process one session into its viewer and QA report. |
| `workshop/viewer-template` | The 360 and Cloud viewer, notes, measurements, feedback and sharing. |
| `workshop/site-viewer` | Site server, Wizard, Site page, Compare and phone sharing. |
| `workshop/maps.mjs`, `site.mjs`, `bim.mjs`, `pcd-to-las.mjs` | Map library, site index, IFC import and LAS export. |
| `core/`, `web/`, `server.mjs` | Standalone review library (`node app.mjs review`) and raw staging (`plan`, `stage`). |
| `test/`, `workshop/test` | Unit, recovery and browser tests, and synthetic or fake-device checks. |
| `tools/` | Build, compatibility and benchmark scripts. |

## Data flow (standalone review library)

1. `core/field.mjs` inventories the raw recording folders. The staging path verifies copies against input digests, writes a source receipt and moves the finished copy into workshop sessions.
2. The optional workshop reads the X5 and robot recording, aligns signals, fits the camera, creates playback and QA outputs, and builds a packed tour. Use the workshop with trusted copied inputs only. Its existing step cache and output updates have different durability from library import.
3. `core/store.mjs` normalizes a processed tour or simple recording. The library key covers the movie digest, retained metadata, stop summary and normalized track. Staging stays invisible to readers. A retry compares 1 MiB blocks with the source, repairs mismatches and rehashes the destination. FFprobe checks decoded frame timing. FFmpeg writes stop stills with independent attempt names.
4. Only a complete directory with a track, stop index and integrity manifest enters the library. Repeating an accepted import verifies the existing copy. `verify` reads all immutable artifacts. Findings and archive state are independent, mutable sidecars. A revision protects conflicting edits and a client-generated ID deduplicates a retried creation.
5. `server.mjs` streams video byte ranges and exposes a small JSON API. The primary routes are GET `/api/library`, `/api/status` and `/api/findings/{id}`, POST `/api/preview`, `/api/import`, `/api/stop`, `/api/sample`, `/api/archive` and `/api/findings`. `/data/{id}/` exposes only the capture record, video, track, stop list and stills. Local metadata and raw folders are outside the static asset list.
6. `web/panorama.js` projects the video in WebGL 2 on frame events and user input. Map view azimuth equals robot heading plus forward longitude minus image yaw. The comparison renderer preserves map bearing while each run retains its own camera orientation. `web/near.js` uses half-metre cells. The browser holds each selected track in memory and streams the video.

## Engineering practices

Our study of [T3 Code](https://github.com/pingdotgg/t3code/tree/9a9c41143fc26be65338b426ffea223089efc42a) informed how we test failures and measure cost. These practices apply in every phase. Robot360 keeps its own implementation. The checks below cover specific components. For example, a retry test for the standalone importer cannot prove that changes have reached a second computer through Drive.

For Phase 0, reproduce a familiar workflow on the migrated data, check the saved result after reopening, and repeat the same steps after each fix. For later performance changes, first establish that both versions show the same evidence, then measure the operator's wait on the same workload.

| Study | Decision | Check |
|---|---|---|
| REF-01 and REF-02 | Adopt stable content identity and improve isolation with separate attempts, a complete manifest and a verified replay. | Corrupt a partial copy, lose the success response and count visible captures after restart. |
| REF-03 and REF-04 | Keep unfinished work out of the library. Reconcile against the actual bytes instead of trusting a progress counter. | Cancel, restart and reuse only verified blocks. No background sender exists. |
| REF-05 and REF-07 | Bound copies, frames, track bytes and stops. Admit one heavy job. Keep the status and cancellation paths available. | Simultaneous import and stop, range responses and the lookup benchmark. |
| REF-06 | Abort child processes and check cancellation before the final rename. A committed operation remains successful if Stop arrives too late. | Abort during extraction, kill a copy process and retry. |
| REF-08 | Keep capture and administration on the host. Site sharing exposes only approved viewer routes. The standalone library stays local. | Test origin checks, guest route restrictions, read-only links and the telemetry allowlist. |
| REF-09 | Stage into a separate installation and data root, keep originals and provide archive and restore. | Independent startup, checked input bytes and restored finding state. |
| REF-10 | Compare output before timing. Keep the paired benchmark, browser journeys and a provisional 500 ms median track budget. | `npm run check` fails on missing measurements, wrong output or a large regression. |
| REF-11 | Keep power-loss claims open. File flushes and a local rename do not establish controller or disk behavior after power loss. | Physical storage test remains pending. |

## Scorecard

The [360° viewer performance study](viewer-performance.md) covers opening a visit, playback, floor jumps and timeline scrubbing. It includes synthetic browser measurements and proposed checks on the operator PCs.

Local measurements used Windows x64, Ryzen 7 4800HS, 16 logical CPUs, approximately 15.4 GiB RAM, Node 26.14, npm 11.21.3, FFmpeg and FFprobe 9.0.2. They cover synthetic inputs. Maxima below are observed maxima, not population percentiles.

| Experiment | Earlier behavior | Result and cost |
|---|---|---|
| Track interpolation, 20 minutes at 30 fps, 6,000 poses and 120,000 IMU samples | Restarting the keyframe search every frame took 182.14 ms median, 242.12 ms maximum. | A forward cursor took 19.13 ms median, 28.35 ms maximum across 11 alternating runs. The entire serialized output matched every time. Paired Node peak RSS was 202,080 KiB. Requires ordered times. Retained. |
| Matching 150 positions against 36,000 frames | A full scan took 111.64 ms in the clean Windows run. | Grid construction took 4.12 ms and queries 2.55 ms. Results matched the scan. One batch only. Extra memory for cell lists and a possible full scan in one crowded cell. Retained for continuous playback. |
| Capture recovery | Earlier work protected individual file replacements. Site stop detection had no independent import receipt or per-stop image set. | One visible capture after a killed copy, damaged prefix and lost reply. Receipts, stills and a second copy require disk space and extra reads. |
| New 4K path | No equivalent verified library operation in the original. | 3840×1920 H.264, 300 frames, 67,955,511 bytes, one hold. Five fresh imports took 3,005 ms median and 3,081 ms maximum. Verified duplicates took 177 ms median and 195 ms maximum. Peak importer RSS 121,744 KiB excludes FFmpeg processes. |
| Browser reload | No matched timing for the former viewer. | Five warm Edge reloads to playable video plus the correct missing-position indicator took 153 ms median, 200 ms maximum on a 512×256, 80-frame fixture. This excludes first sample generation. |

Run `npm run bench` for the generated track and lookup comparison. To compare an authorized earlier build, run `node tools/bench.mjs PATH_TO_TRUSTED_COPY_OF_lib/track.mjs` with that module’s dependencies beside it. The script dynamically imports the supplied code. It warms each implementation, alternates order, hashes results outside timing and reports the process peak. The provisional 500 ms limits are coarse regression alarms. A speedup in geometry does not measure total stitching speed.

To reproduce the 4K probe, create an empty folder and generate `pano.mp4` there.

```sh
ffmpeg -f lavfi -i testsrc2=size=3840x1920:rate=30:duration=10 -an -g 15 -preset ultrafast -crf 20 -pix_fmt yuv420p -c:v libx264 -movflags +faststart pano.mp4
node -e "require('node:fs').writeFileSync('poses.json',JSON.stringify({version:1,poses:Array.from({length:101},(_,i)=>[i/10,Math.min(i,60)/10,5,0,0])}))"
```

Use a fresh `R360_HOME` for each run. Time `ingest` from `core/store.mjs` after acquiring `lock`, call `verify` and repeat `ingest` on the same input. The browser timings are emitted by `npm run test:browser`. Use the numbers as a local cost model. Field laptop playback, variable light, thermal throttling, real lens seams and site accuracy require separate checks.
