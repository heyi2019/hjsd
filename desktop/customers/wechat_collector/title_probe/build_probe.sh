#!/bin/sh
# Standalone local diagnostic. Not part of the collector distribution.
set -eu
here=$(CDPATH= cd -- "$(dirname "$0")" && pwd)
root=$(cd "$here/../../../.." && pwd)
out="${PROBE_OUTPUT:-$root/outputs/wechat_collector/title_probe}"
app="$out/微信标题识别测试.app"
mkdir -p "$app/Contents/MacOS"
swiftc -parse-as-library -target "$(uname -m)-apple-macosx15.2" -module-cache-path "$out/modules" \
  "$here/title_recognition.swift" "$here/window_capture.swift" "$here/title_probe.swift" \
  -o "$app/Contents/MacOS/TitleProbe"
cat > "$app/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>TitleProbe</string>
<key>CFBundleIdentifier</key><string>local.yiyouxuan.wechat-title-probe</string>
<key>CFBundleName</key><string>微信标题识别测试</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>1</string>
<key>CFBundleShortVersionString</key><string>1.0</string>
<key>NSHighResolutionCapable</key><true/>
<key>LSMinimumSystemVersion</key><string>15.2</string>
</dict></plist>
PLIST
plutil -lint "$app/Contents/Info.plist"
codesign --force --sign - "$app"
codesign --verify --strict "$app"
printf '%s\n' "$app"
