# Processing and playback timing

## Find the slowest stage

Run **Process** as usual. The terminal identifies the longest stage. Open **QA report → Processing time before report creation** for the elapsed time of each completed stage and the list of reused steps. Compare the same visit and cache state. A rerun that reused the 4K video is a different workload from a new encode.

The session's `work/performance.json` also covers report creation and any Site rebuild. It lists the frame and point counts, raw file sizes, verification results and timed operations. Each encode, decode and publish operation is listed under the stage it started in. Adding it to the stage time would count it twice. The robot camera copies of a new visit start with the stitch and can run on into later stages. Elapsed time includes waiting for external tools. CPU time and peak resident memory cover the Node process only. These figures do not measure the GPU, FFmpeg memory or SDK CPU usage.

Stitch alone writes `work/performance-stitch.json`. A caught error writes a separate file with the suffix `-failed.json`. Waiting for a Studio export uses `-waiting.json`. These files describe the latest attempt of each kind. A forced termination may leave no new report. Check the start time and QA verdict. Completing processing does not guarantee passing QA.

For raw imports, `node app.mjs stage FOLDER` prints source hashing, copy, destination verification, total time, bytes reused and bytes written. Copy throughput includes time spent comparing existing blocks. The standalone `import` command prints total time on stderr. Neither changes the transfer checks.

## Check the viewer

Expand **ⓘ → Playback timing**. The figures stay in this page until reload.

- Preview and video times start at page navigation and end at the first WebGL draw of each picture. A dash means the event has not occurred. Fast opens may skip the preview.
- A jump runs from submitting the target to drawing the matching frame. Replaced requests do not contribute a completed jump.
- The 95th percentile (p95) uses up to 300 recent samples for each metric. Draw gaps count changes of video frame during visible playback. Pausing, seeking, changing speed or hiding the tab resets the interval.
- Dropped and total frames are browser video counters. Draw timing measures submission to WebGL, not physical presentation on the display.

For a useful field comparison, use the same copied visit, screen size and playback speed. Record the browser, power mode, hardware acceleration, Drive availability and whether Performance mode is enabled. Use the targets below as proposals until both operator PCs are measured.

## Operator PC checks

Compare the same copied visit before and after each change. Record browser, hardware acceleration, power mode, viewport and whether the media is already local. Separate first open, warm reopen, date switch, Wi-Fi and outside access. Use the normal front and rear cameras, LiDAR and a visit with real notes. Record the selected run, frame and viewing direction after every jump.

| Task | Proposed acceptance target on the operator PC |
|---|---|
| Open a local run ten times, including a shared timestamp | Show a labelled preview within 250 ms when available and the correct 4K picture within 1 s on at least nine attempts. Never flash frame zero on a targeted link. |
| Play 60 seconds at 1× with the map visible and pan during playback | Under 1% video frame drops, no freeze over 100 ms and p95 draw gap under 50 ms for 30 fps footage. Check 2× and 4× separately. |
| Make 30 timeline, map and floor jumps, including rapid reversals | Final request wins every time. Aim for p95 under 300 ms from release to correct picture on local media. Count stale frames independently. |
| Switch dates and check inspection evidence | Keep the same map rules, 3 m navigation allowance and 0.5 m Compare warning. Verify note anchors, measurements, stop IDs, camera offsets and exported pictures at the start, a turn and the end. |

## Linked playback and jumps, 22 December 2026

Two made-up 10-minute visits of the same route at different speeds, 3840 × 1920 at 30 fps and 42 Mbit/s. Every picture carried its own frame number, read back from the drawn texture. The machine had four CPU cores and no graphics card, so 4K shows how a PC that can't keep up behaves. A 960 × 480 copy of the same visits shows a PC that can. Each figure is from one or two 10-second runs, so read small differences as noise. "Before" is the refactored viewer without these changes.

| Measurement | Before | After |
|---|---|---|
| Compare, 4K: jumps that left the old picture on the screen | 8 of 8 | 0 of 8 |
| Compare on `main`, 960 × 480: the same | 5 of 12 | 0 of 12 |
| Another date, 4K, 10 s of linked play: time the second visit spent jumping instead of playing | 10.2 s | 0 to 0.9 s |
| Another date, 960 × 480: distance between the two places shown, median | 0.3 m | under 0.05 m |
| Another date, 960 × 480: catch-up jumps in 10 s | 6 | 0 |
| Compare, 4K, 10 s of linked play: catch-up jumps | 7 to 11 | 4 to 7 |
| Compare, 4K: distance between the two places shown, median | 0.5 to 0.7 m | 0.5 m, not improved |

