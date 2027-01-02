#!/bin/bash
# Double-click starts VTuber Engine (macOS and Linux)
cd "$(dirname "$0")" || exit 1
for py in /opt/homebrew/bin/python3 /usr/local/bin/python3 /Library/Frameworks/Python.framework/Versions/Current/bin/python3 /usr/bin/python3; do
  [ -x "$py" ] || continue
  # Without the developer tools, /usr/bin/python3 on the Mac is only a placeholder
  if [ "$py" = /usr/bin/python3 ] && [ "$(uname)" = Darwin ] && ! xcode-select -p >/dev/null 2>&1; then continue; fi
  if "$py" -c 'import sys; sys.exit(sys.version_info < (3, 9))' 2>/dev/null; then
    exec "$py" server.py "$@"
  fi
done
echo "Python 3.9 or newer is missing. Please install it and start again:"
echo "https://www.python.org/downloads/"
read -r -p "Press Enter to close "
