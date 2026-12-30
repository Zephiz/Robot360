# Robot watch

An experiment. It watches the robot's front and rear cameras, finds people, vehicles and helmets, and tells Field what it sees: boxes with names, warnings, and a decision ("Nobody close", "Slow down" or "Wait") with how sure it is. Field shows that in its Live view. It is view only: nothing in it can move, slow or stop the robot, it sends no commands to anybody, and it saves no pictures.

**Status:** runs in Docker on a PC with recordings and made-up scenes in place of the cameras. It also ran together with Field's new Live view, which is still a draft, on the [pretend robot](../robot-sim/). This program has not run on the real robot. Its detector and decision model have, in a [speed test](#speeds-measured-on-the-robot). It is not a safety device.

```
front camera → detector → helmet check → fixed rules → boxes and warnings ─┐
rear camera  → detector → helmet check → fixed rules → boxes and warnings ─┼→ Field's Live view
                 both → plain sentences → decision model → one decision ───┘
```

## Files that are not in GitHub

Recordings show people and client sites, so they stay in the team's shared folder. Models and programs are too big.

| Put it in | What | Where from |
| --- | --- | --- |
| `camera/front.mp4` and `camera/rear.mp4` | Recordings of the two cameras, H.264 or H.265 | The team's shared folder |
| `models/ppyoloe_plus_l.onnx` | Detector, Apache 2.0 | [PaddleDetection](https://github.com/PaddlePaddle/PaddleDetection), exported to ONNX with three output sizes |
| `models/helmet_r18_416.onnx` | Helmet model, Apache 2.0 | [StatsGary/rtdetr-v2-r18-hard-hat](https://huggingface.co/StatsGary/rtdetr-v2-r18-hard-hat), exported to ONNX at 416 × 416 |
| `models/d1-Omni-2B-Q4_0.gguf` | Decision model. Free for companies below 10 million US dollars of yearly revenue | [LiquidAI/d1-Omni-2B-GGUF](https://huggingface.co/LiquidAI/d1-Omni-2B-GGUF) |
| `decide/bin/llama-server-amd64` and `-arm64` | llama.cpp v1.2.0 | `decide/build-llama.sh` makes the arm64 one. The amd64 one is an ordinary static build |
| `models/ppyoloe_plus_l_640_int8_rk3588.rknn` | Detector for the robot's AI chip, robot only | Converted from the same model with rknn-toolkit2 2.3.2 |
| `lib/librknnrt.so` | Library of the AI chip, version 2.3.2, robot only | [airockchip/rknn-toolkit2](https://github.com/airockchip/rknn-toolkit2) |

The team has them ready in the folder `robot-ai-compute/docker-chain`. There the decision model lies in three parts: `cat d1-Omni-2B-Q4_0.gguf.part* > d1-Omni-2B-Q4_0.gguf` puts them together. Another decision model needs only its file name in `.env`, for example `DECISION_MODEL=Kev-0.8B-Q8_0.gguf` ([Kev](https://huggingface.co/ggml-org/Kev-0.8B-GGUF), Apache 2.0).

## Run it on a PC

`docker compose up --build`, then see it in Field, or without Field in a small window: `python3 look.py http://localhost:8091 front`. It needs Python 3 with OpenCV. A PC without a graphics card manages only one or two checks a second on each camera with the big detector. For five or six, put `ppyoloe_plus_s.onnx` in `config.json`.

To work on Field without the models, cameras or Docker, use `stand-in.py`. It plays recorded answers and can also be told to misbehave.

## What Field gets

`GET /live?camera=front` (or `rear`) on port 8091 answers with a stream that goes on until Field closes it. Each frame is two unsigned 32-bit numbers, little endian (length of the JSON, length of the picture), then the JSON, then the JPEG that the detector looked at, so the boxes always fit it. With `&pictures=0` there are no pictures.

```json
{"name":"3f9c0a1be2d4","clock_ms":81230,"n":1234,"camera":"front","age_ms":190,"size":[800,600],"why":null,
 "boxes":[{"box":[0.41,0.22,0.55,0.93],"name":"person","score":0.91,"id":12,"level":"now","more":"no helmet"}],
 "warnings":[{"level":"now","title":"Person close in front","more":"1 close, 2 in view"}],
 "decision":{"text":"Wait","sure":0.57,"age_ms":4200},"rate":9.6}
```

- **The connection is the switch.** Until the first one opens, no model is loaded, no camera is read and nothing is computed. The first frames then say "The AI is starting" while the models load. A camera is let go within half a second after its last connection closes. The models stay in memory for an hour after that (`forget_s`), so switching on again is quick, also after a walk or a lost connection. A load that has begun goes on for 15 seconds after everybody has left.
- `why` says why a camera isn't watched, in at most 22 letters. An empty list of warnings never means that the way is free. A picture that doesn't change counts as good for the first 8 seconds, because a parked robot in a quiet place sees that too.
- `age_ms` is the age of the checked picture, counted from its arrival. What the camera itself needs is not in it, nor the time that FFmpeg holds it back, one or two pictures long (about 0.1 seconds).
- `clock_ms` is the program's own running clock when the frame was sent. A frame that waited on its way shows by it: more time has passed at the reader than on this clock.
- At most five frames a second, and at least one, also when there is nothing new. The first comes within a second. No frame for 3 seconds means that the program is gone. A frame is only sent when the last one has reached the reader's computer. After 5 seconds without that, the connection ends. A reader that hangs without closing is dropped after about 10 seconds with pictures, but with `&pictures=0` it can keep the camera on for many minutes.
- At most 8 connections, 40 boxes and 8 warnings.
- Only the addresses in `only_from` get an answer. No request changes a setting.

## What gives a warning

| Warning | Level | Who decides |
| --- | --- | --- |
| Person or vehicle close in front, or close behind | Now | Fixed rule |
| Vehicle coming: it grows so fast in the picture that it is here within 3 seconds, also when the robot walks up to a parked one. A parked vehicle nearby doesn't hide it | Now | Fixed rule |
| A camera can't see: dark, too bright, covered, blurred, late or no picture, or the AI has stopped | Now | Fixed rule |
| Check the camera: the picture doesn't change, or part of it is covered | Look | Fixed rule |
| Person or vehicle close at the side, animal in view | Look | Fixed rule |
| Close person without a helmet | Look | Fixed rule on the helmet model |

Limits and the question for the decision model are in `config.json`.

## The decision

The decision model reads what both cameras see as plain sentences and picks "Go on", "Slow down" or "Wait". People see "Nobody close" instead of "Go on" (`show` in the config), because that is all it means: in the question to the model, "Go on" stands for "No person or vehicle is close". The percentage is how sure the model is of its answer. It only hears about people, vehicles, cats, dogs and cows that the detector found. **It knows nothing of walls, holes, steps, glass or anybody the detector missed.**

It answers about every 8 seconds, and is asked at once when somebody comes near. It is only an opinion: it can't change or hide a warning. It isn't shown when it is older than 20 seconds or when somebody has come nearer since it was asked. Only "Wait" is shown while there is a red warning, anybody or anything close, a camera that can't see or gives late results, or a camera that nobody watches. So with one camera open, only "Wait" is ever shown. After that, "Nobody close" and "Slow down" only come back with an answer about newer pictures.

The same 39 made-up scenes for both (`quiz_decision_model.py`, 29 December 2026):

| | d1-Omni-2B | Kev |
| --- | --- | --- |
| Decision right | 32 of 39 | 25 of 39 |
| "Go on" with somebody close | 0 of 13 | 0 of 13 |

d1-Omni-2B was chosen. Kev was better at questions about helmets (80 of 90 right against 68, with an earlier wording), but the helmet warnings come from the picture and not from this model.

## An answer for "slower", off by default

`GET /ask` on the same port tells Field what the front camera sees, for example `{"answer":"slower","name":"3f9c0a1be2d4","picture":1234,"age_ms":180}`. It is an answer, never a command: Field asks just before it sends a point and decides by itself. Only fixed rules make the answer, never the decision model.

| Answer | Meaning |
| --- | --- |
| `slower` | A person or vehicle is ahead or close, three checks in a row |
| `wait` | A person is close, three checks in a row |
| `none` | Nothing to say, or the camera can't see. It never means that the way is free |

`name` is new at each start and `picture` goes up with each checked picture, so Field can tell when an answer is old. To turn it on, set `"ask": true` under `field` in the config. The front camera is then watched all the time. It is meant for the pretend robot only until it has been tried and approved.

Field refuses an answer that is more than 1 second old, so `age_ms` should stay under about 700. It is no protection from vehicles: `slower` came only 1 to 2 seconds before a car, and Field acts only at the next point.

## What it can't do

- It doesn't know safety vests, cones, tools, fire, smoke or site equipment.
- "Close" is judged from the size in the picture. It is not a measured distance, and somebody who sits looks further away.
- Helmets are only checked on near people, and it takes three clear looks that agree. Until then the box has no word about it. There is also no word while a part of the head is outside the picture. That is often so when somebody stands close, because the cameras are low. A helmet that is hard to see gets no word either.
- The rear picture shows the robot's left on its right side. Warnings name the robot's own side, for example "at rear left".
- Small, far or half-hidden people are sometimes missed.
- The delay inside the camera itself isn't known. The program only notices when pictures get later than they were. Pictures that are already late when it connects to the camera, also after it connected again because of late ones, count as fresh.
- A car or truck whose picture ends low and starts below the middle is taken for the ground or the robot's own edge. That can happen with a real one 2 to 6 metres away when the camera looks up a ramp. Bicycles and motorcycles always count.
- When a video loses data and few of its pictures are sent whole, broken pictures count as good until the next whole one. The robot's cameras send every second picture whole.
- When it checks fewer than about 2 pictures a second, fast people and vehicles can pass between two checks. `rate` in the stream is that number.

## On the robot

`compose.robot.yml` and `config.robot.json` are written for the robot's computer for our own programs. Their settings follow the speed test below. The program itself runs there since 30 December 2026, but in the way under "Without Docker". Docker is **not tried there yet**. The detectors run there on the AI chip as an INT8 `.rknn` file, one on each AI core. Build the images on a PC and copy them over:

```
docker buildx build --platform linux/arm64 -t robot-watch-guard:arm64 --load guard
docker buildx build --platform linux/arm64 -t robot-watch-decide:arm64 --load decide
docker buildx build --platform linux/arm64 --build-arg CHIP=1 -t robot-watch-watch:arm64 --load watch
```

- The robot's own addresses and one group number go in a file called `.env`, which Git ignores. The top of `compose.robot.yml` lists them.
- `guard` holds the network. The program can reach the cameras' video and the decision model, and nothing else on the robot or outside it. It answers Field, which runs on the navigation computer, so the pictures go there. Only Field's computer can reach the program. Phones see it through Field, after signing in there.
- Each camera has its own program. When one ends, hangs for 30 seconds or takes more than 3 minutes to load, only that one starts again, and only while somebody looks. Loading for more than a minute gives a red warning. The pause before that doubles with each failure, up to 5 minutes, because loading a model is work for the robot's computer.
- When the decision stays away for minutes and `/health` says `"ok": false` under `decision_model`, its server hangs: `docker restart robot-watch-decide-1`.
- Each time the detector is loaded, it must find the person in `watch/person.jpg` (NASA, public domain). If it doesn't, the camera counts as not watched, because a detector that finds nothing looks like an empty yard.
- With `"log": true` in the config the log also names each alert and decision in words, never with pictures. It is off on the robot.
- After each restart of the robot's computer, run `docker compose -f compose.robot.yml up -d` again. Older versions of Docker sometimes leave `watch` off.
- Before `docker load`, check with `df` that the folder that `docker info` names as Docker Root Dir has 4 GB free. The base partition is nearly full, and other programs use Docker there too.
- Before the first start, check three things there: `docker version` says 20.10.10 or newer, `docker info` names the cgroup driver (for `CGROUP_PARENT` in `.env`), and `cat /proc/device-tree/compatible` names the RK3588.

| Setting | Why |
| --- | --- |
| Video is decoded on processor cores 0 to 3, the detectors use core 5, the helmet checks core 4, the decision model cores 6 and 7 | On the detectors' core, decoding made them slower. The robot's own programs share cores 0 to 3, so `cpu_shares` and `cgroup_parent` let them go first (on a PC with one shared core: 90% for the other program, 9% for this one) |
| The detector always takes the newest picture | A fixed picture rate held pictures back |
| PP-YOLOE+ L, one AI core and one program for each camera | The most accurate one that stays under 0.2 seconds. With X, 95 of 100 checks took up to 0.24 seconds on the front camera. Detectors that shared one loaded model crashed |
| The models load one after another (`load_gap_s`), usually the decision model last, and none before somebody looks | Three large detectors that loaded in the same moment held up the robot's LiDAR program for almost a second. A camera that failed loads its models again while somebody looks. So press AI while the robot stands. Once loaded, the models stay for an hour. Loading while it walks has not been tried. A decision model that has begun to load can't be stopped, and that took 26 seconds on a PC right after a restart |
| 3 GB of memory for the decision model | d1-Omni-2B used 2.1 GB there, Kev 2.0 GB |

### Without Docker

`without-docker` holds a second way, which the robot uses since 30 December 2026, only while it is parked: the same program as two services of the robot's normal login, without the robot password. They start with that login, which the robot does by itself. The folder `~/robot-watch` there needs the files of `watch` in `code`, `decide/serve.sh`, everything from `without-docker`, a `config.json` with `bind`, the addresses in `robot.env`, and what Docker would bring along: the Python packages in `lib38`, FFmpeg in `bin`, `librknnrt.so`, `llama-server` and the models. Then:

```
sh install.sh           # starts both parts, now and after each restart
sh install.sh remove    # ends both and forgets them
systemctl --user stop robot-watch robot-watch-decide      # ends both until the next restart
```

The program then runs with the rights of that login. There is no `guard` around it and no limit on its memory, only `bind` and `only_from` in the config. So Docker stays the way for later.

### Speeds measured on the robot

29 December 2026, robot parked in the office. Small test programs ran the same detector and a decision model at the same time, together with a second detector on the rear camera, a small third one, a stand-in for the helmet check, the live LiDAR view and both camera streams.

| What | Result |
| --- | --- |
| PP-YOLOE+ L, front camera | 9.8 checks a second, 95 of 100 done within 0.16 seconds of the decoded picture |
| PP-YOLOE+ L, rear camera, on a second AI core | 8.6 checks a second, 95 of 100 within 0.19 seconds |
| Decision model, two questions | 3 seconds with Kev, 4 seconds with d1-Omni-2B |
| Hottest | 61 °C, steady after 3 minutes |
| Harm to the robot's programs | No network data lost. The LiDAR program waited 4 ms a second for the processor instead of 0.5. In the 15 minutes with X, its worst second had 68 ms. The test programs ran at low priority, which Docker doesn't do by itself |

The detector rows and the temperature are from a run of 5 minutes with d1-Omni-2B. Kev ran beside the same detector at a fixed 8 pictures a second, in shorter runs. The longest run was 15 minutes, with the bigger detector X.

30 December 2026, robot parked in the office, this program itself without Docker, with Field's Live view open and both cameras and the decision on:

| | Front | Rear |
| --- | --- | --- |
| First picture after the first press of AI, with the models still to load | 7.5 s | 20 s |
| First picture after switching off and on again | 0.5 s | 0.5 s |
| Checks a second | 6.6 | 6.6 |
| Age of the newest result: middle, 95 of 100, longest | 0.26, 0.35, 0.47 s | 0.35, 0.49, 0.70 s |

The first decision came after 31 seconds, later ones take about 3. The LiDAR program waited 4.7 ms a second for the processor (0.5 without the AI, 10 is our limit), at most 11 in one second, also while models loaded. When all programs end in the same moment it is about 55 once. 57 °C, 2.1 GB for the decision model and about 0.9 GB for the cameras.

### Still not measured

- The whole delay from the scene to the alert, with the camera and the network in it.
- Two readers on a camera while the robot walks or Field records. The connection stays open then, until somebody presses AI off.
- The load on the navigation computer while Field passes on both streams.
- Walking, a route, recording or mapping while it runs, and whether navigation stays comfortable then. Also what loading the models does during a walk.
- An hour in the sun or in a hot room, and the battery.
- People at known distances, in poor light or partly hidden, and a real car.
- How often the helmet words, the warnings and the decision are right there. On the first day the helmet words were not steady. The stricter rules since then (`judge` in `watch/detect.py`) are only checked away from the robot.
- Whether everything comes back after the robot's computer starts again.
- Whether the AI chip works from inside Docker. It runs outside of it. Nothing is loaded before the first look, so "healthy" says nothing about the chip. Look once while the robot stands: if the chip fails, Field shows "The AI has stopped" and the log of `watch` says why.

## Checks

- `python3 test_rules.py` checks the fixed rules, how people and vehicles are followed, how late pictures are noticed, and that nothing loads while nobody looks. It needs OpenCV and NumPy, but no camera and no models.
- `python3 quiz_decision_model.py <port> <name> <scenes for each right answer>` asks a running decision model the question of `config.json` and three about helmets, in made-up scenes, and counts the right answers.
- `python3 look.py http://localhost:8091 front sheet.jpg 20` saves what Field gets for 20 seconds as one sheet of pictures.
