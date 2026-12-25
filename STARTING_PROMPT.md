# Robot360 | Start a new engineering chat

Send this page and the task you want done. A GitHub-only reader can work from the public material.

> Work with our two-person Robot360 team on the task in my message. Read [the shared instructions](AGENTS.md), check the revision and local changes, then follow the relevant row below. Verify assumptions against the implementation and tests. Preserve operator controls and recovery paths. If you only received this link, ask what we want to work on. Do not select a project from the vision, old handoffs or release notes.
>
> Report what changed, what you tested and where the result is available. A source change, a desktop update, a Cloudflare publication and an installation on the robot are separate events. Reading this handoff does not authorise a merge, a deployment or a live robot test.

## What to trust

- **The latest explicit team decision** sets the task. For the agreed phases see the [roadmap](README.md#roadmap). Check [recent changes](https://github.com/Zephiz/Robot360/commits/main/) before relying on dated notes.
- **What ships** is described in [Software and features](FEATURES.md). Check the source and [acceptance record](PROGRESS.md) before claiming a capability works on a particular device.
- **Future direction** lives in the [product vision](VISION.md). Flutter is a proposal. [G20 radio and SDK research](docs/g20.md) is parked. Neither is an assigned task.

## Where to work

The [desktop guide](docs/desktop.md) covers the Windows workflow. The [Field guide](field/README.md) covers the service on the robot. The public address selector opens that private service. It cannot switch the phone's Wi-Fi. The command `npm run prepare:mobile` prepares smaller videos.

| Task | Start with |
| --- | --- |
| Field UI, login and recovery | [Runtime](field/run.mjs), [HTTPS and pairing](field/server.mjs), [main UI](field/field.js), [shared dialog](field/panel-view.js), [library and recording UI](field/panel.js), [session journal](field/session.mjs) |
| Files, maps and recording | [Library API](field/api.mjs), [storage](field/storage.mjs), [mapping sessions](field/sessions.mjs), [driver](field/driver.mjs), [recording](field/record.mjs), [host tools](field/host/) |
| Route editing and safety | [Route UI](field/route-panel.js), [map coordinates](field/route-map.js), [Runner](field/routes.mjs), [protocol client](field/nav.mjs), [route tests](test/field-routes.test.mjs), [operator recovery](field/README.md#field-operation-and-recovery) |
| Connection page | [Static source](field/web/), [build](field/web/build.mjs), [publishing boundaries](field/README.md#publishing-the-connection-page) |
| Wizard and X5 | [Actions](workshop/capture/operations.mjs), [device status and reconnection](workshop/capture/connections.mjs), [device configuration](workshop/lib/setup.mjs), [Windows Wi-Fi](workshop/lib/x5wifi.mjs), [camera API](workshop/lib/x5osc.mjs), [desktop guide](docs/desktop.md) |
| Session checks and processing | [Wizard file checks](workshop/capture/session-files.mjs), [recording and path selection](workshop/lib/session-inputs.mjs), [processing pipeline](workshop/process-session.mjs) and [its stages](workshop/process/) |
| Team Site, 360, Cloud, Compare, notes and reports | [Site server and pages](workshop/site-viewer/), [main 360 viewer](workshop/viewer-template/), [browser journeys](test/browser.mjs), [performance checks](docs/processing-performance.md) |
| Standalone training viewer and local review imports | [Training workflow](README.md#training-and-standalone-recordings), [server](server.mjs), [reader](web/), [storage](core/). Editing this reader does not change the team viewer. |
| Public demo | [Published demo](https://demo.robot360.dev/), [sharing boundaries](FEATURES.md#sharing-and-feedback). Verify the separate deployment before promising a change there. |

## Desktop and viewer decisions

- Start in Wizard. Keep device status, **What’s new**, **Update & restart** and **Quit** visible. The people operating the software also develop it. Map a floor and Route capture are separate workflows.
- Keep the 360 view uncluttered. Preserve hover previews, optional stop markers, visible saved annotations, a stable tool rail and timeline, and touch-friendly Reveal. Keep the smaller robot camera inset free of a redundant label. Preserve the transition from the recording to its corresponding point cloud, then linked comparison across visits.
- A missed stop or a poor positional match must remain visible. Keep identifiers stable and never silently substitute another visit's evidence. Check linked playback with unequal starts, gaps and endings. Verify first and last frames after changes to timing.
- **Lower resolution** requests smaller prepared videos. **Performance mode** reduces rendering work. They solve different problems. Test measurements against known dimensions. Prioritize correctness over a smoother but misleading picture.
- Team feedback is a shared numbered discussion. Keep drafts local. Inspection notes are tied to recorded evidence. Public demo feedback is separate. Sharing a viewer position must not grant device control.
- A running Field route may continue after disconnection. Read [Field recovery](field/README.md#field-operation-and-recovery) before working on live state. Never replay an uncertain action or use movement to test connectivity.

## Safe starting checks

Use the [development prerequisites](README.md#development) and [targeted checks](AGENTS.md). Use disposable data. For local Field simulation select `node field/run.mjs --practice` explicitly. Desktop `R360_OFFLINE=1` does not select Field simulation. A phone’s loopback address points to the phone. See [Field checks](field/README.md#development-checks).

## Private team context

The two developers use Git for code and a Google Drive folder named `Sync_Workspace` for working data. Machine settings select it through `workspace.json` under `R360_HOME` (default `~/.robot360`). The root contains sessions, sites, maps, feedback and Tools. Wait for sync and coordinate edits to a visit. Do not write to the original Veridian_Robotic repository or the Legacy archive. Never publish recordings, worksite details, private device settings, logs, passwords, certificates, SDK files or team feedback.

If authorized and available, read these private documents in the shared root. A GitHub-only reader can still understand the design and work on the software using the public references above.

| Private document | Purpose |
| --- | --- |
| `Robot360-Handoff.md` | Latest install history, test evidence, unresolved cases and team decisions |
| `Robot360-Office-SSH.md` | Access, certificate verification, DHCP, board identification and rollback |
| `Reference/Robot360/Claude-Answers-2026-12-13.md` | Original feature intentions and work that was in progress during migration |
| `Reference/T3-Code/REFERENCE_PLAYBOOK.md` | Engineering study that informs every phase. See the [public principles](docs/engineering.md#engineering-practices). |

Treat older installation notes, study material and feature discussions as background. Check the current task and installed version before acting on them.
