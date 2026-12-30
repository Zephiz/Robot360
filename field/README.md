# Robot360 Field · Maps, recording and routes

Field is a separate, local browser interface. One device controls it, and up to seven others can watch. The design puts mapping, recording and autonomous route execution directly on the M20 navigation computer (`10.21.31.106`). Once a supported host is configured and running, a phone or G20 can open the same page without a laptop. The desktop Wizard and public demo keep their existing access boundaries.

The team has saved maps on the M20 and tested stationary camera and path recording. Mapping walks still use the existing controller for movement. Autonomous **Routes** have been verified in simulation, loopback TCP protocol tests and Edge browser disconnect tests; physical movement on the M20 awaits supervised field testing. Field does not automatically import recordings into a desktop visit.

For the Windows Wizard, team workspace and processing instructions see the [desktop guide](../docs/desktop.md).

## Open Field on your phone or G20

1. While online, open [field.robot360.dev](https://field.robot360.dev/) in your usual browser. Wait for **Connection page available offline** before switching Wi-Fi. If the browser clears saved site data, open the link online again.
2. Join the matching network and select **Office Wi-Fi** for the configured office relay or **Robot hotspot** for the M20 Wi-Fi gateway (`10.21.41.1`). **Direct** uses `10.21.31.106` when reachable. The selector does not change Wi-Fi networks. Choose **Open robot**.
3. The browser opens the robot directly over HTTPS on port 8388. Pair only on that private page. Bookmark `https://10.21.41.1:8388/` for direct access on robot Wi-Fi.

For another robot, select **Enter another IP address…** and enter its private IPv4 address without the port. This browser remembers the last address opened and up to eight recent custom addresses. Select a custom entry and tap **Forget address** to remove it. **Forget selection** clears the last preset choice.

Cloudflare serves the connection page only. On the team's M20, enter the Linux account password used for SSH on the private HTTPS page. Password changes apply at the next sign-in. The first device to pair is in control, and later ones only watch. Pairing lasts up to 12 hours. Unpair when finished. Verify the certificate before entering credentials.

## Map a site in sections

1. Choose **Sessions → New session**. Enter a site. Leave Floor empty for outdoor work.
2. Choose **New section**, give the area a short name and follow the usual connection and start checks. The session links the map after Field verifies the save. Use **Switch to standalone walk** before connecting to leave the session.
3. Open the same session again for the next section. **Add saved map** links an existing walk without moving its files. Tap a section to inspect it. **Edit** changes its label or unlinks it. Field protects linked maps from Trash until you unlink them from every session.

Session details live under the Field account’s private `~/.robot360-field/sessions/<id>/session.json`. Keep the original map folders with any backup. An optional `preview.png` with a `preview` description in the session file provides a zoomable snapshot prepared offline. Review it separately from the active map. Editing the session does not regenerate the image or create a navigation map.

## Name a walk

Only **Site** is required. **Floor** and **Section** are optional. Use Section for the area this walk covers, such as **East wing**. You can record different pieces of the same site as separate maps.

| Site | Floor | Section | Map name before the timestamp |
| --- | --- | --- | --- |
| Office | L3 | East wing | `office-l3-section-east-wing` |
| Yard | | North | `yard-section-north` |
| Office | L3 | | `office-l3` |
| Yard | | | `yard` |

The timestamp distinguishes repeated captures. Each map stays independent. Field does not stitch maps automatically.

Use up to 24 letters, digits, spaces or hyphens per field, starting with a letter or digit. The combined map prefix has a 49-character limit including separators. Check it before starting and choose **Edit walk details** to make changes. **New walk** clears the section.

## Capture

Open **Capture** to record while you drive with the controller, or to pick a route. Field does not move the robot during a capture without a route.

- **Start:** Choose **No route. I drive the robot.** and tick what to record: X5, path, front camera and rear camera. The screen shows the free space on the robot. Once there are earlier recordings, it also estimates the recording time left. Picking a route opens the route's own screen, where you confirm before the robot moves.
- **Before you start:** Once the X5 has been read, the screen shows how long you can record on its card. It warns when the battery is under 25%, when less than 15 minutes fit on the card, or when the card has a problem. It never blocks the start.
- **One recorder fails:** Without a route, the others keep going and the screen names the one that failed. With a route, the robot stays still. If a recorder stops later, a red alert says which one and since when, a phone that supports it vibrates, and the run keeps the times of the gap.
- **Mark location:** Saves the time and the robot's position with one tap. Add a description now or later under **Run details**. **View run** can jump to each mark. Marks are not yet carried over to the 360 viewer. Without a connection, the mark and its description wait on the phone, also when the page is closed. The device in control sends them when the robot answers again, up to a week later. The robot then adds the place where it was at the tap, from the path of the run. Clearing the browser's data deletes marks that still wait.
- **Stop, continue, finish:** **Continue** records into the same run, also after a Field restart. **Finish** closes it.
- **Wake X5:** Wakes the camera from standby, which can take over a minute. Starting a recording also wakes it. **Bluetooth Wakeup** must be on in the X5 settings.
- **X5 clips:** Lists the clips on the X5 card with their size and the run each one belongs to. **Read the card** refreshes the list the same way as **Check battery**. After that, **Run details** says whether the run's clip is really on the card. Clips are matched by name. Nothing on the card is changed. The X5 [starts a new file every 29 minutes 59 seconds](https://onlinemanual.insta360.com/x6/en-us/operating-tutorials/storage/segmented-recording-qa) and names only one of them when it stops. Field says so under **Run details** and does not link the other files to the run yet.
- **Check battery:** Reads the X5's battery, card space and clip list over the camera's Wi-Fi, as the Wizard does. Field over the office Wi-Fi drops out for up to about a minute. To avoid that, open Field on the robot hotspot or another of the robot's own addresses. It works only while nothing is recording. So far it has only run in simulation.
- **X5:** Field starts and stops the X5 and shows its recording state. The clip stays on the X5 card, and the run saves its file name and start time. Field never stops a clip it did not start. If contact is lost, the X5 may keep recording. The run says so, and Field asks again when you continue, finish or start the next run.

### The run record

`GET /routes?op=record&id=…` gives one run as JSON for other programs, such as the Windows Wizard or a phone app. It needs the same sign-in as Field. The format is `robot360-run`, version 1, in [run-record.mjs](run-record.mjs). It holds the parts of the run, their recordings, the gaps and the marks. An X5 recording has a list of `files`, each with the name of the clip and of the small preview beside it. Match a clip by that name, never by time. `complete` is false when Field does not know every file, for example when the X5 stopped by itself or recorded for over 30 minutes. Then ask the person to choose the clips. The Wizard's **Collect** step [reads this record](../docs/desktop.md#collect-a-field-run) from the robot. `finished` is false while the run is going on or can still be continued.

### Connect the X5 to Field

The helper is installed on the team's M20. On 22 December 2026 it woke the X5 in 36.7 s, started and stopped a 10-second clip and got its file name. Recording from the **Capture** screen, range while walking and long standby are still to be tested.

The Bluetooth adapter is on GOS and Field runs on NOS. Field starts a small helper on GOS over the robot's internal network, with an SSH key that can start nothing else. The helper uses the Wizard's [x5ble.py](../workshop/lib/x5ble.py) and can also wake a sleeping X5 or read its battery, card space and clip list over Wi-Fi. A private file on NOS turns it on. [Install and test steps](host/X5.md)

Without this file Field hides the X5. The same file can later name a program that uses a USB cable. The X5 accepts one Bluetooth device at a time, so close the Insta360 phone app first. Field only contacts the X5 from the Capture, start and Continue screens and while it records. Changing its settings, copying its clips and a live 360 picture are not part of this yet.

## See what the robot sees, live

Tap **Live** on the home screen, or **LiDAR and cameras** while a run goes on. Choose **LiDAR**, **Front camera** and **Rear camera** on their own or together. **Full screen** enlarges one of them. **Stop route** stays on the screen in every case. Everybody who is signed in can look, also with a watch code. Nothing is saved, and it is not meant for steering.

- **LiDAR:** Shows the last five seconds of points, coloured by height as in the 360 viewer. **Robot** looks from the robot and moves along with it, **Free** lets you walk around, and **Top** looks from above. Drag to look around. **No ceiling** cuts the ceiling away. **Saved map** puts the loaded map faintly behind the live points. It stays hidden while the robot does not know its place on that map.
- **Without a known position,** the newest picture is shown alone, because the pictures cannot be fitted together.
- **Cameras:** Five pictures a second, and fewer while the computer is over 60% busy. Every second picture of the robot's cameras is complete by itself, and Field converts only the ones it shows. The previews pause while the robot walks for a route or for the controller's navigation, while Field makes a map and until the robot has confirmed the last stop, because their load on a walking robot is not measured yet. Field cannot tell when somebody drives with the controller's sticks, so close them then. A camera that Field records goes on. While Field records a camera, the preview shows the recording's own picture once a second, so the recording stays the camera's only reader. When the Wizard records that camera, an open preview stops and Field asks first. The device in control decides, for this one recording.
- **AI, view only:** With a detection program on another computer of the robot, two rows at the top say what it sees in the front and the rear camera, for example **Person close in front** in red or **Person close on the left** in yellow. The line below gives the AI's decision, how sure it is and how old that is. The camera pictures get boxes with names, and the **Boxes** switch hides them on this device. The AI watches both cameras while a preview is open. It never moves, slows or stops the robot, and nothing is saved. It can miss people, so **Checking. Look yourself too.** does not mean that the way is free. **Not checking** says why nobody is watching: no answer, no new picture, a recording, or a robot that may be walking. A warning stays for 2 seconds after it was last true.
- **Slow connection or busy robot computer:** You see fewer pictures. Old ones are dropped. After each picture the page leaves the line free for as long as the picture filled it, so Stop gets through. After 3 seconds without a new picture the preview turns dark and says so.
- **On the robot:** The root-owned [LiDAR helper](host/robot360-lidar) at `/usr/local/sbin/robot360-lidar` listens to `/LIDAR/POINTS` and `/ODOM` with the robot's own ROS 2. It sends nothing to the robot, takes no options and saves nothing. It keeps one point per 5 cm, gives five pictures a second at the lowest priority and gives fewer while the computer is over 60% busy. It starts when somebody opens the preview. It ends 2 to 3 seconds after the last one closes it, or 15 seconds after a screen was last heard of, for example without a connection. A [sudo rule of its own](host/robot360-lidar.sudoers) allows Field to start it. **Install Field on robot** installs both, and its way back removes them.
- **Tested:** With one minute recorded on the real M20 on 29 December 2026, lying still, played back in the same ROS 2 version and on the [pretend robot](../tools/robot-sim/README.md). On 29 December 2026 two camera previews that still converted every picture took about one and a half of the four cores that NOS gives to Field on the parked robot. Converting only the complete pictures takes a third of that on a PC, and is not measured on the robot. Not tried yet: a walking robot, the load during a route or recording, two readers on one real camera and how well the saved map fits.

## Autonomous onboard routes

Open **Routes** in the bottom bar (available in both live and `--practice` simulation modes) to build and run autonomous waypoint routes directly on the M20 navigation host (`10.21.31.106`).

- **Create, localize or import routes:** Tap **+ New route**, then tap directly on the floor plan to place ordered waypoints (`Pass`, `Stop`, `Stop 3s`, `Stop 5s`, `Charge`), or choose **Import path** to simplify a saved map walk or recorded track into clean straight-line waypoints. Both **New/Edit route** and the **Start route** screen show whether the robot knows its position. **Change position** offers **Show on the map** (tap where the robot stands, then the direction it faces) and **Set position to point 1**. Both show an orange arrow on the map, and only **Yes, set position** sends M20 `2101/1` location initialization. Routes are saved per map under `~/.robot360-field/routes/*.json`.
- **Onboard execution survives disconnect:** Pressing **Start route** (with explicit confirmation) runs the waypoint loop inside `robot360-field` on the navigation host over local TCP (`FIELD_ROBOT_HOST`, default `10.21.31.103`, port `FIELD_ROBOT_PORT`, default `30001`, using Lynx M20 Development Guide V1.3.1 commands `1007/2` pose, `1101/5` Navigation Mode, `1003/1` waypoint navigation, `1004/1` cancel and `2/22` soft E-stop). Closing the browser or losing Wi-Fi does not send a stop command. The onboard runner can continue. Physical navigation still needs supervised validation.
- **Record with the route:** The start screen lists the path and the configured cameras, all ticked. Field starts them first and waits for camera pictures before the robot moves. They stop when the route ends or you stop it. If one cannot start, the robot stays still and the screen says why. Untick it to go without it.
- **Runs:** Each time through a route is saved as one run in `~/.robot360-field/runs/<id>.json`. It keeps the route as it was at the start, every point reached and the files of each part. **Routes → Runs** lists them. **End run** or **Clear** only takes a run off the main Routes screen.
- **View a run:** **View run** opens as soon as the robot stops. It plays the map, the path the robot walked and the robot cameras together. Tap a point to jump to the moment the robot reached it. Clips appear once their files are closed. Browsers with H.265 play a repacked copy. Others need a conversion on the robot, which can take minutes for a long clip and shows its progress. These copies use up to 4 GiB in a hidden `.playback` folder beside the camera clips. The originals stay unchanged. The 360 video is not part of this view.
- **Continue a stopped run:** After a stop, a failed point or a Field restart, choose **Continue**. Field takes the leg between the last finished point and the next one, returns to the nearest place on that leg and carries on in order. A point whose wait was cut short is visited again for the full wait. A warning appears when the robot is more than 1.5 m from that leg, when the run is from another day or after a Soft E-stop. The robot moves only after you confirm. The same map must be active and the position known. **Start again** makes a new run.
- **Safety interlocks:** Field refuses to start a route unless the route matches the active map, the operator has accepted any tracking-jump warning (`> 5 m`) on the confirmation screen, mapping is idle, and live localization reports `Location === 0`. While a route is active, **Start mapping** and **Load map** are blocked, **Stop route** (`1004/1`) is at the top of every screen, and **Soft E-stop** (`2/22` `MotionParam=2`) is on the run. A start works only within 5 seconds of the tap, so a start that the network delivers late does not move the robot. **Start route now** and **Continue run** work one second after they appeared or moved, so a tap that was meant for something else does not start the robot. **Cancel** works while it is being sent. A start is refused while Field reads the X5 battery. The start screen warns when the robot is more than 1.5 m from point 1, because it then walks there by itself, and when the robot does not say that it stands still. Recorders can take half a minute to start, so Field looks again right before the first point: if the robot was moved, lost its position or is walking somewhere else, it does not get the point. Before every later point, the position must be known and the active map must still be the one of the route. A route ends as stopped or failed only after Field has sent the cancel and the robot has stood still for 2 seconds. If it does not, the run shows **Stop not confirmed** and says that the robot may still be walking. A recording without a route keeps that warning, and its **Stop** then stops the robot too. Use the controller or the physical E-stop then. Field keeps sending the cancel for 3 minutes, until the robot confirms it or gets the next point, and **Stop robot** at the top sends it at once. **End run** then asks you to confirm that the robot stands still. It does not repeat the Soft E-stop, because someone may be driving by then. If Field is closed or restarted during a route, it stops the robot first. After a crash it is back in about a second and tells the robot to stop. The run is then shown as interrupted. After a crash and after every route, Field also asks the robot for 3 minutes whether it walks without a run. If it does, **Stop robot** appears on every screen, and the home screen says that another program may be moving it. Field does not stop such a task by itself. Field never starts the robot again by itself. A phone that loses its connection does not stop a route.
- **Silent robot:** After 5 seconds without an answer from the robot, the run shows how old the position is, and the arrow on the map turns grey. After 15 seconds Field opens a new connection, ends the route and tells the robot to stop. A stop does not wait that long: without any reaction for 2 seconds it goes out again on a new connection. If the robot takes the lost point after that, Field stops it. If the link inside the robot fails, a Soft E-stop is taken back after 5 seconds, so that it cannot drop the robot later while someone drives it. The robot can still lie down later if it had already received the command, and the screen says so.
- **No sudoers change required:** Because `robot360-field` communicates with the motion host over standard TCP (`10.21.31.103:30001`), deploying Routes to an existing M20 Field installation only requires updating the application files under `/opt/robot360-field` (plus `workshop/lib/robotproto.mjs` and `workshop/lib/navlog.mjs`) and restarting `robot360-field`. Always keep the physical controller E-stop ready during supervised live trials.

## Files and recording

After **Load map**, return to the main screen to see the active floor plan. **Last walk** keeps the name of the saved recording. A map change from another device is picked up on the next status refresh. An updated preview does not confirm the robot’s position.

Stitched review exports appear as **Preview only**. Open the map to inspect the plan, use **Hide path** or **Show path**, or choose **Browse files** to download the cloud. Loading a map changes localization. Field hides that action on review exports, missing or empty map files, and unreadable map coordinates.

- **Files → Maps** shows the active map. Search or filter by **Today**. Open a map to review the saved grid and recorded path. **Browse files** gives access to individual files, including the original PGM. Check warnings and confirm localization independently. A large jump may indicate lost tracking, and a smooth path alone cannot prove accuracy.
- **Load map** uses the vendor's `drmap apply` and checks the active directory. Only do this while stationary with navigation off and recording stopped. Confirm the result and localization on the controller. Field does not change the controller display directly. Field and the desktop Wizard both check the three required map files and reject review-only stitched exports before requesting a map change. A detected jump over 5 m is a warning. You can still load the map or set the robot's position, and **Start route** asks you to accept the warning first. This does not deactivate an already active map.
- **Delete** moves eligible inactive maps, completed path folders or clips to **Trash**. Use **Restore** in the same category to undo. This does not free space. Localization data and vendor recording folders are browse-only. Avoid other operators or Wizard sessions during changes.
- **Record → Record cameras** saves front, rear or both directly on the robot. Live snapshots refresh about every two seconds while the panel is open. Stop the cameras separately even if you finish mapping. Open **Files → Camera clips** for a browser preview of up to a minute or download the original. Recordings made on the controller stay there.
- **Record → Record path** logs a route on an existing map. Confirm localization first. Choose **Stop path**, then open **Files → Paths**. During mapping the map already includes the vendor's saved poses. Review these after stopping. **Wizard paths** opens older logs and only overlays a map when a verified association is available. A route without a match is shown by itself.

## Try it safely on this PC

With Node.js 22 or newer, double-click **Field preview.cmd** in the top folder, or run `node field/run.mjs --practice` and open the printed loopback address on that computer. No npm install or robot connection is needed. The amber **Simulation** label stays visible. Close the terminal to end practice.

1. Enter a site and optionally a floor and section, for example **Office**, **L3** and **East wing**. Use the same identifiers as in the desktop Wizard. Choose **Check connection** and review the resulting prefix.
2. Choose **Start mapping** and confirm. Wait for **Building map**. Reload to see the same session.
3. Choose **Stop mapping** and confirm. Wait for **Map verified**. Tap the example floor plan to expand it. Use **+** and **−** to zoom, drag to pan and choose **Fit map** to reset. Select **Done**, then **New walk**.

## Connection map and evidence

| Operator choice | Path | Evidence and limits |
| --- | --- | --- |
| Office Wi-Fi | Phone or laptop → office LAN → GOS → encrypted TCP relay → Field on NOS | Real PC browser opened the M20 login from the published selector. Sign-in, authenticated status, sign-out and rejection checks passed separately over office HTTPS. A physical phone and cold startup need confirmation. |
| Robot hotspot | Phone or G20 → M20 hotspot → AOS gateway → NOS | Used for live mapping. The gateway rule was present and Field accepted the gateway address with the renewed certificate. A fresh end-to-end hotspot test after renewal remains open. |
| Direct | Reachable device → NOS | Works only when the device has a route to the navigation computer. The backend served HTTPS successfully. |
| Custom | Operator-selected private IPv4 address | Field must accept that host and its certificate must cover it. Typing an IP cannot configure the robot. |

Use [the selector](web/home.html) for the presets in this checkout. [Its script](web/home.js) remembers the last opened IP and up to eight custom entries in this browser. It migrates a previously saved address. Opening an IP is not proof of successful login. The [service worker](web/offline.js) caches the launcher only. Open it online once and wait for **Connection page available offline**.

- **NOS** runs `robot360-field.service`, owns the Field session and serves HTTPS. **AOS** hosts the robot Wi-Fi gateway and is the navigation protocol endpoint. **GOS** carries the TP-Link Archer T2UB Nano USB Wi-Fi/Bluetooth adapter. GOS is the office SSH entry point. On the configured PC, `ssh m20-gos`, `ssh m20-nos` and `ssh m20-aos` were verified. Other machines need setup. Verify the board by interface and address before maintenance.
- GOS joins the office LAN with a restricted profile. Office access permits SSH and Field HTTPS from the intended subnet. The robot's normal routes and DNS were preserved. The office address is a DHCP lease. A router reservation has not been confirmed. If it changes, check the relay listener, firewall, certificate, allowed hosts, launcher and SSH configuration together.
- The GOS driver is specific to the tested vendor kernel. A stock driver failed despite a matching release string. A rebuilt module passed dual-band scanning, then automatic reload with a guarded persistent rule. Factory files remain intact. Do not copy it to another board or kernel. The next normal cold boot still needs verification. Driver binaries, relay configuration, credentials and private trust material are outside this repository.
- Field uses a private certificate for all three configured addresses. Only the setup PC's current user was confirmed to trust the renewed CA. The recorded server certificate expires **21 December 2027 UTC**. Other clients need verified provisioning. Use the team's private office guide for fingerprints and recovery. Avoid entering credentials after any certificate warning.

## Install or update Field on the team's M20

On a laptop on the office Wi-Fi with the `m20-gos` and `m20-nos` shortcuts, double-click **Install Field on robot.cmd** in the top folder of this repository. Park the robot first, make sure no route is running on the controller, and put the X5 next to it.

1. The first time on a PC, it creates a login key in `robot360-field-install` in your user folder and asks for the robot password for each computer. The key and password never go into Git.
2. It copies the new Field from GitHub to the robot. Until the new Field is on `main`, it comes from its own branch. The window shows which version it uses.
3. It asks for the robot password once on NOS and once on GOS. On NOS it refuses while a recording, a mapping walk or a Field route is running. It cannot see a route started on the controller.
4. It backs up the current version to `/var/backups/field-before-install-…` and installs the new one. If the new one does not answer, the old one goes back by itself. The window shows the command to go back later.
5. On GOS it installs the X5 helper, wakes the X5 and records about 10 seconds as a test.

Run it with `--copy-only` to copy and check the files without installing anything. The full install ran on the team's M20 on 22 December 2026.

## Installed M20 service

On the team's M20, start with `systemctl status robot360-field`. The service runs as the dedicated non-login account `robot360-field` using its own Node.js runtime under `/opt/robot360-field`. The private address lives in `/etc/robot360-field.conf`. The service account's home is `/var/lib/robot360-field`. The private configuration and journal are under `.robot360-field` there. Never publish this directory.

- Use a trusted transfer for the public certificate `local-ca.pem`. Check its fingerprint over the trusted SSH connection before installing it as a CA on the operator device. Keep operator credentials private. Never copy the server key. The optional [certificate script](host/issue-local.py) accepts one or more private IPv4 addresses (e.g. `10.21.31.106 10.21.41.1`) and discards its signing key after issuing one server certificate. Set `FIELD_ALT_ADDRESS=10.21.41.1` in `/etc/robot360-field.conf` when forwarding from the AOS Wi-Fi gateway (`robot360-field-gateway.service` on `10.21.41.1`). A new address or certificate renewal requires distributing the updated public trust certificate.
- The [service](host/robot360-field.service) uses the root-owned [M20 adapter](host/robot360-field-map) at `/usr/local/sbin/robot360-field-map`. The [sudo rule](host/robot360-field.sudoers) also allows the root-owned [file and path helper](host/robot360-field-tools) at `/usr/local/sbin/robot360-field-tools`. This firmware starts a transient systemd unit and returns. The adapter checks the unit and fresh active map directory, monitors the same invocation and refuses to stop a different one. It suppresses the desktop visualization with the vendor's headless option. Always confirm readiness on the controller. A running process alone cannot prove mapping quality.
- The [LiDAR helper](host/robot360-lidar) is optional. Without `/usr/local/sbin/robot360-lidar` and its [rule](host/robot360-lidar.sudoers) in `/etc/sudoers.d`, the live view offers the cameras only.
- The AI in the live view is optional. `FIELD_AI=<address>:<port>` in `/etc/robot360-field.conf` names the detection program on another computer of the robot. Field asks it for one camera at a time (`GET /live?camera=front`) and sends nothing else. The program looks at a camera only while Field keeps that connection open. Without this setting, or with a mistake in it, the live view shows no AI and the rest of Field works. Field takes whole JPEG pictures of up to 4 million pixels, and lets go of a program for 30 seconds when it sends something else or too much.
- Before maintenance, verify there is no live walk. To disable the web service, run `sudo systemctl disable --now robot360-field`. To restore it, run `sudo systemctl enable --now robot360-field`. Neither command finishes a mapping walk. Check the manufacturer's recovery procedure before the first trial.

## Preparing another M20

Use MobaXterm SFTP or SCP to stage the archive in a new directory under the operator's home on the **navigation computer**. Confirm the host identity and compare the transfer checksum. Keep the directory structure intact. Do not unpack over an existing installation or inside the vendor map directory. No services or startup files are installed by extraction.

Start with `sh field/inspect.sh` in the extracted folder. It reads platform and tool availability and checks directory access. It uses neither sudo nor drmap. If the host is unsuitable, leave the bundle inactive and review options with the manufacturer. Do not replace the vendor runtime.

Before any live operation, verify all of the following on the specific robot.

- Vendor approval for an onboard service, adequate resources, a supported Node.js 22+ runtime and a non-root service account.
- A private network address reachable from the G20 and phone without disrupting the manufacturer's controller. Allow access only on the trusted local network. Keep the onboard service off public tunnels, forwarding and cloud deployments.
- Read access to the maps directory, the active map link and the grid and cloud files. Verify the absolute, root-owned drmap executable and the manufacturer's preferred noninteractive launch environment. Check whether start streams the expected confirmation without a terminal. Confirm that stop can run independently while start remains open.
- Review both root-owned helpers and validate their sudo policy with `visudo`. Field runs them through `sudo -n`. Verify systemd, Python 3, ROS 2 Foxy, the vendor DDS profile, FFmpeg and local account authentication. The web process must remain unprivileged.
- Create `/var/opt/robot/data/robot360-field` and its `tracks` subdirectory under root ownership. Give the Field service write access to the `cameras` subdirectory and read access to completed paths. Keep `camera.json` private in the service configuration directory with local RTSP URLs under `front` and `rear`. Verify sufficient storage before recording. The optional private `route-links.json` associates older Wizard bags with verified maps. Never guess an association by date.
- Confirm no other operator, desktop session, recorder or mapping process is active. Field serializes its own requests only. The vendor stop operation is global and cannot distinguish another operator's walk.

## Configure only after host review

1. Create the private `~/.robot360-field` directory as the approved service account. For the team's configuration, set `FIELD_LOGIN=robot` in `/etc/robot360-field.conf`. This uses local `su` to verify the fixed Linux account `user` without starting an interactive shell. If this setting is omitted, run `node field/run.mjs --init` once as the service account and keep the generated pairing code private.
2. Provide `cert.pem` and `key.pem` under that same directory. Use a certificate trusted by the operator devices with the chosen private IP in its subject alternative names. Keep the directory private (0700) and key and pairing file owner-only (0600). Resolve any trust error before pairing.
3. Set `FIELD_ADDRESS` to that private IPv4 address and `FIELD_DRMAP` to the verified, root-owned adapter for the installed firmware. Run `node field/run.mjs --inspect` from the extracted folder. This reads prerequisites without running mapping commands. It cannot validate sudo policy, browser trust or behavior on hardware.
4. After approval, use a supervised onboard process independent of the SSH terminal for `node field/run.mjs --live`. Use a single instance. Keep it running for the whole walk. Do not run it in a terminal that will close during a walk. Review the supplied systemd unit and account paths for each host.
5. Open `https://<FIELD_ADDRESS>:8388/` and pair. The first device to pair is in control. Browser authorization lasts up to 12 hours. Unpair after use. In code mode, anyone who retains the pairing code can pair again. To revoke a lost code, retire the old code and initialize a replacement with Field stopped after verifying that no walk is active.
6. With the robot stationary, test pairing, walk details and **Check connection** only. It reads the map inventory. It does not prove start and stop permissions. Agree on the manual recovery process before the first supervised mapping trial.

## Continue on another device

A run belongs to the robot, not to the screen that started it.

- **Watch:** Sign in on the other device. It shows **Only watching** while another device is in control. It can open the live run, the map, the cameras, saved runs and files. It has no buttons that start, move, save or delete anything, and the robot refuses such a request from it, including **Soft E-stop**. The only exception is **Stop route**: every signed-in device can stop a route with one tap, without taking control. The run notes that another device stopped it. A recording without a route can only be ended by the device in control.
- **Watch code:** On the device in control, **Let someone watch** at the bottom of the home screen makes a code of eight letters and digits. Whoever types it instead of the password can watch and stop a route. That device can never take control, also not when no device is in control. The code works until it is replaced or turned off. Both sign out everyone who used it.
- **Take control:** Tap **Take control**, read what the robot is doing and confirm. The robot carries on. The first device stays signed in and can now only watch. It says when that happened. If control changed hands while you were reading, nothing happens and you look again.
- **Who is in control:** Signing in never takes control from another device. If nobody is in control, the next sign-in gets it, unless **Only watch on this device** is ticked. When the device in control signs out, no other device gets control by itself. A device whose battery died keeps control until someone else takes it or 12 hours pass.
- **Pick up a run:** The run that is going on, or the last unfinished one, is at the top with **Open**. Take control to continue it.
- **Lost connection:** An open screen stays, with a warning and the time of the robot's last answer. It carries on by itself when the connection returns. If you tap **Stop** without a connection, a red message says that the robot may not have received it. This device keeps sending it until the robot answers, also after you close the screen. If somebody has started another run in the meantime, that run goes on and the screen asks you to tap **Stop** again. Use the controller to stop the robot at once.
- **One run:** Starting a new run while the last one is unfinished offers **Continue the unfinished run** first. A screen that is out of date cannot start, continue or finish a run. **Stop** is never refused.
- **After signing out:** Stop also works for a day after you unpair or the 12 hours end, while a route runs. It stays on the sign-in screen and needs no password. Everything else needs a new sign-in. If the robot may still be walking after a stop, the sign-in screen says so. After that day the button disappears, and the screen says to use the controller.
- **After a Field restart:** Every device stays signed in and the same one stays in control, so **Stop** works without a password. Field stops the robot first, and the run is shown as not finished.

`node test/field-devices.mjs` runs this handover on a simulated robot, with and without a route. It has not been tried with a real controller and phone.

## Field operation and recovery

- Keep the robot stationary until **Building map** appears. Use the existing controller for movement. If the page goes offline, stop moving and check the robot. A browser disconnect does not issue Stop. Reopening the same page reads the host session. Never infer the robot's actual state from a stale display.
- **Start mapping** changes the active map immediately on the team's M20 and can interrupt localization. Record the previous active map first. **Stop mapping** finishes the walk and saves the result. Allow time for final processing. Field checks that the map is new for the chosen prefix and the grid metadata, grid image and point cloud are nonempty and stable across two reads. Confirm the active map on the controller before collecting it separately. No desktop session is created.
- After verification, the paired browser automatically shows the new floor plan. It reads the saved grid from that exact walk, even after reloading. There is no live drawing during the walk. **New walk** clears the preview without deleting any map. Keep the page open until you have reviewed it.
- Field streams the saved `occ_grid.pgm` (binary P5, max value 255, up to 4 GiB of pixels) into a preview up to 2,048 pixels per side. The whole extent is represented at reduced detail. The original stays unchanged. Very large files can take several seconds on first open. If the preview fails, use **Retry preview** and check access and format. Do not repeat Stop. File size and grid integrity cannot establish whether the robot tracked the whole walk correctly.
- After a service restart, an unfinished journal requires **Reconnect to session** and **Check result**. No command is replayed. Do not assume the mapping process survived a host restart. Only retry Stop if the operator has confirmed that this same walk is still running. **Leave session** abandons verification without stopping anything. Use it only after independently verifying that mapping has stopped.
- If a command fails or confirmation is lost, follow the manufacturer's manual mapping procedure with the operator present. Retain the journal in the private configuration directory until the result is understood. Do not run another capture workflow in parallel.

## Publishing the connection page

Run `node field/web/build.mjs` from the root. Inspect the files in `field/web/dist` before using `wrangler deploy --config field/web/wrangler.jsonc`. Only publish the static connection page to the dedicated Field Worker. Keep the M20 bundle, certificates, pairing codes and maps outside that directory. The public viewer demo is a separate deployment.

## Connection tests on real devices

Check the existing browser first. Test the office network and the hotspot without internet on a phone and the G20. On Android repeat with mobile data enabled. Record device, OS, network, certificate trust and whether the private sign-in page opens. One operator previously had to disable mobile data. Opening the launcher alone does not verify the connection.

If the team takes up the [native companion proposal](../VISION.md#should-we-build-a-flutter-app), verify WebView routing separately from native requests. Keep credentials on the trusted private page. Never bypass a certificate error. Handle cancellation, release network requests on disconnect and read the current state on reconnect. Never replay an uncertain control command.

## Development checks

From the full repository, run `node --test test/field.test.mjs test/field-routes.test.mjs test/field-runs.test.mjs test/field-live.test.mjs test/field-live-ai.test.mjs test/mapping.test.mjs` with OpenSSL available, then `node test/field-browser.mjs`, `node test/field-live-browser.mjs`, `node test/field-live-ai-browser.mjs` and `node test/field-view-browser.mjs` with Playwright and Edge on Windows. No hardware required. Transfer the Field runtime files as a set. Include all top-level `field/*.js` modules alongside the server modules, HTML and CSS. The server reads each listed asset on startup. Include this guide, the practice launcher, `workshop/capture/mapping.mjs`, `workshop/lib/bag.mjs`, `workshop/lib/robotproto.mjs` and `workshop/lib/navlog.mjs` when preparing a transfer. Never include credentials, the private configuration directory or the shared workspace.
