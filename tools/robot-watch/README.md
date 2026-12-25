# Robot watch

An experiment. It watches the robot's front camera, finds people, vehicles and helmets, and shows alerts on a phone page. It is view only: nothing in it can move or stop the robot, and it doesn't talk to navigation, movement or Field.

**Status:** runs in Docker on a PC with a recording in place of the camera. It has not run on the robot. It is not a safety device.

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

The team has all of them ready in the folder `robot-ai-compute`.

## Run it on a PC

```
WATCH_CODE=choose-a-code docker compose up --build
```

Then open `http://this-computer:8080` on a phone in the same network and enter the code.

## What gives an alert

| Alert | Level | Who decides |
| --- | --- | --- |
| Person or vehicle close in front | Now | Fixed rule |
| Camera can't see: dark, covered, blurred, frozen or no picture | Now | Fixed rule |
| Person or vehicle close at the side, animal in view | Look | Fixed rule |
| Close person without a helmet | Look | Fixed rule on the helmet model |
| Vehicle and people together, a group has gathered | AI note | Decision model, sure two times in a row |

The decision model can only add notes. When it stops, the rules go on. Limits and questions are in `config.json`.

## What it can't do

- It doesn't know safety vests, cones, tools, fire, smoke or site equipment.
- "Close" is judged from the size in the picture. It is not a measured distance, and somebody who sits looks further away.
- Helmets are only checked on close people, and it takes a moment. Until then the page says "not clear yet".
- Small, far or half-hidden people are sometimes missed.

## On the robot

`compose.robot.yml` and `config.robot.json` are written for the robot's computer for our own programs and are **not tried yet**. The detector runs there on the AI chip as an INT8 `.rknn` file. Build the images on a PC and copy them over:

```
docker buildx build --platform linux/arm64 -t robot-watch-decide:arm64 --load decide
docker buildx build --platform linux/arm64 --build-arg CHIP=1 -t robot-watch-watch:arm64 --load watch
```

Measure the speed on the robot itself. Speeds from a PC say nothing about it.

## Checks

- `python3 test_rules.py` checks the fixed rules. It needs no camera and no models.
- `python3 quiz_decision_model.py <port> <name> <scenes> w` asks a running decision model questions about made-up scenes and counts the right answers.
