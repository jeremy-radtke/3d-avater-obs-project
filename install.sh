#!/bin/bash
# Installiert die 3D-Avatar-App nach ~/Applications (macOS). Kein Admin-Passwort, kein Python nötig.
set -euo pipefail

main() {
  local url="${AVATAR_APP_URL:-https://github.com/jeremy-radtke/3d-avater-obs-project/releases/latest/download/3D-Avatar-macOS.zip}"
  local folder="${AVATAR_DIR:-$HOME/Applications}"
  local app="$folder/3D-Avatar.app"

  if [ "$(uname)" != Darwin ]; then
    echo "Dieser Befehl ist nur für den Mac. Windows: EXE unter „Releases“ auf GitHub."
    exit 1
  fi
  if [ "$(uname -m)" != arm64 ] && [ "$(sysctl -n hw.optional.arm64 2>/dev/null || echo 0)" != 1 ]; then
    echo "Die App läuft nur auf Macs mit Apple-Chip (M1 oder neuer)."
    echo "Auf Intel-Macs: ZIP von GitHub laden und start.command doppelklicken."
    exit 1
  fi

  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' EXIT
  echo "Lade 3D-Avatar ..."
  curl -fL --progress-bar "$url" -o "$tmp/app.zip" || { echo "Der Download hat nicht geklappt. Internet prüfen und nochmal versuchen."; exit 1; }
  ditto -x -k "$tmp/app.zip" "$tmp/neu"
  [ -x "$tmp/neu/3D-Avatar.app/Contents/MacOS/3D-Avatar" ] || { echo "Der Download ist unvollständig. Bitte nochmal versuchen."; exit 1; }
  mkdir -p "$folder"
  if [ -e "$app" ]; then mv "$app" "$tmp/alt.app"; fi
  mv "$tmp/neu/3D-Avatar.app" "$app"
  echo "Fertig. Du findest „3D-Avatar“ ab jetzt in Spotlight (Cmd + Leertaste) und im Ordner Programme deines Benutzers."
  [ -n "${AVATAR_NO_OPEN:-}" ] || open "$app"
}

main "$@"
