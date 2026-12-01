#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PKG_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
INSTALL_BASE="$HOME/Library/Application Support/codexhost-museion"
APP_BUNDLE="$INSTALL_BASE/MuseionHelper.app"
CONTENTS="$APP_BUNDLE/Contents"
MACOS_DIR="$CONTENTS/MacOS"

echo "Building MuseionHelper (release)..."
swift build --package-path "$PKG_DIR" -c release

BIN_PATH="$(swift build --package-path "$PKG_DIR" -c release --show-bin-path)/museion-helper"
if [ ! -x "$BIN_PATH" ]; then
  echo "Expected built binary at $BIN_PATH" >&2
  exit 1
fi

mkdir -p "$MACOS_DIR"
cp -f "$BIN_PATH" "$MACOS_DIR/museion-helper"
chmod 755 "$MACOS_DIR/museion-helper"

cat > "$CONTENTS/Info.plist" <<'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key>
  <string>com.mythezone.the-museion.helper</string>
  <key>CFBundleName</key>
  <string>MuseionHelper</string>
  <key>CFBundleDisplayName</key>
  <string>The Museion Helper</string>
  <key>CFBundleExecutable</key>
  <string>museion-helper</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>0.1.0</string>
  <key>CFBundleVersion</key>
  <string>1</string>
  <key>LSBackgroundOnly</key>
  <true/>
  <key>NSScreenCaptureUsageDescription</key>
  <string>The Museion captures only the meeting window you explicitly select to detect slide changes and take local notes.</string>
  <key>NSMicrophoneUsageDescription</key>
  <string>The Museion optionally transcribes your microphone track when you turn microphone capture on.</string>
  <key>NSSpeechRecognitionUsageDescription</key>
  <string>The Museion performs local speech-to-text transcription for your meetings and lectures.</string>
</dict>
</plist>
EOF

echo "Signing MuseionHelper.app with stable identifier..."
codesign --force --deep --sign - --identifier "com.mythezone.the-museion.helper" "$APP_BUNDLE"

echo "Installed at: $MACOS_DIR/museion-helper"
"$MACOS_DIR/museion-helper" probe
