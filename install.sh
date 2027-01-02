#!/bin/bash
# Installs VTuber Engine to ~/Applications (macOS). No admin password, no Python needed.
set -euo pipefail

main() {
  local url="${AVATAR_APP_URL:-https://github.com/jeremy-radtke/vtuber-engine-project/releases/latest/download/VTuber-Engine-macOS.zip}"
  local folder="${AVATAR_DIR:-$HOME/Applications}"
  local app="$folder/VTuber Engine.app"

  if [ "$(uname)" != Darwin ]; then
    echo "This command is for the Mac only. Windows: get the EXE under 'Releases' on GitHub."
    exit 1
  fi
  if [ "$(uname -m)" != arm64 ] && [ "$(sysctl -n hw.optional.arm64 2>/dev/null || echo 0)" != 1 ]; then
    echo "The app only runs on Macs with an Apple chip (M1 or newer)."
    echo "On Intel Macs: download the ZIP from GitHub and double-click start.command."
    exit 1
  fi

  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' EXIT
  echo "Downloading VTuber Engine ..."
  curl -fL --progress-bar "$url" -o "$tmp/app.zip" || { echo "The download failed. Check your internet connection and try again."; exit 1; }
  ditto -x -k "$tmp/app.zip" "$tmp/neu"
  [ -x "$tmp/neu/VTuber Engine.app/Contents/MacOS/VTuber-Engine" ] || { echo "The download is incomplete. Please try again."; exit 1; }
  mkdir -p "$folder"
  if [ -e "$app" ]; then mv "$app" "$tmp/alt.app"; fi
  # Same app under its earlier name
  if [ -e "$folder/3D-Avatar.app" ]; then mv "$folder/3D-Avatar.app" "$tmp/frueher.app"; fi
  mv "$tmp/neu/VTuber Engine.app" "$app"
  echo "Done. You can now find 'VTuber Engine' in Spotlight (Cmd + Space) and in the Applications folder of your user."
  [ -n "${AVATAR_NO_OPEN:-}" ] || open "$app"
}

main "$@"
