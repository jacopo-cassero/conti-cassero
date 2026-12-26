#!/bin/bash
# Crea "Conti Cassero.app" nella cartella mac/ partendo dai file dell'app web.
set -euo pipefail
cd "$(dirname "$0")/.."
APP="mac/Conti Cassero.app"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources/web/icone"
swiftc -O -o "$APP/Contents/MacOS/ContiCassero" mac/main.swift -framework Cocoa -framework WebKit -framework UniformTypeIdentifiers
cp index.html app.js scontrino.js styles.css config.js manifest.webmanifest "$APP/Contents/Resources/web/"
cp icone/* "$APP/Contents/Resources/web/icone/"
# icona: logo su piastra arancione (rigenerabile con: swift mac/icona.swift icone/icona-512.png icone/icona-mac-1024.png)
SET=$(mktemp -d)/Conti.iconset; mkdir -p "$SET"
for s in 16 32 128 256 512; do
  sips -z $s $s icone/icona-mac-1024.png --out "$SET/icon_${s}x${s}.png" >/dev/null
  d=$((s*2)); [ $d -le 512 ] && sips -z $d $d icone/icona-mac-1024.png --out "$SET/icon_${s}x${s}@2x.png" >/dev/null
done
sips -z 1024 1024 icone/icona-mac-1024.png --out "$SET/icon_512x512@2x.png" >/dev/null
iconutil -c icns "$SET" -o "$APP/Contents/Resources/Conti.icns"
cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>Conti Cassero</string>
  <key>CFBundleDisplayName</key><string>Conti Cassero</string>
  <key>CFBundleIdentifier</key><string>it.casseroinstallazioni.conti</string>
  <key>CFBundleExecutable</key><string>ContiCassero</string>
  <key>CFBundleIconFile</key><string>Conti</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSMinimumSystemVersion</key><string>12.0</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>LSApplicationCategoryType</key><string>public.app-category.business</string>
</dict></plist>
PLIST
codesign --force --deep --sign - "$APP"
echo "Creata: $APP"
