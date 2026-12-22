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
| `field/` | The [private entry point](../field/field.js) opens [library and recording](../field/panel.js) and [routes](../field/route-panel.js). They share [one dialog](../field/panel-view.js) so switching screens cancels reads and polling together. [Map coordinates](../field/route-map.js) account for preview downsampling and padding. |
| `workshop/capture` | [Wizard actions](../workshop/capture/operations.mjs) own the current job. [Connections](../workshop/capture/connections.mjs) tracks both devices and the recording state used to block restarts. [File checks](../workshop/capture/session-files.mjs) inspect a session using the supplied copy job. |
| `workshop/lib` | Processing and device libraries: X5 (`x5*.mjs`, `insv.mjs`), robot bags and maps, sync, cut, stitch, calibration, QA, LAS and PCD, workspace paths (`paths.mjs`) and private settings (`setup.mjs`). |
| `workshop/process-session.mjs`, `workshop/process/` | Stitch and process one session into its viewer and QA report. `process-session.mjs` lists the stages in order. Each stage is in [`process/`](../workshop/process/) and returns what later stages need. [`run.mjs`](../workshop/process/run.mjs) holds the step cache, checks and verified output. [`timing.mjs`](../workshop/process/timing.mjs) decides every clock offset. [Input selection](../workshop/lib/session-inputs.mjs) is shared with the Wizard. Both use the same paths. The Wizard reports missing overrides while a copy is in progress. Process rejects unresolved inputs and chooses the path by clock. |
| `workshop/viewer-template` | The 360 and Cloud viewer, notes, measurements, feedback and sharing. `viewer-state.js` lists the main scripts and their load order: `pano.js` draws, `playback.js` owns the video and everything in step with it, `floorplan.js` owns the plan, `controls.js` owns input and the draw loop, and `scene.js` owns the camera position and the one copy of the cloud. The site server puts the first five inside the page so phones don't fetch them one by one. Site and the exported viewer share `http.mjs`. Keep exported dependencies inside the template and listed in `VIEWER_FILES` so a copied visit works without this checkout. |
| `workshop/site-viewer` | Site server, Wizard, Site page, Compare and phone sharing. `serve.mjs` decides who may ask for what, `site-data.mjs` owns the loaded site, `run-routes.mjs` answers for one visit, `stills.mjs` cuts pictures and `report-page.mjs` finishes reports. In the browser, `linked-timing.js` decides which moments belong side by side (tested without a browser), `compare.html` and `date-split.js` carry that out, and `run-panel.js` owns dates and inspection. |
| `workshop/maps.mjs`, `site.mjs`, `bim.mjs`, `pcd-to-las.mjs` | Map library, site index, IFC import and LAS export. |
| `core/`, `web/`, `server.mjs` | Standalone review library (`node app.mjs review`) and raw staging (`plan`, `stage`). |
| [Field](../field/README.md) | Onboard web service, sessions, robot files, cameras, navigation and host integration. |
| [Field launcher](../field/web/) | Public address selector and offline cache. The robot serves the private controls. |
| `test/`, `workshop/test` | Unit, recovery and browser tests, and synthetic or fake-device checks. `npm run test:process` runs the real Process on the made-up visit in [`process-fixture.mjs`](../test/process-fixture.mjs), where the right timing, route cut and camera height are known. It takes about five minutes and has its own GitHub check. |
| `tools/` | Build, compatibility, benchmark and landmark check scripts. |

## Data flow (standalone review library)

1. `core/field.mjs` inventories the raw recording folders. The staging path verifies copies against input digests, writes a source receipt and moves the finished copy into workshop sessions.
2. The optional workshop reads the X5 and robot recording, aligns signals, fits the camera, creates playback and QA outputs, and builds a packed tour. Use the workshop with trusted copied inputs only. Its existing step cache and output updates have different durability from library import.
3. `core/store.mjs` normalizes a processed tour or simple recording. The library key covers the movie digest, retained metadata, stop summary and normalized track. Staging stays invisible to readers. A retry compares 1 MiB blocks with the source, repairs mismatches and rehashes the destination. FFprobe checks decoded frame timing. FFmpeg writes stop stills with independent attempt names.
4. Only a complete directory with a track, stop index and integrity manifest enters the library. Repeating an accepted import verifies the existing copy. `verify` reads all immutable artifacts. Findings and archive state are independent, mutable sidecars. A revision protects conflicting edits and a client-generated ID deduplicates a retried creation.
5. `server.mjs` streams video byte ranges and exposes a small JSON API. The primary routes are GET `/api/library`, `/api/status` and `/api/findings/{id}`, POST `/api/preview`, `/api/import`, `/api/stop`, `/api/sample`, `/api/archive` and `/api/findings`. `/data/{id}/` exposes only the capture record, video, track, stop list and stills. Local metadata and raw folders are outside the static asset list.
6. `web/panorama.js` projects the video in WebGL 2 on frame events and user input. Map view azimuth equals robot heading plus forward longitude minus image yaw. The comparison renderer preserves map bearing while each run retains its own camera orientation. `web/near.js` uses half-metre cells. The browser holds each selected track in memory and streams the video.

## Engineering practices

Our study of [T3 Code](https://github.com/pingdotgg/t3code/tree/9a9c41143fc26be65338b426ffea223089efc42a) informed how we test failures and measure cost. These practices apply in every phase. Robot360 keeps its own implementation. The checks below cover specific components. For example, a retry test for the standalone importer cannot prove that changes have reached a second computer through Drive.

For regression checks, reproduce a familiar workflow on disposable copies, check the saved result after reopening, and repeat the same steps after each fix. For later performance changes, first establish that both versions show the same evidence, then measure the operator's wait on the same workload.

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

See [processing, viewer and tracking benchmarks](processing-performance.md) for timings, reproduction steps and operator checks.
