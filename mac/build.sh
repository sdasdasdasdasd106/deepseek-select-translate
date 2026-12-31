#!/bin/bash
# 打包成 dist/输入翻译.app 和 zip。需要 Xcode 命令行工具；平时由 GitHub Actions 运行。
set -euo pipefail
cd "$(dirname "$0")"
VERSION="${VERSION:-0.1.0}"
BUILD="${BUILD:-1}"
ID=com.dstranslate.mac
APP="dist/输入翻译.app"

ARCHS=(--arch arm64 --arch x86_64)
swift build -c release "${ARCHS[@]}"
BIN="$(swift build -c release "${ARCHS[@]}" --show-bin-path)/DSTranslate"

rm -rf dist
mkdir -p "$APP/Contents/MacOS"
cp "$BIN" "$APP/Contents/MacOS/DSTranslate"
cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>$ID</string>
<key>CFBundleExecutable</key><string>DSTranslate</string>
<key>CFBundleName</key><string>输入翻译</string>
<key>CFBundleDisplayName</key><string>输入翻译</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>$VERSION</string>
<key>CFBundleVersion</key><string>$BUILD</string>
<key>CFBundleDevelopmentRegion</key><string>zh_CN</string>
<key>LSMinimumSystemVersion</key><string>13.0</string>
<key>LSUIElement</key><true/>
</dict></plist>
PLIST
plutil -lint "$APP/Contents/Info.plist"

# 没有苹果开发者证书，用临时签名。把签名要求固定成应用 ID，
# 目的是更新版本后不用重新授权辅助功能（默认的临时签名每次打包都不同）。
codesign --force --sign - --identifier "$ID" --requirements "=designated => identifier \"$ID\"" "$APP"
codesign --verify --strict --verbose=2 "$APP"
ditto -c -k --keepParent "$APP" "dist/dstranslate-mac-$BUILD.zip"