- **Floor-plan jumps** in the 360 view: 30 of 30 drew the requested frame. Median 0.5 s and p95 0.74 s here, nearly all of it video decoding. The click handling took about 12 ms. Not changed.
- **Panning**: floor plan, timeline and run info took about 1 ms per picture, also at the end of a 10-minute route. While a 4K video played, copying each picture took about 85 ms without a graphics card. Not changed.
- Two 4K videos at once were too much for this machine at any setting. **Lower resolution** is the way out on such a PC.

### Checks that need a person

Use a copied visit on each operator PC, then a phone. Note the browser, and whether hardware acceleration is on.

1. **Jumps.** In 360, open **ⓘ → Playback timing** and click 30 places on the floor plan. Write down **Last jump p95**. The aim is under 300 ms.
2. **Compare pictures.** Open Compare with Linked on. Click ten places on a timeline, with something recognisable such as a door in view. Both pictures must change every time and show the same place.
3. **Linked play.** Press Play in Compare for one minute, across a stop where one robot waited longer. Do the same in **360 → Split → Another date**. Note any freeze over a second, and any place where the two pictures don't match.
4. **8K stills (PR 39).** Open a visit that has an 8K export. Pause at five places, one after a jump. The badge must change from **4K** to **8K still** each time and the picture must not shift.
5. **Phone.** Repeat 2 and 3 with **Lower resolution** on, then off.

## Verify a reprocess

Process checks the panorama, raw motion and body frame counts for full and cut runs. It verifies new videos and preview JPEGs before publishing them. A missing numbered preview causes regeneration on a normal rerun. Cached previews are checked by name and count, without rereading every image from Drive.

The QA report compares the previous and new track when a previous track exists. It separates timing, path and heading, camera, landmarks, map metadata and media references. A changed route cut or calibration can legitimately change these fields. The comparison does not alter or reposition existing notes.

For a deeper check, retain an independent copy before reprocessing. From the repository root run the following command on the two session folders containing `viewer`.

```sh
node tools/compare-sessions.mjs "OLD_SESSION" "NEW_SESSION"
```

The command reads track data without executing it, checks master frame offset, size and rate, and compares the remaining files under `viewer/data` and `viewer/media` with streaming SHA-256. These include the map, point cloud, videos, previews, saved per-run annotations, snapshots and measurements. Any missing, added or changed file produces a nonzero exit. A different encoding can change a file hash even when the video looks identical. Site-wide issues and snapshots, browser-only notes, raw recordings, report formatting and absolute installation paths are outside this comparison.

## Where the time goes

One real walk on the gaming PC (Ryzen 7 7800X3D and RTX 4070 SUPER, 150.8 s recorded, 87.3 s route, 23 Dec 2026). Each figure is one run, so read small differences as noise.

| Stage | Before | Now |
|---|---:|---:|
| Stitch at 4K and decode it | 57.9 s | 53.5 s |
| 4K playback copy | 99.1 s, made twice | 18.0 s |
| Movement and body tracking | 59.6 s, done twice | 16.1 s |
| Front and rear camera copies | 21.6 s | 19.3 s |
| Camera position | 61.7 s | 8.7 s |
| Heading check and edge alignment | 51.7 s | 5.1 s |
| Whole run | 361 s | 125 s |

The clocks are measured on small streams first, so the route is cut once. The graphics card encodes the 4K copy. On 20 seconds of a real walk it took 3.5 s where the processor took 10.7 s, at 47.0 and 45.6 MB and a VMAF score of 97.3 and 96.5. Without an NVIDIA card, or if it fails, the processor makes the copy. Heading checks, body tracking and the camera fit run on all cores, a few frames at a time, so their memory does not grow with the length of the walk.

### The same sums with less work

The gyro match, body tracking, camera fit, heading check and edge alignment do the same sums in fewer steps. Measured on a cloud computer with 4 cores and made-up recordings, one run each:

