#!/bin/bash
# Installiert den 3D-Avatar nach ~/3D-Avatar (macOS). Kein Admin-Passwort nötig.
set -euo pipefail

main() {
  local zip_url="${AVATAR_ZIP_URL:-https://codeload.github.com/jeremy-radtke/3d-avater-obs-project/zip/refs/heads/main}"
  local target="${AVATAR_DIR:-$HOME/3D-Avatar}"
  local starter="$HOME/Desktop/3D-Avatar starten.command"

  if [ -e "$target" ]; then
    echo "Schon installiert: $target"
    echo "Updates gibt es im Dashboard unter „Update“."
    exit 0
  fi

  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' EXIT
  echo "Lade 3D-Avatar ..."
  curl -fsSL "$zip_url" -o "$tmp/app.zip"
  unzip -q "$tmp/app.zip" -d "$tmp/neu"
  local found=("$tmp/neu"/*/server.py)
  [ -f "${found[0]}" ] || { echo "Der Download ist unvollständig. Bitte nochmal versuchen."; exit 1; }
  mv "$(dirname "${found[0]}")" "$target"
  chmod +x "$target/start.command"

  if [ -d "$HOME/Desktop" ] && [ ! -e "$starter" ]; then
    printf '#!/bin/bash\nexec "%s/start.command"\n' "$target" > "$starter"
    chmod +x "$starter"
    echo "Auf dem Schreibtisch liegt jetzt „3D-Avatar starten“."
  fi
  echo "Fertig: $target"
  echo "Starten: Doppelklick auf „3D-Avatar starten“ oder"
  echo "  $target/start.command"
}

main "$@"
