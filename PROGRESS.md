# Acceptance status

See the [roadmap](README.md#roadmap) for priorities and [GitHub checks](https://github.com/Zephiz/Robot360/actions/workflows/checks.yml) for build results by revision.

## Field and device evidence

**Last deployment record reviewed 23 December 2026.** The [selector](https://github.com/Zephiz/Robot360/commit/8fa331f) was published to Cloudflare. Since 22 December the M20 runs Field [d2a6df6](https://github.com/Zephiz/Robot360/commit/d2a6df6) from the branch of draft [PR 42](https://github.com/Zephiz/Robot360/pull/42), not `main`. Every installed file matched that commit. The version before it was [dbb6a4d](https://github.com/Zephiz/Robot360/commit/dbb6a4d). Later commits on that branch are not installed. Verify installed versions before maintenance. See the [connection map](field/README.md#connection-map-and-evidence) for paths and device trust.

| Area | Evidence | Still open |
| --- | --- | --- |
| Connection page | Four Edge layouts from 320 to 1280 px. Presets, saved addresses, validation and offline reopening passed locally. Private links were intercepted in those tests. Office HTTPS and login were checked separately on the setup PC. | Physical Android with mobile data on, G20 trust, renewed hotspot certificate and normal cold boot. |
| Mapping | Operators captured real walks. Simulation covered optional floor and section names, linking original maps, persistence, stale edits, reconnect and Trash protection. | Complete a named section and resume the session on hardware. Check the controller after a map change. |
| Maps | Read 12 saved grids including three beyond the old preview limit. One had implausible pose jumps. Browser tests checked active-map refresh and stale grid rejection. A separate experimental package could be activated. | Confirm localisation accuracy independently. A readable grid or a combined preview alone does not establish a usable navigation map. |
| Recording | Stationary front and rear clips decoded. The path test closed with 77 samples. Six of eight older Wizard logs matched collected maps. | Moving capture on a known map, sustained recording, complete collection, Trash and restore with disposable files. |
| Routes | Loopback protocol and stationary live pose checks. Simulated routes continued after browser disconnect. Simulated runs stopped on a leg, during a wait, on a route that crosses itself and after a Field restart, then continued as one record. Recording with the route was tested with a stand-in recorder. **View run** played made-up H.265 clips beside the map in a browser without H.265. Coordinate tests cover taps on padded, downsampled maps. Access checks rejected unauthenticated requests. With a stand-in robot that stopped answering, a stop was reported as not confirmed. | How the M20 answers a stop, and what it does when the connection drops. Physical execution, charging, **Continue** and recording with the route require supervised validation. A route can continue without a browser. |
| X5 | [Wireless trials](FEATURES.md#wireless-connections) covered Bluetooth wake and partial video reads. The faster repeat was with the camera closer. Offline Wizard tests rejected preview-only transfers and preserved conflicting local files. | Long standby, complete file integrity, interruption and return to office Wi-Fi. No automatic onboard transfer workflow was installed. |
| Capture | Simulated runs without a route recorded, lost and regained the X5, saved marks, continued and finished on phone and desktop layouts. Field's X5 link worked with the Wizard's Bluetooth program and a made-up camera. On 22 December the helper on the parked M20 woke a real X5 in 36.7 s, started and stopped a clip and got its file name. | **Check battery** and **X5 clips** on the M20, which briefly leaves the office Wi-Fi. The **Capture** screen with a real X5, all recorders together, lost contact and a supervised walk. |
| Collecting a Field run | On Linux with stand-ins for SSH and the X5 card, a run with two parts and an X5 recording split into two files arrived as one session. Its map, paths, camera and clips were copied, the camera was decoded, clips from other runs stayed out and the robot kept its copies. | A real Field run on the M20, on Windows, with an X5 recording over 30 minutes and the download over the X5's Wi-Fi. |
| Handover between devices | On a simulated robot, a run started on one device, lost its connection, was picked up on a phone-sized screen after a new sign-in, stopped, continued and finished as one run. This passed with and without a route. | A real controller and phone on the robot hotspot, a Field restart in the middle of a run, and one matching visit in the Wizard. |
| Mobile review | Edge touch emulation covered both Reveal views and switching Lower resolution without losing position. Five published visits passed decode and timestamp checks. | Real phones on variable networks and [playback checks](docs/processing-performance.md#operator-pc-checks) on both operator PCs. |

## Phase 0 migration review

Phase 0 was signed off on 14 December 2026. The team verified the Wizard mapping controls. Unchecked items remain open for field verification after sign-off.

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

## Desktop and viewer evidence

**Desktop capture and export checks.** A disposable viewer copy served notes and media ranges independently. Simulated SSH, SCP and Wi-Fi commands plus a Windows helper check used synthetic credentials. Verify the next supervised robot login, camera transfer and mapping session on Windows before treating those paths as hardware-tested.

| Area | Acceptance check | Evidence or remaining step |
|---|---|---|
| Ready locally | Default Site, 360, Compare, Report and preparation Wizard | Browser checks cover stop jumps, linked stills, reveal, timing, edit conflicts and offline report images. |
| Retest | Linked Compare with different start and end positions | Browser checks cover a missed opening stop, holding the first frame, joining by position, finishing without a rewind and explicit replay. Retest with familiar recordings on both PCs. Another check compares the drawn pixels with the video after eight jumps. Phase 3 measurements and the checks for real PCs and phones are in [processing and playback timing](docs/processing-performance.md#linked-playback-and-jumps-22-december-2026). |
| Retest | Site opens a Wi-Fi QR code in one click | The loopback browser test checks QR display, the full address passed to Copy link, link reuse, guest access and stopping across tab changes. A physical phone scan on trusted Wi-Fi is pending. |
| Team verified | Wizard mapping controls | The team confirmed the mapping controls on 14 December. Offline tests additionally cover a lost connection, failed Stop and rejection of old or incomplete maps. |
| Browser checked | Standalone viewer as Process writes it | Four made-up sessions with run 003's fitted camera, floor and ceiling heights ran side by side on ports 8360 to 8363. The paused 8K still matched the video frame at five positions in a cut run. Notes stayed with their session after a reload, a closed server and another session on the same address. Repeat on a real 8K visit on both PCs. |
| Browser checked | Combined 360 sharing | The browser test verified automatic QR display, the same view link across tab changes, stopping and returning to exports. Check the exact moment and direction on a phone. Outside delivery requires an approved live test. [Follow the steps](docs/sharing-checks.md). |
| Checked with made-up visits | Stopping a link and offline reports | Automated checks used three made-up visits, a phone-sized browser and a stand-in for Cloudflare. Stop ended each link, an old link stayed dead after sharing again, and a shared moment survived the password page. Notes added on the PC and by a guest on the same visit were both kept. The downloaded report opened with no network and carried its comments and pictures. A real phone and a real outside link are still to be checked. |
| Retest | Hover on the plan and timeline | Browser tests cover the shared viewer and standalone template, an alternate thumbnail folder and missing pictures. A disposable visit also passed simulated corrupt images and a temporary video fallback failure. |
| Retest | Save an outline with Show on view off, reload the visit, expand the clock and swap camera views | Browser checks cover the saved polygon and camera swap. On a disposable copy, switching to Cloud kept the timeline and toolbar in place. Browser emulation checks the floating Feedback button in both orientations and verifies that the icon stays centred when opened. Check physical touch devices, Update & restart and the full release history on the team PCs. |
| Ready locally | Copy indexed inspections while preserving local records | Interrupted import, retry, source isolation, no overwrite and content verification. |
| Ready locally | Export per-session stop pictures | Wizard creates full-sized JPEGs and a hash index for reached stops. Missing stops have a record without a photograph. |
| Ready locally | X5 match when the robot moves off at once | The 14 Dec second L2 half-route failed QA because its opening turn was read as gyro bias. On copies of its X5 motion data and robot recording, the match went from 6.72 to 0.50 deg per keyframe. The new offset agrees within 0.05 s with the robot body turning in the picture. Four good runs kept the same offsets. Reprocess that visit and check a landmark before trusting its positions. |
| Ready locally | One walk in several X5 files, and faster processing | A real 14 Dec walk cut into two files the way the X5 does gave the same path (0.00 cm), heading (0.1°) and camera matches as the uncut one. The uncut walk went from 361 to 125 s on the gaming PC, with the path within 2.3 cm and heading within 0.7° of the old result. Runs stopped in the second file and during the camera copies kept the old result and continued. No real recording over 30 minutes has been processed yet: record one, and check the picture and the robot's position just after the join. |
| Ready locally | Process, site server and viewer split into smaller files | On two made-up visits, Process gave the same results as before apart from small x264 differences. 172 site requests matched, and a 62-step viewer comparison matched apart from the timeline fix. `npm run test:process` also covers a cut-short video, a missing map and a stopped run. Process a real 8K visit with the Windows stitcher, and open 360 and Compare on both PCs and a phone. |
| Ready locally | Two people edit the notes of one visit | Two browser tabs on the site and on a copied viewer keep both notes. Repeat on two devices. |
| Ready locally | Clip start time and frame counts | Encode and decode test with a nonzero first input frame. Historical inspections remain unchanged. |
| Field review pending | Exact route cut | Process targets the first arrival and final stop without margins. It measures the clocks before it cuts. Review clock confidence and coverage before accepting the endpoints. [Read the QA checks](docs/desktop.md#review-the-qa-report). |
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
| Ready locally | Findings stay in place when a floor gets a new map | Tests and a browser check on a made-up building: a crack noted on the first map is on the crack in a later visit's picture on a second map, stops and rooms match, and going back to the first map restores every value. Accept a real alignment and check a known note before relying on it. |
| Ready locally | Ruler and point cloud viewer | On a made-up building with known sizes and **Snap to edges** on, 106 of 108 readings were inside the shown ±, with the worst 4 cm off. Pointing at the second end took 4 ms on 4.4 million points, down from 248 ms. This leaves out the error of a real map and camera position. Do the [tape check](docs/measuring-check.md) on site. |
| Ready locally | Add a walk to a combined map without moving it | Tests on a made-up building cover joining, refusing, duplicates, removed objects, restore and going back. They also cover a wrong match, too few matches, changed or missing files, a damaged revision and a save stopped at every step. Of two real indoor walks, one order joins as good with a typical gap of about 1 cm. The other order is weak, because only one place confirms it. A first outdoor trial was refused. Check a known length on site, and test localization, before relying on a combined map. |
| Partly verified | Raw X5 through stitch, camera calibration, bags and QA | Processed visits and QA reports exist. Verify the paired inputs, sync confidence, coverage, drift, dropped frames and camera height before accepting the result. |
| Field check | Freshly recorded Lynx M20 Pro and X5 session | Keep the vendor controller and existing capture workflow. Check navigation timestamps, device IDs, disconnects, recording stop acknowledgements and retrieval on the bench. |
| Field check | Large or long runs on operator hardware | Measure a full shift, low battery, cold disk, GPU frame drops, retention and power interruption with disposable data. Keep original media. |
| Checked in isolation | Integrated Wizard, team feedback, guest access, restart and quit | Two test servers shared a folder. Phone links used loopback, the outside transport was simulated, and update used a disposable Git remote. |
| Retest | Numbered team feedback | Browser checks cover an older item on a phone layout and a new submission in Wizard. Temporary files cover replies, edits, deletion and duplicate numbers after offline submissions. Check matching references on both PCs after Drive sync. |
| Field check | Camera recording, Drive propagation, real phone and outside delivery | Test the existing hardware kit, both synced computers and a trusted phone before field use. |

## Phase 1 route timing and evidence

The exact route cut is implemented. Verify it against physical landmarks using a copy of an authorized raw session. Run `node app.mjs plan PATH` and follow [From raw recordings](docs/desktop.md#from-raw-recordings). Confirm pose alignment at two known landmarks, stop frames and the last point before any field cutover.

Checked on copies of real visits on 23 December 2026, on one Windows PC:

- A route visit that had failed its QA report was processed again and is usable with warnings. Against the edges of its lidar map, the pictures are within about 0.1 s over the whole route. The old failed version could not be placed at all for the first two thirds.
- Two older visits were cut again at another start. Their issue and measurement inside the new cut open on exactly the same picture. The ones outside it are named in the QA report. Without the change they would open 2 to 5 seconds away.
- The paused full-size still matches the video frame at the start, a turn and the end on three visits.
- Stop numbers stay the same, and a stop at either end of an exact cut counts as reached.

Still open: a measured landmark on site, a person confirming the start and end places, and opening a re-cut visit on both PCs. Design measurements beside a BIM model store a frame without naming the visit, so they do not move with a new cut.
