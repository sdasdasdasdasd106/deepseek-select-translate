#!/bin/bash
# 只用于云端测试：在 TextEdit 里真的打字、按快捷键，检查文字有没有换对。翻译用假的，不联网。
cd "$(dirname "$0")/.."
ID=com.dstranslate.mac
BIN="$PWD/dist/输入翻译.app/Contents/MacOS/DSTranslate"
fail=0

start() {
  pkill -x DSTranslate; sleep 1
  DSTRANSLATE_FAKE=1 "$BIN" & sleep 3
  osascript -e 'tell application "TextEdit" to activate'; sleep 1
}
settext() { osascript -e "tell application \"TextEdit\" to set text of document 1 to \"$1\""; sleep 0.5; }
keys() { osascript -e "tell application \"System Events\" to $1"; }
expect() {
  got="$(osascript -e 'tell application "TextEdit" to get text of document 1')"
  if [ "$got" = "$2" ]; then echo "OK   $1"; else echo "FAIL $1: 应为「$2」，实际「$got」"; fail=1; fi
}

mkdir -p "$HOME/Library/Application Support/DSTranslate"
printf test > "$HOME/Library/Application Support/DSTranslate/api-key"
defaults write $ID hotKeys -dict en 14:2048
osascript -e 'tell application "TextEdit" to make new document'
printf clip | pbcopy

start
settext "hello world"
keys 'keystroke "a" using command down'; keys 'key code 14 using option down'; sleep 4
expect "选中翻译" "T(hello world)"
[ "$(pbpaste)" = clip ] && echo "OK   剪贴板恢复" || { echo "FAIL 剪贴板：$(pbpaste)"; fail=1; }

settext ""
keys 'keystroke "abc"'; for i in 1 2 3; do keys 'key code 49'; done; sleep 4
expect "文档里三下空格不触发" "abc   "

defaults write $ID appModes -dict com.apple.TextEdit whole
start
settext ""
keys 'keystroke "abc"'
osascript -e 'tell application "System Events"' -e 'repeat 3 times' -e 'key code 49' -e 'delay 0.1' -e 'end repeat' -e 'end tell'; sleep 5
expect "三下空格翻译整框" "T(abc)"
osascript -e 'tell application "System Events"' -e 'repeat 3 times' -e 'key code 49' -e 'delay 0.1' -e 'end repeat' -e 'end tell'; sleep 5
expect "再按三下恢复原文" "abc"

pkill -x DSTranslate; pkill -x TextEdit
defaults delete $ID; rm -rf "$HOME/Library/Application Support/DSTranslate"
exit $fail
