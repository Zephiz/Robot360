#!/bin/sh
# Run on the robot's computer for our own programs, in the folder ~/robot-watch, with the normal login and without sudo:
#   sh install.sh           starts both parts now and after each restart. Nothing loads before somebody presses AI in Field
#   sh install.sh remove    ends both and forgets them. Then the folder can be deleted
set -eu
cd "$(dirname "$0")"
[ "$PWD" = "$HOME/robot-watch" ] || { echo "STOP: this folder must be $HOME/robot-watch"; exit 1; }
[ "$(id -u)" != 0 ] || { echo 'STOP: without sudo, please.'; exit 1; }
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
units='robot-watch.service robot-watch-decide.service' to="$HOME/.config/systemd/user"
systemctl --user show-environment >/dev/null || { echo 'STOP: the login has no services of its own here. Nothing was changed.'; exit 1; }
if [ "${1:-}" = remove ]; then
  systemctl --user disable --now $units || true
  for u in $units; do rm -f "$to/$u"; done
  systemctl --user daemon-reload
  echo 'Both parts have ended and will not start again.'
  exit 0
fi
. ./robot.env
chmod 755 llama-server bin/ffmpeg bin/ff/ffmpeg.bin bin/ff/ld-linux* # a copy from Windows has lost it
mkdir -p "$to"
for u in $units; do cp "$u" "$to/$u"; done
systemctl --user daemon-reload
systemctl --user enable $units
systemctl --user restart $units
n=0
until python3 -c "import urllib.request as u; print(u.urlopen('http://$GOS:8091/health', timeout=2).read().decode())"  2>/dev/null; do
  n=$((n + 1)); [ $n -lt 20 ] || { systemctl --user --no-pager status $units || true; echo 'STOP: the program does not answer.'; exit 1; }
  sleep 1
done
systemctl --user is-active $units
systemctl --user is-enabled $units
echo 'Installed. No model is loaded until somebody presses AI in Field.'