| Step | Before | Now |
|---|---:|---:|
| Gyro match, hour-long walk | 22 s | 4 s |
| Body tracking, 3 minutes of video | 23 s | 4.4 s |
| Camera fit | 75 s | 23 s |
| Heading check and edge alignment | 15 s | 7 s |

Two made-up visits, one with one X5 file and one with two, gave the same videos and data files byte for byte, apart from times and folder names. `test/sums.test.mjs` compares the new sums with the plain ones. The body sums run in WebAssembly. Its source is `workshop/lib/bodysums.wat`.

### Reading the stitched video once

A new export used to be decoded in full to check it and again to read the movement, and the 4K copy was decoded after it was made. Now one read does both:

- The check of a new export also writes the small movement and robot body streams. They stay in the temp folder until the clocks are measured. If the disk has too little room for them beside the stitch, or anything about them is unclear, Process reads the movement later, as before.
- When a walk has several X5 files, each stitched file is checked while the next one is stitched. The joined export is not decoded again if it holds exactly the checked packets and the same decoder setup. Otherwise all of it is decoded. The log says which.
- FFmpeg decodes the 4K copy while it is encoded. The file on the disk then only has to hold the same packets. If that fails, it is decoded as before.

A damaged stitched file stops the stitch of the next one and is named in the error. Stitched files that are good stay for the next try. `test/read-once.test.mjs` covers these cases with a script in the place of the Insta360 stitcher.

### Copying the robot cameras during the stitch

The copies of the robot's front and rear cameras need the frame rate of the 360 video, not its pictures. So Process makes them on the processor, at a low priority, while the graphics card stitches. The movement in the X5's previews is read then too. If the export is already there, the copies start right after it is found.

- A copy that the viewer already shows is only replaced in its own stage, after the stitch, the clocks and the 4K copy. A run that fails before that leaves the old viewer as it was.
- If something cannot be made ahead, the log names it and its own stage tries again.
- When a run fails, everything that is still running ends with it.

`test/cameras-ahead.test.mjs` covers these rules.

The whole of Process on two made-up visits, on a cloud computer with 4 cores and no graphics card, 23 December 2026. A script that waits 40 s for each file took the place of the stitcher. One run each:

| Visit | Before | Faster sums and one read | With the camera copies ahead |
|---|---:|---:|---:|
| One X5 file | 196 s | 167 s | 158 s |
| Two X5 files | 256 s | 205 s | 204 s |

The cloud computer makes the 4K copy on the processor, so little is left over for work beside it.

### All three on the gaming PC

The same real walk as at the top of this section, on copies, 24 December 2026, with the real Insta360 stitcher and the graphics card. Two runs of each version, in the order before, now, now, before. The figures are averages, and the two runs of a version were within 1.5 s of each other.

| Stage | Before | Now |
|---|---:|---:|
| Stitch at 4K and decode it | 53.6 s | 65.8 s |
| 4K playback copy | 18.2 s | 15.1 s |
| Movement and body tracking | 10.9 s | 1.4 s |
| Front and rear camera copies | 20.0 s | 0.1 s, made during the stitch |
| Camera position | 13.1 s | 6.6 s |
| Heading check and edge alignment | 5.2 s | 3.9 s |
| Whole run | 125.2 s | 96.9 s |

All videos, pictures and the robot track were identical in the four runs. Only times, folder paths and viewer program files that had changed between the two versions differed. Process itself needed 0.9 GB of memory at most instead of 2.1 GB. The PC was in use during these runs. Three runs the evening before, with nobody at the PC, gave 126.4 s before, and 96.6 s and 96.1 s now.

The stitcher does slow down when other work runs beside it:

| Stitcher, 150.8 s of video | Time |
|---|---:|
| Alone, average of two | 45.3 s |
| Robot camera copies running beside it all the time | 74.1 s |
| The same, and the check of a finished file | 77.3 s |
| Two stitchers at once, until both were done | 68.2 s |

So the camera copies made ahead save 20 s and cost the stitch about 12 s. Stitching two X5 files at once would take a quarter less time than one after the other. Process does not do that yet.

### A walk of an hour

The same walk was repeated 24 times in two X5 files of 30 minutes (12 GB each, 86,832 frames), with a robot clock that drifts by 0.14 s. Other tests ran at the same time, so the times are upper bounds.

