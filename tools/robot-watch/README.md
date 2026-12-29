# Robot watch

An experiment. It watches the robot's front camera, finds people, vehicles and helmets, and shows alerts on a phone page. It is view only: nothing in it can move or stop the robot, and it sends nothing to navigation, movement or Field.

**Status:** runs in Docker on a PC with a recording and made-up scenes in place of the camera. This program has not run on the robot. Its detector and decision model have, in a [speed test](#speeds-measured-on-the-robot). It is not a safety device.

```
camera or recording → detector → helmet check → fixed rules → alerts with photo and clip → phone page
                          └→ plain sentences → decision model → notes only
```

## Files that are not in GitHub

Recordings show people and client sites, so they stay in the team's shared folder. Models and programs are too big.

| Put it in | What | Where from |
| --- | --- | --- |
| `camera/front.mp4` | A recording of the front camera, H.264 or H.265 | The team's shared folder |
| `models/ppyoloe_plus_l.onnx` | Detector, Apache 2.0 | [PaddleDetection](https://github.com/PaddlePaddle/PaddleDetection), exported to ONNX with three output sizes |
| `models/helmet_r18_416.onnx` | Helmet model, Apache 2.0 | [StatsGary/rtdetr-v2-r18-hard-hat](https://huggingface.co/StatsGary/rtdetr-v2-r18-hard-hat), exported to ONNX at 416 × 416 |
| `models/Kev-0.8B-Q8_0.gguf` | Decision model, Apache 2.0 | [ggml-org/Kev-0.8B-GGUF](https://huggingface.co/ggml-org/Kev-0.8B-GGUF) |
| `decide/bin/llama-server-amd64` and `-arm64` | llama.cpp v1.2.0 | `decide/build-llama.sh` makes the arm64 one. The amd64 one is an ordinary static build |
| `models/ppyoloe_plus_l_640_int8_rk3588.rknn` | Detector for the robot's AI chip, robot only | Converted from the same model with rknn-toolkit2 2.3.2 |
| `lib/librknnrt.so` | Library of the AI chip, version 2.3.2, robot only | [airockchip/rknn-toolkit2](https://github.com/airockchip/rknn-toolkit2) |

The team has them ready in the folder `robot-ai-compute/docker-chain`, except the decision model, which the link gives.

## Run it on a PC

Write your own access code (at least 6 letters or numbers) in a file called `.env` in this folder:

```
WATCH_CODE=your-own-code
```

Then start it with `docker compose up --build`, open `http://this-computer:8080` on a phone in the same network and enter the code. The page isn't encrypted, so use it only on a Wi-Fi network that you trust.

## What gives an alert

| Alert | Level | Who decides |
| --- | --- | --- |
| Person or vehicle close in front | Now | Fixed rule |
| Vehicle coming closer: it grows so fast in the picture that it is here within 3 seconds, also when the robot walks up to a parked one | Now | Fixed rule |
| Camera can't see: dark, too bright, covered, blurred, late or no picture, or the checks have stopped | Now | Fixed rule |
| Check the camera: the picture doesn't change, or part of it is covered | Look | Fixed rule |
| Person or vehicle close at the side, animal in view | Look | Fixed rule |
| Close person without a helmet | Look | Fixed rule on the helmet model |
| Vehicle and people together, a group has gathered | AI note | Decision model, sure two times in a row |

The big line on the page always shows what is true now. The list gets one entry for each event. When the same thing comes back within 15 seconds (5 for Now), it counts as the same event. The decision model can only add notes. When it stops, the rules go on. Limits and questions are in `config.json`.

Photos and clips show people. The oldest are deleted when the space is used up (`keep_mb`). To delete them all, for example before the robot leaves a client's site, run `docker compose down -v`.

## An answer for Field, off by default

`GET /ask` on port 8091 tells Field what the camera sees, for example `{"answer":"slower","name":"3f9c0a1be2d4","picture":1234,"age_ms":180}`. It is an answer, never a command: Field asks just before it sends a point and decides by itself. Only fixed rules make the answer, never the decision model.

| Answer | Meaning |
| --- | --- |
| `slower` | A person or vehicle is ahead or close, three checks in a row |
| `wait` | A person is close, three checks in a row |
| `none` | Nothing to say, or the camera can't see. It never means that the way is free |

`name` is new at each start and `picture` goes up with each checked picture, so Field can tell when an answer is old. To turn it on, set `"on": true` under `ask` in the config, list who may ask in `only_from`, and open the port in the compose file. It is meant for the pretend robot only until it has been tried and approved.

Field refuses an answer that is more than 1 second old, so `age_ms` should stay under about 700. It is no protection from vehicles: `slower` came only 1 to 2 seconds before a car, and Field acts only at the next point.

## What it can't do

- It doesn't know safety vests, cones, tools, fire, smoke or site equipment.
- "Close" is judged from the size in the picture. It is not a measured distance, and somebody who sits looks further away.
- Helmets are only checked on close people, and it takes a moment. Until then the page says "not clear yet".
- Small, far or half-hidden people are sometimes missed.
- The delay inside the camera itself isn't known. The program only notices when pictures get later than they were.
- When it checks fewer than about 2 pictures a second, fast people and vehicles can pass between two checks. The page shows the number.

## On the robot

`compose.robot.yml` and `config.robot.json` are written for the robot's computer for our own programs. Their settings follow the speed test below, but the program itself is **not tried there yet**. The detector runs there on the AI chip as an INT8 `.rknn` file. Build the images on a PC and copy them over:

```
docker buildx build --platform linux/arm64 -t robot-watch-guard:arm64 --load guard
docker buildx build --platform linux/arm64 -t robot-watch-decide:arm64 --load decide
docker buildx build --platform linux/arm64 --build-arg CHIP=1 -t robot-watch-watch:arm64 --load watch
```

- The robot's own addresses, the access code and one group number go in a file called `.env`, which Git ignores. The top of `compose.robot.yml` lists them. The team's `docker-chain/robot.env` has the two addresses. The other three values must be filled in.
- `guard` holds the network. The program can reach the camera's video and the decision model, and nothing else on the robot or outside it. Phones can reach the page, and only Field can reach the answer.
- When the checks stop for 30 seconds, the program starts again by itself.
- After each restart of the robot's computer, run `docker compose -f compose.robot.yml up -d` again and look at the page. Docker doesn't try again when the Wi-Fi address comes late, and older versions sometimes leave `watch` off.
- Before the first start, check four things there: `docker version` says 20.10.10 or newer, `docker info` names the cgroup driver (see `cpu_shares` in the compose file), `cat /proc/device-tree/compatible` names the RK3588, and the robot's network filter lets phones reach port 8080.

| Setting | Why |
| --- | --- |
| Video is decoded on processor cores 0 to 3, the detector uses core 5, the helmet check core 4, the decision model cores 6 and 7 | On the detector's core, decoding made the detector slower. The robot's own programs share cores 0 to 3, so `cpu_shares` is there to let them go first (see the compose file) |
| The detector always takes the newest picture | A fixed picture rate held pictures back |
| PP-YOLOE+ L on one AI core | The most accurate one that stays under 0.2 seconds. With X, 95 of 100 checks took up to 0.24 seconds on the front camera |
| The models load one after another (`load_gap_s`, and a wait of 20 seconds for the decision model) | Three large detectors that loaded in the same moment held up the robot's LiDAR program for almost a second. So also start the program only while the robot stands |
| 3 GB of memory for the decision model | It used 2.0 GB there |

### Speeds measured on the robot

29 December 2026, robot parked in the office. Small test programs ran the same detector and a decision model at the same time, together with a second detector on the rear camera, a small third one, a stand-in for the helmet check, the live LiDAR view and both camera streams.

| What | Result |
| --- | --- |
| PP-YOLOE+ L, front camera | 9.8 checks a second, 95 of 100 done within 0.16 seconds of the decoded picture |
| PP-YOLOE+ L, rear camera, on a second AI core | 8.6 checks a second, 95 of 100 within 0.19 seconds |
| Decision model, two questions | 3 seconds with Kev, 4 seconds with d1-Omni-2B |
| Hottest | 61 °C, steady after 3 minutes |
| Harm to the robot's programs | No network data lost. The LiDAR program waited 4 ms a second for the processor instead of 0.5, and 68 ms in its worst second. The test programs ran at low priority, which Docker doesn't do by itself |

The detector rows and the temperature are from a run of 5 minutes with d1-Omni-2B. Kev ran beside the same detector at a fixed 8 pictures a second, in shorter runs. The longest run was 15 minutes, with the bigger detector X.

- Kev stays the decision model. It is faster and its licence has no limit on company size. d1-Omni-2B was right more often in made-up scenes (91% against 85%) and fits too, but it is free for companies only below 10 million US dollars of yearly revenue.
- With 3 seconds for an answer, 5 seconds of rest and two sure answers in a row, an AI note comes up to about 25 seconds after it became true. The fixed rules don't wait for it.
- This program watches the front camera only. The test shows that the rear one fits too, as a second program on its own AI core. Three detectors that shared one loaded model crashed.

### Still not measured

- This program on the robot: resizing, Python, the rules, the page and the real helmet check come on top of the times above. Open `http://address:8080/health` and look at `checks_a_second` and `age_ms`, the age of the newest checked picture.
- The whole delay from the scene to the alert, with the camera and the network in it.
- Walking, a route, recording or mapping while it runs, and whether navigation stays comfortable then. Also what happens when the program starts again by itself during a walk and loads its models.
- An hour in the sun or in a hot room, and the battery.
- People at known distances, in poor light or partly hidden, and a real car.
- The decision model with real detections.
- How long the LiDAR program waits beside this program. It must not be much longer than 4 ms a second.
- Whether the newer FFmpeg in the image reads the robot's camera as well as the robot's own FFmpeg did in the test.
- Whether everything comes back after the robot's computer starts again.
- Whether the AI chip works from inside Docker. The test ran outside it. If it fails, `watch` says so in its log and starts again and again.

## Checks

- `python3 test_rules.py` checks the fixed rules, how people and vehicles are followed, and how late pictures are noticed. It needs OpenCV and NumPy, but no camera and no models.
- `python3 quiz_decision_model.py <port> <name> <scenes> w` asks a running decision model questions about made-up scenes and counts the right answers.
