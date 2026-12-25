# Robot simulator

A pretend M20 for trying **Field** without the robot. It copies the robot's three onboard computers, their networks and the services that Field talks to. The real installer runs on it, and so does the real Field.

It is not a walking simulator. The pretend robot is a dot that moves at walking speed through a made-up building.

## Start it

1. Install [Docker Desktop](https://www.docker.com/products/docker-desktop/), restart the PC and open Docker Desktop once. On Windows it may ask to install WSL. Say yes.
2. Double-click **Robot simulator.cmd** in the top folder and choose **1**. The first start downloads about 1 GB.
3. Two pages open: Field, with the password `robot`, and a page with a map and switches for faults.

On a Mac or Linux, run `node tools/robot-sim/sim.mjs`. Use Chrome or Edge. Leave the robot's own Wi-Fi first: the simulator refuses to start while the PC is on it.

| Command | What it does |
| --- | --- |
| `start [version]` | Starts an empty robot, prepares it as it was before 22 December 2026 and installs that version |
| `install [version] [installer version]` | Runs the real installer over the version that is running |
| `test [words]` | Runs the checks whose names contain these words, or all of them |
| `all [version]` | `start` and then every check, as GitHub does |
| `stop` | Turns it off and deletes everything in it |

| Version | Which Field it is |
| --- | --- |
| `today` | The last one confirmed on the real robot, 8e8ec9a since 23 December 2026 |
| `newest` | The one that **Install Field on robot.cmd** puts on the robot, 4d0c920. It is the newest that is ready for a supervised test |
| `main`, `here` | The one on `main`, or the one in your own files |
| A branch or a commit | Exactly that one |

The installer is the one in your own files unless you name another version, because a double-click on **Install Field on robot.cmd** uses it too.

## What is real and what is pretend

| Part | How it is copied |
| --- | --- |
| Ubuntu 20.04, systemd, SSH, accounts, addresses, time zone, one host key for all three boards | As read from the robot in December 2026 |
| Processor | ARM on GitHub, as on the robot. A normal PC runs the same programs for its own processor |
| Field, its installer, its service, sudo rules and certificates | The real files from this repository, except on versions from before the installer or without the X5 helper, which are put in place without the installer |
| Navigation messages | Written from DEEP Robotics' Development Guide V1.3.1, not from Field's own code |
| Mapping, `drmap` and `ros2 bag` | Pretend programs with the names, services and files that Field uses. No ROS 2 and no lidar |
| Robot cameras | Real H.265 video over RTSP, showing a test picture. Size and rate are a guess |
| X5 | Answers over a pretend Bluetooth and Wi-Fi with the packets and times seen on the real one. Nothing about its Bluetooth range is copied |
| AI that watches the front camera | A program on GOS that gives Field the answer you choose, or 22 kinds of broken ones. It sees no pictures |

The pretend motion computer writes down every command it gets, so a check can compare what Field sent. It also reports its state twice a second, as the guide says, and the page has buttons for what somebody beside the robot can do.

Guesses, because no file or test shows them yet: the robot waits 20 seconds at an obstacle before it gives up, relocation works within 1.5 m and 45 degrees, the robot walks on to its current point when the navigation connection drops or somebody switches to manual mode, a lying robot refuses a point (a switch makes it stand up instead, as newer versions of the robot's software do), standing up takes 2 seconds, a cancel without a task leaves no trace, and a robot needs 3 seconds into its dock and lies there for 3 seconds before it leaves. Settings in `board/aos.py` turn on more of what nobody has measured, such as a mode that shows late, a task that outlives a stop, lost cancels and late reports.

## What a passed check proves

It proves that the installer, sign-in, saved files and Field's reactions to these answers and faults work on the robot's Ubuntu. It cannot prove map quality, how the robot walks or avoids people, stopping distance, Wi-Fi and Bluetooth range, heat, battery life or how the vendor's own software reacts. Those need the real robot.

## Safety

The pretend networks have no way out, so nothing in them can reach the real robot, even though the addresses are the same. The pages open only on this PC. The passwords, keys, maps and names in it are made up.
