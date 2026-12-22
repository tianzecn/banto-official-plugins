#!/bin/sh
# Builds bin/android-live-ui.dex from the helper sources: AndroidLiveUiDump (UI elements) and
# AndroidLiveSim (SIM cards).
# Needs a JDK (javac) and the Android SDK (platforms/android-36, build-tools d8).
set -eu

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(dirname "$HERE")"
SDK="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
PLATFORM="${ANDROID_PLATFORM:-android-36}"
BUILD_TOOLS="${ANDROID_BUILD_TOOLS:-36.0.0}"
JDK_HOME="${JAVA_HOME:-/Applications/Android Studio.app/Contents/jbr/Contents/Home}"

OUT="$(mktemp -d)"
trap 'rm -rf "$OUT"' EXIT

"$JDK_HOME/bin/javac" --release 11 -Xlint:-options \
  -cp "$SDK/platforms/$PLATFORM/android.jar" \
  -d "$OUT/classes" "$HERE/AndroidLiveUiDump.java" "$HERE/AndroidLiveSim.java"
JAVA_HOME="$JDK_HOME" "$SDK/build-tools/$BUILD_TOOLS/d8" --min-api 21 \
  --lib "$SDK/platforms/$PLATFORM/android.jar" --output "$OUT" "$OUT"/classes/*.class
mkdir -p "$ROOT/bin"
cp "$OUT/classes.dex" "$ROOT/bin/android-live-ui.dex"
echo "built $ROOT/bin/android-live-ui.dex"
