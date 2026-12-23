#!/usr/bin/env bash
# Downloads FFmpeg and the packages it needs to a folder.
# The usual server sometimes sends less than 100 kB/s. After a time limit this goes on with
# Ubuntu's main server. Packages that already arrived are kept.
set -euo pipefail
folder=$1
mirrors=/etc/apt/apt-mirrors.txt

download() {
  sudo timeout "$1" apt-get update &&
    sudo timeout "$1" apt-get install -y --no-install-recommends --download-only ffmpeg
}

sudo apt-get clean
if ! download 90; then
  echo '::warning::The usual Ubuntu server was too slow or failed. Trying the main one.'
  if [ -f "$mirrors" ]; then echo 'http://archive.ubuntu.com/ubuntu/' | sudo tee "$mirrors"; fi
  download 240 || download 240
fi
mkdir -p "$folder"
cp /var/cache/apt/archives/*.deb "$folder/"
