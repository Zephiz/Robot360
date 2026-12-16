# Opening and moving through a 360° inspection

15 December 2026 · Exploratory study of the Site viewer at [6fa1e81](https://github.com/Zephiz/Robot360/tree/6fa1e81b5df5f35c680ab8a43b5e2dfe357f6298). The original study below describes the viewer before the changes. All tests used disposable sessions.

## Implementation check on 15 December

The viewer now starts the Site video request early, projects the selected visit’s prepared preview and waits for the requested video frame before starting a jump transition. Dragging the timeline previews adjacent moments and commits one seek on release. Hidden cameras wait until selected. Notes, measurements and the cloud viewer share one point buffer. Existing visits retain the original turn calculation. New processing saves the turn fit so the viewer can calculate only the smoothed directions it needs.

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

## Original exploration

**Keep 4K as the default.** Start by showing the destination sooner, keeping the previous picture stable during a jump and caching the static parts of the map and timeline. These changes can help existing visits without requiring operators to reprocess their footage. Test a smaller playback copy separately on machines that still drop frames.

## Opening a visit

[The viewer](../workshop/viewer-template/index.html) loads `track.js`, smooths the entire route, sets up WebGL and resolves the initial position before assigning the panorama source. A loading label is present, but the panorama has no picture until a usable video frame or still arrives. The server already supports byte ranges and ETags. [Processing](../workshop/process-session.mjs) already produces a fast-start MP4 with a 15-frame keyframe interval and 768 × 384 previews at one-second intervals.

I compared the current opening with two test versions. One puts the video source directly on the video element for a normal frame-zero open. The other also displays a labelled 640 × 400 view generated from the first frame while 4K loads.

| Frame-zero opening | Preview paint | First 4K draw | Preview paint with a 600 ms media delay | First 4K draw with that delay |
|---|---:|---:|---:|---:|
| Current viewer | — | 999 ms | — | 1,228 ms |
| Start video early | — | 638 ms | — | 1,132 ms |
| Start early and show preview | 154 ms | 747 ms | 128 ms | 1,088 ms |

Starting early moved the median video request start from 359 ms to 29 ms on immediate delivery. The preview adds a little work but gives visible feedback much sooner. Prefer a ready preview when one exists and never wait for it to start video.

These are medians of six openings per cell, three per runner. The delay applies only to the first video request. Preview paint comes from Chrome Element Timing. All 36 trials opened frame zero at 3840 × 1920. The current viewer ran first in each fresh browser, so cold startup may exaggerate its cost. Excluding the first trial on each runner, the median time to the first 4K draw in the current viewer was 978 ms. Date links, nonzero timestamps and orientation matching still need their own trials.

**Proposed behavior**

1. On an ordinary open, start fetching the correct video alongside the track. On a date switch or shared link, resolve the destination first. Use the same resolver for startup and [the run panel](../workshop/site-viewer/run-panel.js), including stop preference and the existing map and distance checks. An early frame-zero request on a deep link can waste work and show the wrong place.
2. Use a small preview from the selected run, projected toward the requested heading. Label it **Preview** until the exact frame is drawn. If the matching image is missing, keep the controls and loading status visible and continue directly to video. Skip expensive on-demand image extraction on the opening path.
3. Keep notes, measurements and exports tied to the confirmed frame. On a failed load, identify the visit and offer Retry. During a date switch, distinguish the previous visit from the requested one until the new picture is ready.
4. Start the visible robot camera after the panorama and defer the hidden one until selected. [Notes](../workshop/viewer-template/notes.js) currently fetches the point cloud and converts it to floats on startup. Schedule that work after the first picture, share it where possible, and keep spatial tools pending until the geometry is ready. Never silently change a spatial note to a time-only note because the cloud is still loading.

## Playback and panning

The viewer already uploads video on frame callbacks and precomputes the blue floor ribbon. The remaining map and timeline work is separate. `updateHud()` runs on new video frames, drag events and inertial movement. A 36,000-frame route with 6,000 keyframes can redraw 12,000 full-path vertices, the travelled section, 6,000 map dots and 6,000 timeline marks on each update.

| Browser experiment | First video draw | HUD work per update | Seek to `seeked` | Gap between draws, p95 |
|---|---:|---:|---:|---:|
| Current 4K | 897 ms | 4.25 ms | 268 ms | 183 ms |
| 4K with cached layers | 854 ms | 0.60 ms | 242 ms | 147 ms |
| 1920 × 960 playback | 792 ms | 4.05 ms | 129 ms | 104 ms |
| Smaller video and cached layers | 713 ms | 0.60 ms | 137 ms | 84 ms |

**Caching reduced median HUD work by 86% at full resolution.** This is time inside a JavaScript function, separate from video decode and GPU work. The combined experiment reduced long gaps but still dropped frames in software rendering. The smaller stream traded away fine detail and did not consistently beat the smaller stream alone on seeks.

- Cache the full route layer, keyframe dots and timeline ticks separately, preserving their draw order. Redraw the moving marker, viewing cone, progress and annotations. Rebuild caches on run, map transform, zoom, rotation, resolution or size changes. Test pixel alignment before shipping.
- Combine repeated pointer, inertia and video updates into one render per display frame. A turn while paused should reuse the video texture. Keep the time cursor and heading responsive even when the rest of the overlay is unchanged.
- If hardware testing still shows decoder or texture upload pressure, trial an optional lower-resolution stream during motion. Maintain identical timestamps, frame count, route cut and camera orientation. Restore full detail at the exact frame when paused. Keep evidence exports on the original quality path.

## Timeline, floor jumps and hover

[The floor transition](../workshop/viewer-template/tools.js) starts fading on `seeked` or after 260 ms. Each of the four long-track 4K baseline runs had at least one seek longer than 260 ms, with maxima from 293 to 463 ms. A seek event also does not prove the new texture has been drawn.

I replayed the existing transition function with a simulated clock. With seek completion at 440 ms and the replacement texture at 460 ms, the fade began at 292 ms. With a second jump at 50 ms, an old callback started a fade at 72 ms. These controlled timings demonstrate a possible race. They do not establish how often it occurs on an operator PC.

Keep the previous picture steady. Give each jump an increasing request number and ignore obsolete video callbacks, animation frames, stills and timers. Start the transition only after the requested frame has been uploaded and drawn. Use a timeout to show progress or recovery. During timeline dragging, reuse the existing thumbnails, limit exact seeks and commit the last position on release before resuming playback. Handle pointer cancellation as well.

**Date switching needs a regression check.** In a [Node 22 browser test](https://github.com/Zephiz/Robot360/actions/runs/49352621975/job/151877755752), the mismatch message appeared while the viewer reported frame 20 instead of frame 0. Two earlier runs ([one](https://github.com/Zephiz/Robot360/actions/runs/49341991368/job/151839546793), [two](https://github.com/Zephiz/Robot360/actions/runs/49343095944/job/151843498390)) read frame 0 after an approximate jump was expected to move forward. These assertions sampled viewer state. They cannot establish which picture reached the screen.

[The test](../test/browser.mjs) changes the hash on a live page and checks a message or frame variable. The mismatch path in `arrive()` reports the start without seeking there itself. `seekFrame()` updates the frame variable immediately and video callbacks can update it again. Reproduce both a same-page hash change and a full date navigation. Log the requested frame, presented timestamp, uploaded texture and drawn frame. Check all four after rapid reversals, including a mismatch. A longer sleep in the test would hide the ordering problem.

For floor targeting, the current `nearestFrame()` scans the full track and allocates a distance array per query. In a separate Node 24 experiment, a one-metre spatial index reduced 240 lookups on a 20-minute looping route from **198 ms to 9.9 ms** after an 8.1 ms build. All 720 selected frame IDs across 2-, 20- and 60-minute tracks matched the original, including repeated passes. This measures lookup CPU time only. Preserve the 0.85 m reach, candidate distance tolerance, pass grouping and time tie-breaking. The minimap has different selection rules.

## What to verify on the operator PCs

Compare the same copied visit before and after each change. Record browser, hardware acceleration, power mode, viewport and whether the media is already local. Separate first open, warm reopen, date switch, Wi-Fi and outside access. Use the normal front and rear cameras, LiDAR and a visit with real notes. Record the selected run, frame and viewing direction after every jump.

| Task | Proposed acceptance target on the operator PC |
|---|---|
| Open a local run ten times, including a shared timestamp | Show a labelled preview within 250 ms when available and the correct 4K picture within 1 s on at least nine attempts. Never flash frame zero on a targeted link. |
| Play 60 seconds at 1× with the map visible and pan during playback | Under 1% video frame drops, no freeze over 100 ms and p95 draw gap under 50 ms for 30 fps footage. Check 2× and 4× separately. |
| Make 30 timeline, map and floor jumps, including rapid reversals | Final request wins every time. Aim for p95 under 300 ms from release to correct picture on local media. Count stale frames independently. |
| Switch dates and check inspection evidence | Keep the same map rules, 3 m navigation allowance and 0.5 m Compare warning. Verify note anchors, measurements, stop IDs, camera offsets and exported pictures at the start, a turn and the end. |

## Experiment details

[Playback probe](https://github.com/Zephiz/Robot360/blob/33735cfe3cf1641045dd3699328484111c61e667/test/profile-360.test.mjs) · [Playback checks](https://github.com/Zephiz/Robot360/actions/runs/49351246353) · [Opening probe](https://github.com/Zephiz/Robot360/blob/7c71ff30d9d4b057ab8feae72e67ffa9b9e4efab/test/profile-360.test.mjs) · [Opening checks](https://github.com/Zephiz/Robot360/actions/runs/49351836198)

Each probe ran in a separate branch revision with the actual Site server and viewer. To repeat one, use a disposable checkout at its linked revision, install the locked dependencies with `npm ci --ignore-scripts` and run `node --test test/profile-360.test.mjs` with Chrome and FFmpeg installed. The test-only changes are isolated from normal CI on main.

Chrome ran headless at 1280 × 800 on Linux runners using Node 22 and 24. Playback used SwiftShader software rendering. The eight-second 30 fps H.264 test pattern was decoded end to end. We paired it with 20 minutes of synthetic track data to stress the overlay while staying inside the clip. The fixture excludes cloud data, field recordings, robot camera streams, Drive sync and physical devices. Browser interception disables normal HTTP caching. Absolute timings are specific to this setup.

The playback comparison used two rounds per runner in opposite orders. The table reports medians across four runs per variant. Each run used eight seeks and about 2.8 seconds of playback. Seek ends at the browser event. First draw measures the WebGL command submission, and draw gaps measure the intervals between submissions. Neither measures physical screen presentation. The short-track control used 240 frames and 40 keyframes. Median stabilization cost rose from 6.5 ms on that control to 114 ms on the long baseline. If this remains significant on the field PC, cache the exact stabilization arrays by track content and algorithm version, with a fallback for older visits.
