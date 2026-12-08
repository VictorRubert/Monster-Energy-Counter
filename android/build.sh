#!/usr/bin/env bash
set -euo pipefail

project="$(cd "$(dirname "$0")" && pwd)"
sdk="${ANDROID_SDK_ROOT:?Aponte ANDROID_SDK_ROOT para o Android SDK}"
tools="$sdk/build-tools/35.0.0"
output="${1:?Informe o caminho do APK de saída}"
keystore="${MONSTER_KEYSTORE:?Aponte MONSTER_KEYSTORE para o keystore de assinatura}"
build="$(mktemp -d)"
trap 'rm -rf "$build"' EXIT

"${MONSTER_GRADLE:-gradle}" --no-daemon -p "$project" assembleRelease
"$tools/zipalign" -P 16 -f 4 "$project/build/outputs/apk/release/contador-de-monster-release-unsigned.apk" "$build/aligned.apk"
"$tools/apksigner" sign --ks "$keystore" --ks-key-alias "${MONSTER_KEY_ALIAS:-contadordemonster}" \
  --out "$output" "$build/aligned.apk"
"$tools/apksigner" verify "$output"
