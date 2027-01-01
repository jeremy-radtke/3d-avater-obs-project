#!/bin/bash
# Doppelklick startet die VTuber Engine (macOS und Linux)
cd "$(dirname "$0")" || exit 1
for py in /opt/homebrew/bin/python3 /usr/local/bin/python3 /Library/Frameworks/Python.framework/Versions/Current/bin/python3 /usr/bin/python3; do
  [ -x "$py" ] || continue
  # /usr/bin/python3 ist auf dem Mac ohne Entwicklertools nur ein Platzhalter
  if [ "$py" = /usr/bin/python3 ] && [ "$(uname)" = Darwin ] && ! xcode-select -p >/dev/null 2>&1; then continue; fi
  if "$py" -c 'import sys; sys.exit(sys.version_info < (3, 9))' 2>/dev/null; then
    exec "$py" server.py "$@"
  fi
done
echo "Python 3.9 oder neuer fehlt. Bitte installieren und dann nochmal starten:"
echo "https://www.python.org/downloads/"
read -r -p "Enter zum Schließen "