| Stage | Time |
|---|---:|
| Stitch both files, join and decode them | 27.5 min |
| 4K playback copy | 11.9 min |
| Movement and body tracking | 6.3 min |
| Front and rear camera copies | 7.3 min |
| Heading check and edge alignment | 3.2 min |
| Everything else | 2 to 4 min |
| Whole run | about 60 min |

Insta360's stitcher takes the longest, about 10 minutes for each file, and its speed is outside this code. Memory did not grow with time: the stitcher stayed near 1.05 GB, ffmpeg under 1.03 GB and Node under 2.2 GB. The temporary folder needs up to three times the size of the X5 files. The finished visit holds about 24 GB more than its recordings, which Google Drive then uploads: a 13.7 GB export, an 8.3 GB 4K copy and 1.7 GB of camera copies. Every repeat matched the short walk: position 0 cm apart in the middle case and 18 cm at most, heading within 1.4°, and the same camera height.

The first run of this walk found two faults that a short walk hides. The body tracker lost the robot when the light changed and never found it again. The camera position was measured on frames that all showed the same place. Both are fixed, and `test/performance.test.mjs` and `test/x5-recording.test.mjs` cover them.

## Repeat the synthetic checks

```sh
node --test test/performance.test.mjs
node tools/bench-processing.mjs
```

