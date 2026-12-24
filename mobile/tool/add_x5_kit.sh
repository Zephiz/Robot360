#!/bin/sh
# Puts Insta360's kit into a finished iPhone app, which then also opens X5 clips.
# Do this on a private computer after downloading the app from GitHub. The kit is licensed, so it never goes on
# GitHub, and neither does the app with it inside. The program that installs the app signs the kit along with it.
# Run: tool/add_x5_kit.sh Robot360-Field.ipa Robot360-Field-with-X5.ipa INSCoreMedia.framework SSZipArchive.framework
# Take both from the ios-arm64 folders of the kit.
set -eu
ipa="$1" out="$2"
shift 2
work="$(mktemp -d)"
place="$work/Payload/Runner.app/Frameworks"
mkdir -p "$place"
for part in "$@"; do
  name="$(basename "$part" .framework)"
  test -f "$part/$name"
  cp -R "$part" "$place/"
  # Only a program that is being built needs these.
  rm -rf "$place/$name.framework/Headers" "$place/$name.framework/PrivateHeaders" "$place/$name.framework/Modules"
done
test -f "$place/INSCoreMedia.framework/INSCoreMedia"

cp "$ipa" "$work/app.ipa"
if unzip -l "$work/app.ipa" | grep -q INSCoreMedia; then
  echo "This app already has the kit." >&2
  exit 1
fi
(cd "$work" && zip -qry app.ipa Payload && unzip -tq app.ipa)
mv "$work/app.ipa" "$out"
ls -l "$out"
