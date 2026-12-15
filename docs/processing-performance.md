# Processing and playback timing

## Find the slowest stage

Run **Process** as usual. The terminal identifies the longest stage. Open **QA report → Processing time before report creation** for the elapsed time of each completed stage and the list of reused steps. Compare the same visit and cache state. A rerun that reused the 4K video is a different workload from a new encode.

The session's `work/performance.json` also covers report creation and any Site rebuild. It lists the frame and point counts, raw file sizes, verification results and timed operations. Each encode, decode and publish operation is part of its parent stage. Adding it to the stage time would count it twice. Elapsed time includes waiting for external tools. CPU time and peak resident memory cover the Node process only. These figures do not measure the GPU, FFmpeg memory or SDK CPU usage.

Stitch alone writes `work/performance-stitch.json`. A caught error writes a separate file with the suffix `-failed.json`. Waiting for a Studio export and recutting after clock correction use `-waiting.json` and `-recut.json`. These files describe the latest attempt of each kind. A forced termination may leave no new report. Check the start time and QA verdict. Completing processing does not guarantee passing QA.

For raw imports, `node app.mjs stage FOLDER` prints source hashing, copy, destination verification, total time, bytes reused and bytes written. Copy throughput includes time spent comparing existing blocks. The standalone `import` command prints total time on stderr. Neither changes the transfer checks.

## Check the viewer

Expand **ⓘ → Playback timing**. The figures stay in this page until reload.

- Preview and video times start at page navigation and end at the first WebGL draw of each picture. A dash means the event has not occurred. Fast opens may skip the preview.
- A jump runs from submitting the target to drawing the matching frame. Replaced requests do not contribute a completed jump.
- The 95th percentile (p95) uses up to 300 recent samples for each metric. Draw gaps count changes of video frame during visible playback. Pausing, seeking, changing speed or hiding the tab resets the interval.
- Dropped and total frames are browser video counters. Draw timing measures submission to WebGL, not physical presentation on the display.

For a useful field comparison, use the same copied visit, screen size and playback speed. Record the browser, power mode, hardware acceleration, Drive availability and whether Lighter playback is enabled. See the [viewer trials](viewer-performance.md) for the operator PC checks.

## Verify a reprocess

Process checks the panorama, raw motion and body frame counts for full and cut runs. It verifies new videos and preview JPEGs before publishing them. A missing numbered preview causes regeneration on a normal rerun. Cached previews are checked by name and count, without rereading every image from Drive.

The QA report compares the previous and new track when a previous track exists. It separates timing, path and heading, camera, landmarks, map metadata and media references. A changed route cut or calibration can legitimately change these fields. The comparison does not alter or reposition existing notes.

For a deeper check, retain an independent copy before reprocessing. From the repository root run the following command on the two session folders containing `viewer`.

```sh
node tools/compare-sessions.mjs "OLD_SESSION" "NEW_SESSION"
```

The command reads track data without executing it, checks master frame offset, size and rate, and compares the remaining files under `viewer/data` and `viewer/media` with streaming SHA-256. These include the map, point cloud, videos, previews, saved per-run annotations, snapshots and measurements. Any missing, added or changed file produces a nonzero exit. A different encoding can change a file hash even when the video looks identical. Site-wide issues and snapshots, browser-only notes, raw recordings, report formatting and absolute installation paths are outside this comparison.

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

Both preview paths decoded all video frames and checked all JPEGs. The bytes matched. Both tracking paths produced identical results. The matcher uses the same shifts and upper median as before. Byte histograms replace per-pixel sorting. The raw reader uses blocks of at most 8 MiB at production sizes. The histogram and result arrays use additional memory. A 20-minute, 30 fps body band still needs about 4.15 GB of disk space. Multiple sequential passes trade disk reads for lower peak memory. Long visits and the licensed stitcher still need measurements on the operator PCs.
