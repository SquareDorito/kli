#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
NATIVE_DIR="$ROOT_DIR/native"
DIST_DIR="$NATIVE_DIR/dist"
APP_BUNDLE="$DIST_DIR/KLI.app"
INSTALL_PATH="/Applications/KLI.app"

INSTALL=0
CONFIG="release"

for arg in "$@"; do
  case "$arg" in
    --install) INSTALL=1 ;;
    --debug) CONFIG="debug" ;;
    --release) CONFIG="release" ;;
    *)
      echo "Unknown option: $arg" >&2
      echo "Usage: $0 [--release|--debug] [--install]" >&2
      exit 1
      ;;
  esac
done

export DEVELOPER_DIR="/Applications/Xcode.app/Contents/Developer"

echo "[KLI.app] Building KliMac ($CONFIG)..."
(cd "$NATIVE_DIR" && swift build -c "$CONFIG")

# Locate SwiftPM products directory (handles both Xcode-style out/Products and classic .build/<triple>)
PRODUCTS_DIR=""
if [[ "$CONFIG" == "release" ]]; then
  for cand in \
    "$NATIVE_DIR/.build/out/Products/Release" \
    "$NATIVE_DIR/.build/arm64-apple-macosx/release" \
    "$NATIVE_DIR/.build/x86_64-apple-macosx/release" \
    "$NATIVE_DIR/.build/release"; do
    if [[ -x "$cand/KliMac" ]]; then
      PRODUCTS_DIR="$cand"
      break
    fi
  done
else
  for cand in \
    "$NATIVE_DIR/.build/out/Products/Debug" \
    "$NATIVE_DIR/.build/arm64-apple-macosx/debug" \
    "$NATIVE_DIR/.build/x86_64-apple-macosx/debug" \
    "$NATIVE_DIR/.build/debug"; do
    if [[ -x "$cand/KliMac" ]]; then
      PRODUCTS_DIR="$cand"
      break
    fi
  done
fi

if [[ -z "$PRODUCTS_DIR" || ! -x "$PRODUCTS_DIR/KliMac" ]]; then
  echo "[KLI.app] ERROR: Built KliMac executable not found under $NATIVE_DIR/.build" >&2
  exit 1
fi

echo "[KLI.app] Found binary at $PRODUCTS_DIR/KliMac"

# Generate AppIcon.icns
ICONSET_DIR="$DIST_DIR/AppIcon.iconset"
ICNS_PATH="$DIST_DIR/AppIcon.icns"
rm -rf "$ICONSET_DIR" "$ICNS_PATH"
mkdir -p "$DIST_DIR"
swift "$ROOT_DIR/scripts/generate-mac-icon.swift" "$ICONSET_DIR"
iconutil -c icns "$ICONSET_DIR" -o "$ICNS_PATH"
rm -rf "$ICONSET_DIR"

# Assemble .app bundle
rm -rf "$APP_BUNDLE"
mkdir -p "$APP_BUNDLE/Contents/MacOS" "$APP_BUNDLE/Contents/Resources"

cp "$PRODUCTS_DIR/KliMac" "$APP_BUNDLE/Contents/MacOS/KliMac"
chmod +x "$APP_BUNDLE/Contents/MacOS/KliMac"
cp "$NATIVE_DIR/packaging/Info.plist" "$APP_BUNDLE/Contents/Info.plist"
cp "$ICNS_PATH" "$APP_BUNDLE/Contents/Resources/AppIcon.icns"

# Copy SwiftPM resource bundles (e.g. GhosttyKit_GhosttyTerminal.bundle)
shopt -s nullglob
for bundle in "$PRODUCTS_DIR"/*.bundle; do
  echo "[KLI.app] Bundling resource: $(basename "$bundle")"
  ditto "$bundle" "$APP_BUNDLE/Contents/Resources/$(basename "$bundle")"
done
shopt -u nullglob

# Ad-hoc codesign with non-sandboxed entitlements
echo "[KLI.app] Codesigning $APP_BUNDLE..."
codesign --force --deep --sign - \
  --entitlements "$NATIVE_DIR/packaging/KLI.entitlements" \
  "$APP_BUNDLE"

codesign --verify --deep --strict "$APP_BUNDLE"
echo "[KLI.app] Built & verified: $APP_BUNDLE"

if [[ "$INSTALL" -eq 1 ]]; then
  echo "[KLI.app] Installing to $INSTALL_PATH..."
  rm -rf "$INSTALL_PATH"
  ditto "$APP_BUNDLE" "$INSTALL_PATH"
  echo "[KLI.app] Installed to $INSTALL_PATH"
fi
