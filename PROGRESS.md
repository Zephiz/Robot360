# Acceptance status

The integrated Wizard supports field preparation and shared site review. Device connections require the private operator kit. Keep the original capture environment available until the bench checks pass.

| Area | Acceptance check | Evidence or remaining step |
|---|---|---|
| Ready locally | Default Site, 360, Compare, Report and preparation Wizard | Browser checks cover stop jumps, linked stills, reveal, timing, edit conflicts and offline report images. |
| Ready locally | Copy indexed inspections while preserving local records | Interrupted import, retry, source isolation, no overwrite and content verification. |
| Ready locally | Export per-session stop pictures | Wizard creates full-sized JPEGs and a hash index for reached stops. Missing stops have a record without a photograph. |
| Ready locally | Clip start time and frame counts | Encode and decode test with a nonzero first input frame. Historical inspections remain unchanged. |
| Field check | Confirm spatial alignment and accuracy | Check the map version, route endpoints, camera offsets and a physical reference length before sign-off. |
| Ready locally | Start without a device, visit a stop, see a change between visits | Standalone training service bay and return visit exercised in Edge |
| Ready locally | Copy a processed session without running its scripts | Legacy synthetic rooms, malformed input tests and browser preview |
| Ready locally | One complete capture after a crash, corruption of partial data and loss of reply | Child process exit, retry, full video comparison, SHA-256 verify, persisted stop index |
| Ready locally | Missing positions and stale replies cannot claim a current location | Gap display, seam, ordered times, stale ID, interrupted loopback robot and synthetic odometry tests |
| Ready locally | Notes survive reload, close and reopen, archive and restore | Browser journey and revision conflict tests |
| Ready locally | Refuse external browser writes and competing imports | Origin, outside-link, path, lock and simultaneous request tests |
| Ready locally | Validate raw copy, lidar, route cut and track math | File receipts, malformed PCD, LAS readback, clock zone fixture, equivalence benchmark |
| Partly verified | Advanced viewer, measurement, site reports and IFC | Viewer and site loaded. Synthetic edge, map and comment suites passed. Verify a known physical length and an authorized IFC on the same floor. |
| Partly verified | Raw X5 through stitch, camera calibration, bags and QA | Individual readers and synthetic cases exercised. Process one complete authorized run including a matched untrimmed export. Review drift, start, end, dropped frames and mount height. |
| Field check | Freshly recorded M20 Pro and X5 session | Keep the vendor controller and existing capture workflow. Check navigation timestamps, device IDs, disconnects, recording stop acknowledgements and retrieval on the bench. |
| Field check | Large or long runs on operator hardware | Measure a full shift, low battery, cold disk, GPU frame drops, retention and power interruption with disposable data. Keep original media. |
| Checked in isolation | Integrated Wizard, team feedback, guest access, restart and quit | Two test servers shared a folder. Phone links used loopback, the outside transport was simulated, and update used a disposable Git remote. |
| Field check | Camera recording, Drive propagation, real phone and outside delivery | Test the existing hardware kit, both synced computers and a trusted phone before field use. |
| Outside this release | Autonomous dispatch | Operator-controlled movement only. |

The next acceptance run is a **copied**, authorized raw session. Run `node app.mjs plan PATH` and follow [From raw recordings](docs/field.md#from-raw-recordings). Confirm pose alignment at two known landmarks, stop frames and the last point before any field cutover.
