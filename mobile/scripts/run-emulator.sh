#!/usr/bin/env bash
# Starts the Android emulator (if no device is connected), installs InvoiceSystem.apk and opens it.
# Usage: npm run emu            (uses the "invtest" emulator, or set AVD=name)
set -euo pipefail
SDK="${ANDROID_HOME:-$HOME/Android/Sdk}"
ADB="$SDK/platform-tools/adb"
AVD="${AVD:-invtest}"
APK="$(dirname "$0")/../InvoiceSystem.apk"

[ -f "$APK" ] || { echo "InvoiceSystem.apk not found. Run: npm run apk" >&2; exit 1; }
"$ADB" start-server >/dev/null 2>&1

if ! "$ADB" devices | grep -qw "device$"; then
  echo "Starting emulator '$AVD' ..."
  nohup "$SDK/emulator/emulator" -avd "$AVD" -no-snapshot-save >/dev/null 2>&1 &
  "$ADB" wait-for-device
fi
echo "Waiting for Android to finish booting ..."
until [ "$("$ADB" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = "1" ]; do sleep 2; done

echo "Installing ..."
"$ADB" install -r "$APK"
"$ADB" shell monkey -p com.kismat.invoicesystem -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1
echo "Invoice System is open on the emulator."
