# Acceptance status

**21 December 2026 · Field address selector.** Edge layout checks passed at 320, 390, 844 and 1280 pixels wide. The 390-pixel test covered all three presets, a previously saved IP, private address validation, forgetting one saved entry and offline reopening. These local checks intercepted links to private addresses. Physical phone testing remains open.

**18 December 2026 · Field mapping sessions.** The session tests cover verified saves, persistence, stale edits and protection from Trash. A local phone-sized HTTPS browser check covered creating a session, linking and renaming a saved map, reopening, zooming a review image, starting a section and returning to standalone setup. A supervised walk and on-device confirmation remain open. Stitching is an offline experiment. A combined image provides no evidence of navigation accuracy.

**The team signed off on Phase 0 on 14 December 2026.** UI improvements are the current priority. See the [README roadmap](README.md#roadmap) for the current phase and planned work.

## Phase 0 migration review

The team verified the Wizard mapping controls. Unchecked items remain open for field verification after sign-off.

Use familiar visits and compare with the original workflow. Keep the original installation and archive unchanged. Use disposable copies for edits and recovery tests.

- [x] Verify **Connect**, **Start mapping** and **Stop mapping** on the robot.
- [ ] Check **Save the map** separately. Reconcile any library conflicts against the file manifest before relying on the saved map.
- [ ] Check **QA report** before accepting route timing. Investigate any ambiguous matches on a copy and compare the start, a turn and the end against landmarks.
- [ ] On both PCs, open Wizard, confirm the intended workspace and visits, then check shared feedback and replies after sync.
- [ ] Verify session selection on both PCs. **Continue** and **Recent sessions** now filter by Wizard tab. Switch tabs and reload to check that each remembers its own session.
- [ ] Follow the same visit through Site, 360, Compare and Report. Check Back, selected dates, missed stops and evidence after reopening.
- [ ] Switch between 360 and Cloud. Check the toolbar, keyboard and pointer access to measurements, note positions and report pictures.
- [ ] Check the daily developer controls, a missing workspace and recovery. Use approved test material for any sharing checks.
- [ ] Retest each reported regression on the affected PC. Record the result and any remaining issues in Team feedback.

Use **Feedback → Team feedback** for private examples. Include the revision, steps, expected and actual result, then add the retest outcome. Distinguish an intentional change, an existing issue and a migration regression.

## Existing evidence

**18 December 2026 · Field active map.** A local HTTPS browser test used saved grids and a simulated active link. Switching through Files, refreshing the page, changing the link externally and keeping a draft site name all passed. The server rejected a stale grid request without changing the saved walk.

**18 December 2026 · Field map previews.** Tested a stitched review export and a recorded map in a local phone-sized browser. The stitched plan and paths opened without offering **Load map**. In an isolated M20 test, the vendor readers accepted a copy of the stitched cloud and grid and generated a reusable localization cache. No live sensor input, map activation or movement was tested. This does not establish vendor support for importing external maps.

**18 December 2026 · Field autonomous onboard routes & Android Wi-Fi gateway.** Added persistent waypoint routes, floor-plan tap editor, recorded-walk path import/simplification and a detached onboard execution loop over the Lynx M20 V1.3.1 TCP navigation protocol (`1007/2`, `1101/5`, `1003/1`, `1004/1`, `2/22`), plus `FIELD_ALT_ADDRESS` / dual-SAN certificate support (`10.21.31.106` and `10.21.41.1`) with persistent `10.21.41.1:8388 → 10.21.31.106:8388` DNAT on the M20 AOS Wi-Fi gateway (`robot360-field-gateway.service`). Targeted unit tests (`test/field-routes.test.mjs`, `test/field.test.mjs`, `test/mapping.test.mjs`) and Edge Playwright offline-disconnect browser checks (`test/field-browser.mjs`) passed. Deployed to the live M20 NOS and AOS boards and verified stationary over strict HTTPS on both `https://10.21.41.1:8388/` and `https://10.21.31.106:8388/`: unauthenticated `/routes` returned `401`, pairing succeeded, `/routes?op=overview` read the live active map (`office-l3-section-north-corridor-20261218-104958`), floor-plan grid (`492×179`), importable walk (`8 pts · 61 m`) and live `1007/2` pose from `10.21.31.103:30001` (`loc: 1` unlocalized on boot). Supervised physical movement on the M20 and physical Android phone check with mobile data ON remain pending.

**18 December 2026 · Field map sections.** Optional section labels passed simulated walks with and without a floor. Four Edge touch layouts covered editing, reconnecting, reloading, reviewing the saved name and clearing the section on the next walk. Targeted tests covered older journals and the robot’s prefix length limit. Saving a named walk on hardware remains a field check.

**17 December 2026 · Field files and recording.** The team captured real walks. Read all 12 saved grids from the site, including three beyond the former preview limits. One complete grid had implausible pose jumps. Field flags large jumps and blocks loading that map from the browser. Verified robot account login, front and rear live snapshots, saved clips and video decoding on the M20. The stationary route test closed with 77 odometry samples. Six of eight older Wizard logs matched collected map files. Browser checks covered navigation, previews and cancelling changes. Still to verify on hardware with disposable data are map switching and controller refresh, Trash and restore, a moving route on a known map, sustained recording and reboot recovery.

**17 December 2026 · Field on the M20.** Installed the private service with an isolated ARM64 runtime and enabled startup. Verified the server certificate, pairing, real map inventory, unpairing and rejection of unauthenticated requests. The phone-sized browser reached the pairing screen using the local certificate in the test client. Start and Stop permissions were checked without executing them. No walk started and the active map stayed unchanged. Still pending are physical phone and G20 trust, supervised mapping, map review and reboot verification.

**16 December 2026 · Field connection page.** Published [field.robot360.dev](https://field.robot360.dev/). Four Edge touch layouts passed offline reopening, private address validation and forgetting the saved address. Navigation to the private robot was intercepted for testing. Cloudflare and Google DNS resolved the new hostname. Public mapping and pairing endpoints returned 404. A physical M20 connection and phone test are pending.

**16 December 2026 · Robot360 Field.** The separate practice page passed simulated start, cancellation, network interruption, reconnect, reload, stop, map preview, zoom and reset on four Edge touch layouts. A local HTTPS test served three previously saved grids to a paired browser. All pixels matched, and panning, rotation and unpairing passed. Tests covered operator pairing over HTTPS, stale requests, service restart and an unconfirmed stop. No robot was connected. Next, check the navigation computer and controller network without running mapping commands. Confirm the supported host runtime, permissions, recovery plan and real start and stop behavior before field use.

**16 December 2026 · Mobile viewing.** Edge touch emulation covered dragging off the visible line, cancelling and re-grabbing it, and holding the panorama steady in both Reveal views. Browser tests checked switching both videos between Data saver and full detail without losing the selected frame. Five usable visits passed full decode and frame timestamp checks. Physical phone checks on iOS and Android over a variable cellular link remain open.

On 15 December, [processing tests](test/performance.test.mjs) checked the original tracking results, raw frame boundaries, verified transfers, matching preview bytes, failed export checks and differences in inspection files. The [benchmark](docs/processing-performance.md) uses generated video and gray frames. Field verification remains open for long visits, the licensed stitcher and the shared drive on both PCs.

On 15 December, [browser checks](https://github.com/Zephiz/Robot360/actions/runs/49429365139) on Node 22 and 24 covered a delayed panorama, a single seek on timeline release, rapid reversals, shared links and a date mismatch returning to the start. The [4K experiment](docs/viewer-performance.md) checked 64 requested frames and map alignment on synthetic data. Software rendering still dropped frames. Both operator PCs need the same field checks before playback is signed off.

On 14 December, browser tests with a disposable session checked that the collection log identified an absent X5 companion file in Wizard and terminal output, then recognized completion when the file appeared. They also checked release note formatting and password requirements without opening an outside link. Verify long searches on the field laptop during the next approved collection.

[Automated checks](https://github.com/Zephiz/Robot360/actions/runs/49251844238) passed on Node 22 and 24 for [3c145aa](https://github.com/Zephiz/Robot360/commit/3c145aa4298418600adb7f4b91957795c60dad8c). The [checks for b324b2d](https://github.com/Zephiz/Robot360/actions/runs/49344331312) also passed. The table below distinguishes automated checks from tests on physical equipment.

| Area | Acceptance check | Evidence or remaining step |
|---|---|---|
| Ready locally | Default Site, 360, Compare, Report and preparation Wizard | Browser checks cover stop jumps, linked stills, reveal, timing, edit conflicts and offline report images. |
| Phase 0 retest | Linked Compare with different start and end positions | Browser checks cover a missed opening stop, holding the first frame, joining by position, finishing without a rewind and explicit replay. Retest with familiar recordings on both PCs. |
| Phase 0 retest | Site opens a Wi-Fi QR code in one click | The loopback browser test checks QR display, the full address passed to Copy link, link reuse, guest access and stopping across tab changes. A physical phone scan on trusted Wi-Fi is pending. |
| Team verified | Wizard mapping controls | The team confirmed the mapping controls on 14 December. Offline tests additionally cover a lost connection, failed Stop and rejection of old or incomplete maps. |
| Browser checked | Combined 360 sharing | The browser test verified automatic QR display, the same view link across tab changes, stopping and returning to exports. Check the exact moment and direction on a phone. Outside delivery requires an approved live test. |
| Phase 0 retest | Hover on the plan and timeline | Browser tests cover the shared viewer and standalone template, an alternate thumbnail folder and missing pictures. A disposable visit also passed simulated corrupt images and a temporary video fallback failure. |
| Phase 0 retest | Save an outline with Show on view off, reload the visit, expand the clock and swap camera views | Browser checks cover the saved polygon and camera swap. On a disposable copy, switching to Cloud kept the timeline and toolbar in place. Browser emulation checks the floating Feedback button in both orientations and verifies that the icon stays centred when opened. Check physical touch devices, Update & restart and the full release history on the team PCs. |
| Ready locally | Copy indexed inspections while preserving local records | Interrupted import, retry, source isolation, no overwrite and content verification. |
| Ready locally | Export per-session stop pictures | Wizard creates full-sized JPEGs and a hash index for reached stops. Missing stops have a record without a photograph. |
| Ready locally | Clip start time and frame counts | Encode and decode test with a nonzero first input frame. Historical inspections remain unchanged. |
| Field review pending | Exact route cut | Process targets the first arrival and final stop without margins. It can repeat the cut once using measured clocks. Review clock confidence and coverage before accepting the endpoints. [Read the QA checks](docs/field.md#review-the-qa-report). |
| Ready locally | Start today fresh keeps every last copy | Unit tests run the real robot-side script on a made-up robot folder (size and MD5, wrong content, missing file, unfinished copy). A fake device kit run deleted only card and robot files with a verified session copy and refused a session that held the only copy. Not yet run against the real robot or X5. |
| Field check | Confirm spatial alignment and accuracy | Check the map version, route endpoints, camera offsets and a physical reference length before sign-off. |
| Ready locally | Start without a device, visit a stop, see a change between visits | Standalone training service bay and return visit exercised in Edge |
| Ready locally | Copy a processed session without running its scripts | Legacy synthetic rooms, malformed input tests and browser preview |
| Ready locally | One complete capture after a crash, corruption of partial data and loss of reply | Child process exit, retry, full video comparison, SHA-256 verify, persisted stop index |
| Ready locally | Missing positions and stale replies cannot claim a current location | Gap display, seam, ordered times, stale ID, interrupted loopback robot and synthetic odometry tests |
| Ready locally | Notes survive reload, close and reopen, archive and restore | Browser journey and revision conflict tests |
| Ready locally | Refuse external browser writes and competing imports | Origin, outside-link, path, lock and simultaneous request tests |
| Ready locally | Validate raw copy, lidar, route cut and track math | File receipts, malformed PCD, LAS readback, clock zone fixture, equivalence benchmark |
| Partly verified | Advanced viewer, measurement, site reports and IFC | Viewer and site loaded. Synthetic edge, map and comment suites passed. Verify a known physical length and an authorized IFC on the same floor. |
| Partly verified | Raw X5 through stitch, camera calibration, bags and QA | Processed visits and QA reports exist. Verify the paired inputs, sync confidence, coverage, drift, dropped frames and camera height before accepting the result. |
| Field check | Freshly recorded Lynx M20 Pro and X5 session | Keep the vendor controller and existing capture workflow. Check navigation timestamps, device IDs, disconnects, recording stop acknowledgements and retrieval on the bench. |
| Field check | Large or long runs on operator hardware | Measure a full shift, low battery, cold disk, GPU frame drops, retention and power interruption with disposable data. Keep original media. |
| Checked in isolation | Integrated Wizard, team feedback, guest access, restart and quit | Two test servers shared a folder. Phone links used loopback, the outside transport was simulated, and update used a disposable Git remote. |
| Phase 0 retest | Numbered team feedback | Browser checks cover an older item on a phone layout and a new submission in Wizard. Temporary files cover replies, edits, deletion and duplicate numbers after offline submissions. Check matching references on both PCs after Drive sync. |
| Field check | Camera recording, Drive propagation, real phone and outside delivery | Test the existing hardware kit, both synced computers and a trusted phone before field use. |
| Field check | Autonomous onboard routes (Field) | Implemented and verified in loopback TCP protocol tests, simulation and Edge offline-disconnect browser checks. Supervised physical trial on the Lynx M20 Pro pending. |

## Phase 1 route timing and evidence

Phase 1 follows the UI improvements. The exact route cut is implemented. Verify it against physical landmarks using a copy of an authorized raw session. Run `node app.mjs plan PATH` and follow [From raw recordings](docs/field.md#from-raw-recordings). Confirm pose alignment at two known landmarks, stop frames and the last point before any field cutover.
