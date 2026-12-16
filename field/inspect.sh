#!/bin/sh
# Read-only host inventory. No changes, network requests, sudo or drmap calls.
set -u
printf 'Host platform: '
uname -sm
if command -v node >/dev/null 2>&1; then
  printf 'Node: '
  node --version
else
  echo 'Node not found on this PATH.'
fi
if command -v drmap >/dev/null 2>&1; then
  printf 'Mapping utility: '
  command -v drmap
else
  echo 'Mapping utility not found on this PATH.'
fi
if [ -x /usr/bin/sudo ]; then echo 'sudo executable present.'; else echo 'sudo missing at the expected path.'; fi
maps=/var/opt/robot/data/maps
if [ -r "$maps" ] && [ -x "$maps" ] && [ -d "$maps" ]; then
  echo 'Map folder accessible to this account.'
else
  echo 'Map folder unavailable to this account.'
fi
echo 'No mapping commands issued. Authorization, host support and network access still require review.'
