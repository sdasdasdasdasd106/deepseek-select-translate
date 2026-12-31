#!/bin/bash
# 只用于云端测试：在两个小测试 App 里真的打字、按键，检查文字有没有换对。翻译用假的，不联网。
cd "$(dirname "$0")/.."
ID=com.dstranslate.mac
TMP="$(mktemp -d)"
fail=0

swiftc ci/e2ehost/main.swift -o "$TMP/host" || exit 1
mkdir -p "$HOME/Library/Application Support/DSTranslate"
printf test > "$HOME/Library/Application Support/DSTranslate/api-key"
defaults write $ID hotKeys -dict en 14:2048
defaults write $ID appModes -dict e2e.selection selection
DSTRANSLATE_FAKE=1 "dist/输入翻译.app/Contents/MacOS/DSTranslate" &
sleep 3

for mode in whole selection; do
  app="$TMP/$mode.app/Contents"
  mkdir -p "$app/MacOS"
  cp "$TMP/host" "$app/MacOS/host"
  printf '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>e2e.%s</string><key>CFBundleExecutable</key><string>host</string><key>CFBundlePackageType</key><string>APPL</string></dict></plist>' $mode > "$app/Info.plist"
  "$app/MacOS/host" $mode || fail=1
done

pkill -x DSTranslate
defaults delete $ID
rm -rf "$HOME/Library/Application Support/DSTranslate" "$TMP"
exit $fail
