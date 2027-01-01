"""Startprogramm für die fertige App (Mac-App und Windows-EXE).

Bringt Python mit und legt die eigentlichen Dateien beim ersten Start in den
Benutzerordner. Von dort laufen sie, damit Updates ohne neue App funktionieren.
"""
import os
import runpy
import shutil
import subprocess
import sys
from pathlib import Path

SEED = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parent / "build")) / "seed"


def modules_for_server():
    """Wird nie aufgerufen. Sagt PyInstaller, welche Module server.py braucht."""
    import server  # noqa: F401


def home():
    # Der Ordner behält den alten Namen „3D-Avatar“, damit Modelle und Einstellungen von früher da sind
    if os.environ.get("AVATAR_HOME"):
        return Path(os.environ["AVATAR_HOME"])
    if os.name == "nt":
        return Path(os.environ.get("LOCALAPPDATA", Path.home())) / "3D-Avatar"
    if sys.platform == "darwin":
        return Path.home() / "Library" / "Application Support" / "3D-Avatar"
    return Path.home() / ".local" / "share" / "3d-avatar"


def version(folder):
    try:
        return tuple(int(x) for x in (folder / "VERSION").read_text(encoding="utf-8").strip().split("."))
    except (OSError, ValueError):
        return ()


def prepare(target):
    """Dateien anlegen oder erneuern, wenn diese App neuer ist. data/ bleibt unberührt."""
    target.mkdir(parents=True, exist_ok=True)
    if version(target) >= version(SEED) and (target / "server.py").is_file() and (target / "app/index.html").is_file():
        return
    for item in sorted(SEED.iterdir(), key=lambda p: p.name == "VERSION"):  # VERSION zuletzt
        dest = target / item.name
        if item.is_dir():
            shutil.rmtree(dest, ignore_errors=True)
            shutil.copytree(item, dest)
        else:
            shutil.copy2(item, dest)


def main():
    target = home()
    (target / "data").mkdir(parents=True, exist_ok=True)
    if sys.stdout is None or getattr(sys, "frozen", False):
        # Ohne Fenster gibt es keine Ausgabe, deshalb in eine Datei
        out = open(target / "data" / "protokoll.txt", "a" if "--serve" in sys.argv else "w", encoding="utf-8", buffering=1)
        sys.stdout = sys.stderr = out
    script = target / "server.py"
    os.environ["AVATAR_APP"] = "1"

    if "--serve" not in sys.argv and "--supervise" not in sys.argv:
        prepare(target)
        # Eigener Hintergrundprozess, damit ein zweiter Doppelklick das Dashboard wieder öffnet
        cmd = [sys.executable] if getattr(sys, "frozen", False) else [sys.executable, str(Path(__file__).resolve())]
        env = {**os.environ, "PYINSTALLER_RESET_ENVIRONMENT": "1"}
        quiet = {"stdin": subprocess.DEVNULL, "stdout": subprocess.DEVNULL, "stderr": subprocess.DEVNULL}
        if os.name == "nt":
            quiet["creationflags"] = subprocess.DETACHED_PROCESS | subprocess.CREATE_NEW_PROCESS_GROUP
        else:
            quiet["start_new_session"] = True
        subprocess.Popen([*cmd, "--supervise", *sys.argv[1:]], env=env, **quiet)
        return

    args = [a for a in sys.argv[1:] if a != "--supervise" and not a.endswith("server.py")]
    sys.argv = [str(script), *args]
    runpy.run_path(str(script), run_name="__main__")


if __name__ == "__main__":
    main()
