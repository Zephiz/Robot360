# Robot360 Field · Map a floor

Field is a separate, local browser interface for one operator. The design puts the mapping session on the M20 navigation computer. Once a supported host is configured and running, a phone or G20 can open the same page without a laptop. The desktop Wizard and public demo keep their existing access boundaries.

**Onboard connection verified. Supervised mapping pending.** The team M20 runs Field as a private system service. Pairing and checking the map inventory passed from a PC. The first physical phone and controller checks, a real walk and reboot verification are still pending. The robot controls movement through its existing controller. Field does not drive the robot, record cameras, collect a map into the desktop library or schedule patrols.

## Open Field on your phone or G20

1. While online, open [field.robot360.dev](https://field.robot360.dev/) in your usual browser. Wait for **Connection page available offline** before switching Wi-Fi. If the browser clears saved site data, open the link online again.
2. Once the M20 is configured, join the robot’s Wi-Fi. Enter the private IPv4 address displayed by Field and choose **Open robot**. The address stays in this browser. **Forget address** removes it.
3. The browser opens the robot directly over HTTPS on port 8388. Pair only on that private page. Bookmark it for direct access on robot Wi-Fi.

Cloudflare serves the connection page only. Pairing, mapping and map review run on the M20. The public site cannot reach the robot over the internet. The offline test below is separate from the website.

## Try it safely on this PC

With Node.js 22 or newer, double-click **Field preview.cmd** in the top folder, or run `node field/run.mjs --practice` and open the printed loopback address on that computer. No npm install or robot connection is needed. The amber **Simulation** label stays visible. Close the terminal to end practice.

1. Enter a site and floor, for example **Office** and **L3**. Use the same identifiers as in the desktop Wizard. Choose **Check connection** and review the resulting prefix.
2. Choose **Start mapping** and confirm. Wait for **Building map**. Reload to see the same session.
3. Choose **Stop mapping** and confirm. Wait for **Map verified**. Tap the example floor plan to expand it. Use **+** and **−** to zoom, drag to pan and choose **Fit map** to reset. Select **Done**, then **New walk**.

## Installed M20 service

On the team's M20, start with `systemctl status robot360-field`. The service runs as the dedicated non-login account `robot360-field` using its own Node.js runtime under `/opt/robot360-field`. The private address lives in `/etc/robot360-field.conf`. The service account's home is `/var/lib/robot360-field`. The private configuration and journal are under `.robot360-field` there. Never publish this directory.

- Use a trusted transfer for the public certificate `local-ca.pem`. Check its fingerprint over the trusted SSH connection before installing it as a CA on the operator device. Keep the pairing code private. Never copy the server key. The optional [certificate script](host/issue-local.py) discards its signing key after issuing one server certificate. A new address or certificate renewal requires distributing a new trust certificate.
- The [service](host/robot360-field.service) uses the root-owned [M20 adapter](host/robot360-field-map) at `/usr/local/sbin/robot360-field-map`. Its [sudo rule](host/robot360-field.sudoers) grants that command alone. This firmware starts a transient systemd unit and returns. The adapter checks the unit and fresh active map directory, monitors the same invocation and refuses to stop a different one. It suppresses the desktop visualization with the vendor's headless option. Always confirm readiness on the controller. A running process alone cannot prove mapping quality.
- Before maintenance, verify there is no live walk. To disable the web service, run `sudo systemctl disable --now robot360-field`. To restore it, run `sudo systemctl enable --now robot360-field`. Neither command finishes a mapping walk. Check the manufacturer's recovery procedure before the first trial.

## Preparing another M20

Use MobaXterm SFTP or SCP to stage the archive in a new directory under the operator's home on the **navigation computer**. Confirm the host identity and compare the transfer checksum. Keep the directory structure intact. Do not unpack over an existing installation or inside the vendor map directory. No services or startup files are installed by extraction.

Start with `sh field/inspect.sh` in the extracted folder. It reads platform and tool availability and checks directory access. It uses neither sudo nor drmap. If the host is unsuitable, leave the bundle inactive and review options with the manufacturer. Do not replace the vendor runtime.

Before any live operation, verify all of the following on the specific robot.

- Vendor approval for an onboard service, adequate resources, a supported Node.js 22+ runtime and a non-root service account.
- A private network address reachable from the G20 and phone without disrupting the manufacturer's controller. Allow access only on the trusted local network. Keep the onboard service off public tunnels, forwarding and cloud deployments.
- Read access to the maps directory, the active map link and the grid and cloud files. Verify the absolute, root-owned drmap executable and the manufacturer's preferred noninteractive launch environment. Check whether start streams the expected confirmation without a terminal. Confirm that stop can run independently while start remains open.
- Field uses `sudo -n` with fixed argument lists for the two mapping actions only. Check authorization for **both** before starting. A password prompt, a terminal requirement or missing authorization is a blocker. Do not run the web server as root, grant broad sudo access or place a robot password in the browser or package.
- Confirm no other operator, desktop session, recorder or mapping process is active. Field serializes its own requests only. The vendor stop operation is global and cannot distinguish another operator's walk.

## Configure only after host review

1. Run `node field/run.mjs --init` once as the approved non-root service account. It creates a private pairing code in `~/.robot360-field/pairing`. Save it in a password manager. It is never embedded in the downloadable page.
2. Provide `cert.pem` and `key.pem` under that same directory. Use a certificate trusted by the operator devices with the chosen private IP in its subject alternative names. Keep the directory private (0700) and key and pairing file owner-only (0600). Resolve any trust error before pairing.
3. Set `FIELD_ADDRESS` to that private IPv4 address and `FIELD_DRMAP` to the verified, root-owned adapter for the installed firmware. Run `node field/run.mjs --inspect` from the extracted folder. This reads prerequisites without running mapping commands. It cannot validate sudo policy, browser trust or behavior on hardware.
4. After approval, use a supervised onboard process independent of the SSH terminal for `node field/run.mjs --live`. Use a single instance. Keep it running for the whole walk. Do not run it in a terminal that will close during a walk. Review the supplied systemd unit and account paths for each host.
5. Open `https://<FIELD_ADDRESS>:8388/` and pair. A new pairing replaces the previous operator. Browser authorization lasts up to 12 hours. Unpair after use. Anyone who retains the pairing code can pair again. To revoke a lost code, retire the old code and initialize a replacement with Field stopped after verifying that no walk is active.
6. With the robot stationary, test pairing, site and floor entry and **Check connection** only. It reads the map inventory. It does not prove start and stop permissions. Agree on the manual recovery process before the first supervised mapping trial.

## Field operation and recovery

- Keep the robot stationary until **Building map** appears. Use the existing controller for movement. If the page goes offline, stop moving and check the robot. A browser disconnect does not issue Stop. Reopening the same page reads the host session. Never infer the robot's actual state from a stale display.
- **Start mapping** changes the active map immediately on the team's M20 and can interrupt localization. Record the previous active map first. **Stop mapping** finishes the walk and saves the result. Allow time for final processing. Field checks that the map is new for the chosen prefix and the grid metadata, grid image and point cloud are nonempty and stable across two reads. Confirm the active map on the controller before collecting it separately. No desktop session is created.
- After verification, the paired browser automatically shows the new floor plan. It reads the saved grid from that exact walk, even after reloading. There is no live drawing during the walk. **New walk** clears the preview without deleting any map. Keep the page open until you have reviewed it.
- The preview only reads `occ_grid.pgm` (8-bit binary P5, up to 4,194,304 pixels and 8,192 per side). If it fails, **Retry preview** only reloads the image. Do not repeat Stop. Check access and file format if it still fails. The map stays on the M20. No Cloudflare account, internet connection or transfer to the desktop is needed to view it.
- After a service restart, an unfinished journal requires **Reconnect to session** and **Check result**. No command is replayed. Do not assume the mapping process survived a host restart. Only retry Stop if the operator has confirmed that this same walk is still running. **Leave session** abandons verification without stopping anything. Use it only after independently verifying that mapping has stopped.
- If a command fails or confirmation is lost, follow the manufacturer's manual mapping procedure with the operator present. Retain the journal in the private configuration directory until the result is understood. Do not run another capture workflow in parallel.

## Publishing the connection page

Run `node field/web/build.mjs` from the root. Inspect the files in `field/web/dist` before using `wrangler deploy --config field/web/wrangler.jsonc`. Only publish the static connection page to the dedicated Field Worker. Keep the M20 bundle, certificates, pairing codes and maps outside that directory. The public viewer demo is a separate deployment.

## Development checks

From the full repository, run `node --test test/field.test.mjs test/mapping.test.mjs` with OpenSSL available, then `node test/field-browser.mjs` with Playwright and Edge on Windows. No hardware required. Include only the Field runtime files, this guide, the practice launcher and `workshop/capture/mapping.mjs` when preparing a transfer. Never include credentials, the private configuration directory or the shared workspace.
