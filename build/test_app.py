"""Startet die gebaute App wirklich und prüft sie: python build/test_app.py <Programm>"""
import json
import os
import subprocess
import sys
import tempfile
import time
import urllib.request

PORT = "8465"  # eigener Port, damit eine laufende VTuber Engine nicht stört
BASE = "http://127.0.0.1:" + PORT
HEADERS = {"Origin": BASE, "X-Avatar": "1"}
opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))


with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "VERSION"), encoding="utf-8") as f:
    VERSION = f.read().strip()
with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "app", "neu.json"), encoding="utf-8") as f:
    if json.load(f)[0]["version"] != VERSION:
        sys.exit(f"FEHLER: In app/neu.json fehlen die Notizen für {VERSION}.")


def call(path, post=False, data=None):
    req = urllib.request.Request(BASE + path, data=json.dumps(data or {}).encode() if post else None, headers=HEADERS if post else {})
    with opener.open(req, timeout=3) as r:
        return json.loads(r.read())


def wait(check, seconds, what):
    end = time.time() + seconds
    while time.time() < end:
        try:
            if check():
                print("ok:", what, flush=True)
                return
        except OSError:
            pass
        time.sleep(0.3)
    sys.exit("FEHLER: " + what)


def gone():
    try:
        call("/api/state")
        return False
    except OSError:
        return True


with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as home:
    env = {**os.environ, "AVATAR_HOME": home, "AVATAR_PORT": PORT}
    subprocess.run([sys.argv[1], "--no-browser"], env=env, timeout=60, check=True)
    try:
        wait(lambda: call("/api/state")["app"] == "3d-avatar", 60, "startet")
        with opener.open(BASE + "/", timeout=3) as r:
            assert b"VTuber Engine" in r.read()
        models = call("/api/models")
        assert models[0]["title"], models
        print("ok: Dashboard und Modell", flush=True)
        call("/api/settings", post=True, data={"global_keys": True})
        wait(lambda: call("/api/state")["hotkeys"]["ready"], 60, "globale Tasten antworten")
        keys = call("/api/state")["hotkeys"]
        print("Tasten:", keys, flush=True)
        assert not keys["error"], keys
        first = call("/api/log")["started"]
        call("/api/restart", post=True)
        wait(lambda: call("/api/log")["started"] != first, 60, "Neustart")
        subprocess.run([sys.argv[1], "--no-browser"], env=env, timeout=60, check=True)
        time.sleep(3)
        assert call("/api/state")["app"] == "3d-avatar"
        print("ok: zweiter Doppelklick", flush=True)
        call("/api/quit", post=True)
        wait(gone, 15, "beendet")
        time.sleep(2)
    except BaseException:
        log = os.path.join(home, "data", "protokoll.txt")
        print(open(log, encoding="utf-8").read() if os.path.exists(log) else "kein Protokoll")
        raise
