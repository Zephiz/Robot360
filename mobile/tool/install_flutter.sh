#!/bin/sh
# Installs the Flutter version that the app is built with on a GitHub runner.
set -eu
flutter="$RUNNER_TEMP/flutter"
git clone --quiet --depth 1 --branch 3.50.4 https://github.com/flutter/flutter "$flutter"
test "$(git -C "$flutter" rev-parse HEAD)" = fd84ba6db81a704a5cc59ea539c3ecc244c930b3
echo "$flutter/bin" >> "$GITHUB_PATH"
"$flutter/bin/flutter" --version
"$flutter/bin/flutter" pub get --enforce-lockfile
