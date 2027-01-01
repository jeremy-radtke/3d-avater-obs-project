#!/bin/bash
# Installiert die VTuber Engine nach ~/Applications (macOS). Kein Admin-Passwort, kein Python nötig.
set -euo pipefail

main() {
  local url="${AVATAR_APP_URL:-https://github.com/jeremy-radtke/vtuber-engine-project/releases/latest/download/VTuber-Engine-macOS.zip}"
  local folder="${AVATAR_DIR:-$HOME/Applications}"
  local app="$folder/VTuber Engine.app"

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
  echo "Lade VTuber Engine ..."
  curl -fL --progress-bar "$url" -o "$tmp/app.zip" || { echo "Der Download hat nicht geklappt. Internet prüfen und nochmal versuchen."; exit 1; }
  ditto -x -k "$tmp/app.zip" "$tmp/neu"
  [ -x "$tmp/neu/VTuber Engine.app/Contents/MacOS/VTuber-Engine" ] || { echo "Der Download ist unvollständig. Bitte nochmal versuchen."; exit 1; }
  mkdir -p "$folder"
  if [ -e "$app" ]; then mv "$app" "$tmp/alt.app"; fi
  # Gleiche App unter ihrem früheren Namen
  if [ -e "$folder/3D-Avatar.app" ]; then mv "$folder/3D-Avatar.app" "$tmp/frueher.app"; fi
  mv "$tmp/neu/VTuber Engine.app" "$app"
  echo "Fertig. Du findest „VTuber Engine“ ab jetzt in Spotlight (Cmd + Leertaste) und im Ordner Programme deines Benutzers."
  [ -n "${AVATAR_NO_OPEN:-}" ] || open "$app"
}

main "$@"
