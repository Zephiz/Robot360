# Robot360 product vision

**An operator should be able to run an inspection from one place. An engineer should still be able to inspect and control each part of the system.**

This is the proposed direction. See [Software and features](FEATURES.md) for what works today, [Acceptance status](PROGRESS.md) for field evidence and the [engineering roadmap](README.md#roadmap) for current priorities.

## One visit, from capture to report

Imagine arriving at a substation with the robot and a phone. There is no internet coverage and the laptop is back at the office.

1. Open Robot360, select the site and connect to the nearby robot. Check battery, storage, camera readiness and the active map.
2. Choose a route or start a new section. Leave the floor blank for outdoor work.
3. Press **Start inspection**. Robot360 starts the 360° camera, front and rear cameras and pose logger. Each recorder shows its own status so a missing stream is visible before the walk begins.
4. Monitor progress on the phone or controller. If the connection drops, the robot keeps the recording locally. Reconnect to the same visit and check its state.
5. Press **Finish inspection**. See which files were saved and which still need transfer. A finished recording and a review-ready visit are separate milestones.
6. Back at the office, resume transfers, verify the copies and process the visit on the workstation. If a file fails, retry that file without repeating the walk.
7. Open the same visit on the laptop. Switch between 360° and LiDAR at the same location, compare with a previous date, measure a change and share the finding in a report.

The visit ties the workflow together. Someone picking up the work later should see what was captured, what is missing and what to do next without matching filenames by hand.

## Five places to work

| Area | What the operator can do in the proposed experience |
| --- | --- |
| **Dashboard** | Check connected robots, battery, storage, recent visits, active recordings and upcoming inspections. |
| **Robot** | Connect, manage Wi-Fi, preview cameras, wake the X5, browse files and check hardware health. |
| **Mapping** | Resume a mapping session, organise sections by site and optional floor, preview a stitch, load an eligible map and prepare a route. |
| **Inspection** | Start coordinated capture, monitor sensor timing, finish the visit and track transfer and processing. |
| **Review** | Explore the site, switch between video and point cloud, compare dates with Reveal, add notes, measure, export and share. |

## Where the work happens

| Component | Responsibility |
| --- | --- |
| Phone or controller | Select the robot and visit, start tasks and show progress or recovery steps. |
| Robot | Own the active capture, local files, mapping and sensor state. Field operations must work without a laptop or internet. |
| Desktop | Handle large transfers, map stitching, processing, detailed review and reporting. |
| Optional cloud services | Support sharing, collaboration and synchronisation when connectivity and permissions allow. |

Keep the browser available. A proposed **Android-first Flutter companion** would help the controller and phone join the right network, reconnect and handle Bluetooth tasks using device permissions. Validate those workflows on real devices before expanding to iPhone. Keep recording logic on the robot so a second client can resume the same visit.

Engineers should retain individual camera and pose controls, raw file access, diagnostics and recovery tools. A combined Start button must still explain which component failed and how to recover.

## How we get there

These are suggested priorities for bringing the tools together. The existing engineering phases keep their own acceptance checks.

1. **Connectivity** — Discover the robot and recover reliably after switching between office Wi-Fi and the robot hotspot.
2. **Capture** — Coordinate all recorders with one action and verify timing on a moving run.
3. **Data management** — Resume interrupted transfers, verify copies and organise them by visit.
4. **Mapping** — Extend a site from original sections, preserve the source scans and review alignment before activating a map.
5. **Processing** — Prepare a visit automatically and surface missing data before review.
6. **Consistent controls** — Carry the selected site, visit and task status across phone, controller and desktop.
7. **Autonomy** — Validate repeatable supervised routes, failure recovery and safe stops before considering unattended schedules.

A useful first test is simple. Start a visit from the controller, disconnect the controller, reconnect from a phone and confirm what is still recording without starting a second capture.
