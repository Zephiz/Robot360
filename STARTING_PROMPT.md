# Robot360 | Start here for a new engineering chat

**21 December 2026 · Last product change reviewed [8fa331f](https://github.com/Zephiz/Robot360/commit/8fa331f) · [Current main](https://github.com/Zephiz/Robot360/commits/main/)**

This page is the public handoff. It works without access to the team's Drive, computers or chat history. Check later commits and the user's latest instructions before treating any snapshot as current.

[Software and features](FEATURES.md) · [Product vision](VISION.md) · [Next task](#the-next-problem-to-solve) · [Product](#how-the-product-fits-together) · [Network](#connection-map-and-evidence) · [Code and tests](#where-to-work) · [Team references](#shared-work-and-priorities)

## Message for the next model

> Join our two-person team as a hands-on engineering collaborator. Read this page first, then inspect the relevant code, [project instructions](AGENTS.md), [README](README.md) and [acceptance record](PROGRESS.md). Tell us briefly what already works, what remains unverified and which assumption you would test first. If we supplied a task, continue it within scope. If we sent only this link, propose the first milestone below and wait for the task. A handoff does not authorize a deployment, a hardware test or a change to a live robot.
>
> We want reliable, obvious software that two developing engineers can maintain. Understand why each feature exists. Suggest a better approach when you can demonstrate a benefit. Keep explanations short and concrete. Preserve existing operator controls, shared workflows and recovery options. Use numbered questions only for decisions you actually need. Report what you tested, what you could not access and what still needs a person on site.

## The next problem to solve

An operator standing beside the M20 should be able to open Field from an Android phone or the robot's G20 controller without a laptop, even when the hotspot has no internet. In the office, they should be able to stay on office Wi-Fi. Today the browser can choose the robot **address**. The operator must still join the right **network**. Those are different steps.

**Proposed next work is an Android-first Flutter companion.** The team is interested in iPhone support later. There is no Flutter project, APK or proven native Wi-Fi integration in this repository at the revision above. The existing browser app remains the fallback. A Flutter app is a proposal, not a prerequisite for using Field today.

### Suggested first task to give a coding model

> Build the smallest Android connection prototype for Robot360 Field. Reuse the existing Field page in a WebView. Support an already-connected office network and an operator-approved request to join the robot hotspot. Keep Direct and a configurable private IP available. Show connection progress, cancel, retry and a manual Wi-Fi fallback. Verify the intended Field server over HTTPS before asking for the robot password. Start with a disposable local test and a build. Bring back evidence and an on-device test plan before contacting live equipment. Leave robot services, Cloudflare, the desktop app and camera settings unchanged.

### What to prove before building more screens

1. **Open an existing connection first.** Use the configured private HTTPS address on port 8388. Start with a trusted, read-only request to the sign-in page. Validate the expected Field page as well as TLS. An unauthenticated `GET /status` normally returns 401. Do not use a login attempt as a connectivity probe.
2. **Prove the hardest Android case early.** On the Android 13 ARM64 G20 and a phone, confirm that the system WebView can reach the selected robot Wi-Fi while mobile data remains on. The operator previously needed to turn off mobile data on one Android phone. Check the actual controller's WebView provider, OS permissions and Wi-Fi behavior. Installing other apps has worked. This specific app has not been tested there.
3. **Separate the destination from the Wi-Fi request.** Office uses the current LAN when reachable. Robot hotspot asks to join the configured M20 network. Direct is a different address, often reachable on that same hotspot. A custom IP does not identify a Wi-Fi network. Auto mode can try the office address first and offer the hotspot after a bounded failure. Never silently take over the operator's connection.
4. **Use one small native boundary.** Keep selection and connection state in Dart. Evaluate [webview_flutter](https://pub.dev/packages/webview_flutter) for the live page and a small [Flutter platform channel](https://docs.flutter.dev/platform-integration/platform-channels) for any missing Android behavior. Use the OS [Wi-Fi request API](https://developer.android.com/develop/connectivity/wifi/wifi-bootstrap) and [permissions for the target SDK](https://developer.android.com/develop/connectivity/wifi/wifi-permissions). Approval may be remembered for a specific access point. Do not promise silent switching.
5. **Check routing and trust independently.** A successful native request does not establish that the WebView uses the same network. Verify both with the [Android network APIs](https://developer.android.com/reference/android/net/ConnectivityManager). Release callbacks and undo any app-specific routing on cancel or disconnect. Let the OS resume its preferred network. Do not promise a specific previous network will automatically return.
6. **Keep the private page in charge of login.** A browser's trust store, cookies, saved addresses and the app's WebView can differ. Plan verified device provisioning and certificate renewal using [Android's trust configuration](https://developer.android.com/privacy-and-security/security-config). Never accept an invalid certificate, inject the robot password, embed Wi-Fi credentials, expose a native bridge to arbitrary pages or forward login traffic through the public site. Allow only intended navigation. Test expired or incorrect certificates with a disposable fixture.
7. **Recover safely.** Distinguish denied permission, cancelled Wi-Fi selection, absent hotspot, unreachable Field, certificate failure and expired login. On resume or connection loss, re-read state. Never replay a start, stop, delete, localization or navigation command. If an operation may still be running, make the loss of visibility explicit.

**First milestone passes** when office and hotspot paths can reach the sign-in screen, offline hotspot access works without Cloudflare, a failed connection leaves a usable fallback, and disconnect releases the network request. Record device, OS, WebView version, mobile-data state and results for each case. A desktop simulation is useful evidence for UI only. Test sign-in with the operator's agreement because it replaces the current session. Keep existing browser users working.

**Keep the first build small.** Start in an isolated mobile directory once the team approves implementation. Check `flutter doctor -v`, `flutter devices` and the available SDK versions first. Plan to run `flutter analyze`, `flutter test` and `flutter build apk --debug` there. None of these mobile checks has passed for Robot360 yet. Do not run `flutter create` over the repository root.

**Later** consider remembered robots, clearer diagnostics, downloads and reconnect UX. Verify file previews, export/download handling, back navigation, app suspension and rotation before treating a WebView as equivalent to a browser. For iOS, separately evaluate [Apple's hotspot configuration](https://developer.apple.com/documentation/networkextension/nehotspotconfigurationmanager), user consent and local-network access. Defer background transfers, native rewrites and automatic capture until the core connection is reliable.

## How the product fits together

The long-term goal is repeatable site inspection. A DEEP Robotics Lynx M20 Pro carries an Insta360 X5. Each visit combines 360° footage with a map, time-aligned poses and inspection evidence. Reviewers need to return to the same place across dates and understand what changed. Unattended scheduled capture is a goal. It has no field sign-off.

| Surface | Where it runs | What the operator does |
| --- | --- | --- |
| [Desktop Wizard](docs/field.md) | Windows, launched by `Robot360.cmd` | Select a visit, map a floor or capture a route, check hardware, collect robot and X5 files, stitch video, process and review QA. |
| [Inspection workspace](README.md#review-a-visit) | PC-hosted browser UI | Site, 360, Cloud, Compare, Report, shared team feedback and deliberate viewer sharing. |
| [Field connection page](https://field.robot360.dev/) | Cloudflare static assets, cached for offline use | Choose a private destination and open it. The page cannot switch Wi-Fi or relay robot commands. |
| [Field on the M20](field/README.md) | Node.js on the navigation computer | Sign in, map, review files, manage sections, record cameras and paths, inspect localization and work with routes. No operator laptop needed. |
| [Public viewer demo](https://demo.robot360.dev/) | Separate deployment | Guided inspection using approved demo visits, with separate public feedback. Never mix in live controls, team feedback or unapproved visits. |

**Deployment boundaries matter.** A Git push updates source. The desktop's Update & restart, publishing the static connection page, installing the onboard service and updating the public viewer demo are separate operations. The latest launcher change at `8fa331f` was published to Cloudflare. The last recorded Field code deployment is [dbb6a4d](https://github.com/Zephiz/Robot360/commit/dbb6a4d), followed by network and certificate changes on the M20. Verify actual versions before deploying.

## Connection map and evidence

| Operator choice | Path | Evidence and limits |
| --- | --- | --- |
| Office Wi-Fi | Phone or laptop → office LAN → GOS → encrypted TCP relay → Field on NOS | Real PC browser opened the M20 login from the published selector. Sign-in, authenticated status, sign-out and rejection checks passed separately over office HTTPS. A physical phone and cold startup need confirmation. |
| Robot hotspot | Phone or G20 → M20 hotspot → AOS gateway → NOS | Used for live mapping. The gateway rule was present and Field accepted the gateway address with the renewed certificate. A fresh end-to-end hotspot test after renewal remains open. |
| Direct | Reachable device → NOS | Works only when the device has a route to the navigation computer. The backend served HTTPS successfully. |
| Custom | Operator-selected private IPv4 address | Field must accept that host and its certificate must cover it. Typing an IP cannot configure the robot. |

Use [the selector](field/web/home.html) for the currently published presets. [Its script](field/web/home.js) remembers the last opened IP and up to eight custom entries in this browser. It migrates a previously saved address. Opening an IP is not proof of successful login. The [service worker](field/web/offline.js) caches the launcher only. Open it online once and wait for **Connection page available offline**.

- **NOS** runs `robot360-field.service`, owns the Field session and serves HTTPS. **AOS** hosts the robot Wi-Fi gateway and is the navigation protocol endpoint. **GOS** carries the TP-Link Archer T2UB Nano USB Wi-Fi/Bluetooth adapter. GOS is the office SSH entry point. On the configured PC, `ssh m20-gos`, `ssh m20-nos` and `ssh m20-aos` were verified. Other machines need setup. Verify the board by interface and address before maintenance.
- GOS joins the office LAN with a restricted profile. Office access permits SSH and Field HTTPS from the intended subnet. The robot's normal routes and DNS were preserved. The office address is a DHCP lease. A router reservation has not been confirmed. If it changes, check the relay listener, firewall, certificate, allowed hosts, launcher and SSH configuration together.
- The GOS driver is specific to the tested vendor kernel. A stock driver failed despite a matching release string. A rebuilt module passed dual-band scanning, then automatic reload with a guarded persistent rule. Factory files remain intact. Do not copy it to another board or kernel. The next normal cold boot still needs verification. Driver binaries, relay configuration, credentials and private trust material are outside this repository.
- Field uses a private certificate for all three configured addresses. Only the setup PC's current user was confirmed to trust the renewed CA. The recorded server certificate expires **21 December 2027 UTC**. Other clients need verified provisioning. Use the team's private office guide for fingerprints and recovery. Avoid entering credentials after any certificate warning.

## Field behavior that must survive a new client

- **One operator.** The team's live installation authenticates the robot account on the private page. Pairing replaces the previous token. Sessions last up to 12 hours. The server checks host, origin, request headers and a secure cookie. Office and hotspot are different browser origins. Switching addresses can require signing in again. Avoid probing protected actions or storing the robot password in the wrapper.
- **Mapping.** Site is required. Floor and section are optional because some work happens outdoors. A session groups original walks by area and can be continued later. Starting mapping changes the active map on this firmware. Verify a stop against the resulting files. A lost response is ambiguous. Review the journal and reconnect before deciding what to do.
- **Maps.** The main plan follows the active map. Last walk tracks the recent recording. Loading a map changes localization. Large-map display limits and tracking errors are separate problems. Check the original grid, cloud, poses and warnings. File integrity alone cannot prove position accuracy. Trash and Restore protect eligible inactive items. Keep original files and verified backups.
- **Map stitching versus video stitching.** Field sessions link inputs. They do not run an automatic stitching pipeline. One trial used a custom automatic search to seed [RKO-SLAM](https://github.com/PRBonn/rko_slam) refinement in both directions and pose graph optimization. In another, tracking diverged near the end of a walk. The team trimmed the derived output and kept the original. Do not assume every combined preview came from the stock matcher. A review image or combined point cloud is not a navigation package. A separate test map could be activated, with localization accuracy still to confirm. For future incremental joins, preserve original clouds and source-to-session transforms so new sections can be added without repeatedly resampling previous exports. Keep uncertain sections separate.
- **Recording.** Field can record front and rear robot cameras with preview and capture a localized path on an existing map. Mapping already collects vendor poses. Camera recording and mapping stop independently. Controller recordings stay on the controller. Stationary samples were tested. Verify a moving capture and complete collection separately.
- **Routes.** Field has waypoint editing, path import, localization actions and an onboard runner. A running route may continue after the browser closes or Wi-Fi drops. A restarted service marks interrupted work and must never resume motion automatically. Keep map, localization, tracking and mapping interlocks, explicit confirmation, stop and emergency controls. Simulation and protocol checks are distinct from supervised physical navigation. Never start motion to test connectivity.

### X5 and wireless transfer

There are two Wi-Fi choices with different owners. The **phone** chooses how to reach Field. The **GOS adapter** can join the X5's own hotspot for media. Switching that adapter away from the office network interrupts office Field and SSH. Keep the robot hotspot available as an independent recovery route. The desktop Wizard also has its own Windows Wi-Fi switching code. Preserve that path. The phone should never need to join the X5 hotspot merely to open Field.

A supervised Bluetooth advertisement woke the X5 without pairing it to GOS. The camera had previously been paired to its genuine remote. The operator reports the hotspot may sleep after roughly two minutes. Verify availability before waking and confirm camera readiness after wake. The timeout and repeatability need testing. No permanent wake, download or automatic network-switching workflow was installed.

GOS joined the camera on 5 GHz, queried camera status, listed media and read matching partial video ranges directly. The faster repeat was with the camera **closer**. Two longer 32 MiB samples averaged about 2.17 MB/s combined. Full-file integrity, sustained speed, interrupted transfers and automatic return to the office network remain open. The user deferred throughput and power tuning. No camera action belongs in the first mobile connection test.

## Desktop and viewer decisions

- Start in Wizard. Keep device status, **What’s new**, **Update & restart** and **Quit** visible. The people operating the software also develop it. Map a floor and Route capture are separate workflows.
- Keep the 360 view uncluttered. Preserve hover previews, optional stop markers, visible saved annotations, a stable tool rail and timeline, and touch-friendly Reveal. Keep the smaller robot camera inset free of a redundant label. Preserve the transition from the recording to its corresponding point cloud, then linked comparison across visits.
- A missed stop or a poor positional match must remain visible. Keep identifiers stable and never silently substitute another visit's evidence. Check linked playback with unequal starts, gaps and endings. Verify first and last frames after changes to timing.
- **Lower resolution** requests smaller prepared videos. **Performance mode** reduces rendering work. They solve different problems. Test measurements against known dimensions. Prioritize correctness over a smoother but misleading picture.
- Team feedback is a shared numbered discussion. Keep drafts local. Inspection notes are tied to recorded evidence. Public demo feedback is separate. Sharing a viewer position must not grant device control.

## Where to work

Start with the [onboard Field guide](field/README.md) for phone and controller work. The similarly named [desktop field guide](docs/field.md) describes the Windows workflow. The existing `npm run prepare:mobile` prepares smaller videos for playback. It does not build a phone app.

| Task | Start with |
| --- | --- |
| Field UI, login and recovery | [Runtime](field/run.mjs), [HTTPS and pairing](field/server.mjs), [main UI](field/field.js), [panels](field/panel.js), [session journal](field/session.mjs) |
| Files, maps and recording | [Library API](field/api.mjs), [storage](field/storage.mjs), [mapping sessions](field/sessions.mjs), [driver](field/driver.mjs), [recording](field/record.mjs), [host tools](field/host/) |
| Route safety | [Runner](field/routes.mjs), [protocol client](field/nav.mjs), [route tests](test/field-routes.test.mjs), [operator recovery](field/README.md#field-operation-and-recovery) |
| Connection page | [Static source](field/web/), [build](field/web/build.mjs), [publishing boundaries](field/README.md#publishing-the-connection-page) |
| Wizard, X5 and processing | [Capture](workshop/capture/), [device configuration](workshop/lib/setup.mjs), [Windows Wi-Fi](workshop/lib/x5wifi.mjs), [camera API](workshop/lib/x5osc.mjs), [desktop guide](docs/field.md) |
| Inspection and performance | [Server](server.mjs), [viewer](web/), [core](core/), [engineering](docs/engineering.md), [viewer measurements](docs/viewer-performance.md), [processing](docs/processing-performance.md) |

### Safe starting checks

From the repository root, use a supported Node.js version from the [README](README.md). Install dependencies in a fresh clone with `npm ci --ignore-scripts`. Use only the checks relevant to the actual change.

```sh
git status -sb
git log -5 --oneline
node field/run.mjs --practice
```

The last command starts a local simulation. Open the printed loopback address on that computer. Stop it when done. It cannot prove mobile Wi-Fi routing, physical behavior, certificate trust or live authentication. A phone's loopback points to the phone itself.

```sh
node --test test/field.test.mjs test/field-routes.test.mjs test/mapping.test.mjs
node test/field-browser.mjs
node field/web/build.mjs
```

The tests need the tools listed in the [Field guide](field/README.md#development-checks). The static build writes only the connection page. For the standalone desktop training viewer use `node app.mjs review --open`. Use disposable data. `R360_OFFLINE=1` is a desktop safeguard. Always select Field simulation explicitly for offline work.

**Known CI issue at handoff.** The [selector run](https://github.com/Zephiz/Robot360/actions/runs/50725774308) and [preceding run](https://github.com/Zephiz/Robot360/actions/runs/50254999905) failed the [independence check](test/independence.test.mjs) over IP literals in the certificate example, navigation default and route error message. Reproduce with `node --test --test-name-pattern="no code reads" test/independence.test.mjs`. Inspect current CI before assuming it still fails. Preserve the live target and the independence guard when addressing it. A passing selector test does not make the entire build green.

## Shared work and priorities

The two developers use Git for code and a Google Drive folder named `Sync_Workspace` for working data. Machine settings select it through `workspace.json` under `R360_HOME` (default `~/.robot360`). The root contains sessions, sites, maps, feedback and Tools. Wait for sync and coordinate edits to a visit. Do not write to the original Veridian_Robotic repository or the Legacy archive. Never publish recordings, worksite details, private device settings, logs, passwords, certificates, SDK files or team feedback.

If authorized and available, read these private documents in the shared root. A GitHub-only reader can still understand the design and work on the software using the public references above.

| Private document | Purpose |
| --- | --- |
| `Robot360-Handoff.md` | Latest install history, test evidence, unresolved cases and team decisions |
| `Robot360-Office-SSH.md` | Access, certificate verification, DHCP, board identification and rollback |
| `Reference/Robot360/Claude-Answers-2026-12-13.md` | Original feature intentions and work that was in progress during migration |
| `Reference/T3-Code/REFERENCE_PLAYBOOK.md` | Engineering study that informs every phase. See the [public principles](docs/engineering.md#engineering-practices). |

Phase 0 migration was signed off on 14 December 2026. The [main roadmap](README.md#roadmap) covers timing and evidence, field recovery, playback and comparison, spatial accuracy, long-session processing, collaboration and reports, then offline recording-stop trials. The mobile proposal is a separate near-term track. It does not mark any of those phases complete.

**Before handing back work**, give the user a short summary, evidence, remaining risks and the next useful test. Identify which changes are local, on GitHub, on Cloudflare or installed on a robot. Follow the current repository instructions for documentation and release checks. Keep this handoff current when the architecture, verified deployment or next task changes. Keep machine-specific recovery instructions in the private team handoff.
