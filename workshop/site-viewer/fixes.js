/* global ST */
// Known problems and what to do about them. Under every failed result the wizard shows a "Try this" line from here and,
// where it is safe, a button that does the fix. The first entries that match the result text win (most specific first).
// Fixed list, no guessing: it works offline on site, and each new problem we meet gets one entry here.
//   g:     kind of problem: only the first match of each kind is shown
//   test:  regular expression, matched against the result's headline and its details
//   boxes: optional, only for these result boxes (ready, x5ready, run, bag, cams, x5start, discard, session, export, notes,
//          copy, process, alert)
//   try:   what to do, in plain words (HTML allowed). A function gets the result text, for a refusal that says it itself
//   fix:   optional [label, code] for a button; code runs in the page (this = the button). Fix buttons only check things,
//          open a step or start a recording part: never robot motion, never a delete.
const FIXES = [
  // ---- robot connection ----
  { g: 'robot', test: /Host key verification failed|HOST IDENTIFICATION HAS CHANGED/i,
    try: () => { const login = ST.login || 'ssh user@robot-address'; return 'No password was sent. Do one of these:<br> <b>With internet:</b> on a PC that works with this robot, press <b>Update & restart</b>, then <b>Check robot</b>. Let Drive sync, then try again here.<br> <b>Next to the robot, on its own Wi-Fi</b> (also when it is new or was installed again): in PowerShell run <code>ssh-keygen -R ' + login.split('@').pop() + '</code>, then <code>' + login + '</code>, and answer <code>yes</code>.'; } },
  { g: 'robot', test: /Robot not reachable yet: nothing stopped/i,
    try: 'Nothing is lost: the robot and the X5 keep recording. Wait until the top bar shows <b>robot connected</b> (walk to the robot if it stays away), then press <b>Stop all recording</b> again.' },
  { g: 'robot', test: /Robot not reachable|robot did not answer|Robot not reachable yet/i,
    try: 'Put this computer on the robot Wi-Fi (CA9B_NO…) and stand within sight of the robot, then press it again. If Windows asked about Node.js and the firewall, allow it.',
    fix: ['Check robot', 'doReady(this)'] },
  { g: 'robot', test: /ssh: .*(timed out|refused|No route|unreachable|Could not resolve)|Connection (timed out|refused)/i,
    try: 'The robot did not answer. Put this computer on the robot Wi-Fi and press it again; if the robot was just switched on, give it two minutes.',
    fix: ['Check robot', 'doReady(this)'] },
  { g: 'loc', test: /localisation (is )?lost|localisation LOST/i,
    try: 'Relocalise the robot on the controller (set its position on the map where it stands), then press <b>Check robot</b> again. Don\'t start the route while it is lost.',
    fix: ['Check robot', 'doReady(this)'] },
  { g: 'map', test: /not the map this floor used before/i,
    try: 'If this floor was mapped again, carry on: the new map is remembered when the run starts. If not, load this floor\'s usual map on the controller, then press <b>Check robot</b>.',
    fix: ['Check robot', 'doReady(this)'] },
  // ---- map a floor and the map library ----
  { g: 'map', test: /is not finished yet \(no grid or point cloud\)|no map named .* on the robot yet/i,
    try: 'Return to Map the floor. Check whether mapping is still running before pressing Stop mapping. If the result is uncertain, use Check result. For a manual SSH run, wait for the end message and verify the site and floor in the map name.' },
  { g: 'map', test: /never written over/i,
    try: 'The library already has a different map under the same name. Nothing was changed. Look at both folders in your workspace\'s <code>maps</code> folder before doing anything; ask before renaming or removing one.' },
  { g: 'map', test: /not a complete map|cut short|copy of .* does not match/i,
    try: 'The map in the session is incomplete (the copy from the robot was interrupted?). Collect the files copies it again from the robot when the map folder in the session is moved aside; ask before deleting anything.',
    fix: ['Go to Collect', "goStep('collect')"] },
  { g: 'space', test: /Not enough space on the robot/i,
    try: 'Copy the last run\'s files off the robot first (<b>Collect the files</b>: robot copies are deleted only after a checked copy). Set-aside attempts in ~/robot360_cams/discarded and ~/robot360_bags/discarded can also go: ask before deleting them.',
    fix: ['Go to Collect', "goStep('collect')"] },

  // ---- X5 ----
  { g: 'x5', test: /X5 did NOT start/i,
    try: 'The robot is already recording: don\'t stop it. Press record on the X5 itself, or start only the X5 here.',
    fix: ['Start the X5 only', "doX5(this,'start')"] },
  { g: 'x5', test: /busy with another X5 command/i,
    try: 'Another X5 command still has this computer on the X5 Wi-Fi. Wait half a minute, then press it again.' },
  { g: 'ble', test: /Python with bleak not found/i,
    try: 'Bluetooth control is not set up on this computer, so the X5 goes over its Wi-Fi (slower). To set it up: install Python 3.12, run <code>python -m pip install bleak</code>, reopen the wizard (README, New laptop setup).' },
  { g: 'robotconf', test: /No robot (host|protocolHost|password)|camera URL in robot\.local\.json/i,
    try: 'This computer cannot find the robot settings file. Put <code>robot.local.json</code> (with <code>host</code>, <code>protocolHost</code>, <code>user</code>, <code>password</code> and <code>cameras</code>) in your workspace\'s <code>Tools\\Robot360</code> folder, let Drive sync, then try again.' },
  { g: 'x5', test: /No X5 Wi-Fi details/i,
    try: 'This computer has no X5 Wi-Fi password file. Put <code>x5.local.json</code> (the X5 Wi-Fi name and password) in your workspace\'s <code>Tools\\Robot360</code> folder, let Drive sync, then reopen the wizard.' },
  { g: 'x5', test: /already recording, or card full/i,
    try: 'Look at the X5 screen: if it is already recording, leave it. If the card is full, copy the old clips off it first (card reader), then clear it on the camera.',
    fix: ['Ask the X5 again', "doX5(this,'check','x5ready')"] },
  { g: 'x5', test: /not found over Bluetooth|Could not join "X5|X5 not reached|not reached over Bluetooth|X5: FAILED|is the X5 on with Wi-Fi/i,
    try: 'Wake the X5 (press its power button) and close the Insta360 phone app (the X5 takes one Bluetooth client). Still not found: switch its Wi-Fi on (swipe down, Settings, Wi-Fi). In a hurry: press record on the camera itself and carry on; the files are matched by time.',
    fix: ['Ask the X5 again', "doX5(this,'status','x5ready')"] },
  { g: 'x5', test: /battery and card not read/i,
    try: 'The X5 answered over Bluetooth, but its Wi-Fi was not reached, so battery and card are unknown. Look at the battery on the X5 screen, or press Check X5 again.',
    fix: ['Check X5 again', "doX5(this,'check','x5ready')"] },
  { g: 'x5', test: /other files of this X5 recording are not on the card/i,
    try: 'They were deleted, or this is not the X5 card of this walk. Put the right card in the X5 or in a card reader and check again, or go on with the part that is here.',
    fix: ['Go to Collect', "goStep('collect')"] },
  { g: 'x5', test: /is not on the X5 card/i,
    try: 'The clip is not on the card the wizard expected: put the X5 card in a card reader, and the clip is matched by its time.',
    fix: ['Go to Collect', "goStep('collect')"] },

  // ---- recording parts ----
  { g: 'parts', test: /is still recording session/i,
    try: 'Open that session under <b>Continue</b> and press <b>Stop all recording</b> there. Then start this run.' },
  { g: 'parts', test: /Could not stop everything, so nothing was discarded/i,
    try: 'Press <b>Is it recording?</b> to see which part still runs, stop that part on its row (One part at a time), then try again.',
    fix: ['Is it recording?', "doRun(this,'runStatus','run')"] },
  { g: 'parts', test: /POSE RECORDING: FAILED|ROBOT CAMERAS: FAILED|Failed: (path|robot cameras)/i,
    try: 'Press <b>Is it recording?</b> to see which part is off, then press Start on that part\'s row (One part at a time). If it fails twice, copy the Details into the chat.',
    fix: ['Is it recording?', "doRun(this,'runStatus','run')"] },
  { g: 'parts', test: /path off|front off|rear off|X5 off/i, boxes: ['run'],
    try: 'A part is not recording. If the run is on, start that part on its row (One part at a time); if the run is over, this is expected.' },

  { g: 'session', test: /is not in this wizard's data folder/i,
    try: 'The session is in another folder than the shared workspace this wizard uses. Move the session folder into your shared workspace\'s <code>sessions</code> folder in File Explorer, then pick it again. If the wizard is pointing at the wrong workspace, press <b>Quit</b>, drop your shared workspace folder onto <code>Robot360.cmd</code>, and open it again.',
    fix: ['Go to step 1', 'go(0)'] },

  { g: 'update', test: /Update failed, nothing was changed/i,
    try: 'Usually no internet, or a file changed on this computer is also in the update. Get on a Wi-Fi with internet and press <b>Update &amp; restart</b> again. If it says a local file would be overwritten, that file was edited on this computer and the update changes it too: commit that edit (or check with the team before discarding it), then press <b>Update &amp; restart</b> again. Local edits to other files never block the update.' },

  { g: 'node', test: /needs node:sqlite|Reading the robot's path recording .* needs Node\.js/i,
    try: 'This computer has an older Node.js. Click <b>Update &amp; restart</b> at the top (Node 22.5–22.12 is supported automatically), or upgrade Node with <code>winget upgrade OpenJS.NodeJS.LTS</code> and reopen <code>Robot360.cmd</code>.' },
  // ---- Stitch step (Stitch the 360 video) ----
  { g: 'sdk', boxes: ['stitch'], test: /Insta360 SDK \(MediaSDKTest\.exe\) was not found|INSTA360_MEDIASDK is set to/i,
    try: 'Put the licensed Insta360 SDK in your workspace\'s <code>Tools\\Insta360_SDK</code> folder (or set <code>INSTA360_MEDIASDK</code>), then reopen <code>Robot360.cmd</code>. Or put the full-length Studio export in the <code>export</code> folder.',
    fix: ['Stitch again', 'doStitch(this)'] },
  { g: 'sdk', boxes: ['stitch'], test: /Could not unzip|unzipped, but it holds no|has no MediaSDK-/i,
    try: 'The SDK zip on Google Drive could not be unpacked: usually Drive has not finished downloading it. Wait until the Drive icon shows it is up to date, then stitch again. If it keeps failing, the zip on Drive is damaged: put a fresh copy there.',
    fix: ['Stitch again', 'doStitch(this)'] },
  { g: 'file', boxes: ['stitch'], test: /No X5 video in this session/i,
    try: 'The X5 clip has not been copied into this session yet. Collect it first (card reader, or over the X5 Wi-Fi), then stitch. Or check that the right session is picked.',
    fix: ['Go to Collect', "goStep('collect')"] },
  { g: 'disk', boxes: ['stitch'], test: /Not enough free space to stitch|ENOSPC|no space left|disk (is )?full|not enough space/i,
    try: 'This computer\'s disk is too full to stitch (nothing was saved). Free the space it names: empty the Recycle Bin, delete old exports and big downloads, ' +
      'or if another drive (e.g. D:) has room, press <b>Change temp folder</b> beside Free space in the Process step and pick a folder there, ' +
      'or in Google Drive (taskbar icon, settings) switch My Drive to <b>Stream files</b> so Drive keeps less on this disk. Then press <b>Stitch the 360 video</b> again.',
    fix: ['Stitch again', 'doStitch(this)'] },
  { g: 'stitchrun', boxes: ['stitch'], test: /exit code (3221225734|-1073741818)/,
    try: 'Windows could not load the stitcher from Google Drive (it was not downloaded to this computer yet). In File Explorer, right-click your workspace\'s <code>Tools\\Insta360_SDK</code> folder, choose <b>Offline access</b>, <b>Available offline</b>, wait until it is downloaded, then stitch again.',
    fix: ['Stitch again', 'doStitch(this)'] },
  { g: 'stitchrun', boxes: ['stitch'], test: /Insta360 stitcher failed|Could not start .*MediaSDKTest/i,
    try: 'The stitcher stopped (its last lines are above). The usual causes: the X5 file is cut short or still syncing (see the checks in the Process step), ' +
      'the disk is full (it needs about as much free space as the X5 file), or the graphics driver is out of date. Fix what applies and stitch again. If it fails the same way twice, copy the lines above into the chat.',
    fix: ['Stitch again', 'doStitch(this,true)'] },
  { g: 'file', boxes: ['stitch'], test: /does not decode cleanly/i,
    try: 'The stitched video came out damaged. Stitch it again: it is made again from the X5 original, which is never changed.',
    fix: ['Stitch again', 'doStitch(this,true)'] },
  { g: 'stitchrun', boxes: ['stitch'], test: /Stopped before it finished/i,
    try: 'Press <b>Stitch the 360 video</b> to start it again; keep the wizard window open until it says Stitched and checked.',
    fix: ['Stitch again', 'doStitch(this)'] },

  // ---- session files (Check files, step 5) ----
  { g: 'file', test: /session\.json: can't be read|session\.json can't be read/i,
    try: 'Something in <code>session.json</code> is typed wrong. Write paths with <code>/</code> or <code>\\\\</code>, for example <code>D:/X5/VID_1.insv</code>, and keep the quotes and commas. Then press <b>Re-check</b> in the Process step.',
    fix: ['Re-check', "goStep('process');runChecks(true)"] },
  { g: 'file', test: /session\.json inputs\.\w+ (not found|has no)|the path in session\.json leads nowhere/i,
    try: 'This session names a file that is not there. Put it back or correct its path in <code>session.json</code>, then press <b>Check again</b> in the Process step. It also says what Process can do without it.',
    fix: ['Check again', "goStep('process');runChecks(true)"] },
  { g: 'file', test: /ffprobe not found/i,
    try: 'ffmpeg is missing on this computer: run <code>winget install Gyan.FFmpeg</code>, then close and reopen the wizard.' },
  { g: 'file', test: /empty file \(0 bytes\)|still copying|still downloading/i,
    try: 'Google Drive may still be bringing this file to this computer (look at the Drive icon in the taskbar). When it has finished, press <b>Re-check</b> in the Process step. If it stays bad, copy it in again from where it was recorded.',
    fix: ['Re-check', 'runChecks(true)'] },
  { g: 'file', test: /does not decode|damaged/i,
    try: 'The file is cut short or damaged. Take it out of the session folder and copy it in again from where it was recorded (X5 card, robot or controller), then press <b>Re-check</b> in the Process step. Keep the original until the copy checks out.',
    fix: ['Go to Collect', "goStep('collect')"] },
  { g: 'file', test: /files of this X5 recording are missing/i,
    try: 'The X5 starts a new file every 30 minutes, and not all files of this walk are here. Put the X5 card in a card reader (or keep the X5 near this computer), then open <b>Collect the files</b>: it copies the others. If they are gone, you can still process the part that is here.',
    fix: ['Go to Collect', "goStep('collect')"] },
  { g: 'file', test: /much shorter than the path recording/i,
    try: 'This video stopped long before the path recording ended, or it is a different clip. Check the camera was recording the whole route; if the right clip is elsewhere, put it in this session folder instead.' },
  { g: 'file', test: /not copied from the X5 card|copy the clip from the X5 card|copied together with the X5 clip/i,
    try: 'Put the X5 card in a card reader (or keep the X5 near this computer: it downloads over the X5 Wi-Fi), then open <b>Collect the files</b>: it finds the clip by its time.',
    fix: ['Go to Collect', "goStep('collect')"] },
  { g: 'file', test: /not copied from the robot|copy the map again|copy it again from the robot/i,
    try: 'Put this computer on the robot Wi-Fi and open <b>Collect the files</b>: it copies the map, the path recording and the robot camera videos by itself.',
    fix: ['Go to Collect', "goStep('collect')"] },
  { g: 'file', test: /from the controller \(ShareMe\)/i,
    try: 'On the controller, send the front camera recording to this computer with ShareMe (it lands in Downloads), then open <b>Collect the files</b>.',
    fix: ['Go to Collect', "goStep('collect')"] },

  // ---- sessions and the data folder ----
  { g: 'session', test: /Set the data folder|Not a folder on this computer/i,
    try: 'Point this computer at your shared workspace folder (containing <code>sessions</code>, <code>sites</code> and <code>feedback</code>) in Google Drive, or drop it onto <code>Robot360.cmd</code>.',
    fix: ['Pick the folder', 'setDataRoot()'] },
  { g: 'session', test: /Pick (a|the) session first|No such session/i,
    try: 'Start this run in step 1, or pick today\'s session there.',
    fix: ['Go to step 1', 'go(0)'] },
  { g: 'session', test: /The site name ".*" can't be used/i, try: 'Correct the site in step 1, then press Start this run.', fix: ['Go to step 1', 'go(0)'] },
  { g: 'session', test: /Type a short name/i, try: 'Type a short name for the run in step 1, then press Start this run.', fix: ['Go to step 1', 'go(0)'] },
  { g: 'session', test: /was made on .*not today/i, try: 'Start a new session for today in step 1, unless you really mean to add to that old one.', fix: ['Go to step 1', 'go(0)'] },

  // ---- processing laptop ----
  { g: 'laptop', test: /ffmpeg.*not found|'ffmpeg' is not recognized|spawn ffmpeg ENOENT|spawn ffprobe ENOENT/i,
    try: 'ffmpeg is missing on this computer: run <code>winget install Gyan.FFmpeg</code>, then close and reopen the wizard.' },
  { g: 'laptop', test: /needs Node\.js 22\.13 or newer/i,
    try: 'The map is fine: this computer\'s Node.js is too old to read the robot\'s path recording. In a Command Prompt run <code>winget upgrade OpenJS.NodeJS.LTS</code> (or install the LTS from nodejs.org), close and reopen the wizard, then press <b>Process</b> again. Nothing needs recording again.' },
  { g: 'disk', test: /ENOSPC|no space left/i,
    try: 'A disk of this computer is full (the error names it). Free space there (empty the Recycle Bin, move old exports off), or if another drive (e.g. D:) has room, ' +
      'press <b>Change temp folder</b> beside Free space in the checks above and pick a folder there; if Google Drive\'s cache is the full one, move it in Google Drive: Settings, Preferences, gear, Local cached files directory. Then press Process again.' },
  { g: 'export', test: /Export not found|export: not found/i,
    try: 'Stitch the 360 video first (the Stitch step), then press it again.',
    fix: ['Go to Stitch', "goStep('stitch')"] },
];
const tryText = (f, text) => typeof f.try === 'function' ? f.try(String(text || '')) : f.try;
// shown for a failure that is not in the list
const FIX_UNKNOWN = 'Not a known problem yet. Open Details and press it once more. If it fails again, copy the Details into the chat so it gets added here.';

function fixesFor(text, box) {
  const t = String(text || '');
  const seen = new Set();     // one hint per kind of problem (g), at most two
  return FIXES.filter(f => (!f.boxes || f.boxes.includes(box)) && f.test.test(t) && !seen.has(f.g) && seen.add(f.g)).slice(0, 2);
}
// the "Try this" block under a failed result (cls bad or warn)
function fixHtml(text, box) {
  const m = fixesFor(text, box);
  const rows = m.length ? m.map((f, i) => `<div>${tryText(f, text)}${f.fix ? ` <button type="button" class="b" onclick="${f.fix[1].replace(/"/g, '&quot;')}">${f.fix[0]}</button>` : ''}</div>`).join('') : `<div>${FIX_UNKNOWN}</div>`;
  return `<div class="fix"><b>Try this</b>${rows}</div>`;
}
// plain text for alert() boxes
function fixText(text, box) { const m = fixesFor(text, box); return m.length ? '\n\nTry this: ' + m.map(f => tryText(f, text).replace(/<[^>]+>/g, '')).join('\n') : ''; }
