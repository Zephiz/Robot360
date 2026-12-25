#!/bin/sh
# Builds the iPhone app without a signature. The program that installs it signs it with a person's own Apple account.
# Needs a Mac with Xcode and Flutter. Run in the mobile folder: tool/build_iphone.sh build/Robot360-Field.ipa
set -eu
ipa="$1"
work="$(mktemp -d)"
flutter build ios --release --no-codesign
mkdir "$work/Payload"
cp -R build/ios/iphoneos/Runner.app "$work/Payload/"

# The app has to be free of licensed files, certificates and keys, because it is built in public.
if find "$work/Payload" | grep -Ei 'insta|inscore|sszip|arashi|\.(pem|cer|crt|der|key|p12|mobileprovision|insv|pcd)$'; then
  echo "These files do not belong in the app." >&2
  exit 1
fi
if grep -rlaE '(MI[IGH]|MHc)[A-Za-z0-9+/]{56}' "$work/Payload"; then
  echo "A certificate or a key is inside these files." >&2
  exit 1
fi
find "$work/Payload" -type f | sed "s|$work/||" | sort

mkdir -p "$(dirname "$ipa")"
rm -f "$ipa"
(cd "$work" && zip -qry app.ipa Payload)
mv "$work/app.ipa" "$ipa"
ls -l "$ipa"
