#!/bin/bash
# Sets up the pretend operator's laptop as the office guide describes, with a made-up X5 name and Wi-Fi password.
# $1 is the public host key that all three boards share, as this laptop already trusts it.
set -eu
umask 077
cd ~
mkdir -p .ssh .robot360 Sync_Workspace/Tools/Robot360 robot360-field-install
cat > .ssh/config <<'CONFIG'
Host m20-gos
  HostName 192.168.77.10
  HostKeyAlias 10.21.31.104
  User user
Host m20-nos
  HostName 10.21.31.106
  HostKeyAlias 10.21.31.106
  ProxyJump m20-gos
  User user
CONFIG
printf '10.21.31.104 %s\n10.21.31.106 %s\n' "$1" "$1" > .ssh/known_hosts
echo '{"root":"/home/laptop/Sync_Workspace"}' > .robot360/workspace.json
echo '{"ssid":"X5 SIM001.OSC","password":"simulated-only"}' > Sync_Workspace/Tools/Robot360/x5.local.json
cp -r /opt/wheels robot360-field-install/x5-wheels
