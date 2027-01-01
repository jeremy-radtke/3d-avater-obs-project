# PyInstaller-Bauplan: pyinstaller build/avatar.spec
import sys
from pathlib import Path

root = Path(SPECPATH).parent
version = (root / "VERSION").read_text().strip()
seed = ["server.py", "start.command", "start.bat", "install.sh", "README.md", "VERSION"]

a = Analysis(
    [str(root / "launcher.py")],
    pathex=[str(root)],
    datas=[(str(root / "app"), "seed/app")] + [(str(root / f), "seed") for f in seed],
    # Mehr als server.py heute braucht, damit spätere Updates ohne neue App auskommen
    hiddenimports=["ctypes", "ctypes.util", "ctypes.wintypes", "queue", "socket", "ssl", "hashlib", "secrets", "uuid",
                   "asyncio", "sqlite3", "csv", "html", "base64", "logging", "dataclasses", "enum", "math", "random", "wave"],
    excludes=["tkinter"],
)
pyz = PYZ(a.pure)
icon = str(root / "build/icon.png")

if sys.platform == "darwin":
    exe = EXE(pyz, a.scripts, exclude_binaries=True, name="3D-Avatar", console=False, icon=icon)
    files = COLLECT(exe, a.binaries, a.datas, name="3D-Avatar")
    BUNDLE(
        files,
        name="3D-Avatar.app",
        icon=icon,
        bundle_identifier="io.github.jeremy-radtke.3d-avatar",
        version=version,
        info_plist={"LSUIElement": True, "CFBundleDisplayName": "3D-Avatar"},
    )
else:
    EXE(pyz, a.scripts, a.binaries, a.datas, name="3D-Avatar", console=False, icon=icon)
