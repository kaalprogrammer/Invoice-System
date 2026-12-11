#!/usr/bin/env bash
# One-time setup on a new Linux computer: installs JDK 21 + Android SDK into ~/Android (no sudo).
# Safe to run again: anything already installed is skipped.
#   npm run setup:android              (build tools only, ~1 GB)
#   WITH_EMULATOR=1 npm run setup:android   (also the emulator + Android 15 image, ~4 GB more)
set -euo pipefail
ROOT="$HOME/Android"
SDK="$ROOT/Sdk"
mkdir -p "$ROOT/downloads" "$SDK"
cd "$ROOT/downloads"

if [ ! -x "$ROOT/jdk-21/bin/java" ]; then
  echo "== Downloading JDK 21 (Temurin) ..."
  curl -fL --retry 3 -o jdk21.tar.gz "https://api.adoptium.net/v3/binary/latest/21/ga/linux/x64/jdk/hotspot/normal/eclipse"
  mkdir -p "$ROOT/jdk-21"
  tar -xzf jdk21.tar.gz -C "$ROOT/jdk-21" --strip-components=1
fi
export JAVA_HOME="$ROOT/jdk-21" PATH="$ROOT/jdk-21/bin:$PATH"
java -version 2>&1 | head -1

if [ ! -x "$SDK/cmdline-tools/latest/bin/sdkmanager" ]; then
  echo "== Downloading Android command-line tools ..."
  curl -fL --retry 3 -o cmdtools.zip "https://dl.google.com/android/repository/commandlinetools-linux-11076708_latest.zip"
  rm -rf "$SDK/cmdline-tools/tmp" && mkdir -p "$SDK/cmdline-tools/tmp"
  unzip -q cmdtools.zip -d "$SDK/cmdline-tools/tmp"
  rm -rf "$SDK/cmdline-tools/latest"
  mv "$SDK/cmdline-tools/tmp/cmdline-tools" "$SDK/cmdline-tools/latest"
  rm -rf "$SDK/cmdline-tools/tmp"
fi
export ANDROID_HOME="$SDK"
SDKM="$SDK/cmdline-tools/latest/bin/sdkmanager"

echo "== Accepting SDK licences + installing platform 36, build-tools 35 ..."
yes | "$SDKM" --licenses >/dev/null || true
"$SDKM" --install "platform-tools" "platforms;android-36" "build-tools;35.0.0"

if [ "${WITH_EMULATOR:-0}" = "1" ]; then
  echo "== Installing emulator + Android 15 system image ..."
  "$SDKM" --install "emulator" "system-images;android-35;google_apis;x86_64"
  if [ ! -d "$HOME/.android/avd/invtest.avd" ]; then
    echo no | "$SDK/cmdline-tools/latest/bin/avdmanager" create avd -n invtest \
      -k "system-images;android-35;google_apis;x86_64" -d pixel_6
  fi
fi

echo
echo "ANDROID SETUP DONE"
echo "  JDK: $ROOT/jdk-21    SDK: $SDK"
echo "  Next:  cd mobile && npm run apk"
