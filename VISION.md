# Robot360 product vision

**One reliable, seamless experience, from connecting to the robot to reviewing an inspection report.**

An operator should be able to open Robot360 on a phone, controller or laptop and pick up the same inspection. An engineer should be able to look underneath that workflow, check every sensor and recover a failed step.

This document describes where we want to go. [Software and features](FEATURES.md) describes what works today. [Acceptance status](PROGRESS.md) records what we have tested. The [engineering roadmap](README.md#roadmap) sets the current phases.

## Where we are today

We already have much of what we need to capture a site and inspect it later. Each part solves a real problem.

| Software or equipment | What we use it for today |
| --- | --- |
| [Robot360 Desktop](README.md) | The Wizard guides capture and processing. Site, 360, Compare and Report let us inspect and share the results. |
| [Robot360 Field](field/README.md) | A web app on the M20 lets us manage maps, record robot cameras and paths, and browse files from a phone or controller. |
| [field.robot360.dev](https://field.robot360.dev/) | A connection page lets us select the office network address, robot hotspot, direct connection or a saved address. The device still has to join a network that can reach the robot. |
| [demo.robot360.dev](https://demo.robot360.dev/) | Anyone can explore five published visits on a phone or laptop, even when our office computer is off. |
| [Map stitching tools](FEATURES.md#partial-map-stitching) | A command line tool on a PC joins a new walk to a map we already accepted, for review. We want to join maps from any device. |
| M20 controller | The operator drives the robot, checks localisation and uses the vendor navigation controls. |
| Insta360 X5 | The camera records the 360° footage we later align with the robot’s path. |
| Google Drive | The team shares inspection sessions, supporting files and project context through a common workspace. |

## Where the operator still has to join the pieces

The tools understand different parts of a visit. The camera knows which clips it recorded. The robot knows which path it logged. The desktop needs to know which files belong together and how their clocks align. Today, the person doing the inspection carries much of that context between devices.

Even a simple question like **“Can we leave the site yet?”** can take several checks. A path file may exist while a camera clip is missing. A stopped recording may still be waiting on the camera. A successful transfer may still need a timing check before the visit is ready to review.

The common thread should be **one visit**. Its site, section, map, route, recordings, transfer status and report should stay together. A teammate taking over tomorrow should be able to see what succeeded, what needs attention and what can be retried.

## Today vs. eventually

Imagine arriving at a substation with a robot, its controller and a phone. There is no internet coverage. The laptop is back at the office.

### Today

You join the robot hotspot, open Field and check which map is active. If the area is new, you start mapping and give the section a name. You use the controller to move through the site.

You check the X5 separately, start the recordings you need and make sure the robot is logging its path. Before leaving, you check what was saved on the robot and what is still on the camera. If you covered several areas, you need to remember which clips and paths go with each section.

Back at the office, you retrieve the files, bring them into the desktop workflow, check synchronisation, process the visit and open the viewer. The Wizard helps with those steps. You still need to know how the pieces fit together.

### Eventually

1. **Open Robot360.** The dashboard shows the nearby robot, its battery, available storage and camera readiness.
2. **Select Tondong Substation.** Pick the section you are visiting. Leave the floor blank for an outdoor area.
3. **Select the robot.** Confirm its identity, connection, active map and localisation before proceeding.
4. **Choose an existing inspection route or create a new one.** If part of the site is missing, continue the mapping session and save another section alongside the original walks.
5. **Press Start inspection.** Robot360 coordinates the X5, front and rear cameras and pose logger. Each recorder confirms that data is arriving. If one fails, you can see which one and decide what to do before walking away.
6. **Carry out the inspection.** Monitor the route, live cameras and recording health on the controller or phone. If the screen disconnects, the robot keeps recording. Reopen the visit from another device and see the current state.
7. **Press Finish inspection.** Robot360 closes the recordings and shows what was saved, where each original lives and whether anything needs to be recaptured before leaving. Ideally the visit can be viewed right away, with no separate processing step.
8. **Let Robot360 transfer, verify and process the visit.** When a suitable connection and workstation are available, transfers resume. A failed file can be retried individually. Originals stay available while copies are verified.
9. **Receive a notification when the visit is ready to review.** Open it on the laptop, switch from the 360° recording to LiDAR at the same place, compare with the previous visit, measure a change and share the finding in a report.

The operator can follow that sequence without learning SSH, IP addresses, ROS bags, file formats or synchronisation offsets. Those details remain available when an engineer needs them.

## The unified platform

There are five main places to work. Each answers a question the operator has during a visit.

### 1. Dashboard

*Are we ready to go, and what needs attention?*

- See connected robots and when each one last reported its status.
- Check battery, storage and connectivity.
- Resume recent inspections and see which visits are ready to review.
- Check active recordings and transfers, including any interrupted tasks.
- See upcoming inspections and, eventually, scheduled runs.

### 2. Robot

*Which robot am I connected to, and is its equipment working?*

- Discover nearby robots, select the correct unit and reconnect after a network change.
- Manage Wi-Fi connections and see which connection is carrying the session.
- Preview live front and rear cameras.
- Wake the X5 and check its readiness before controlling recording.
- Start and stop individual recordings when troubleshooting.
- Browse, preview and manage robot files.
- Monitor robot health and investigate warnings.

### 3. Mapping

*Which part of the site have we covered?*

- Create a mapping session or continue an earlier one.
- Organise walks by site, optional floor and section. A section identifies an area. A route describes how the robot travels through it.
- Preview individual maps and the active map.
- Join overlapping sections into one full map from any device, and inspect the alignment before accepting it. This must not need a PC.
- Extend an existing map from the original scans when a missed area is recorded later.
- Treat a joined map as the same map with additions. Earlier notes and measurements stay in place and can still be used.
- Load eligible maps onto the robot and confirm localisation before use.
- Create and review inspection routes against the selected map.

### 4. Inspection

*Are we recording everything we need for a usable visit?*

- Start one coordinated recording across the cameras and pose logger.
- Synchronise 360° video, robot cameras and position data.
- Monitor progress, sensor timing and interruptions during the walk.
- Finish the capture and check that each expected recording was saved.
- Transfer recordings automatically when the connection allows and verify each copy.
- Process the captured data, validate the result and flag gaps for review.

### 5. Review

*What changed, and how can we show someone else?*

- Open the site overview and select a visit by date or location.
- Walk through the 360° recording using the floor plan or timeline.
- Switch to the LiDAR point cloud or inspect both views side by side.
- Measure distances and heights, and record inspection notes against the relevant location.
- Compare dates with linked views and use Reveal to inspect a specific change.
- Generate a report or share a link that opens the exact moment and viewing direction.

## How we would architect it

Accessing the robot through one system should feel consistent even when the work happens on several computers. The phone can start a task, the robot can continue it after the phone disconnects, and the desktop can finish processing it hours later.

```mermaid
flowchart TB
    UI["Robot360<br/>Phone · Controller · Laptop"]
    R["Robot · M20<br/>Mapping, joining maps and navigation<br/>Cameras and sensors<br/>Recording and local storage"]
    D["Desktop<br/>Transfer and verification<br/>360° stitching and processing<br/>Rendering, analysis and reports"]
    C["Optional cloud services<br/>Sharing and collaboration<br/>Storage and remote access<br/>Scheduling"]
    UI <-->|Local control and status| R
    UI <-->|Inspection and review| D
    UI <-.->|When online| C
    R -->|Recorded visits| D
    D -.->|Approved data only| C
```

Solid lines show local work. Dotted lines show optional online connections. The desktop can join later. A phone and the robot are enough for field capture.

### Phone and controller

**Field becomes the one app for work on site.** We move mapping, routes and recording there step by step, including the X5, and the Wizard shrinks towards processing on a PC. Field runs in the browser today and becomes an app later.

The operator selects a robot, starts a task and sees the result. When the app reopens, it asks the robot what is running. It must be possible to check an existing recording without accidentally starting another one.

### Robot

The M20 owns the live state of the inspection. It coordinates the sensors, mapping, positioning, recording and supported navigation operations. It keeps a local record of which devices started, which files were produced and which steps failed. The X5 can retain its original clips on the camera until they are transferred.

The robot also joins map sections, so a phone is enough to start a join and accept the result. The heavy work runs on the robot’s second computer. A first version is a draft in [PR 68](https://github.com/Zephiz/Robot360/pull/68) and has not run on a robot.

### Desktop

The workstation takes on large transfers, video processing, rendering, analysis and reporting. It can retry an interrupted step without making the team repeat the walk. The desktop also gives engineers enough space to inspect timing, alignment and recording quality in detail. It can join maps too, but nobody should need a PC for that.

### Optional cloud services

Sharing, collaboration, remote access, storage and scheduling can use online services where permissions and connectivity allow. A published demo, a private team visit and a live robot connection serve different audiences. Publishing a visit should never grant access to the robot or the team’s private files.

## Why offline operation matters

A substation or construction site may have no reliable internet. **The operator must be able to work without a laptop or an internet connection.** The team can synchronise later.

- **Before leaving the office**, make the connection page, site information, required maps and routes available locally. Check that the device can reconnect offline.
- **At the site**, use a local connection. Show the last confirmed state and its age if the phone loses contact. Keep a clear distinction between a disconnected screen and a stopped recording.
- **Before leaving the site**, confirm that the expected files were saved. Identify gaps while there is still an opportunity to repeat a section.
- **Back at the office**, resume transfers and processing. Show separate milestones for capture complete, copies verified and ready for review.

There is a practical reason to design for interruptions. Today the M20 uses the same Wi-Fi adapter for the office network and direct X5 transfers. Switching it to the camera interrupts office access through that adapter. The robot hotspot provides another path. The operator should see what will happen before a switch and how to reconnect afterwards.

## Should we build a Flutter app?

**Yes, as a dedicated field companion, starting with Android.** Keep the browser for quick access, inspection review, sharing and devices where installing an app is inconvenient. The existing Android controller gives us a concrete first target. An iPhone version can follow once we have proved the workflow on real hardware.

The Flutter column describes proposed capabilities. Device permissions, operating system policies and hardware support still apply.

| Capability | Browser experience | Proposed Flutter companion |
| --- | --- | --- |
| Inspection viewer | Open a visit from a link on a phone or laptop. | Open the same visit and reuse the existing viewer where practical. |
| Robot controls | Use Field over a reachable local network. | Use the same robot operations with device connection assistance. |
| Wi-Fi connection assistance | Choose an address in Field and join the network through device settings. | Request a network connection, guide the user through system prompts and check that the robot is reachable. |
| Bluetooth integration | Availability varies by browser and device. The robot can handle supported operations itself. | Use native Bluetooth APIs with permission when the phone needs to communicate directly with hardware. |
| Background transfers | A browser tab may be suspended. Keep long-running work on the robot or desktop where possible. | Use supported background transfer facilities for work that must happen on the phone and resume interrupted tasks. |
| Offline operations | A cached connection page and a reachable local Field service can work offline. | Store connection profiles and selected visit information locally and check readiness before leaving the office. |
| Push notifications | Available on supported browsers with permission. | Use native notifications for recording, transfer and processing updates when those events reach the device. |
| Android controller integration | Open Field in the controller browser. | Integrate with supported Android networking, permissions and device controls after testing on the controller. |

The first reason to build the companion is the connection experience. Choosing **Robot hotspot** should help the operator join it, confirm the correct robot and return to the current visit. If the operating system requires approval, explain the prompt and offer a manual route through settings. Keep the browser available throughout.

**Open question for later.** [Could the G20 be the primary Robot360 field device?](docs/g20.md) We could start by checking whether Field can use the controller’s existing radio link while the operator drives with the factory controls.

## How we get there

We already have a working foundation. Rewriting the Wizard, Field and viewer together would put useful workflows at risk and make regressions harder to isolate. Connect the existing tools one step at a time, and keep each step usable on its own.

These seven priorities describe a proposed sequence. The existing [engineering phases](README.md#roadmap) retain their own acceptance checks.

1. **Connectivity.** Make discovery and reconnection reliable. Test the office network, robot hotspot and direct connection on physical devices. Confirm the operator can recover after switching networks.
2. **Capture.** Coordinate recording across all sensors with one action. Check actual camera frames and pose samples, then verify synchronisation against physical landmarks on a moving run.
3. **Data management.** Transfer recordings automatically, verify the copies and organise them by visit. Interrupt a full X5 transfer and prove that it resumes without losing the original.
4. **Mapping.** Support continuing sessions, joining sections from any device and extending existing maps. Add a missed section later, check the overlap and retain the original scans for future revisions.
5. **Processing.** Generate review-ready inspections automatically, and work towards viewing a visit without waiting for processing. Detect missing streams and timing errors, explain what failed and let the operator retry the affected step.
6. **Unified interface.** Keep the selected site, visit, terminology and task status consistent across desktop, phone and controller. Let a teammate continue the work without reconstructing the session.
7. **Autonomy.** Work toward repeatable routes and scheduled inspections. Verify hardware support, localisation, supervised navigation, safe stops and failure recovery before considering unattended operation.

**A first end-to-end test** would be to start an inspection from the controller, disconnect that controller, open the visit on a phone and confirm what is still recording. Finish from the phone, then verify on the desktop that there is one visit with the expected files and no duplicate capture.

## What we must preserve

The team is still developing the software in real field conditions. An engineer testing the rear camera should be able to record a short clip without starting an entire inspection. Someone investigating drift should be able to examine the original path and timestamps.

- Keep individual camera, mapping and pose controls available alongside coordinated capture.
- Preserve access to raw recordings, original maps, diagnostic logs and timing information.
- Keep manual transfer, recovery and the ability to retry individual steps.
- Retain the browser workflow, team feedback, release notes and update controls.
- Show which component failed and what the operator can safely do next. Never hide an incomplete capture behind a single success message.

## The ultimate goal

**An operator can perform an inspection without knowing how Robot360 works internally, while an engineer can still access everything underneath it.**