To compare tracking against the prior implementation, pass the path to a trusted copy of `workshop/lib/bodyshift.mjs` from [0e54a8c](https://github.com/Zephiz/Robot360/blob/0e54a8c218c9ed5b59b645c2df26cdf48e2abf15/workshop/lib/bodyshift.mjs) as the final benchmark argument. The benchmark imports that module, alternates method order and checks the outputs. It removes its own disposable test data.

| Local medians over three trials, Node 24 on Linux | Earlier method | Updated method |
| --- | ---: | ---: |
| Decode and verify previews from a 3-second 3840 × 1920, 30 fps clip | 579 ms | 330 ms |
| Track 180 generated 960 × 120 gray frames, including file reads | 4,445 ms | 2,961 ms |

Both preview paths decoded all video frames and checked all JPEGs. The bytes matched. Both tracking paths produced identical results. The matcher uses the same shifts and upper median as before. Byte histograms replace per-pixel sorting. The raw reader uses blocks of at most 8 MiB at production sizes. The histogram and result arrays use additional memory. A 20-minute, 30 fps body band still needs about 4.15 GB of disk space. It is in the temp folder and is deleted after use. Multiple sequential passes trade disk reads for lower peak memory. Long visits and the licensed stitcher still need measurements on the operator PCs.

## Synthetic viewer results

The viewer starts the Site video request early, projects the selected visit’s prepared preview and waits for the requested video frame before starting a jump transition. Dragging the timeline previews adjacent moments and commits one seek on release. Hidden cameras wait until selected. Notes, measurements and the cloud viewer share one point buffer. Existing visits retain the original turn calculation. New processing saves the turn fit so the viewer can calculate only the smoothed directions it needs.

[Browser checks](https://github.com/Zephiz/Robot360/actions/runs/49429365139) exercised delayed video, shared and date links, scrubbing and rapid reversals. The [4K check](https://github.com/Zephiz/Robot360/actions/runs/49429499733) used this [temporary probe](https://github.com/Zephiz/Robot360/blob/9f7a46da427602fcfb5b9553da264f9f21400547/test/profile-360.test.mjs) on the updated viewer with the long synthetic route. All 64 seeks drew the requested frame. Across initial display, rotation, zoom, enlargement and reset, mean absolute channel differences between cached and direct map renders stayed below 0.05 on a 0–255 scale.

| Median across four runs per track format | Existing track | With saved turn fit |
|---|---:|---:|
| First projected preview draw | 409 ms | 325 ms |
| First 4K draw | 1,119 ms | 586 ms |
| Stabilization setup | 105 ms | 20 ms |
| Median HUD update | 0.65 ms | 0.75 ms |

The second column of timings used a supplied turn fit for the synthetic curve. The existing track ran first on both cold browsers. These are WebGL submissions, including the projected preview, so the earlier flat image paint times are a different measurement. The software renderer still managed only 5–7.5 draws per second. These runs do not establish smooth playback on the operator PCs.

The original and indexed search selected the same floor and map frames at 720 points on looping routes. On the 20-minute route, 240 floor queries took about 10 ms after a 4 ms build, compared with 182 ms for the full scan in the same local Node test. The original and lazy stabilization outputs also matched at every frame of those routes.

**Optional Performance mode.** In a [second trial](https://github.com/Zephiz/Robot360/actions/runs/49430021393) with the same 4K source, scaling the projected image to 60% of each dimension during motion increased average draws per second from 8.1 to 9.7 on one runner and from 5.95 to 7.2 on the other. Each runner tested each setting twice, in opposite orders. This is a separate comparison within that trial. Changing the video texture upload method alone had little benefit. The [temporary test](https://github.com/Zephiz/Robot360/blob/cc77453cfc9d761086d9f21b7620a8fd437c5062/test/profile-360.test.mjs) used a device pixel ratio of one. Performance mode is off by default. It reduces screen detail in motion and keeps the same source, decoding workload, paused rendering and exports.

## Standalone reader and tracking benchmarks

Local measurements used Windows x64, Ryzen 7 4800HS, 16 logical CPUs, approximately 15.4 GiB RAM, Node 26.14, npm 11.21.3, FFmpeg and FFprobe 9.0.2. They cover synthetic inputs. Maxima below are observed maxima, not population percentiles.

| Experiment | Earlier behavior | Result and cost |
|---|---|---|
| Track interpolation, 20 minutes at 30 fps, 6,000 poses and 120,000 IMU samples | Restarting the keyframe search every frame took 182.14 ms median, 242.12 ms maximum. | A forward cursor took 19.13 ms median, 28.35 ms maximum across 11 alternating runs. The entire serialized output matched every time. Paired Node peak RSS was 202,080 KiB. Requires ordered times. Retained. |
| Matching 150 positions against 36,000 frames | A full scan took 111.64 ms in the clean Windows run. | Grid construction took 4.12 ms and queries 2.55 ms. Results matched the scan. One batch only. Extra memory for cell lists and a possible full scan in one crowded cell. Retained for continuous playback. |
| Capture recovery | Earlier work protected individual file replacements. Site stop detection had no independent import receipt or per-stop image set. | One visible capture after a killed copy, damaged prefix and lost reply. Receipts, stills and a second copy require disk space and extra reads. |
| New 4K path | No equivalent verified library operation in the original. | 3840×1920 H.264, 300 frames, 67,955,511 bytes, one hold. Five fresh imports took 3,005 ms median and 3,081 ms maximum. Verified duplicates took 177 ms median and 195 ms maximum. Peak importer RSS 121,744 KiB excludes FFmpeg processes. |
| Browser reload | No matched timing for the former viewer. | Five warm Edge reloads to playable video plus the correct missing-position indicator took 153 ms median, 200 ms maximum on a 512×256, 80-frame fixture. This excludes first sample generation. |

Run `npm run bench` for the generated track and lookup comparison. To compare an authorized earlier build, run `node tools/bench.mjs PATH_TO_TRUSTED_COPY_OF_lib/track.mjs` with that module’s dependencies beside it. The script dynamically imports the supplied code. It warms each implementation, alternates order, hashes results outside timing and reports the process peak. The provisional 500 ms limits are coarse regression alarms. A speedup in geometry does not measure total stitching speed.

To reproduce the 4K probe, create an empty folder and generate `pano.mp4` there.

```sh
ffmpeg -f lavfi -i testsrc2=size=3840x1920:rate=30:duration=10 -an -g 15 -preset ultrafast -crf 20 -pix_fmt yuv420p -c:v libx264 -movflags +faststart pano.mp4
node -e "require('node:fs').writeFileSync('poses.json',JSON.stringify({version:1,poses:Array.from({length:101},(_,i)=>[i/10,Math.min(i,60)/10,5,0,0])}))"
```

Use a fresh `R360_HOME` for each run. Time `ingest` from `core/store.mjs` after acquiring `lock`, call `verify` and repeat `ingest` on the same input. The browser timings are emitted by `npm run test:browser`. Use the numbers as a local cost model. Field laptop playback, variable light, thermal throttling, real lens seams and site accuracy require separate checks.
