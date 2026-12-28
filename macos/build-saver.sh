#!/bin/sh
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
ROOT_DIR=$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd)

SWIFT_SRC="$ROOT_DIR/macos/MolecularUniverseSaver.swift"
PLIST_SRC="$ROOT_DIR/macos/Info.plist"
ICON_SRC="$ROOT_DIR/desktop/icon.icns"
DIST_DIR="$ROOT_DIR/dist"
SAVER_DIR="$ROOT_DIR/release/MolecularUniverse.saver"
ZIP_PATH="$ROOT_DIR/release/MolecularUniverse.saver.zip"

VERIFY_ONLY=0
for arg in "$@"; do
  case "$arg" in
    --verify-only)
      VERIFY_ONLY=1
      ;;
    -h|--help)
      echo "Usage: sh macos/build-saver.sh [--verify-only]"
      exit 0
      ;;
    *)
      echo "macos/build-saver.sh: unknown argument '$arg'" >&2
      exit 1
      ;;
  esac
done

[ -s "$SWIFT_SRC" ] || {
  echo "macos/build-saver.sh: missing $SWIFT_SRC" >&2
  exit 1
}

[ -s "$PLIST_SRC" ] || {
  echo "macos/build-saver.sh: missing $PLIST_SRC" >&2
  exit 1
}

[ -s "$ICON_SRC" ] || {
  echo "macos/build-saver.sh: missing $ICON_SRC" >&2
  exit 1
}

for key in CFBundleIdentifier CFBundleExecutable CFBundleName CFBundlePackageType NSPrincipalClass LSMinimumSystemVersion; do
  grep -q "<key>$key</key>" "$PLIST_SRC" || {
    echo "macos/build-saver.sh: Info.plist is missing required key $key" >&2
    exit 1
  }
done

grep -q "@objc(MolecularUniverseView)" "$SWIFT_SRC" || {
  echo "macos/build-saver.sh: Swift principal class @objc(MolecularUniverseView) not found" >&2
  exit 1
}

grep -q "<string>MolecularUniverseView</string>" "$PLIST_SRC" || {
  echo "macos/build-saver.sh: Info.plist NSPrincipalClass does not match MolecularUniverseView" >&2
  exit 1
}

if [ -d "$DIST_DIR" ] && [ ! -f "$DIST_DIR/index.html" ]; then
  echo "macos/build-saver.sh: dist/ exists but dist/index.html is missing" >&2
  exit 1
fi

if command -v plutil >/dev/null 2>&1; then
  plutil -lint "$PLIST_SRC" >/dev/null
fi

if [ "$VERIFY_ONLY" -eq 1 ]; then
  echo "Verified macOS ScreenSaver sources: $SWIFT_SRC and $PLIST_SRC"
  exit 0
fi

if [ "$(uname -s)" != "Darwin" ]; then
  echo "macos/build-saver.sh: building MolecularUniverse.saver requires macOS (Darwin); use --verify-only on other platforms" >&2
  exit 1
fi

if [ ! -f "$DIST_DIR/index.html" ]; then
  (cd "$ROOT_DIR" && npm run build)
fi

[ -f "$DIST_DIR/index.html" ] || {
  echo "macos/build-saver.sh: dist/index.html is missing after npm run build" >&2
  exit 1
}

TMP_DIR=$(mktemp -d)
trap 'rm -rf "$TMP_DIR"' EXIT INT TERM

if command -v xcrun >/dev/null 2>&1; then
  SDK_PATH=$(xcrun --show-sdk-path --sdk macosx)
  compile_arch() {
    xcrun swiftc \
      -sdk "$SDK_PATH" \
      -parse-as-library \
      -emit-library \
      -O \
      -module-name MolecularUniverseSaver \
      -target "$1" \
      -framework ScreenSaver \
      -framework WebKit \
      -framework AppKit \
      "$SWIFT_SRC" \
      -o "$2"
  }
else
  compile_arch() {
    swiftc \
      -parse-as-library \
      -emit-library \
      -O \
      -module-name MolecularUniverseSaver \
      -target "$1" \
      -framework ScreenSaver \
      -framework WebKit \
      -framework AppKit \
      "$SWIFT_SRC" \
      -o "$2"
  }
fi

compile_arch "arm64-apple-macos13.0" "$TMP_DIR/MolecularUniverse-arm64"
compile_arch "x86_64-apple-macos13.0" "$TMP_DIR/MolecularUniverse-x86_64"

rm -rf "$SAVER_DIR" "$ZIP_PATH"
mkdir -p "$SAVER_DIR/Contents/MacOS" "$SAVER_DIR/Contents/Resources"

lipo -create \
  "$TMP_DIR/MolecularUniverse-arm64" \
  "$TMP_DIR/MolecularUniverse-x86_64" \
  -output "$SAVER_DIR/Contents/MacOS/MolecularUniverse"
chmod 755 "$SAVER_DIR/Contents/MacOS/MolecularUniverse"

cp "$PLIST_SRC" "$SAVER_DIR/Contents/Info.plist"
cp "$ICON_SRC" "$SAVER_DIR/Contents/Resources/icon.icns"
cp -R "$DIST_DIR" "$SAVER_DIR/Contents/Resources/dist"

codesign --force --deep --sign - "$SAVER_DIR"
ditto -c -k --keepParent "$SAVER_DIR" "$ZIP_PATH"

echo "Built $SAVER_DIR and $ZIP_PATH"
