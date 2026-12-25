#!/bin/sh
# Puts the robot's public certificate into a finished iPhone app, so nobody has to choose a file on the phone.
# Do this on a private computer after downloading the app from GitHub. The certificate names the office address, so
# it never goes on GitHub, and neither does the app with it inside.
# Run: tool/add_certificate.sh robot.cer Robot360-Field.ipa Robot360-Field-with-certificate.ipa
set -eu
certificate="$1" ipa="$2" out="$3"
place="Payload/Runner.app/Frameworks/App.framework/flutter_assets/assets/robot/robot.cer"

if grep -qa 'PRIVATE KEY' "$certificate"; then
  echo "This file holds a private key. Only the public certificate may go into the app." >&2
  exit 1
fi
work="$(mktemp -d)"
mkdir -p "$work/$(dirname "$place")"
# Reads both forms of a certificate, writes the binary one, and stops for anything else.
form=DER
if grep -qa 'BEGIN CERTIFICATE' "$certificate"; then form=PEM; fi
openssl x509 -in "$certificate" -inform "$form" -outform DER -out "$work/$place"
openssl x509 -in "$work/$place" -inform DER -noout -enddate -fingerprint -sha256

cp "$ipa" "$work/app.ipa"
(cd "$work" && zip -q app.ipa "$place" && unzip -p app.ipa "$place" | cmp - "$place" && unzip -tq app.ipa)
mv "$work/app.ipa" "$out"
ls -l "$out"
