# Set up joining maps on the robot's second computer

**Not installed or tried on a robot yet.** Do the checks below first, in an attended session with the robot standing still. **Install Field on robot.cmd** does not install this part. Without it, Field works as before and shows no joined maps.

Field runs on NOS. Joining is heavy, so it runs on GOS, which does no navigation. Field starts the program for each join over SSH, sends the walks and takes the result back. Nothing stays running on GOS, no port is opened, and GOS gets no login to NOS.

## Check first

On GOS, write down the results of:

```sh
free -g
df -h /var/lib
nproc
python3 --version
ldd --version | head -1          # 2.28 or newer for the matching library
```

A join uses two processor cores at the lowest priority. It may use up to 6 GB of memory and always leaves 1.5 GB free. It needs free disk space of three times the size of the walks plus 2 GB. Copies used for a join are deleted afterwards.

Measured on a cloud computer with two cores, for matching only: 23 s and 0.3 GB for an office walk, 4 minutes and 2.9 GB for a substation walk on a map of 19.7 million points. The time on GOS is unknown.

## What goes where

| Computer | Part | Purpose |
| --- | --- | --- |
| GOS (`10.21.31.104`) | `/opt/robot360-join/robot360-join` and `mapstitch/` | Joins one walk. Runs as the account `robot360-join`, only while Field asks. |
| GOS | `/opt/robot360-join/python/` | A private Python 3.10 with numpy, scipy and small_gicp. The robot's own Python 3.8 is not changed. |
| GOS | `/var/lib/robot360-join/work` | Work folder, emptied before and after each join. |
| NOS (`10.21.31.106`) | `~/.robot360-field/join.json` and an SSH key | Tells Field how to start the program. The key can start nothing else. |
| NOS | `/var/opt/robot/data/robot360-field/joined/` | Every version of every joined map. |

## Libraries

These exist ready-made for Python 3.10 on ARM64. Run this on a computer with internet:

```sh
pip download --no-deps --only-binary=:all: --python-version 310 \
  --platform manylinux_2_28_aarch64 --platform manylinux2014_aarch64 \
  -d join-wheels numpy==2.2.6 scipy==1.15.3 small_gicp==1.0.1
```

For Python itself, use the `aarch64-unknown-linux-gnu` `install_only` build of 3.10 from [python-build-standalone](https://github.com/astral-sh/python-build-standalone/releases). Compare its SHA-256 with the one published there.

## Install on GOS

Copy `field/host/robot360-join`, `workshop/mapstitch`, `join-wheels` and the Python archive to a new folder, then run there:

```sh
sudo useradd --system --create-home --home-dir /var/lib/robot360-join --shell /bin/sh robot360-join
sudo install -d -m 755 /opt/robot360-join
sudo tar -xzf cpython-3.10*.tar.gz -C /opt/robot360-join      # creates python/
sudo /opt/robot360-join/python/bin/python3 -m pip install --no-index --no-deps join-wheels/*.whl
sudo install -m 755 robot360-join /opt/robot360-join/
sudo cp -r mapstitch /opt/robot360-join/
sudo chown -R root:root /opt/robot360-join && sudo chmod -R u=rwX,go=rX /opt/robot360-join
sudo -u robot360-join /opt/robot360-join/python/bin/python3 -c 'import numpy, scipy, small_gicp'
```

## Connect NOS

Create a second key for the Field account, as for the [X5 helper](X5.md), named `join_helper`. On GOS, put its public half in `/var/lib/robot360-join/.ssh/authorized_keys`, on one line that starts with:

```
restrict,from="10.21.31.106",command="/opt/robot360-join/robot360-join" ssh-ed25519 …
```

On NOS, make the folder for the maps and `/var/lib/robot360-field/.robot360-field/join.json`, owned by `robot360-field` with mode 600:

```sh
sudo install -d -m 755 -o robot360-field -g robot360-field /var/opt/robot/data/robot360-field/joined
```

```json
{
  "command": [
    "/usr/bin/ssh", "-T", "-i", "/var/lib/robot360-field/.ssh/join_helper",
    "-o", "BatchMode=yes", "-o", "IdentitiesOnly=yes", "-o", "StrictHostKeyChecking=yes",
    "-o", "ConnectTimeout=5", "-o", "ServerAliveInterval=5", "-o", "ServerAliveCountMax=3",
    "robot360-join@10.21.31.104"
  ]
}
```

Restart Field while nothing is running. **Sessions** then shows **Joined map** in each session. To turn it off, delete `join.json` and restart Field.

## First test

1. Join two copies of office walks that were joined before. Note the time and, with `free -g` on GOS, the memory.
2. During the join, start and stop an X5 recording. The join must pause, and the camera must answer as fast as before.
3. Tap **Check battery** during a join. The join pauses and goes on afterwards.
4. Compare the result with the one from a PC.
