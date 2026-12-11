#!/usr/bin/env bash
# Runs the Android Gradle build. Uses JAVA_HOME / ANDROID_HOME if already set,
# otherwise the JDK and SDK installed in ~/Android.
set -euo pipefail
if [ -z "${JAVA_HOME:-}" ] || [ ! -x "${JAVA_HOME}/bin/java" ]; then
  if [ -x "$HOME/Android/jdk-21/bin/java" ]; then
    export JAVA_HOME="$HOME/Android/jdk-21"
  elif ! command -v java >/dev/null 2>&1; then
    echo "Java 21 not found. Install it to ~/Android/jdk-21 or set JAVA_HOME." >&2
    exit 1
  fi
fi
[ -n "${JAVA_HOME:-}" ] && export PATH="$JAVA_HOME/bin:$PATH"
export ANDROID_HOME="${ANDROID_HOME:-$HOME/Android/Sdk}"
cd "$(dirname "$0")/../android"
[ -f local.properties ] || echo "sdk.dir=$ANDROID_HOME" > local.properties
exec ./gradlew "$@"
