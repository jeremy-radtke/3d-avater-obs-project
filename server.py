#!/usr/bin/env python3
"""VTuber Engine: lokaler Webserver, Terminal-Anzeige und Updater.

Nur Python-Standardbibliothek, ab Python 3.9. Läuft ausschließlich auf 127.0.0.1.
"""
import base64
import hashlib
import http.client
import io
import json
import os
import re
import shutil
import signal
import socket
import ssl
import struct
import subprocess
import sys
import threading
import time
import unicodedata
import urllib.error
import urllib.request
import webbrowser
import zipfile
import zlib
from collections import deque
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, quote, unquote, urlencode, urlsplit

ROOT = Path(__file__).resolve().parent
APP = ROOT / "app"
DATA = ROOT / "data"  # eigene Modelle und Einstellungen, bleibt bei Updates erhalten
USER_MODELS = DATA / "models"
FIGURES = DATA / "figuren"  # eigene 2D-Figuren, je ein Ordner mit Bildern
SLEEP = DATA / "afk"  # Schlafbilder für 3D-Modelle und den Comic-Kopf, bei eigenen Figuren liegt es im Figurordner
ITEMS = DATA / "gegenstaende"  # Hüte, Brillen, Tassen: Bilder, GIFs, GLB und Töne
SCENES = DATA / "szenen.json"
SOUNDS = (".mp3", ".wav", ".ogg", ".m4a")
THUMBS = DATA / "thumbs"  # Vorschaubilder, die im Browser aus den Modellen gerendert wurden
MOODS = ("neutral", "happy", "angry", "sad", "relaxed", "surprised", "tired", "wink", "skeptical", "shocked")
EXTRA = tuple(f"x{n}" for n in range(1, 21))  # weitere Zustände eigener 2D-Figuren, ohne feste Bedeutung
STATES = MOODS + EXTRA
FACE_MOODS = ("happy", "angry", "sad", "surprised")  # erkennt app/emotion.js am Gesicht
MAX_ITEMS = 20  # pro Avatar
MAX_SCENES = 30
EMOTES = ("wave", "cheer", "dance", "bow", "jump")
ACTIONS = [f"mood:{m}" for m in STATES] + [f"emote:{e}" for e in EMOTES] + ["center", "calibrate", "afk", "mute"] + [f"item:{n}" for n in range(1, MAX_ITEMS + 1)] + [f"scene:{n}" for n in range(1, 11)] + ["silence"] + [f"show:{s}" for s in ("2d", "3d", "both", "none")] + ["viewers:stop", "viewers:go"]
VIEWER_ACTIONS = [f"mood:{m}" for m in STATES[1:]] + [f"emote:{e}" for e in EMOTES]  # dazu Effekte und Töne, siehe viewer_may
REACT = ("mouth", "head", "hands", "moods", "emotes")  # worauf ein Avatar in OBS reagiert
# Ohne weitere Tasten, damit es nichts mit Buchstaben und Textfeldern zu tun bekommt
KEYS = [f"F{n}" for n in range(1, 13)] + [str(n) for n in range(10)]
DEFAULT_KEYS = {**{f"mood:{m}": f"F{n}" for n, m in enumerate(MOODS, 1)},
                **{f"emote:{e}": str(n) for n, e in enumerate(EMOTES, 1)}, "center": "0", "calibrate": "9", "afk": "8", "mute": "7"}
# Gehören zum Rechner und zum Sitzplatz, nicht in ein Profil
OWN = ("lang", "afk_over", "keys", "global_keys", "modifier", "calibration", "neutral_face", "cam_device", "mic_device", "power", "sound_out",
       "twitch_rules", "twitch_stop", "twitch_pause", "twitch_user_pause", "twitch_hold")
MODIFIERS = ("ctrl+shift", "ctrl+alt", "alt+shift")
SLOTS = ("normal", "mouth", "blink", "both", "rig", "afk",  # rig: bewegte Ebenen aus PNGTuber Plus
         *(f"mood_{m}{end}" for m in STATES[1:] for end in ("", "_mouth", "_blink", "_both")))
STATE_ENDS = ("", "_mouth", "_blink", "_both")  # ein Zustand sind bis zu vier Bilder
MAX_STATE_NAME = 40
SETTINGS = DATA / "settings.json"
PROFILES = DATA / "profile.json"
TWITCH_FILE = DATA / "twitch.json"  # Anmeldung, nur hier. Kommt nie in Profile, Protokoll oder Dashboard.

REPO = "jeremy-radtke/vtuber-engine-project"
BRANCH = "main"
RAW_URL = os.environ.get("AVATAR_RAW_URL", f"https://raw.githubusercontent.com/{REPO}/{BRANCH}/VERSION")
NEU_URL = os.environ.get("AVATAR_NEU_URL", f"https://raw.githubusercontent.com/{REPO}/{BRANCH}/app/neu.json")
ZIP_URL = os.environ.get("AVATAR_ZIP_URL", f"https://codeload.github.com/{REPO}/zip/refs/heads/{BRANCH}")
# Öffentliche Kennung der bei Twitch registrierten App (Typ „Public“), kein Geheimnis
TWITCH_ID = os.environ.get("AVATAR_TWITCH_ID", "xuh77h23uomn4f1vjc8ve2ifynj0zy")
TWITCH_AUTH = os.environ.get("AVATAR_TWITCH_AUTH", "https://id.twitch.tv/oauth2")
TWITCH_API = os.environ.get("AVATAR_TWITCH_API", "https://api.twitch.tv/helix")
TWITCH_WS = os.environ.get("AVATAR_TWITCH_WS", "wss://eventsub.wss.twitch.tv/ws")
TWITCH_SCOPES = "user:read:chat channel:read:redemptions moderator:read:followers channel:read:subscriptions"  # nur lesen
# Zusätzliche Auslöser: Ereignis bei Twitch, Version, Art der Zuordnung, nötige Erlaubnis
TWITCH_EXTRA = (("channel.follow", "2", "follow", "moderator:read:followers"),
                ("channel.subscribe", "1", "sub", "channel:read:subscriptions"),
                ("channel.subscription.message", "1", "sub", "channel:read:subscriptions"),
                ("channel.subscription.gift", "1", "sub", "channel:read:subscriptions"))
MAX_RULES = 50
MAX_WAITING = 20  # so viele Einlösungen warten höchstens auf die Pause
# Patch Notes aus dem Netz begrenzen: Größe, Anzahl, Länge
MAX_NOTES_BYTES = 100_000
MAX_NOTE_ENTRIES = 60
MAX_NOTE_LINES = 8
MAX_NOTE_LEN = 300
# Nur das wird bei einem Update ersetzt
# Neuere App-Dateien kommen mit, launcher.py steckt fest in der App
MANAGED = ["app", "server.py", "start.command", "start.bat", "install.sh", "README.md", "VERSION"]

PORTS = [int(os.environ["AVATAR_PORT"])] if os.environ.get("AVATAR_PORT") else range(8420, 8430)
MAX_MODEL = 300 * 1024 * 1024
MAX_ITEM = 50 * 1024 * 1024
MAX_IMAGE = 20 * 1024 * 1024
MAX_RIG = 100 * 1024 * 1024
MAX_FRAMES = 300  # pro Animation, app/veado.js hat dieselben Grenzen
MAX_FRAME_PIXELS = 300_000_000  # Breite mal Höhe mal Bilder
RESTART = 42
LANGS = ("de", "en")
DEFAULTS = {"lang": "de", "model": "builtin/test.vrm", "figure": "builtin/comic", "background": "dark", "hands": False, "zoom": 1.0, "view": "portrait",
            # Mund und Eingabe
            "camera": True, "mouth": "camera", "mic": 0.7,
            # gewählte Geräte als {"id", "label"}, leer heißt Standard des Systems
            "cam_device": "", "mic_device": "",
            # Bewegung der 2D-Figuren, 0 ist aus, 1 normal, 2 stark
            "follow_x": 0.0, "follow_y": 0.0, "tilt": 0.0, "bounce": 1.0, "sway": 0.5, "talk_only": False,
            # Platz in der OBS-Szene: Mitte, Abstand unten, Größe, gespiegelt
            "place_3d": [0.5, 0.0, 1.0, 0], "place_2d": [0.5, 0.0, 1.0, 0],
            # Was die OBS-Quelle zeigt, wer vorne steht und worauf jeder reagiert
            "show": "3d", "front": "2d",
            "react_3d": dict.fromkeys(REACT, True), "react_2d": dict.fromkeys(REACT, True),
            "power": "normal",
            # AFK: von selbst nach so vielen Sekunden ohne Gesicht und Stimme
            "afk_auto": False, "afk_after": 30.0,
            # Avatare, bei denen das Schlafbild über dem Avatar liegt statt ihn zu ersetzen
            "afk_over": [],
            # Gegenstände, jeder gehört zu einem Avatar. n ist die Nummer für Taste und Stream Deck.
            "items": [],
            # Wo Töne laufen: in der OBS-Quelle oder im Avatar-Fenster
            "sound_out": "obs",
            # Aussehen der 2D-Hände pro Figur: {"style", "color"}
            "hand_looks": {},
            # Ruhehaltung: Drehen, Nicken, Neigen, Blick seitlich, Blick hoch
            "calibration": [0.0, 0.0, 0.0, 0.0, 0.0],
            # Stimmung am Gesicht erkennen, und die Ruhemiene dazu (Reihenfolge wie in app/emotion.js)
            "auto_mood": False, "mood_sense": 0.6, "neutral_face": [],
            # Tasten, global gelten sie mit Zusatztaste auch in anderen Programmen
            "keys": DEFAULT_KEYS, "global_keys": False, "modifier": "ctrl+shift",
            # Was Zuschauer auf Twitch auslösen: {"kind": "chat", "reward", "follow" oder "sub", "match": Befehl, ID oder wie "kind", "title", "do"}
            "twitch_rules": [], "twitch_stop": False,
            # Sekunden: Pause zwischen zwei Aktionen, Pause pro Person im Chat, Dauer einer Stimmung
            "twitch_pause": 5.0, "twitch_user_pause": 30.0, "twitch_hold": 15.0}
RANGES = {"zoom": (0.2, 2), "mic": (0, 1), "follow_x": (0, 2), "follow_y": (0, 2), "tilt": (0, 2), "bounce": (0, 2), "sway": (0, 2), "afk_after": (10, 600), "mood_sense": (0, 1),
          "twitch_pause": (0, 120), "twitch_user_pause": (0, 600), "twitch_hold": (3, 120)}

settings = {"lang": "de"}  # echte Werte kommen beim Start
lock = threading.RLock()
figure_lock = threading.RLock()
update_lock = threading.Lock()
log_lines = deque(maxlen=200)
windows = {}  # offene Avatar-Fenster
plain_output = not sys.stdout or not sys.stdout.isatty()
as_app = os.environ.get("AVATAR_APP") == "1"  # Mac-App oder EXE, ohne Terminal
last_contact = time.monotonic()
started = time.time()
exit_code = 0
httpd = None
update_info = {"latest": None, "error": None, "notes": []}
scenes = None  # wird beim ersten Zugriff geladen
listeners = []  # offene Seiten, die Befehle und Bewegungen live bekommen
mood = "neutral"  # von Hand gewählt, hat Vorrang
face_mood = "neutral"  # am Gesicht erkannt
viewer_mood = None  # von Zuschauern ausgelöst, gilt nur kurz und liegt über den anderen
muted = False  # Mund bleibt zu, auch wenn du redest
afk = None  # "auto" oder "manual", solange der Avatar schläft
previous = None  # Version vor dem letzten Update
obs_view = None  # Bildgröße der zuletzt gesehenen OBS-Quelle
hotkeys = {"run": 0, "failed": [], "error": None, "ready": False}


class UserError(Exception):
    """Fehler, dessen Text direkt angezeigt werden darf."""


# ---------- Sprache ----------
# Deutsch steht im Code, app/en.json enthält die Übersetzungen. Fehlt eine, bleibt der deutsche Text.

words_cache = {}


def words():
    if settings.get("lang") != "en":
        return {}
    if not words_cache:
        try:
            words_cache.update(json.loads((APP / "en.json").read_text(encoding="utf-8")))
        except (OSError, ValueError, TypeError):
            pass
    return words_cache


patterns = []


def tr(text):
    """Übersetzt fertige Sätze. Solche mit eingesetzten Werten erkennt ein Muster, zum Beispiel „Modell entfernt: {0}“."""
    known = words()
    if not known or not isinstance(text, str):
        return text
    if text in known:
        return known[text]
    if not patterns:
        for de, en in known.items():
            if "{0}" in de and re.search(r"[A-Za-zÄÖÜäöü]{3}", de):
                patterns.append((re.compile(re.sub(r"\\\{\d\\\}", "(.+?)", re.escape(de)), re.S), [int(n) for n in re.findall(r"\{(\d)\}", de)], en))
    for pattern, order, en in patterns:
        found = pattern.fullmatch(text)
        if found:
            values = dict(zip(order, found.groups()))
            return re.sub(r"\{(\d)\}", lambda m: values.get(int(m[1]), ""), en)
    return text


def log(text):
    text = tr(text)
    line = f"{time.strftime('%H:%M:%S')}  {text}"
    log_lines.append(line)
    if plain_output:
        print(line, flush=True)


def version():
    return (ROOT / "VERSION").read_text(encoding="utf-8").strip()


# ---------- Einstellungen ----------

def read_settings():
    try:
        saved = json.loads(SETTINGS.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        saved = {}
    return clean_settings({**DEFAULTS, **(saved if isinstance(saved, dict) else {})})


def clean_settings(s):
    out = {**DEFAULTS, "keys": dict(DEFAULT_KEYS)}
    if isinstance(s.get("model"), str) and model_path(s["model"]):
        out["model"] = s["model"]
    if isinstance(s.get("figure"), str) and figure_dir(s["figure"]):
        out["figure"] = s["figure"]
    if s.get("lang") in LANGS:
        out["lang"] = s["lang"]
    if s.get("background") in ("dark", "green", "magenta"):
        out["background"] = s["background"]
    if s.get("view") in ("portrait", "full"):
        out["view"] = s["view"]
    if s.get("mouth") in ("camera", "mic", "both"):
        out["mouth"] = s["mouth"]
    for key, allowed in (("show", ("2d", "3d", "both", "none")), ("front", ("2d", "3d")), ("power", ("low", "normal", "high")), ("sound_out", ("obs", "window"))):
        if s.get(key) in allowed:
            out[key] = s[key]
    for key in ("react_3d", "react_2d"):
        given = s.get(key) if isinstance(s.get(key), dict) else {}
        out[key] = {k: given.get(k) is not False for k in REACT}
    if s.get("modifier") in MODIFIERS:
        out["modifier"] = s["modifier"]
    for key in ("place_3d", "place_2d"):
        p = s.get(key)
        if isinstance(p, list) and len(p) == 4 and all(isinstance(x, (int, float)) and x == x for x in p):
            out[key] = [*(round(min(high, max(low, float(x))), 4) for x, (low, high) in zip(p, ((-0.3, 1.3), (-1, 1), (0.15, 3)))), 1 if p[3] else 0]
    for key in ("cam_device", "mic_device"):
        d = s.get(key)
        if isinstance(d, dict) and isinstance(d.get("id"), str) and isinstance(d.get("label"), str) and d["id"]:
            out[key] = {"id": d["id"][:120], "label": d["label"][:120]}
        else:
            out[key] = ""  # Standardgerät des Systems
    cal = s.get("calibration")
    if isinstance(cal, list) and len(cal) == 5 and all(isinstance(x, (int, float)) and abs(x) <= 1.5 for x in cal):
        out["calibration"] = [round(float(x), 4) for x in cal]
    if isinstance(s.get("afk_over"), list):
        out["afk_over"] = [i for i in s["afk_over"] if isinstance(i, str) and len(i) < 250][:200]
    out["items"] = clean_items(s.get("items"))
    out["twitch_rules"] = clean_rules(s.get("twitch_rules"))
    looks = s.get("hand_looks")
    out["hand_looks"] = {
        k: {"style": v["style"], "color": v["color"].lower()} for k, v in list(looks.items())[:200]
        if isinstance(k, str) and len(k) < 250 and isinstance(v, dict) and v.get("style") in ("comic", "paw", "claws", "glove")
        and isinstance(v.get("color"), str) and re.fullmatch(r"#[0-9a-fA-F]{6}", v["color"])
    } if isinstance(looks, dict) else {}
    face = s.get("neutral_face")
    if isinstance(face, list) and len(face) == 11 and all(isinstance(x, (int, float)) and 0 <= x <= 1 for x in face):
        out["neutral_face"] = [round(float(x), 3) for x in face]
    if isinstance(s.get("keys"), dict):
        out["keys"], used = {}, set()
        free = {a: k for a, k in DEFAULT_KEYS.items() if k not in s["keys"].values()}
        for action in ACTIONS:
            # Neue Befehle bekommen ihre Standardtaste, wenn sie noch frei ist
            key = s["keys"][action] if action in s["keys"] else free.get(action)
            out["keys"][action] = key if key in KEYS and key not in used else None
            used.add(out["keys"][action])
    for key in ("hands", "camera", "talk_only", "global_keys", "afk_auto", "auto_mood", "twitch_stop"):
        if isinstance(s.get(key), bool):
            out[key] = s[key]
    for key, (low, high) in RANGES.items():
        try:
            value = float(s.get(key, out[key]))
        except (TypeError, ValueError):
            continue
        if low <= value <= high:
            out[key] = value
        elif value == value:  # kein NaN
            out[key] = float(low if value < low else high)
    return out


def item_path(file):
    kind, _, name = file.partition("/")
    if not name or name != Path(name).name or "\\" in name or name.startswith("."):
        return None
    path = {"builtin": APP / "items", "user": ITEMS}.get(kind, DATA / "nicht-da") / name
    return path if path.is_file() else None


ITEM_RANGES = {"x": (-6, 6, 0), "y": (-6, 6, 0), "z": (-6, 6, 0), "size": (0.05, 12, 0.5), "volume": (0, 1, 0.7), "rx": (-180, 180, 0), "ry": (-180, 180, 0), "rz": (-180, 180, 0)}


def clean_items(given):
    out, used = [], set()
    for i in given[:200] if isinstance(given, list) else []:
        if not isinstance(i, dict) or not isinstance(i.get("file"), str) or not isinstance(i.get("avatar"), str):
            continue
        n, avatar = i.get("n"), i["avatar"]
        is_3d = bool(model_path(avatar))
        if n not in range(1, MAX_ITEMS + 1) or isinstance(n, bool) or (avatar, n) in used or not item_path(i["file"]):
            continue
        if not is_3d and (i["file"].lower().endswith(".glb") or not (avatar == DEFAULTS["figure"] or figure_dir(avatar))):
            continue
        used.add((avatar, n))
        item = {"n": int(n), "file": i["file"], "avatar": avatar, "name": str(i.get("name") or "")[:40]}
        item["anchor"] = i.get("anchor") if i.get("anchor") in ("head", "chest", "left", "right", "stage") else "head"
        for key, (low, high, normal) in ITEM_RANGES.items():
            v = i.get(key, normal)
            ok = isinstance(v, (int, float)) and not isinstance(v, bool) and v == v
            item[key] = round(min(high, max(low, float(v))), 3) if ok else normal
        item.update(on=i.get("on") is not False, follow=i.get("follow") is not False, behind=i.get("behind") is True, front=i.get("front") is True,
                    pixel=i.get("pixel") is not False, auto=i.get("auto") is True)
        # Wann zuletzt ausgelöst, in Millisekunden. Nur für Effekte und Töne, die einmal laufen.
        play = i.get("play")
        item["play"] = play if isinstance(play, int) and not isinstance(play, bool) and 0 < play < 1e14 else 0
        sound = i["file"] if is_sound(i["file"]) else i.get("sound")
        item["sound"] = sound_file(sound)
        out.append(item)
    return out


def is_sound(file):
    return file.lower().endswith(SOUNDS)


def plays_once(file):
    """Töne, Explosion und Konfetti laufen einmal ab, statt ein- und ausgeschaltet zu werden."""
    return is_sound(file) or (file.endswith(".fx") and effect_info(item_path(file)).get("once") is True)


def effect_info(path):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError, AttributeError):
        return {}


def viewer_may(action):
    """Zuschauer lösen nur Stimmungen, Emotes, Effekte und Töne aus, sonst nichts."""
    if not isinstance(action, str):
        return False
    kind, _, file = action.partition(":")
    if kind == "effect":
        return file.endswith(".fx") and item_path(file) is not None
    if kind == "sound":
        return sound_file(file) != ""
    return action in VIEWER_ACTIONS


def sound_file(file):
    return file if isinstance(file, str) and is_sound(file) and item_path(file) else ""


def clean_rules(given):
    """Zuordnungen für Twitch. Jeder Befehl, jede Belohnung, Follow und Sub löst genau eine Aktion aus."""
    out, used = [], set()
    for r in given if isinstance(given, list) else []:
        if not isinstance(r, dict) or r.get("kind") not in ("chat", "reward", "follow", "sub") or not viewer_may(r.get("do")) or not isinstance(r.get("match"), str):
            continue
        if r["kind"] == "chat":
            match = "!" + r["match"].strip().lstrip("!").casefold()
            ok = re.fullmatch(r"![\w-]{1,30}", match)
        elif r["kind"] != "reward":
            match = ok = r["kind"]
        else:
            match = r["match"]
            ok = re.fullmatch(r"[\w-]{1,80}", match)
        if not ok or (r["kind"], match) in used:
            continue
        used.add((r["kind"], match))
        out.append({"kind": r["kind"], "match": match, "title": match if r["kind"] != "reward" else str(r.get("title") or match)[:100], "do": r["do"],
                    "sound": sound_file(r.get("sound")) if r["do"].startswith("effect:") else ""})
    return out[:MAX_RULES]


def now_ms():
    return int(time.time() * 1000)


def toggle_item(n):
    """Schaltet Gegenstand n der gerade gewählten Avatare um oder spielt ihn ab."""
    with lock:
        before = settings["items"]
        mine = [i for i in before if i["n"] == n and i["avatar"] in (settings["model"], settings["figure"])]
        if not mine:
            raise UserError(f"Gegenstand {n} gibt es bei diesem Avatar nicht.")
        on = not any(i["on"] for i in mine if not plays_once(i["file"]))
        write_settings({"items": [i if i not in mine else {**i, "on": True, "play": now_ms()} if plays_once(i["file"]) else {**i, "on": on} for i in before]})
        sounds = play_sounds(before)
    broadcast({"sync": True})
    return sounds


def play_sounds(before):
    """Startet und stoppt Töne nach einer Änderung an den Gegenständen. Gibt zurück, was keine offene Seite abspielen kann."""
    old = {(i["avatar"], i["n"]): i for i in before}
    new = {(i["avatar"], i["n"]): i for i in settings["items"] if i["avatar"] in (settings["model"], settings["figure"])}
    out = []
    for key, was in old.items():
        i = new.get(key)
        if was["sound"] and was["on"] and not (i and i["on"] and i["sound"] == was["sound"]):
            out.append({"key": "|".join(map(str, key)), "stop": True})
    for key, i in new.items():
        was = old.get(key)
        if not i["on"] or not i["sound"]:
            continue
        if plays_once(i["file"]):
            # Nur ein frischer Auslöser zählt, nicht der aus einem alten Profil
            start = i["play"] != (was or {}).get("play") and abs(now_ms() - i["play"]) < 3000
        else:
            start = not was or not was["on"] or was["sound"] != i["sound"]
        if start:
            out.append({"key": "|".join(map(str, key)), "file": i["sound"], "volume": i["volume"]})
    return send_sounds(out)


def send_sounds(out):
    """Gibt zurück, was keine offene Seite abspielen kann."""
    if not out:
        return []
    # Genau eine Seite spielt ab, sonst hört man alles doppelt
    roles = ("obs", "window") if settings["sound_out"] == "obs" else ("window", "obs")
    for role in roles:
        player = next((x for x in reversed(listeners) if x.role == role), None)
        if player:
            player.put(json.dumps({"sounds": out}).encode())
            return []
    return out


# ---------- Szenen ----------
# Wie in OBS: Eine Szene ist immer aktiv und merkt sich jede Änderung an den Gegenständen von selbst.
# Den aktuellen Stand der aktiven Szene enthält settings["items"], in die Datei kommt er beim Wechseln.

def read_scenes():
    try:
        saved = json.loads(SCENES.read_text(encoding="utf-8"))
        found = [{"n": s["n"], "name": str(s["name"])[:40], "items": s["items"]} for s in saved["list"]
                 if s["n"] in range(1, MAX_SCENES + 1) and isinstance(s["items"], list)]
        active = saved["active"]
    except (OSError, ValueError, KeyError, TypeError):
        found, active = [], 1
    found = found or [{"n": 1, "name": "Standard", "items": []}]
    return {"active": active if any(s["n"] == active for s in found) else found[0]["n"], "list": found}


def scene_names():
    global scenes
    with lock:
        if scenes is None:
            scenes = read_scenes()
        return {"scenes": [{"n": s["n"], "name": tr("Standard") if s["name"] == "Standard" else s["name"]} for s in scenes["list"]], "scene": scenes["active"]}


def keep_scene():
    """Schreibt den aktuellen Stand in die aktive Szene."""
    scene_names()
    next(s for s in scenes["list"] if s["n"] == scenes["active"])["items"] = settings["items"]


def add_scene(name, items):
    n = next((n for n in range(1, MAX_SCENES + 1) if all(s["n"] != n for s in scenes["list"])), None)
    if not n:
        raise UserError("Mehr als 30 Szenen gehen nicht.")
    scenes["list"].append({"n": n, "name": name.strip()[:40] or tr("Szene ") + str(n), "items": items})
    return n


def show_scene(n):
    """Macht Szene n zur aktiven und gibt Töne zurück, die keine offene Seite abspielen kann."""
    with lock:
        scene = next((s for s in scenes["list"] if s["n"] == n), None)
        if not scene:
            raise UserError("Diese Szene gibt es nicht.")
        before = settings["items"]
        items = [dict(i) for i in scene["items"] if isinstance(i, dict)]
        # Die Szene kennt den gewählten Avatar noch nicht: Gegenstände vom letzten gleicher Art übernehmen
        for avatar in (settings["model"], settings["figure"]):
            three = avatar == settings["model"]
            if any(i.get("avatar") == avatar for i in items):
                continue
            others = [i["avatar"] for i in items if isinstance(i.get("avatar"), str) and bool(model_path(i["avatar"])) == three]
            if others:
                items += [{**i, "avatar": avatar} for i in items if i.get("avatar") == others[-1]]
        for i in items:
            if i.get("auto") and plays_once(str(i.get("file"))):
                i["play"] = now_ms()
        scenes["active"] = n
        write_settings({"items": items})
        sounds = play_sounds(before)
        save_json(SCENES, scenes)
    broadcast({"sync": True})
    return sounds


def change_scene(data):
    """Szenen anlegen, kopieren, umbenennen, löschen und wechseln."""
    what, n = data.get("do"), data.get("n")
    with lock:
        keep_scene()
        scene = next((s for s in scenes["list"] if s["n"] == n), None)
        if what in ("new", "copy"):
            n = add_scene(str(data.get("name") or ""), list(settings["items"]) if what == "copy" else [])
        elif not scene:
            raise UserError("Diese Szene gibt es nicht.")
        elif what == "rename":
            scene["name"] = str(data.get("name") or "").strip()[:40] or scene["name"]
            save_json(SCENES, scenes)
            return []
        elif what == "delete":
            if len(scenes["list"]) < 2:
                raise UserError("Die letzte Szene bleibt.")
            scenes["list"].remove(scene)
            if scenes["active"] != n:
                save_json(SCENES, scenes)
                return []
            n = scenes["list"][0]["n"]
        elif what != "use":
            raise UserError("Ungültige Anfrage.")
        return show_scene(n)


def check_glb(path):
    """Nur GLB-Dateien annehmen, die der Browser ohne Zusatzteile anzeigen kann."""
    try:
        doc, _ = read_glb(path)
    except UserError:
        raise UserError("Das ist keine gültige GLB-Datei.")
    if not doc.get("meshes"):
        raise UserError("In der Datei ist kein 3D-Modell.")
    if {"KHR_draco_mesh_compression", "EXT_meshopt_compression", "KHR_texture_basisu"} & set(doc.get("extensionsRequired", [])):
        raise UserError("Die Datei ist komprimiert. Exportier sie ohne Draco, Meshopt und KTX2.")
    if any(part.get("uri") and not str(part["uri"]).startswith("data:") for part in [*doc.get("buffers", []), *doc.get("images", [])]):
        raise UserError("Zu der Datei gehören weitere Dateien. Exportier alles zusammen als eine GLB-Datei.")


TITLES = {"muenze": "Münze", "ba_dum_tss": "Ba dum tss", "traurig": "Traurige Posaune"}


def list_items():
    out = []
    for kind, base in (("builtin", APP / "items"), ("user", ITEMS)):
        for p in sorted(base.iterdir()) if base.is_dir() else []:
            if p.suffix.lower() in (".png", ".webp", ".gif", ".glb", ".svg", ".fx", *SOUNDS) and not p.name.startswith("."):
                file = f"{kind}/{p.name}"
                title = effect_info(p).get("title") if p.suffix == ".fx" else TITLES.get(p.stem)
                out.append({"file": file, "title": tr(title or p.stem.capitalize()) if kind == "builtin" else p.stem, "builtin": kind == "builtin",
                            "glb": p.suffix.lower() == ".glb", "fx": p.suffix == ".fx", "sound": is_sound(file), "once": plays_once(file)})
    return out


def write_settings(changes):
    with lock:
        merged = clean_settings({**settings, **{k: v for k, v in changes.items() if k in DEFAULTS}})
        settings.update(merged)
        save_json(SETTINGS, settings)
    if afk == "auto" and not settings["afk_auto"]:
        set_afk(None)
    if not settings["auto_mood"]:
        set_face_mood("neutral")


def save_json(path, data):
    DATA.mkdir(exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8")
    os.replace(tmp, path)


def read_profiles():
    try:
        saved = json.loads(PROFILES.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        saved = {}
    return {str(k): v for k, v in saved.items() if isinstance(v, dict)} if isinstance(saved, dict) else {}


# ---------- Befehle und Live-Verbindung ----------

class Listener:
    def __init__(self, obs, kind=None, role=None):
        self.role = role  # "obs" oder "window": kann Töne abspielen
        self.obs = obs  # bekommt Bewegungen
        self.kind = kind  # "2d", "3d" oder "scene" für die gemeinsame Quelle
        self.ready = threading.Condition()
        self.commands = deque(maxlen=200)
        self.track = None  # nur der neueste Stand zählt

    def put(self, data, track=False):
        with self.ready:
            if track:
                self.track = data
            else:
                self.commands.append(data)
            self.ready.notify()

    def take(self, timeout):
        with self.ready:
            if not self.commands and self.track is None:
                self.ready.wait(timeout)
            out = list(self.commands) + ([self.track] if self.track is not None else [])
            self.commands.clear()
            self.track = None
            return out


def broadcast(data, track=False):
    body = data if track else json.dumps(data).encode()
    for listener in list(listeners):
        if not track or listener.obs:
            listener.put(body, track)


def shown_mood():
    return viewer_mood or by_streamer()


def by_streamer():
    return face_mood if mood == "neutral" else mood


def set_face_mood(name):
    global face_mood
    before = shown_mood()
    face_mood = name
    if shown_mood() != before:
        show_mood()


def mood_by_hand():
    """Auch von Zuschauern gewählt zählt: Das Bild soll genau dieses sein, nicht das fürs erkannte Gesicht."""
    return bool(viewer_mood) or mood != "neutral"


def show_mood():
    broadcast({"mood": shown_mood(), "byHand": mood_by_hand()})


def set_afk(kind):
    global afk
    with lock:
        if afk == kind:
            return
        afk = kind
    broadcast({"afk": kind})
    log({"auto": "AFK: niemand da", "manual": "AFK eingeschaltet"}.get(kind, "AFK beendet"))


def run_action(action):
    global mood, muted, viewer_mood
    if action not in ACTIONS:
        raise UserError("Diesen Befehl gibt es nicht.")
    kind, _, name = action.partition(":")
    if kind == "mood":
        # Dieselbe Stimmung nochmal schaltet zurück auf neutral
        mood = "neutral" if mood == name else name
        viewer_mood = None  # du hast Vorrang vor den Zuschauern
        show_mood()
    elif kind == "emote":
        broadcast({"emote": name})
    elif kind == "mute":
        muted = not muted
        broadcast({"muted": muted})
    elif kind == "afk":
        set_afk(None if afk else "manual")
    elif kind == "item":
        return toggle_item(int(name))
    elif kind == "scene":
        with lock:
            keep_scene()
            return show_scene(int(name))
    elif kind == "viewers":
        return stop_viewers(name == "stop")
    elif kind == "show":
        write_settings({"show": name})
        broadcast({"sync": True})
    else:
        broadcast({kind: True})


# ---------- Zuschauer auf Twitch ----------
# Der Server spricht selbst mit Twitch. Das Token verlässt ihn nur dorthin, das Dashboard bekommt es nie zu sehen.

viewers = {"next": 0.0, "people": {}, "waiting": deque(), "timer": None, "mood_timer": None, "mood_run": 0, "followed": set(),
           "effects": {}, "effect_run": 0, "sounds": set()}
twitch = {"run": 0, "status": "off", "code": None, "url": None, "login": None, "points": None, "rewards": [], "extra": [], "relogin": False, "error": None}
twitch_tokens = {}  # access, refresh, user_id, login
token_lock = threading.RLock()  # immer vor „lock“ nehmen, hier wird auch aufs Netz gewartet


class TwitchGone(UserError):
    """Die Anmeldung gilt nicht mehr, nur eine neue hilft."""


def viewer_event(kind, match, person):
    """Chat und Follows kosten nichts und verfallen während der Pause. Bezahltes wartet, also Einlösungen und Subs."""
    with lock:
        rule = next((r for r in settings["twitch_rules"] if r["kind"] == kind and r["match"] == match), None)
        if not rule or settings["twitch_stop"]:
            return
        now = time.monotonic()
        if kind == "chat":
            if viewers["waiting"] or now < viewers["next"] or now < viewers["people"].get(person, 0):
                return
            viewers["people"] = {p: until for p, until in viewers["people"].items() if until > now}
            viewers["people"][person] = now + settings["twitch_user_pause"]
        elif kind == "follow":
            # Jede Person zählt nur einmal, sonst ließe sich mit Entfolgen und Folgen spammen
            if viewers["waiting"] or now < viewers["next"] or person in viewers["followed"]:
                return
            viewers["followed"].add(person)
        elif len(viewers["waiting"]) >= MAX_WAITING:
            log("Twitch: zu viel auf einmal, eine Aktion ausgelassen")
            return
        viewers["waiting"].append(rule)
        viewer_next()


def viewer_next():
    with lock:
        if viewers["timer"] or not viewers["waiting"]:
            return
        left = viewers["next"] - time.monotonic()
        if left <= 0:
            rule = viewers["waiting"].popleft()
            viewers["next"] = time.monotonic() + settings["twitch_pause"]
            log(f"Twitch: {rule['title']}")
            if viewer_action(rule["do"], rule["sound"]):
                log("Twitch: Kein Avatar offen, der den Ton abspielen kann")
            left = settings["twitch_pause"]
        if viewers["waiting"]:
            viewers["timer"] = later(left, viewer_wake)


def viewer_wake():
    with lock:
        # Nach einem Notstopp kann noch ein alter Timer ankommen
        if threading.current_thread() is viewers["timer"]:
            viewers["timer"] = None
            viewer_next()


def later(seconds, job, *args):
    timer = threading.Timer(seconds, job, args)
    timer.daemon = True
    timer.start()
    return timer


def viewer_action(action, sound=""):
    """Gibt zurück, welche Töne keine offene Seite abspielen kann."""
    global viewer_mood
    if not viewer_may(action):
        return []  # Datei inzwischen gelöscht
    kind, _, name = action.partition(":")
    if kind == "emote":
        broadcast({"emote": name})
        return []
    if kind == "effect":
        viewer_effect(name)
        return viewer_sound(sound)
    if kind == "sound":
        return viewer_sound(name)
    with lock:
        viewer_mood = name
        viewers["mood_run"] += 1
        if viewers["mood_timer"]:
            viewers["mood_timer"].cancel()
        viewers["mood_timer"] = later(settings["twitch_hold"], viewer_mood_over, viewers["mood_run"])
    show_mood()
    return []


def viewer_effect(file):
    """Läuft neben den eigenen Gegenständen und wird nie gespeichert. Derselbe Effekt startet neu, statt sich zu stapeln."""
    with lock:
        viewers["effect_run"] += 1
        run = viewers["effect_run"]
        old = viewers["effects"].get(file)
        if old:
            old["timer"].cancel()
        # Einmalige Effekte sind nach spätestens 3,2 Sekunden fertig
        seconds = 5 if plays_once(file) else settings["twitch_hold"]
        viewers["effects"][file] = {"n": old["n"] if old else 1000 + run, "play": now_ms(), "run": run,
                                    "timer": later(seconds, viewer_effect_over, file, run)}
    broadcast({"sync": True})


def viewer_effect_over(file, run):
    with lock:
        if viewers["effects"].get(file, {}).get("run") != run:
            return
        del viewers["effects"][file]
    broadcast({"sync": True})


def viewer_sound(file):
    if not sound_file(file):
        return []
    with lock:
        viewers["sounds"].add(file)
        return send_sounds([{"key": "twitch|" + file, "file": file, "volume": ITEM_RANGES["volume"][2]}])


def viewer_mood_over(run):
    global viewer_mood
    with lock:
        if run != viewers["mood_run"] or not viewer_mood:
            return
        viewer_mood = None
    show_mood()


def stop_viewers(stop):
    """Notstopp: nichts mehr annehmen, Wartendes verwerfen, alles von Zuschauern zurücknehmen.
    Gibt die Töne zurück, die auch das Dashboard stoppen soll."""
    global viewer_mood
    with lock:
        write_settings({"twitch_stop": stop})
        viewers["waiting"].clear()
        if viewers["timer"]:
            viewers["timer"].cancel()
            viewers["timer"] = None
        had, viewer_mood = viewer_mood, None
        for effect in viewers["effects"].values():
            effect["timer"].cancel()
        viewers["effects"].clear()
        quiet = [{"key": "twitch|" + file, "stop": True} for file in sorted(viewers["sounds"])]
        viewers["sounds"].clear()
    if stop and had:
        show_mood()
    if quiet:
        broadcast({"sounds": quiet})  # an alle, inzwischen kann eine andere Seite zuständig sein
    broadcast({"sync": True})
    log("Notstopp: Zuschauer lösen nichts mehr aus" if stop else "Zuschauer dürfen wieder auslösen")
    return quiet


def read_tokens():
    try:
        saved = json.loads(TWITCH_FILE.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    keys = ("access", "refresh", "user_id", "login")
    return {k: saved[k] for k in keys} if isinstance(saved, dict) and all(isinstance(saved.get(k), str) and saved[k] for k in keys) else {}


def save_tokens():
    DATA.mkdir(exist_ok=True)
    tmp = TWITCH_FILE.with_suffix(".tmp")
    tmp.unlink(missing_ok=True)
    # Von Anfang an nur für dich lesbar
    with os.fdopen(os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w", encoding="utf-8") as f:
        json.dump(twitch_tokens, f)
    os.replace(tmp, TWITCH_FILE)


def tls():
    context = ssl.create_default_context()
    if sys.platform == "darwin" and os.path.exists("/etc/ssl/cert.pem"):
        context.load_verify_locations("/etc/ssl/cert.pem")  # Python aus der fertigen App findet sonst keine Zertifikate
    return context


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None  # sonst ginge das Token an die neue Adresse mit


def twitch_http(url, form=None, data=None, headers=None):
    """Gibt Statuscode und Antwort zurück. Nicht über curl, dort stünde das Token in der Prozessliste."""
    body = urlencode(form).encode() if form is not None else json.dumps(data).encode() if data is not None else None
    headers = {**(headers or {}), **({"Content-Type": "application/json"} if data is not None else {})}
    opener = urllib.request.build_opener(NoRedirect, urllib.request.HTTPSHandler(context=tls()))
    try:
        try:
            with opener.open(urllib.request.Request(url, body, headers), timeout=15) as r:
                code, raw = r.status, r.read(2_000_000)
        except urllib.error.HTTPError as e:
            code, raw = e.code, e.read(100_000)
    except (OSError, http.client.HTTPException):  # auch verstümmelte Antworten, etwa von einem WLAN-Portal
        raise UserError("Twitch ist gerade nicht erreichbar.") from None
    try:
        answer = json.loads(raw or b"{}")
    except ValueError:
        answer = {}
    return code, answer if isinstance(answer, dict) else {}


def twitch_refresh(old):
    """Holt ein neues Token. Jedes Refresh-Token gilt nur einmal, darum sofort speichern und nie doppelt fragen."""
    with token_lock:
        if twitch_tokens.get("access") != old:
            return  # hat schon jemand anders erledigt
        code, got = twitch_http(f"{TWITCH_AUTH}/token", {"client_id": TWITCH_ID, "grant_type": "refresh_token", "refresh_token": twitch_tokens["refresh"]})
        if code in (400, 401):
            raise TwitchGone("Die Anmeldung bei Twitch ist abgelaufen. Bitte neu anmelden.")
        if code != 200 or not got.get("access_token") or not got.get("refresh_token"):
            raise UserError("Twitch ist gerade nicht erreichbar.")
        twitch_tokens.update(access=got["access_token"], refresh=got["refresh_token"])
        save_tokens()


def twitch_call(path, data=None):
    for again in (True, False):
        token = twitch_tokens.get("access")
        if not token:
            raise TwitchGone("Erst bei Twitch anmelden.")
        code, got = twitch_http(TWITCH_API + path, data=data, headers={"Authorization": f"Bearer {token}", "Client-Id": TWITCH_ID})
        if code != 401 or not again:
            return code, got
        twitch_refresh(token)


def twitch_validate():
    """Twitch verlangt diese Prüfung beim Start und danach stündlich."""
    for again in (True, False):
        token = twitch_tokens.get("access")
        if not token:
            raise TwitchGone("Erst bei Twitch anmelden.")
        code, got = twitch_http(f"{TWITCH_AUTH}/validate", headers={"Authorization": f"OAuth {token}"})
        # Rechtzeitig erneuern, sonst läuft es vor der nächsten Prüfung ab
        if again and (code == 401 or code == 200 and got.get("expires_in", 0) < 4500):
            twitch_refresh(token)
        elif code == 401:
            raise TwitchGone("Die Anmeldung bei Twitch ist abgelaufen. Bitte neu anmelden.")
        elif code != 200:
            raise UserError("Twitch ist gerade nicht erreichbar.")
        else:
            return got


def twitch_rewards():
    code, got = twitch_call(f"/channel_points/custom_rewards?broadcaster_id={quote(twitch_tokens.get('user_id', ''))}")
    if code == 403:  # Kanalpunkte gibt es erst als Affiliate oder Partner
        twitch.update(points=False, rewards=[])
    elif code == 200:
        rewards = [{"id": str(r["id"]), "title": str(r["title"])[:100]} for r in got.get("data", []) if isinstance(r, dict) and r.get("id") and r.get("title")]
        twitch.update(points=True, rewards=sorted(rewards, key=lambda r: r["title"].casefold())[:100])
    else:
        raise UserError("Die Belohnungen lassen sich nicht laden.")


def twitch_state():
    return {"ready": bool(TWITCH_ID), **{k: twitch[k] for k in ("status", "code", "url", "login", "points", "rewards", "extra", "relogin", "error")}}


def twitch_new_run(**values):
    """Ältere Hintergrundläufe merken an der Nummer, dass sie aufhören sollen."""
    with lock:
        twitch.update({"run": twitch["run"] + 1, "code": None, "url": None, "error": None, **values})
        return twitch["run"]


def twitch_login():
    if not TWITCH_ID:
        raise UserError("In dieser Version fehlt noch die Twitch-Kennung.")
    if twitch_tokens:
        raise UserError("Du bist schon angemeldet.")
    code, got = twitch_http(f"{TWITCH_AUTH}/device", {"client_id": TWITCH_ID, "scopes": TWITCH_SCOPES})
    if code != 200 or not got.get("device_code") or not got.get("user_code"):
        raise UserError("Twitch hat die Anmeldung nicht angenommen.")
    url = str(got.get("verification_uri", ""))
    if not url.startswith("https://www.twitch.tv/"):
        url = "https://www.twitch.tv/activate"
    run = twitch_new_run(status="code", code=str(got["user_code"])[:20], url=url)
    threading.Thread(target=twitch_wait, args=(run, got), daemon=True).start()


def twitch_wait(run, device):
    """Fragt nach, bis der Code auf twitch.tv bestätigt ist."""
    pause = max(1, int(device.get("interval") or 5))
    end = time.monotonic() + int(device.get("expires_in") or 1800)
    error = "Der Code ist abgelaufen. Bitte nochmal anmelden."
    while time.monotonic() < end:
        time.sleep(pause)
        if twitch["run"] != run:
            return
        try:
            code, got = twitch_http(f"{TWITCH_AUTH}/token", {
                "client_id": TWITCH_ID, "scopes": TWITCH_SCOPES, "device_code": device["device_code"],
                "grant_type": "urn:ietf:params:oauth:grant-type:device_code"})
        except UserError:
            continue
        if code == 200 and got.get("access_token") and got.get("refresh_token"):
            return twitch_signed_in(run, got)
        message = str(got.get("message", ""))
        if message == "slow_down":
            pause += 5
        elif code < 500 and message != "authorization_pending":
            error = "Die Anmeldung hat nicht geklappt. Bitte nochmal versuchen."
            break
    with lock:
        if twitch["run"] == run:
            twitch_new_run(status="off", error=error)


def twitch_signed_in(run, got):
    try:
        code, who = twitch_http(f"{TWITCH_AUTH}/validate", headers={"Authorization": f"OAuth {got['access_token']}"})
    except UserError:
        code, who = 0, {}
    with token_lock, lock:
        if twitch["run"] != run:
            return
        if code != 200 or not who.get("user_id") or not who.get("login") or not set(TWITCH_SCOPES.split()) <= set(who.get("scopes") or []):
            twitch_new_run(status="off", error="Die Anmeldung hat nicht geklappt. Bitte nochmal versuchen.")
            return
        twitch_tokens.update(access=got["access_token"], refresh=got["refresh_token"], user_id=str(who["user_id"]), login=str(who["login"]))
        try:
            save_tokens()
        except OSError:
            log("Die Twitch-Anmeldung lässt sich nicht speichern, sie gilt nur bis zum Beenden")
    log("Bei Twitch angemeldet")
    twitch_connect()


def twitch_forget(error=None, run=None):
    """Löscht die Anmeldung und gibt das letzte Token zurück. Mit „run“ nur, wenn inzwischen nichts Neues läuft."""
    with token_lock, lock:
        if run is not None and twitch["run"] != run:
            return None
        token = twitch_tokens.get("access")
        twitch_tokens.clear()
        TWITCH_FILE.unlink(missing_ok=True)
        twitch_new_run(status="off", login=None, points=None, rewards=[], extra=[], relogin=False, error=error)
        return token


def twitch_logout():
    token = twitch_forget()
    if token:
        log("Bei Twitch abgemeldet")
        try:
            twitch_http(f"{TWITCH_AUTH}/revoke", {"client_id": TWITCH_ID, "token": token})
        except UserError:
            pass  # hier ist es gelöscht, bei Twitch läuft es nach vier Stunden ab


def twitch_connect():
    run = twitch_new_run(status="connecting", login=twitch_tokens["login"])
    threading.Thread(target=twitch_loop, args=(run,), daemon=True).start()


def twitch_loop(run):
    """Hält die Verbindung, nach einem Abbruch mit wachsender Pause."""
    pause = 2
    while twitch["run"] == run:
        began = time.monotonic()
        error = None
        try:
            twitch_session(run)
        except TwitchGone as e:
            if twitch_forget(str(e), run):
                log(str(e))
            return
        except UserError as e:
            error = str(e)
        except (OSError, ValueError, KeyError, TypeError, AttributeError):
            error = "Die Verbindung zu Twitch ist abgebrochen."
        with lock:
            if twitch["run"] != run:
                return
            twitch.update(status="connecting", error=error)
        pause = 2 if time.monotonic() - began > 60 else min(pause * 2, 60)
        end = time.monotonic() + pause
        while time.monotonic() < end and twitch["run"] == run:
            time.sleep(0.5)


def twitch_session(run):
    allowed = twitch_validate().get("scopes") or []
    twitch_rewards()
    ws, session = twitch_open(TWITCH_WS)
    try:
        me = twitch_tokens.get("user_id", "")
        wanted = [("channel.chat.message", {"broadcaster_user_id": me, "user_id": me})]
        if twitch["points"]:
            wanted.append(("channel.channel_points_custom_reward_redemption.add", {"broadcaster_user_id": me}))
        for kind, condition in wanted:
            code, _ = twitch_call("/eventsub/subscriptions", {"type": kind, "version": "1", "condition": condition, "transport": {"method": "websocket", "session_id": session["id"]}})
            if code not in (202, 409):
                raise UserError("Twitch hat die Verbindung nicht angenommen.")
        extra = []
        for kind, version, rule, scope in TWITCH_EXTRA:
            if scope not in allowed:
                continue  # Anmeldung aus 1.19, der Rest geht trotzdem
            condition = {"broadcaster_user_id": me, **({"moderator_user_id": me} if rule == "follow" else {})}
            code, _ = twitch_call("/eventsub/subscriptions", {"type": kind, "version": version, "condition": condition, "transport": {"method": "websocket", "session_id": session["id"]}})
            if code in (202, 409):
                if rule not in extra:
                    extra.append(rule)
            elif code in (400, 403):
                log(f"Twitch lässt {kind} für diesen Kanal nicht zu")  # Subs gibt es erst als Affiliate oder Partner
            else:
                raise UserError("Twitch hat die Verbindung nicht angenommen.")
        with lock:
            if twitch["run"] != run:
                return
            twitch.update(status="live", error=None, extra=extra, relogin=not set(TWITCH_SCOPES.split()) <= set(allowed))
        log("Mit Twitch verbunden")
        seen = deque(maxlen=500)  # Twitch schickt manches doppelt
        heard = checked = time.monotonic()
        while twitch["run"] == run:
            text = ws.receive(1)
            now = time.monotonic()
            if now - checked > 3600:
                twitch_validate()
                checked = now
            if text is None:
                if now - heard > (session.get("keepalive_timeout_seconds") or 10) + 10:
                    raise OSError("keine Lebenszeichen")
                continue
            heard = now
            message = json.loads(text)
            if message["metadata"]["message_type"] == "session_reconnect":
                # Erst die neue Verbindung, dann die alte leeren und schließen. Die Abos ziehen mit um.
                old = ws
                try:
                    url = message["payload"]["session"]["reconnect_url"]
                    if urlsplit(url).scheme != urlsplit(TWITCH_WS).scheme:
                        raise ValueError("unerwartete Adresse")
                    ws, session = twitch_open(url)
                    try:
                        while (text := old.receive(0.3)) is not None:
                            twitch_message(json.loads(text), seen)
                    except OSError:
                        pass  # Twitch war schneller
                finally:
                    if old is not ws:
                        old.close()
                heard = time.monotonic()
            else:
                twitch_message(message, seen)
    finally:
        ws.close()


def twitch_open(url):
    """Verbindet und wartet auf die Begrüßung mit der Sitzungsnummer."""
    ws = WebSocket(url)
    try:
        text = ws.receive(15)
        hello = json.loads(text) if text else {}
        if hello.get("metadata", {}).get("message_type") != "session_welcome":
            raise OSError("keine Begrüßung")
        return ws, hello["payload"]["session"]
    except BaseException:
        ws.close()
        raise


def twitch_message(message, seen):
    meta, payload = message["metadata"], message["payload"]
    if meta["message_type"] == "revocation":
        if payload["subscription"].get("status") == "authorization_revoked":
            raise TwitchGone("Die Erlaubnis wurde bei Twitch entfernt. Bitte neu anmelden.")
        raise UserError("Twitch hat die Verbindung beendet.")
    if meta["message_type"] != "notification" or meta["message_id"] in seen:
        return
    seen.append(meta["message_id"])
    event = payload["event"]
    if meta["subscription_type"] == "channel.chat.message":
        # Beim gemeinsamen Chat kommen auch Nachrichten aus fremden Kanälen
        if event.get("source_broadcaster_user_id") not in (None, event["broadcaster_user_id"]):
            return
        words_said = event["message"]["text"].split(None, 1)
        if words_said and words_said[0].startswith("!"):
            viewer_event("chat", words_said[0].casefold(), event["chatter_user_id"])
    elif meta["subscription_type"] == "channel.channel_points_custom_reward_redemption.add":
        viewer_event("reward", event["reward"]["id"], event["user_id"])
    elif meta["subscription_type"] == "channel.follow":
        viewer_event("follow", "follow", event["user_id"])
    elif meta["subscription_type"] in ("channel.subscription.message", "channel.subscription.gift"):
        viewer_event("sub", "sub", event.get("user_id"))  # anonym Verschenktes hat keine Person
    elif meta["subscription_type"] == "channel.subscribe" and not event.get("is_gift"):
        # Verschenkte Subs zählen einmal über „gift“, sonst käme jede beschenkte Person einzeln dazu
        viewer_event("sub", "sub", event["user_id"])


class WebSocket:
    """Das Nötigste zum Zuhören. Gesendet wird nur die Antwort auf Pings, mehr erlaubt Twitch nicht."""

    def __init__(self, url):
        parts = urlsplit(url)
        secure = parts.scheme == "wss"
        self.buffer, self.text = b"", b""
        self.sock = socket.create_connection((parts.hostname, parts.port or (443 if secure else 80)), 15)
        try:
            if secure:
                self.sock = tls().wrap_socket(self.sock, server_hostname=parts.hostname)
            key = base64.b64encode(os.urandom(16)).decode()
            path = (parts.path or "/") + (f"?{parts.query}" if parts.query else "")
            self.sock.sendall(f"GET {path} HTTP/1.1\r\nHost: {parts.netloc}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
                              f"Sec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n".encode())
            while b"\r\n\r\n" not in self.buffer:
                self.more()
            head, self.buffer = self.buffer.split(b"\r\n\r\n", 1)
            accept = base64.b64encode(hashlib.sha1((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode()).digest())
            lines = head.split(b"\r\n")
            fields = {k.strip().lower(): v.strip() for k, _, v in (line.partition(b":") for line in lines[1:])}
            if lines[0].split(b" ")[1:2] != [b"101"] or fields.get(b"sec-websocket-accept") != accept:
                raise OSError("keine WebSocket-Verbindung")
        except BaseException:
            self.close()
            raise

    def more(self):
        data = self.sock.recv(65536)
        if not data:
            raise OSError("Verbindung geschlossen")
        self.buffer += data
        if len(self.buffer) + len(self.text) > 2_000_000:
            raise OSError("Nachricht zu groß")

    def frame(self):
        """Nächster vollständiger Rahmen aus dem Puffer als (letzter Teil, Art, Inhalt), sonst None."""
        b = self.buffer
        if len(b) < 2:
            return None
        size, start = b[1] & 127, 2
        if size > 125:
            start = 4 if size == 126 else 10
            if len(b) < start:
                return None
            size = int.from_bytes(b[2:start], "big")
        if b[1] & 128 or size > 2_000_000:
            raise OSError("ungültige Nachricht")
        if len(b) < start + size:
            return None
        self.buffer = b[start + size:]
        return bool(b[0] & 128), b[0] & 15, b[start:start + size]

    def receive(self, timeout):
        """Nächste Nachricht, oder None, wenn so lange keine kam."""
        end = time.monotonic() + timeout
        while True:
            found = self.frame()
            if found is None:
                left = end - time.monotonic()
                if left <= 0:
                    return None
                self.sock.settimeout(left)
                try:
                    self.more()
                except socket.timeout:  # eigener Typ bis Python 3.9
                    return None
                continue
            last, kind, body = found
            if kind == 8:
                raise OSError("von Twitch geschlossen")
            if kind == 9:
                mask = os.urandom(4)
                self.sock.settimeout(15)
                self.sock.sendall(bytes([0x8A, 0x80 | len(body)]) + mask + bytes(c ^ mask[i % 4] for i, c in enumerate(body)))
            elif kind in (0, 1):
                self.text += body
                if last:
                    text, self.text = self.text.decode("utf-8"), b""
                    return text

    def close(self):
        self.sock.close()



# ---------- Tasten in anderen Programmen ----------

MAC_CODES = {"1": 18, "2": 19, "3": 20, "4": 21, "5": 23, "6": 22, "7": 26, "8": 28, "9": 25, "0": 29, "F1": 122,
             "F2": 120, "F3": 99, "F4": 118, "F5": 96, "F6": 97, "F7": 98, "F8": 100, "F9": 101, "F10": 109, "F11": 103, "F12": 111}


def start_hotkeys():
    """Eigener Prozess nur für die Tasten. Er beendet sich, sobald der nächste startet oder der Server endet."""
    with lock:
        hotkeys.update(run=hotkeys["run"] + 1, failed=[], error=None, ready=False)
        run = hotkeys["run"]
    broadcast({"hotkeys": run})
    if not settings["global_keys"]:
        return
    job = {"run": run, "port": httpd.server_port, "modifier": settings["modifier"],
           "keys": {k: a for a, k in settings["keys"].items() if k}}
    # „--serve“ nur, damit auch der Starter älterer Apps den Aufruf durchreicht
    subprocess.Popen([sys.executable, str(ROOT / "server.py"), "--serve", "--hotkeys"],
                     env={**os.environ, "AVATAR_HOTKEYS": json.dumps(job)}, stdin=subprocess.DEVNULL)


def hotkey_process():
    job = json.loads(os.environ["AVATAR_HOTKEYS"])
    base = f"http://127.0.0.1:{job['port']}"
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

    def send(path, data):
        req = urllib.request.Request(base + path, json.dumps(data).encode(), {"Origin": base, "X-Avatar": "1"})
        try:
            opener.open(req, timeout=3).close()
        except OSError:
            pass

    def watch():
        try:
            with opener.open(base + "/api/events?keys=1", timeout=40) as stream:
                for line in stream:
                    if line.startswith(b"data:") and json.loads(line[5:]).get("hotkeys", job["run"]) != job["run"]:
                        break
        except (OSError, ValueError):
            pass
        os._exit(0)

    def report(failed=(), error=None):
        send("/api/hotkeys", {"run": job["run"], "failed": list(failed), "error": error})

    threading.Thread(target=watch, daemon=True).start()
    # Nacheinander senden, damit die Tastenschleife nie wartet
    pressed, wake = deque(), threading.Semaphore(0)

    def sender():
        while True:
            wake.acquire()
            send("/api/command", {"do": pressed.popleft()})

    threading.Thread(target=sender, daemon=True).start()

    def press(action):
        pressed.append(action)
        wake.release()

    try:
        import ctypes
    except ImportError:
        return report(error="Dafür brauchst du einmal die neue App-Version: herunterladen und die alte ersetzen.")
    actions = list(job["keys"].items())
    parts = job["modifier"].split("+")
    if sys.platform == "darwin":
        mac_hotkeys(ctypes, actions, parts, press, report)
    elif os.name == "nt":
        windows_hotkeys(ctypes, actions, parts, press, report)
    else:
        report(error="Globale Tasten gibt es nur auf Mac und Windows.")


def mac_hotkeys(c, actions, parts, press, report):
    """Carbon-Hotkeys: brauchen keine Bedienungshilfen-Rechte und lesen keine anderen Tasten mit."""
    carbon = c.CDLL("/System/Library/Frameworks/Carbon.framework/Carbon")

    class Psn(c.Structure):
        _fields_ = [("high", c.c_uint32), ("low", c.c_uint32)]

    class Spec(c.Structure):
        _fields_ = [("kind", c.c_uint32), ("event", c.c_uint32)]

    class KeyId(c.Structure):
        _fields_ = [("sign", c.c_uint32), ("id", c.c_uint32)]

    carbon.TransformProcessType(c.byref(Psn(0, 2)), 4)  # kein Symbol im Dock
    carbon.GetApplicationEventTarget.restype = c.c_void_p
    target = c.c_void_p(carbon.GetApplicationEventTarget())
    handler_type = c.CFUNCTYPE(c.c_int32, c.c_void_p, c.c_void_p, c.c_void_p)
    carbon.GetEventParameter.argtypes = [c.c_void_p, c.c_uint32, c.c_uint32, c.c_void_p, c.c_ulong, c.c_void_p, c.c_void_p]

    def code(text):
        return int.from_bytes(text.encode(), "big")

    def handle(_call, event, _data):
        key = KeyId()
        if carbon.GetEventParameter(event, code("----"), code("hkid"), None, c.sizeof(key), None, c.byref(key)) == 0 and key.id < len(actions):
            press(actions[key.id][1])
        return 0

    callback = handler_type(handle)
    carbon.InstallEventHandler.argtypes = [c.c_void_p, handler_type, c.c_ulong, c.c_void_p, c.c_void_p, c.c_void_p]
    carbon.RegisterEventHotKey.argtypes = [c.c_uint32, c.c_uint32, KeyId, c.c_void_p, c.c_uint32, c.c_void_p]
    spec = Spec(code("keyb"), 5)
    if carbon.InstallEventHandler(target, callback, 1, c.byref(spec), None, None):
        return report(error="macOS lässt globale Tasten gerade nicht zu.")
    mods = sum({"shift": 0x200, "alt": 0x800, "ctrl": 0x1000}[p] for p in parts)
    refs, failed = [], []
    for n, (key, _action) in enumerate(actions):
        ref = c.c_void_p()
        if carbon.RegisterEventHotKey(MAC_CODES[key], mods, KeyId(code("avtr"), n), target, 0, c.byref(ref)):
            failed.append(key)
        refs.append(ref)
    report(failed)
    carbon.RunApplicationEventLoop()


def windows_hotkeys(c, actions, parts, press, report):
    from ctypes import wintypes
    user32 = c.WinDLL("user32", use_last_error=True)
    mods = sum({"alt": 1, "ctrl": 2, "shift": 4}[p] for p in parts) | 0x4000  # nicht wiederholen beim Halten
    failed = []
    for n, (key, _action) in enumerate(actions):
        vk = 0x6F + int(key[1:]) if key[0] == "F" else ord(key)
        if not user32.RegisterHotKey(None, n + 1, mods, vk):
            failed.append(key)
    report(failed)
    msg = wintypes.MSG()
    while user32.GetMessageW(c.byref(msg), None, 0, 0) > 0:
        if msg.message == 0x0312 and 0 < msg.wParam <= len(actions):
            press(actions[msg.wParam - 1][1])


# ---------- Modelle ----------

def model_path(model_id):
    kind, _, name = model_id.partition("/")
    base = {"builtin": APP / "models", "user": USER_MODELS}.get(kind)
    if not base or not name or name != Path(name).name or "\\" in name or not name.lower().endswith(".vrm"):
        return None
    path = base / name
    return path if path.is_file() else None


def thumb_name(model_id):
    return quote(model_id, safe="") + ".png"  # eindeutig, auch bei Leerzeichen und Unterstrichen


def stored_thumb(model_id):
    """Vorschaubild, das das Dashboard im Browser aus dem Modell gerendert hat (liegt nicht in der VRM-Datei)."""
    if not model_path(model_id):
        return None
    t = THUMBS / thumb_name(model_id)
    return t if t.is_file() else None


def read_glb(path):
    with open(path, "rb") as f:
        head = f.read(20)
        if len(head) < 20 or head[:4] != b"glTF" or head[16:20] != b"JSON":
            raise UserError("Das ist keine gültige VRM-Datei.")
        size = struct.unpack("<I", head[12:16])[0]
        if size > 64 * 1024 * 1024:
            raise UserError("Die VRM-Datei ist ungewöhnlich aufgebaut.")
        try:
            doc = json.loads(f.read(size))
        except ValueError:
            raise UserError("Die VRM-Datei ist beschädigt.")
    return doc, 20 + size + 8


def vrm_moods(has):
    """Stimmungen, bei denen sich im Gesicht des Modells wirklich etwas tut. Leere Ausdrücke zählen nicht."""
    sides = {"blinkleft", "blinkright"} <= has or {"blink_l", "blink_r"} <= has
    can = {
        "happy": has & {"happy", "joy"}, "angry": "angry" in has, "sad": has & {"sad", "sorrow"},
        "relaxed": has & {"relaxed", "fun"}, "surprised": "surprised" in has, "tired": sides or "blink" in has,
        "wink": sides, "skeptical": sides or "angry" in has, "shocked": "surprised" in has,
    }
    return ["neutral", *(m for m in MOODS if can.get(m))]


def vrm_info(path):
    doc, _ = read_glb(path)
    ext = doc.get("extensions", {})
    if "VRMC_vrm" in ext:
        v = ext["VRMC_vrm"]
        meta = v.get("meta", {})
        names = set(v.get("expressions", {}).get("preset", {}))
        groups = [(n, sum(len(e.get(b) or []) for b in ("morphTargetBinds", "materialColorBinds", "textureTransformBinds")))
                  for part in ("preset", "custom") for n, e in (v.get("expressions", {}).get(part) or {}).items()]
        bones = set(v.get("humanoid", {}).get("humanBones", {}))
        commercial = meta.get("commercialUsage", "personalNonProfit")
        info = {
            "vrm": "1.0",
            "title": meta.get("name"),
            "author": ", ".join(map(str, meta.get("authors", []))),
            "use": {"everyone": "für alle", "onlySeparatelyLicensedPerson": "nur mit Extra-Lizenz"}.get(
                meta.get("avatarPermission"), "nur für den Ersteller"),
            "commercial": commercial == "corporation" or commercial == "personalProfit",
            "credit": meta.get("creditNotation", "required") == "required",
            "image": meta.get("thumbnailImage"),
            "blink": {"blinkLeft", "blinkRight"} <= names,
        }
    elif "VRM" in ext:
        v = ext["VRM"]
        meta = v.get("meta", {})
        names = {g.get("presetName") for g in v.get("blendShapeMaster", {}).get("blendShapeGroups", [])}
        groups = [(g.get("name") if g.get("presetName") in (None, "", "unknown") else g["presetName"],
                   len(g.get("binds") or []) + len(g.get("materialValues") or []))
                  for g in v.get("blendShapeMaster", {}).get("blendShapeGroups", [])]
        bones = {b.get("bone") for b in v.get("humanoid", {}).get("humanBones", [])}
        tex = meta.get("texture")
        textures = doc.get("textures", [])
        info = {
            "vrm": "0.x",
            "title": meta.get("title"),
            "author": meta.get("author"),
            "use": {"Everyone": "für alle", "ExplicitlyLicensedPerson": "nur mit Extra-Lizenz"}.get(
                meta.get("allowedUserName"), "nur für den Ersteller"),
            "commercial": meta.get("commercialUssageName") == "Allow",
            "credit": None,
            "image": textures[tex].get("source") if isinstance(tex, int) and 0 <= tex < len(textures) else None,
            "blink": {"blink_l", "blink_r"} <= names,
        }
    else:
        raise UserError("Das ist ein 3D-Modell, aber kein VRM-Avatar.")
    info["moods"] = vrm_moods({str(n).lower() for n, binds in groups if binds})
    info["mouth"] = "aa" in names or "a" in names
    info["fingers"] = {"leftIndexProximal", "rightIndexProximal"} <= bones
    return info


info_cache = {}


def cached_info(path):
    st = path.stat()
    key = (str(path), st.st_mtime_ns, st.st_size)
    if key not in info_cache:
        try:
            info_cache[key] = vrm_info(path)
        except (UserError, KeyError, TypeError, AttributeError, OSError) as e:
            info_cache[key] = {"error": str(e) if isinstance(e, UserError) else "Datei nicht lesbar."}
    return info_cache[key]


def list_models():
    out = []
    for kind, base in (("builtin", APP / "models"), ("user", USER_MODELS)):
        files = sorted(base.glob("*")) if base.is_dir() else []
        for p in files:
            if p.suffix.lower() != ".vrm":
                continue
            info = cached_info(p)
            t = stored_thumb(f"{kind}/{p.name}")
            out.append({
                "id": f"{kind}/{p.name}", "file": p.name, "builtin": kind == "builtin",
                "size": p.stat().st_size, "hasThumb": info.get("image") is not None or t is not None,
                "thumbV": int(t.stat().st_mtime_ns) if t else p.stat().st_size,
                **{k: v for k, v in info.items() if k != "image"},
            })
    return out


def thumbnail(path):
    index = cached_info(path).get("image")
    doc, offset = read_glb(path)
    try:
        image = doc["images"][index]
        view = doc["bufferViews"][image["bufferView"]]
    except (KeyError, IndexError, TypeError):
        return None, None
    mime = image.get("mimeType")
    if mime not in ("image/png", "image/jpeg") or view["byteLength"] > 30 * 1024 * 1024:
        return None, None
    with open(path, "rb") as f:
        f.seek(offset + view.get("byteOffset", 0))
        return f.read(view["byteLength"]), mime


def safe_name(name):
    name = unicodedata.normalize("NFC", name).replace("\\", "/").split("/")[-1]
    stem = re.sub(r"[^\w .()-]", "_", re.sub(r"\.vrm$", "", name, flags=re.I)).strip(" .")
    return (stem[:80] or "modell") + ".vrm"


# ---------- 2D-Figuren ----------

def figure_dir(figure_id):
    kind, _, name = figure_id.partition("/")
    if kind != "user" or not name or name != Path(name).name or "\\" in name or name.startswith("."):
        return None
    path = FIGURES / name
    with figure_lock:  # während eines Tauschs fehlt „normal“ kurz
        return path if (path / "normal").is_file() else None


def state_file(mood_name, end):
    return (end[1:] or "normal") if mood_name == "neutral" else f"mood_{mood_name}{end}"


def state_names(path):
    """Eigene Namen der Zustände. Fehlt die Datei oder ist sie kaputt, gibt es einfach keine."""
    try:
        data = json.loads((path / "namen.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    if not isinstance(data, dict):
        return {}
    return {m: n.strip()[:MAX_STATE_NAME] for m, n in data.items() if m in STATES and isinstance(n, str) and n.strip()}


def write_state_names(path, names):
    tmp = path / "namen.json.tmp"
    tmp.write_text(json.dumps({m: n for m, n in names.items() if n}, ensure_ascii=False), encoding="utf-8")
    os.replace(tmp, path / "namen.json")


def name_fits(mood_name, name):
    if mood_name in EXTRA:
        return True
    return bool(set(re.findall(r"[^\W\d_]+", name.lower())) & set(MOOD_WORDS[mood_name].split()))


def figure_faces(path):
    """Welcher Zustand zu welcher erkannten Miene gehört, und ob man das noch selbst klären sollte."""
    there = [m for m in STATES[1:] if (path / f"mood_{m}").is_file()]
    try:
        saved = json.loads((path / "mienen.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        saved = None
    if isinstance(saved, dict):
        return {m: saved.get(m) if saved.get(m) in there else None for m in FACE_MOODS}, False
    names = state_names(path)
    # Namen wie „state2“ sagen nichts, und ältere Importe haben gar keine
    unclear = any(m in names and not name_fits(m, names[m]) for m in there) or not (path / "namen.json").is_file()
    return {m: m if m in there else None for m in FACE_MOODS}, bool(there) and unclear


MOVES = {"bounce": 2, "sway": 2, "shake": 1, "float": 1}  # Höchstwerte


def figure_moves(path):
    """Eigene Bewegung einzelner Zustände: hüpfen, schwingen, zittern, schweben."""
    try:
        saved = json.loads((path / "bewegung.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return {m: clean_moves(v) for m, v in saved.items() if m in STATES and isinstance(v, dict)} if isinstance(saved, dict) else {}


def clean_moves(given):
    out = {}
    for name, high in MOVES.items():
        value = given.get(name, 0)
        ok = isinstance(value, (int, float)) and not isinstance(value, bool) and value == value
        out[name] = round(min(high, max(0, float(value))), 2) if ok else 0.0
    return out


def write_moves(path, moves):
    tmp = path / "bewegung.json.tmp"
    tmp.write_text(json.dumps(moves), encoding="utf-8")
    os.replace(tmp, path / "bewegung.json")


def write_faces(path, faces):
    tmp = path / "mienen.json.tmp"
    tmp.write_text(json.dumps({m: faces.get(m) for m in FACE_MOODS}), encoding="utf-8")
    os.replace(tmp, path / "mienen.json")


def sleep_path(avatar_id):
    """Wo das Schlafbild eines Avatars liegt. None, wenn es den Avatar nicht gibt."""
    if figure_dir(avatar_id):
        return figure_dir(avatar_id) / "afk"
    if avatar_id == DEFAULTS["figure"] or model_path(avatar_id):
        return SLEEP / quote(avatar_id, safe="")
    return None


def sleep_image(avatar_id):
    path = sleep_path(avatar_id)
    if not path or not path.is_file():
        return None
    return {"url": f"/api/afk-image?id={quote(avatar_id, safe='')}&v={path.stat().st_mtime_ns}{loop_mark(path)}", "over": avatar_id in settings["afk_over"]}


def clear_swap(path):
    for name in ("tausch", "tausch-paar", "tausch.tmp", "namen.json.tmp"):
        (path / name).unlink(missing_ok=True)


def swap_states(path, a, b):
    """Alle Bilder und Namen zweier Zustände tauschen. Klappt ein Schritt nicht, kommt der alte Stand zurück.

    Erst wandert alles auf Zwischennamen, dann an den neuen Platz. Geht der Rechner mittendrin aus,
    räumt finish_swaps beim nächsten Start auf: Die Datei „tausch“ sagt, ob vor oder zurück.
    """
    pairs = [(state_file(x, e), f"tausch-{x}{e}", state_file(y, e)) for x, y in ((a, b), (b, a)) for e in STATE_ENDS]
    pairs = [p for p in pairs if (path / p[0]).is_file()]
    names = state_names(path)
    names.update({a: names.get(b), b: names.get(a)})
    faces, moves = figure_faces(path)[0], figure_moves(path)
    done = []

    def move(old, new):
        os.replace(path / old, path / new)
        done.append((old, new))

    with figure_lock:
        try:
            (path / "tausch-paar").write_text(json.dumps([a, b, names]), encoding="utf-8")
            (path / "tausch").write_text("zurück", encoding="utf-8")
            for old, temp, _new in pairs:
                move(old, temp)
            (path / "tausch.tmp").write_text("vor", encoding="utf-8")
            os.replace(path / "tausch.tmp", path / "tausch")
            for _old, temp, new in pairs:
                move(temp, new)
                os.utime(path / new)  # neue Adresse, sonst zeigt der Browser das alte Bild
            write_state_names(path, names)
            if (path / "mienen.json").is_file():
                other = {a: b, b: a}
                write_faces(path, {m: other.get(s, s) for m, s in faces.items()})
            if moves:
                write_moves(path, {{a: b, b: a}.get(m, m): v for m, v in moves.items()})
        except OSError:
            for old, new in reversed(done):
                os.replace(path / new, path / old)
            clear_swap(path)
            raise
        clear_swap(path)


def finish_swaps():
    """Abgebrochene Tausche nach einem Absturz zu Ende bringen oder zurücknehmen."""
    for mark in FIGURES.glob("*/tausch") if FIGURES.is_dir() else []:
        path = mark.parent
        try:
            forward = mark.read_text(encoding="utf-8") == "vor"
            files = {f"tausch-{m}{e}": (m, e) for m in STATES for e in STATE_ENDS}
            waiting = [(t, m, e) for t, (m, e) in files.items() if (path / t).is_file()]
            a, b, names = json.loads((path / "tausch-paar").read_text(encoding="utf-8"))
            other = {a: b, b: a}
            for t, m, e in waiting:
                os.replace(path / t, path / state_file(other[m] if forward else m, e))
            if forward:
                write_state_names(path, names)
            clear_swap(path)
            log(f"2D-Figur repariert: {path.name}")
        except (OSError, ValueError, KeyError, TypeError, AttributeError) as e:
            log(f"2D-Figur {path.name} ließ sich nicht reparieren: {e}")


def image_type(head):
    if head.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        return "image/webp"
    return None


def item_type(body):
    """Dateiendung und Typ eines Gegenstands nach seinem Inhalt, nicht nach seinem Namen."""
    picture = image_type(body[:12])
    if picture:
        return "." + picture.split("/")[1], picture
    if body[:6] in (b"GIF87a", b"GIF89a"):
        return ".gif", "image/gif"
    if body[:4] == b"glTF":
        return ".glb", "model/gltf-binary"
    if body[:4] == b"RIFF" and body[8:12] == b"WAVE":
        return ".wav", "audio/wav"
    if body[:4] == b"OggS":
        return ".ogg", "audio/ogg"
    if body[4:8] == b"ftyp" and body[8:11] in (b"M4A", b"M4B"):
        return ".m4a", "audio/mp4"
    if body[:3] == b"ID3" or (len(body) > 2 and body[0] == 0xFF and body[1] & 0xE6 == 0xE2):  # Layer III
        return ".mp3", "audio/mpeg"
    return None


def animation(body):
    """Animiertes PNG oder WebP: (Bilder, Wiederholungen, Breite, Höhe), sonst None. 0 Wiederholungen heißt endlos."""
    frames = loops = width = height = 0
    try:
        if body.startswith(b"\x89PNG"):
            width, height = struct.unpack(">II", body[16:24])
            at = 8
            while at + 12 <= len(body):
                size, kind = struct.unpack(">I4s", body[at:at + 8])
                if kind == b"acTL":
                    frames, loops = struct.unpack(">II", body[at + 8:at + 16])
                if kind in (b"acTL", b"IDAT"):  # steht immer vor den Bilddaten
                    break
                at += 12 + size
        elif image_type(body[:12]) == "image/webp" and body[12:16] == b"VP8X":
            width, height = (1 + int.from_bytes(body[i:i + 3], "little") for i in (24, 27))
            at = 12
            while at + 8 <= len(body):
                kind, size = struct.unpack("<4sI", body[at:at + 8])
                if kind == b"ANIM":
                    loops = int.from_bytes(body[at + 12:at + 14], "little")
                frames += kind == b"ANMF"
                at += 8 + size + size % 2
    except struct.error:
        return None
    return (frames, loops, width, height) if frames > 1 else None


def check_animation(body):
    found = animation(body)
    if found and (found[0] > MAX_FRAMES or found[0] * found[2] * found[3] > MAX_FRAME_PIXELS):
        raise UserError(f"Die Animation ist zu groß: {found[0]} Bilder mit {found[2]} x {found[3]} Pixeln. "
                        f"Höchstens {MAX_FRAMES} Bilder, bei dieser Größe {min(MAX_FRAMES, MAX_FRAME_PIXELS // (found[2] * found[3] or 1))}.")


loop_cache = {}


def loop_mark(path):
    """Zusatz für die Bildadresse: &anim=loop läuft endlos, &anim=once hört von selbst auf."""
    key = (str(path), path.stat().st_mtime_ns)
    if key not in loop_cache:
        found = animation(path.read_bytes())
        loop_cache[key] = "" if not found else "&anim=once" if found[1] else "&anim=loop"
    return loop_cache[key]


MOOD_WORDS = {
    "neutral": "neutral normal idle default base", "happy": "happy grin smile joy laugh excited fröhlich glücklich",
    "angry": "angry grumpy mad rage annoyed wütend sauer", "sad": "sad worried cry upset traurig",
    "relaxed": "relaxed chill calm love entspannt", "surprised": "surprised surprise wow überrascht",
    "tired": "tired sleepy sleep asleep müde", "wink": "wink flirt zwinkern", "skeptical": "skeptical sceptical confused think thinking suspicious skeptisch",
    "shocked": "shocked shock scared fear panic geschockt",
}


def states_to_moods(states):
    """Zustände auf Stimmungen verteilen: erst nach Namen, der Rest auf freie Plätze. Einer wird neutral."""
    out, rest = {}, []
    for s in states:
        words = re.findall(r"[^\W\d_]+", s[0].lower())
        mood_name = next((m for m, known in MOOD_WORDS.items() if m not in out and set(words) & set(known.split())), None)
        if mood_name:
            out[mood_name] = s
        else:
            rest.append(s)
    if "neutral" not in out:
        # Der erste Zustand ist in veadotube der Startzustand
        first = states[0]
        out = {"neutral": first, **{m: s for m, s in out.items() if s is not first}}
        rest = [s for s in rest if s is not first]
    for m in STATES:
        if rest and m not in out:
            out[m] = rest.pop(0)
    return out


def read_veadomini(data):
    """Bilder aus veadotube mini 1.4, das ist ein ZIP mit einem Ordner pro Zustand."""
    if not data.startswith(b"PK"):
        raise UserError("Diese alte veadotube-Datei lässt sich nicht lesen. In veadotube mini öffnen, neu speichern und nochmal importieren.")
    found = {}
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            for item in z.infolist()[:400]:
                folder, _, name = item.filename.rpartition("/")
                low = name.lower()
                if not low.endswith((".png", ".webp")) or "__MACOSX" in folder:
                    continue
                talking, closed = "open" in low, "blink" in low
                slot = "both" if talking and closed else "mouth" if talking else "blink" if closed else "normal"
                if slot in found.setdefault(folder, {}) or item.file_size > MAX_IMAGE:
                    continue
                body = z.read(item)
                if image_type(body[:12]):
                    check_animation(body)
                    found[folder][slot] = body
    except (zipfile.BadZipFile, RuntimeError, NotImplementedError, EOFError, zlib.error):
        raise UserError("Die Datei ist beschädigt.")
    states = [(folder.rpartition("/")[2], s) for folder, s in found.items() if "normal" in s][:len(STATES)]
    if not states:
        raise UserError("In der Datei sind keine passenden PNG-Bilder.")
    return states


def figure_images(figure_id):
    path = figure_dir(figure_id)
    if not path:
        return {}
    with figure_lock:
        return {
            slot: f"/api/figure-image?id={quote(figure_id, safe='')}&slot={slot}&v={(path / slot).stat().st_mtime_ns}{"" if slot == "rig" else loop_mark(path / slot)}"
            for slot in SLOTS if (path / slot).is_file()
        }


def list_figures():
    dirs = sorted(FIGURES.iterdir()) if FIGURES.is_dir() else []
    ids = [f"user/{d.name}" for d in dirs if figure_dir(f"user/{d.name}")]
    out = []
    for i in ids:
        path = FIGURES / i.split("/", 1)[1]
        faces, ask = figure_faces(path)
        out.append({"id": i, "title": path.name, "images": figure_images(i), "names": state_names(path), "faces": faces, "ask": ask, "moves": figure_moves(path)})
    return out


# ---------- Updates ----------

def curl(url, *args, timeout=20):
    exe = shutil.which("curl")
    if not exe:
        raise UserError("curl wurde nicht gefunden, Updates gehen nur von Hand.")
    res = subprocess.run(
        [exe, "-fsSL", "--max-time", str(timeout), *args, url],
        stdin=subprocess.DEVNULL, capture_output=True,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),  # kein aufblitzendes Fenster unter Windows
    )
    if res.returncode:
        raise UserError("GitHub ist gerade nicht erreichbar. Internet prüfen und nochmal versuchen.")
    return res.stdout


def as_tuple(v):
    if not re.fullmatch(r"\d+(\.\d+){1,3}", v or ""):
        raise UserError("Im Repo steht keine gültige Versionsnummer.")
    return tuple(int(x) for x in v.split("."))


def clean_notes(raw):
    """Patch Notes aus dem Netz prüfen. Unbrauchbare Einträge fallen weg, der Rest bleibt."""
    data = json.loads(raw) if len(raw) <= MAX_NOTES_BYTES else None
    out = []
    for item in data[:MAX_NOTE_ENTRIES] if isinstance(data, list) else []:
        v, notes = (item.get("version"), item.get("notes")) if isinstance(item, dict) else (None, None)
        if not isinstance(v, str) or not re.fullmatch(r"\d{1,5}(\.\d{1,5}){1,3}", v) or not isinstance(notes, list):
            continue
        lines = [n.strip()[:MAX_NOTE_LEN] for n in notes[:MAX_NOTE_LINES] if isinstance(n, str) and n.strip()]
        if lines:
            english = [n.strip()[:MAX_NOTE_LEN] for n in (item.get("en") if isinstance(item.get("en"), list) else [])[:MAX_NOTE_LINES] if isinstance(n, str) and n.strip()]
            out.append({"version": v, "notes": lines, **({"en": english} if english else {})})
    return out


def previous_version():
    """Version vor dem letzten Update, steht in der Sicherung."""
    try:
        v = (DATA / "backup/VERSION").read_text(encoding="utf-8").strip()
        as_tuple(v)
        return v
    except (OSError, UserError, ValueError):
        return None


def check_update():
    try:
        latest = curl(RAW_URL).decode("utf-8", "replace").strip()
        as_tuple(latest)
        update_info.update(latest=latest, error=None)
    except UserError as e:
        update_info.update(latest=None, error=str(e))
    try:
        # Notizen der neuen Version von GitHub holen, wie VERSION. Klappt das nicht, geht das Update trotzdem.
        update_info["notes"] = clean_notes(curl(NEU_URL, timeout=10)) if update_info["latest"] else []
    except (UserError, ValueError, OSError, subprocess.SubprocessError):
        update_info["notes"] = []
    return update_state()


def update_state():
    latest = update_info["latest"]
    notes = []
    if latest:
        try:
            # Versionen als Zahlen vergleichen, nie als Text (sonst wäre 1.10 kleiner als 1.9)
            cur, lat = as_tuple(version()), as_tuple(latest)
            notes = [n for n in update_info.get("notes", []) if cur < as_tuple(n["version"]) <= lat]
        except UserError:
            notes = []
    return {
        "current": version(), "latest": latest, "error": update_info["error"],
        "available": bool(latest) and as_tuple(latest) > as_tuple(version()),
        "git": (ROOT / ".git").exists(),
        "notes": notes,
    }


def apply_update():
    if (ROOT / ".git").exists():
        raise UserError("Das ist ein Git-Ordner. Bitte mit „git pull“ aktualisieren, sonst gehen eigene Änderungen verloren.")
    if not update_lock.acquire(blocking=False):
        raise UserError("Das Update läuft schon.")
    try:
        work = DATA / "update"
        backup = DATA / "backup"
        shutil.rmtree(work, ignore_errors=True)
        work.mkdir(parents=True)
        log("Update wird geladen …")
        curl(ZIP_URL, "-o", str(work / "neu.zip"), timeout=300)
        target = (work / "neu").resolve()
        try:
            with zipfile.ZipFile(work / "neu.zip") as z:
                for name in z.namelist():
                    dest = (target / name).resolve()
                    if target != dest and target not in dest.parents:
                        raise UserError("Das Update-Paket ist fehlerhaft.")
                z.extractall(target)
        except zipfile.BadZipFile:
            raise UserError("Das Update-Paket ist beschädigt. Bitte nochmal versuchen.")
        roots = [p for p in target.iterdir() if p.is_dir()]
        new = roots[0] if len(roots) == 1 else None
        if not new or any(not (new / m).exists() for m in MANAGED) or not (new / "app/index.html").is_file():
            raise UserError("Das Update-Paket ist unvollständig. Es wurde nichts geändert.")
        new_version = (new / "VERSION").read_text(encoding="utf-8").strip()
        if as_tuple(new_version) <= as_tuple(version()):
            raise UserError("Du hast schon die neueste Version.")
        compile((new / "server.py").read_text(encoding="utf-8"), "server.py", "exec")

        shutil.rmtree(backup, ignore_errors=True)
        backup.mkdir()
        moved, placed = [], []
        try:
            for m in MANAGED:
                if (ROOT / m).exists():
                    shutil.move(str(ROOT / m), str(backup / m))
                    moved.append(m)
                shutil.move(str(new / m), str(ROOT / m))
                placed.append(m)
            for m in ("start.command", "install.sh"):
                os.chmod(ROOT / m, 0o755)
        except OSError:
            for m in placed:
                p = ROOT / m
                shutil.rmtree(p) if p.is_dir() else p.unlink()
            for m in moved:
                shutil.move(str(backup / m), str(ROOT / m))
            raise UserError("Update fehlgeschlagen. Die alte Version ist wiederhergestellt.")
        shutil.rmtree(work, ignore_errors=True)
        log(f"Update auf {new_version} fertig, Neustart …")
        return new_version
    except SyntaxError:
        raise UserError("Das Update enthält einen Fehler und wurde nicht installiert.")
    finally:
        update_lock.release()


# ---------- Webserver ----------

class Handler(SimpleHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    disable_nagle_algorithm = True  # sonst wartet jede Antwort bis zu 40 ms, zu träge für Bewegungen
    # Fest eingetragen, weil Windows für .js manchmal den falschen Typ liefert
    extensions_map = {
        **SimpleHTTPRequestHandler.extensions_map,
        ".js": "text/javascript", ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8",
        ".svg": "image/svg+xml", ".vrm": "model/gltf-binary",
    }

    def __init__(self, *a, **k):
        super().__init__(*a, directory=str(APP), **k)

    def log_message(self, *a):
        pass

    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")
        self.send_header("X-Content-Type-Options", "nosniff")
        super().end_headers()

    def allowed(self, write=False):
        """Nur Aufrufe von diesem Rechner und dieser Seite, keine fremden Webseiten."""
        global last_contact
        port = self.server.server_port
        hosts = {f"127.0.0.1:{port}", f"localhost:{port}"}
        ok = self.headers.get("Host") in hosts
        if ok and write:
            ok = self.headers.get("Origin") in {f"http://{h}" for h in hosts} and self.headers.get("X-Avatar") == "1"
        if not ok:
            self.close_connection = True
            self.reply({"error": "Nicht erlaubt."}, 403)
        else:
            last_contact = time.monotonic()
        return ok

    def reply(self, data, code=200):
        if isinstance(data, dict) and isinstance(data.get("error"), str):
            data = {**data, "error": tr(data["error"])}
        self.send_bytes(json.dumps(data, ensure_ascii=False).encode("utf-8"), "application/json; charset=utf-8", code)

    def send_bytes(self, body, mime, code=200):
        self.send_response(code)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def translate_path(self, path):
        p = unquote(urlsplit(path).path)
        if p.startswith("/models/user/"):
            found = model_path("user/" + p[len("/models/user/"):])
            return str(found or DATA / "nicht-da")
        return super().translate_path(path)

    def list_directory(self, path):
        self.send_error(404)

    def do_HEAD(self):
        if self.allowed():
            super().do_HEAD()

    def do_GET(self):
        if not self.allowed():
            return
        url = urlsplit(self.path)
        query = {k: v[0] for k, v in parse_qs(url.query).items()}
        if url.path == "/api/state":
            note_window(query)
            self.reply(state())
        elif url.path == "/api/lang.js":
            # Vor der Seite geladen, damit beim Öffnen nicht kurz Deutsch aufblitzt
            hide = "document.documentElement.style.visibility='hidden';" if settings["lang"] != "de" else ""
            body = f"window.LANG={json.dumps(settings['lang'])};window.WORDS={json.dumps(words(), ensure_ascii=False)};document.documentElement.lang=window.LANG;{hide}"
            self.send_bytes(body.encode("utf-8"), "text/javascript; charset=utf-8")
        elif url.path == "/api/models":
            self.reply(list_models())
        elif url.path == "/api/events":
            self.stream(query)
        elif url.path.startswith("/do/"):
            self.external(url.path[4:])
        elif url.path == "/api/profiles":
            self.reply(read_profiles())
        elif url.path == "/api/log":
            self.reply({"started": started, "lines": list(log_lines)})
        elif url.path == "/api/thumb":
            model_id = query.get("id", "")
            path = model_path(model_id)
            body, mime = thumbnail(path) if path else (None, None)
            if not body:
                # eingebettetes Bild fehlt: gerendertes Vorschaubild nehmen
                t = stored_thumb(model_id)
                if t:
                    body, mime = t.read_bytes(), "image/png"
            self.send_bytes(body, mime) if body else self.reply({"error": "Kein Bild."}, 404)
        elif url.path == "/api/figures":
            self.reply(list_figures())
        elif url.path == "/api/figure-image":
            base = figure_dir(query.get("id", ""))
            slot = query.get("slot")
            if base and slot in SLOTS and (base / slot).is_file():
                body = (base / slot).read_bytes()
                self.send_bytes(body, "application/json" if slot == "rig" else image_type(body[:12]) or "application/octet-stream")
            else:
                self.reply({"error": "Kein Bild."}, 404)
        elif url.path == "/api/items":
            self.reply(list_items())
        elif url.path == "/api/item":
            path = item_path(query.get("file", ""))
            if path:
                body = path.read_bytes()
                self.send_bytes(body, (item_type(body) or ("", "application/octet-stream"))[1])
            else:
                self.reply({"error": "Diesen Gegenstand gibt es nicht mehr."}, 404)
        elif url.path == "/api/afk-image":
            path = sleep_path(query.get("id", ""))
            if path and path.is_file():
                body = path.read_bytes()
                self.send_bytes(body, image_type(body[:12]) or "application/octet-stream")
            else:
                self.reply({"error": "Kein Bild."}, 404)
        elif url.path == "/api/update":
            self.reply(check_update())
        elif url.path.startswith("/api/"):
            self.reply({"error": "Gibt es nicht."}, 404)
        else:
            super().do_GET()

    def external(self, path):
        """Für Stream Deck und Ähnliches: /do/mood/happy oder /do/emote/wave einfach aufrufen."""
        # Fremde Webseiten sollen das nicht heimlich auslösen können
        if self.headers.get("Sec-Fetch-Site", "none") not in ("none", "same-origin"):
            return self.reply({"error": "Nicht erlaubt."}, 403)
        try:
            run_action(path.strip("/").replace("/", ":"))
            self.reply({"ok": True, "mood": shown_mood(), "afk": afk, "muted": muted})
        except UserError as e:
            self.reply({"error": str(e)}, 404)

    def stream(self, query):
        """Dauerverbindung (Server-Sent Events): schickt Befehle sofort an alle offenen Seiten."""
        global last_contact
        keys_only = query.get("keys") == "1"
        scene = query.get("obs") == "scene"
        # Die Vorschau im Dashboard zählt nicht als OBS und bekommt keine Bewegungen
        me = Listener(query.get("obs") in ("1", "part"), "scene" if scene else None if query.get("obs") == "preview" else query.get("kind"),
                      "obs" if scene or query.get("obs") == "1" else "window" if not keys_only and not query.get("obs") else None)
        # Die Teile der gemeinsamen Quelle kommen und gehen beim Umschalten, das gehört nicht ins Protokoll
        source = scene or query.get("obs") == "1"
        self.close_connection = True
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        listeners.append(me)
        if source:
            log("OBS-Quelle verbunden")
        if keys_only:
            me.put(json.dumps({"hotkeys": hotkeys["run"]}).encode())
        try:
            while True:
                items = me.take(10)
                body = b"".join(b"data: " + i + b"\n\n" for i in items) or b": da\n\n"
                self.wfile.write(body)
                self.wfile.flush()
                if not keys_only:
                    last_contact = time.monotonic()
        except OSError:
            pass
        finally:
            listeners.remove(me)
            if source:
                log("OBS-Quelle getrennt")

    def body_json(self):
        size = int(self.headers.get("Content-Length") or 0)
        if size > 500000:
            self.close_connection = True
            raise UserError("Anfrage zu groß.")
        data = json.loads(self.rfile.read(size) or b"{}")
        if not isinstance(data, dict):
            raise UserError("Ungültige Anfrage.")
        return data

    def handle_write(self, action):
        if not self.allowed(write=True):
            return
        try:
            self.reply(action() or {"ok": True})
        except UserError as e:
            self.reply({"error": str(e)}, 400)
        except ValueError:
            self.reply({"error": "Ungültige Anfrage."}, 400)
        except OSError as e:
            self.close_connection = True
            log(f"Fehler: {e}")
            self.reply({"error": "Datei konnte nicht gespeichert oder gelesen werden."}, 500)

    def do_POST(self):
        url = urlsplit(self.path)
        actions = {
            "/api/settings": self.post_settings,
            "/api/models": lambda: self.upload(parse_qs(url.query).get("name", ["modell.vrm"])[0]),
            "/api/model-thumb": self.save_thumb,
            "/api/figures": self.upload_figure,
            "/api/scenes": self.post_scene,
            "/api/items": lambda: self.upload_item(parse_qs(url.query).get("name", ["Gegenstand"])[0]),
            "/api/afk-image": lambda: self.upload_sleep(parse_qs(url.query).get("id", [""])[0]),
            "/api/figures/import": self.import_veadomini,
            "/api/figures/states": self.post_states,
            "/api/update": self.post_update,
            "/api/command": self.post_command,
            "/api/track": self.post_track,
            "/api/hotkeys": self.post_hotkeys,
            "/api/profiles": self.post_profile,
            "/api/profiles/load": self.load_profile,
            "/api/twitch/login": self.post_twitch_login,
            "/api/twitch/logout": self.post_twitch_logout,
            "/api/twitch/rewards": self.post_twitch_rewards,
            "/api/twitch/test": self.post_twitch_test,
            "/api/restart": self.post_restart,
            "/api/quit": self.post_quit,
        }
        action = actions.get(url.path)
        if action:
            self.handle_write(action)
        else:
            self.close_connection = True
            self.reply({"error": "Gibt es nicht."}, 404)

    def do_DELETE(self):
        url = urlsplit(self.path)
        target = parse_qs(url.query).get("id", [""])[0]
        action = {"/api/figures": self.delete_figure, "/api/profiles": self.delete_profile, "/api/afk-image": self.delete_sleep, "/api/items": self.delete_item}.get(url.path, self.delete_model)
        slot = parse_qs(url.query).get("slot", [None])[0]
        if slot is not None and url.path == "/api/figures":
            return self.handle_write(lambda: self.delete_figure_image(target, slot))
        self.handle_write(lambda: action(target))

    def post_settings(self):
        changes = self.body_json()
        changes.pop("twitch_stop", None)  # der Notstopp räumt auch auf, darum nur über den Befehl
        before = settings["model"]
        items_before = settings["items"]
        keys_before = [settings[k] for k in ("keys", "global_keys", "modifier")]
        if "model" in changes and not model_path(str(changes["model"])):
            raise UserError("Dieses Modell gibt es nicht mehr.")
        if changes.get("figure", DEFAULTS["figure"]) != DEFAULTS["figure"] and not figure_dir(str(changes["figure"])):
            raise UserError("Diese Figur gibt es nicht mehr.")
        write_settings(changes)
        if "lang" in changes:
            patterns.clear()
            words_cache.clear()
        if settings["model"] != before:
            log(f"Modell gewechselt: {settings['model'].split('/', 1)[1]}")
        if keys_before != [settings[k] for k in ("keys", "global_keys", "modifier")]:
            start_hotkeys()
        broadcast({"sync": True})
        return {**state(), "sounds": play_sounds(items_before) if "items" in changes else []}

    def post_scene(self):
        sounds = change_scene(self.body_json())
        broadcast({"sync": True})
        return {**state(), "sounds": sounds}

    def post_command(self):
        data = self.body_json()
        sounds = []
        if "move" in data:
            m = data["move"]
            if not (isinstance(m, list) and len(m) == 2 and all(x in (-1, 0, 1) for x in m)):
                raise UserError("Ungültige Anfrage.")
            # nr sortiert überholte Anfragen aus, sonst läuft die Figur nach dem Loslassen weiter
            broadcast({"move": m, "run": data.get("run") is True, "from": str(data.get("from"))[:40], "nr": int(data.get("nr", 0))})
        elif "face_mood" in data:  # das Avatar-Fenster meldet die erkannte Stimmung
            if data["face_mood"] not in MOODS:
                raise UserError("Ungültige Anfrage.")
            if settings["auto_mood"]:
                set_face_mood(data["face_mood"])
        elif "afk" in data:  # das Avatar-Fenster meldet, ob jemand da ist
            if data["afk"] is not True:
                set_afk(None)
            elif settings["afk_auto"] and not afk:
                set_afk("auto")
        else:
            sounds = run_action(str(data.get("do"))) or []
        return {"sounds": sounds, "muted": muted, "mood": shown_mood(), "moodByHand": mood_by_hand(), "afk": afk}

    def post_track(self):
        size = int(self.headers.get("Content-Length") or 0)
        if not 0 < size <= 30000:
            self.close_connection = True
            raise UserError("Ungültige Anfrage.")
        data = json.loads(self.rfile.read(size))
        if not isinstance(data, dict) or "track" not in data:
            raise UserError("Ungültige Anfrage.")
        broadcast(json.dumps({"track": data["track"]}, separators=(",", ":")).encode(), track=True)

    def post_hotkeys(self):
        data = self.body_json()
        with lock:
            if data.get("run") != hotkeys["run"]:
                return
            error = data.get("error")
            failed = [k for k in data.get("failed", []) if k in KEYS]
            hotkeys.update(failed=failed, error=error if isinstance(error, str) else None, ready=True)
        log("Globale Tasten: " + (tr(hotkeys["error"]) or (f"belegt sind {', '.join(failed)}" if failed else "aktiv")))

    def post_profile(self):
        """Speichert die aktuellen Einstellungen oder die aus einer Datei unter einem Namen."""
        data = self.body_json()
        name = str(data.get("name", "")).strip()[:60]
        if not name:
            raise UserError("Bitte einen Namen eingeben.")
        given = data.get("settings", settings)
        if not isinstance(given, dict):
            raise UserError("Das ist keine Profil-Datei.")
        with lock:
            profiles = read_profiles()
            if name not in profiles and len(profiles) >= 50:
                raise UserError("Mehr als 50 Profile gehen nicht.")
            # Fehlende Modelle beim Namen behalten, sie können später noch dazukommen
            keep = {k: given[k] for k in ("model", "figure") if isinstance(given.get(k), str) and len(given[k]) < 200}
            profiles[name] = {k: v for k, v in {**clean_settings(given), **keep}.items() if k not in OWN}
            save_json(PROFILES, profiles)
        log(f"Profil gespeichert: {name}")

    def load_profile(self):
        name = str(self.body_json().get("name", ""))
        profile = read_profiles().get(name)
        if profile is None:
            raise UserError("Dieses Profil gibt es nicht mehr.")
        missing = []
        if not model_path(str(profile.get("model"))):
            missing.append("das 3D-Modell")
        if profile.get("figure") != DEFAULTS["figure"] and not figure_dir(str(profile.get("figure"))):
            missing.append("die 2D-Figur")
        if any(isinstance(i, dict) and not item_path(str(i.get("file"))) for i in profile.get("items") or []):
            missing.append("ein Gegenstand")
        # Die Gegenstände aus dem Profil bekommen eine eigene Szene, damit sie keine vorhandene überschreiben
        if isinstance(profile.get("items"), list) and clean_items(profile["items"]) != settings["items"]:
            with lock:
                keep_scene()
                same = next((s["n"] for s in scenes["list"] if s["name"] == name[:40]), None)
                scenes["active"] = same or (add_scene(name, []) if len(scenes["list"]) < MAX_SCENES else scenes["active"])
                save_json(SCENES, scenes)
        # Ältere Profile kennen noch keine Gegenstände und Hände, dann bleiben die jetzigen
        write_settings({k: v for k, v in {**DEFAULTS, "items": settings["items"], "hand_looks": settings["hand_looks"], **profile}.items() if k not in OWN})
        broadcast({"sync": True})
        log(f"Profil geladen: {name}")
        return {**state(), "missing": missing}

    def delete_profile(self, name):
        with lock:
            profiles = read_profiles()
            if profiles.pop(name, None) is None:
                raise UserError("Dieses Profil gibt es nicht mehr.")
            save_json(PROFILES, profiles)
        log(f"Profil gelöscht: {name}")

    def upload(self, name):
        self.close_connection = True  # bei Abbruch bleibt sonst Rest im Kanal
        size = int(self.headers.get("Content-Length") or 0)
        if not 0 < size <= MAX_MODEL:
            raise UserError("Die Datei ist leer oder größer als 300 MB.")
        USER_MODELS.mkdir(parents=True, exist_ok=True)
        tmp = USER_MODELS / f".upload-{threading.get_ident()}"
        try:
            with open(tmp, "wb") as f:
                left = size
                while left:
                    chunk = self.rfile.read(min(left, 1 << 20))
                    if not chunk:
                        raise UserError("Übertragung abgebrochen.")
                    f.write(chunk)
                    left -= len(chunk)
            try:
                vrm_info(tmp)
            except (KeyError, TypeError, AttributeError):
                raise UserError("Die VRM-Datei ist beschädigt.")
            with lock:
                base = Path(safe_name(name)).stem
                target, n = USER_MODELS / f"{base}.vrm", 2
                while target.exists():
                    target, n = USER_MODELS / f"{base} {n}.vrm", n + 1
                os.replace(tmp, target)
                # neu geladen: das alte Vorschaubild darf nicht stehen bleiben
                (THUMBS / thumb_name(f"user/{target.name}")).unlink(missing_ok=True)
        finally:
            if tmp.exists():
                tmp.unlink()
        log(f"Modell hinzugefügt: {target.name}")
        return {"id": f"user/{target.name}"}

    def save_thumb(self):
        """Vorschaubild fürs Dashboard: ein PNG, das der Browser einmal aus dem Modell gerendert hat."""
        self.close_connection = True
        model_id = parse_qs(urlsplit(self.path).query).get("id", [""])[0]
        if not model_path(model_id):
            raise UserError("Dieses Modell gibt es nicht mehr.")
        size = int(self.headers.get("Content-Length") or 0)
        if not 0 < size <= MAX_IMAGE:
            raise UserError("Die Datei ist leer oder zu groß.")
        body = self.rfile.read(size)
        if len(body) != size:
            raise UserError("Übertragung abgebrochen.")
        if image_type(body[:12]) != "image/png":
            raise UserError("Bitte ein PNG-Bild schicken.")
        with lock:
            THUMBS.mkdir(parents=True, exist_ok=True)
            (THUMBS / thumb_name(model_id)).write_bytes(body)
        log(f"Vorschaubild gespeichert: {model_id.split('/', 1)[1]}")
        return {"ok": True}

    def upload_figure(self):
        """Ein Bild pro Aufruf: ohne id entsteht eine neue Figur, mit id kommt ein Bild dazu."""
        self.close_connection = True
        query = {k: v[0] for k, v in parse_qs(urlsplit(self.path).query).items()}
        size = int(self.headers.get("Content-Length") or 0)
        slot = query.get("slot", "normal")
        if slot not in SLOTS:
            raise UserError("Ungültige Anfrage.")
        if not 0 < size <= (MAX_RIG if slot == "rig" else MAX_IMAGE):
            raise UserError("Die Datei ist leer oder zu groß.")
        body = self.rfile.read(size)
        if len(body) != size:
            raise UserError("Übertragung abgebrochen.")
        if slot == "rig":
            if json.loads(body).get("format") != "pngtuber-plus":
                raise UserError("Ungültige Anfrage.")
        elif not image_type(body[:12]):
            raise UserError("Bitte PNG oder WebP mit durchsichtigem Hintergrund nehmen.")
        else:
            check_animation(body)
        with lock:
            if "id" in query:
                path = figure_dir(query["id"])
                if not path:
                    raise UserError("Diese Figur gibt es nicht mehr.")
            else:
                if slot != "normal":
                    raise UserError("Das normale Bild fehlt.")
                path = self.new_figure(query.get("name", "Figur"))
            (path / slot).write_bytes(body)
            # Selbst auf eine Stimmung gelegt: Da ist nichts unklar
            if "id" in query and not (path / "namen.json").is_file():
                write_state_names(path, {})
        broadcast({"sync": True})
        return {"id": f"user/{path.name}"}

    def upload_item(self, name):
        self.close_connection = True
        size = int(self.headers.get("Content-Length") or 0)
        if not 0 < size <= MAX_ITEM:
            raise UserError("Die Datei ist leer oder größer als 50 MB.")
        body = self.rfile.read(size)
        if len(body) != size:
            raise UserError("Übertragung abgebrochen.")
        end = (item_type(body) or (None,))[0]
        if not end:
            raise UserError("Bitte GIF, PNG, WebP, GLB oder einen Ton als MP3, WAV, OGG oder M4A nehmen.")
        ITEMS.mkdir(parents=True, exist_ok=True)
        tmp = ITEMS / f".upload-{threading.get_ident()}"
        try:
            tmp.write_bytes(body)
            if end == ".glb":
                check_glb(tmp)
            with lock:
                base = Path(safe_name(re.sub(r"\.(png|webp|gif|glb|mp3|wav|ogg|m4a)$", "", name, flags=re.I))).stem
                target, n = ITEMS / (base + end), 2
                while target.exists():
                    target, n = ITEMS / f"{base} {n}{end}", n + 1
                os.replace(tmp, target)
        finally:
            tmp.unlink(missing_ok=True)
        log(f"Gegenstand hinzugefügt: {target.name}")
        return {"file": f"user/{target.name}"}

    def delete_item(self, file):
        path = item_path(file)
        if not path or not file.startswith("user/"):
            raise UserError("Diesen Gegenstand gibt es nicht mehr.")
        path.unlink()
        write_settings({})  # nimmt ihn auch allen Avataren ab
        broadcast({"sync": True})
        log(f"Gegenstand entfernt: {path.name}")

    def upload_sleep(self, avatar_id):
        self.close_connection = True
        path = sleep_path(avatar_id)
        size = int(self.headers.get("Content-Length") or 0)
        if not path:
            raise UserError("Diesen Avatar gibt es nicht mehr.")
        if not 0 < size <= MAX_IMAGE:
            raise UserError("Die Datei ist leer oder größer als 20 MB.")
        body = self.rfile.read(size)
        if len(body) != size:
            raise UserError("Übertragung abgebrochen.")
        if not image_type(body[:12]):
            raise UserError("Bitte PNG oder WebP mit durchsichtigem Hintergrund nehmen.")
        check_animation(body)
        with lock:
            path.parent.mkdir(parents=True, exist_ok=True)
            tmp = path.with_name("afk.tmp")
            tmp.write_bytes(body)
            os.replace(tmp, path)
        broadcast({"sync": True})
        log("Schlafbild gespeichert")

    def delete_sleep(self, avatar_id):
        path = sleep_path(avatar_id)
        if not path or not path.is_file():
            raise UserError("Dieses Bild gibt es nicht mehr.")
        path.unlink()
        broadcast({"sync": True})
        log("Schlafbild entfernt")

    def new_figure(self, name):
        base = Path(safe_name(name)).stem
        path, n = FIGURES / base, 2
        while path.exists():
            path, n = FIGURES / f"{base} {n}", n + 1
        path.mkdir(parents=True)
        log(f"2D-Figur hinzugefügt: {path.name}")
        return path

    def import_veadomini(self):
        self.close_connection = True
        query = {k: v[0] for k, v in parse_qs(urlsplit(self.path).query).items()}
        size = int(self.headers.get("Content-Length") or 0)
        if not 0 < size <= MAX_RIG:
            raise UserError("Die Datei ist leer oder größer als 100 MB.")
        body = self.rfile.read(size)
        if len(body) != size:
            raise UserError("Übertragung abgebrochen.")
        if body.startswith(b"{"):  # schon im Browser ausgepackt (.veado)
            states = []
            for s in json.loads(body)["states"][:len(STATES)]:
                images = {k: base64.b64decode(v, validate=True) for k, v in s["images"].items() if k in ("normal", "mouth", "blink", "both")}
                if "normal" not in images or any(image_type(i[:12]) is None or len(i) > MAX_IMAGE for i in images.values()):
                    raise UserError("In der Datei sind keine passenden Bilder.")
                for i in images.values():
                    check_animation(i)
                states.append((str(s["name"])[:60], images))
            if not states:
                raise UserError("In der Datei sind keine passenden Bilder.")
        else:
            states = read_veadomini(body)
        moods = states_to_moods(states)
        with lock:
            path = self.new_figure(query.get("name", "Figur"))
            for m, (_name, images) in moods.items():
                for slot, image in images.items():
                    target = slot if m == "neutral" else f"mood_{m}" + ("" if slot == "normal" else f"_{slot}")
                    (path / target).write_bytes(image)
            write_state_names(path, {m: name[:MAX_STATE_NAME] for m, (name, _images) in moods.items()})
        return {"id": f"user/{path.name}", "moods": {m: name for m, (name, _images) in moods.items()}}

    def post_states(self):
        """{id, from, to} tauscht zwei Zustände, {id, mood, name} benennt einen um, {id, faces} ordnet Mienen zu, {id, mood, moves} setzt die Bewegung."""
        data = self.body_json()
        with lock:
            path = figure_dir(str(data.get("id")))
            if not path or (path / "rig").is_file():
                raise UserError("Diese Figur hat keine Zustände.")
            if "faces" in data:
                faces = data["faces"]
                if not isinstance(faces, dict) or set(faces) != set(FACE_MOODS) or any(s is not None and s not in STATES[1:] for s in faces.values()):
                    raise UserError("Ungültige Anfrage.")
                write_faces(path, faces)
                broadcast({"sync": True})
                return
            if "moves" in data:
                m, given = data.get("mood"), data["moves"]
                if m not in STATES or not (given is None or isinstance(given, dict)):
                    raise UserError("Ungültige Anfrage.")
                moves = figure_moves(path)
                moves.pop(m, None)
                if given is not None:
                    moves[m] = clean_moves(given)
                write_moves(path, moves)
                broadcast({"sync": True})
                return
            if "name" in data:
                m, name = data.get("mood"), data["name"]
                if m not in STATES or not isinstance(name, str):
                    raise UserError("Ungültige Anfrage.")
                write_state_names(path, {**state_names(path), m: " ".join(name.split())[:MAX_STATE_NAME]})
                return
            a, b = data.get("from"), data.get("to")
            if a not in STATES or b not in STATES or a == b:
                raise UserError("Ungültige Anfrage.")
            if not any((path / state_file(a, e)).is_file() for e in STATE_ENDS):
                raise UserError("Dieser Zustand hat keine Bilder.")
            if "neutral" in (a, b) and not (path / state_file(b if a == "neutral" else a, "")).is_file():
                raise UserError("Neutral braucht ein Bild mit geschlossenem Mund. Füg das erst hinzu.")
            swap_states(path, a, b)
        broadcast({"sync": True})

    def delete_figure(self, figure_id):
        path = figure_dir(figure_id)
        if not path:
            raise UserError("Diese Figur gibt es nicht mehr.")
        shutil.rmtree(path)
        if settings["figure"] == figure_id:
            write_settings({"figure": DEFAULTS["figure"]})
        log(f"2D-Figur entfernt: {path.name}")

    def delete_figure_image(self, figure_id, slot):
        path = figure_dir(figure_id)
        if not path or slot not in SLOTS or not (slot == "afk" or slot.startswith("mood_")):
            raise UserError("Dieses Bild gibt es nicht.")
        for s in {slot, slot + "_blink", slot + "_both"} & set(SLOTS) if not slot.endswith("_mouth") else {slot, slot[:-6] + "_both"}:
            (path / s).unlink(missing_ok=True)
        names = state_names(path)
        empty = [m for m in names if not any((path / state_file(m, e)).is_file() for e in STATE_ENDS)]
        if empty:
            write_state_names(path, {m: n for m, n in names.items() if m not in empty})
        moves = figure_moves(path)
        gone = [m for m in moves if not any((path / state_file(m, e)).is_file() for e in STATE_ENDS)]
        if gone:
            write_moves(path, {m: v for m, v in moves.items() if m not in gone})

    def delete_model(self, model_id):
        path = model_path(model_id)
        if not path or not model_id.startswith("user/"):
            raise UserError("Nur eigene Modelle lassen sich entfernen.")
        sleep_path(model_id).unlink(missing_ok=True)
        path.unlink()
        (THUMBS / thumb_name(model_id)).unlink(missing_ok=True)  # Vorschaubild mit weg
        if settings["model"] == model_id:
            write_settings({"model": DEFAULTS["model"]})
        log(f"Modell entfernt: {path.name}")

    def post_update(self):
        self.body_json()  # lesen, sonst stört der Rest die nächste Anfrage
        v = apply_update()
        stop_soon(RESTART)
        return {"version": v}

    def post_twitch_login(self):
        self.body_json()
        twitch_login()
        return state()

    def post_twitch_logout(self):
        self.body_json()
        twitch_logout()
        return state()

    def post_twitch_rewards(self):
        self.body_json()
        if not twitch_tokens:
            raise UserError("Erst bei Twitch anmelden.")
        try:
            twitch_rewards()
        except TwitchGone as e:
            twitch_forget(str(e))
            raise
        return state()

    def post_twitch_test(self):
        """Spielt eine Zuordnung ab, ganz ohne Twitch und ohne Pause."""
        data = self.body_json()
        if not viewer_may(data.get("do")):
            raise UserError("Diesen Befehl gibt es nicht.")
        if settings["twitch_stop"]:
            raise UserError("Der Notstopp ist an. Erst wieder freigeben.")
        sounds = viewer_action(data["do"], data.get("sound"))
        return {**state(), "sounds": sounds}

    def post_restart(self):
        self.body_json()  # lesen, sonst stört der Rest die nächste Anfrage
        log("Neustart aus dem Dashboard")
        stop_soon(RESTART)

    def post_quit(self):
        self.body_json()  # lesen, sonst stört der Rest die nächste Anfrage
        log("Beenden aus dem Dashboard")
        stop_soon(0)


def note_window(q):
    global obs_view
    if q.get("obs") in ("2d", "3d", "scene"):
        w, h = (int(q.get(k, "")) if re.fullmatch(r"\d{1,5}", q.get(k, "")) else 0 for k in ("w", "h"))
        if w and h:
            obs_view = {"w": w, "h": h}
    if q.get("kind") in ("2d", "3d") and re.fullmatch(r"[\w-]{1,40}", q.get("win", "")):
        with lock:
            if q["win"] not in windows:
                log(f"{q['kind'].upper()}-Fenster verbunden")
            fps = q.get("fps", "")
            windows[q["win"]] = {
                "kind": q["kind"], "camera": q.get("camera") == "1", "mic": q.get("mic") == "1", "face": q.get("face") == "1",
                "fps": int(fps) if fps.isdecimal() and len(fps) < 5 else 0, "seen": time.time(),
            }


def state():
    with lock:
        for key in [k for k, w in windows.items() if time.time() - w["seen"] > 5]:
            log(f"{windows.pop(key)['kind'].upper()}-Fenster geschlossen")
        if face_mood != "neutral" and not any(w["camera"] for w in windows.values()):
            set_face_mood("neutral")  # Fenster zu, niemand erkennt mehr etwas
        if not model_path(settings["model"]):
            settings["model"] = DEFAULTS["model"]
        if not figure_dir(settings["figure"]):
            settings["figure"] = DEFAULTS["figure"]
        kind, name = settings["model"].split("/", 1)
        url = ("/models/user/" if kind == "user" else "/models/") + quote(name)
        return {
            # Kennung bleibt, daran erkennen sich auch ältere Versionen
            "app": "3d-avatar", "version": version(), "asApp": as_app, "settings": dict(settings), "modelUrl": url,
            "figureImages": figure_images(settings["figure"]),
            "figureMoves": figure_moves(figure_dir(settings["figure"])) if figure_dir(settings["figure"]) else {},
            "figureFaces": figure_faces(figure_dir(settings["figure"]))[0] if figure_dir(settings["figure"]) else None,
            "sleep3d": sleep_image(settings["model"]), "sleep2d": sleep_image(settings["figure"]),
            "previous": previous, **scene_names(),
            "mood": shown_mood(), "moodByHand": mood_by_hand(), "faceMood": face_mood, "afk": afk, "muted": muted, "obs": sum(x.obs for x in listeners), "obsView": obs_view,
            "obsScene": any(x.kind == "scene" for x in listeners), "obsKinds": sorted({x.kind for x in listeners if x.obs and x.kind in ("2d", "3d")}),
            "hotkeys": {k: hotkeys[k] for k in ("failed", "error", "ready")},
            "twitch": twitch_state(),
            "viewerEffects": [{"n": e["n"], "file": file, "play": e["play"]} for file, e in viewers["effects"].items()],
            "windows": [{k: v for k, v in w.items() if k != "seen"} for w in windows.values()],
        }


def stop_soon(code):
    global exit_code
    exit_code = code
    threading.Timer(0.4, httpd.shutdown).start()


# ---------- Terminal ----------

def draw(url):
    s = state()
    cols, rows = shutil.get_terminal_size((80, 24))
    cols = max(40, cols)
    up = int(time.time() - started)
    cam = next((w for w in s["windows"] if w["camera"] or w["mic"]), None)
    live = cam and tr(" und ").join(tr(n) for n, on in (("Kamera", cam["camera"]), ("Mikrofon", cam["mic"])) if on)
    avatar = tr(f"{live} an, {cam['fps']} FPS" if cam else "Fenster offen, noch nicht gestartet" if s["windows"] else "kein Fenster offen")
    new = update_state() if update_info["latest"] else None
    lines = [
        ("1", "VTUBER ENGINE  " + s["version"]), ("", ""),
        ("32" if cam else "", "Avatar     " + avatar),
        ("", tr("Modell     " + s["settings"]["model"].split("/", 1)[1])),
        ("", "Dashboard  " + url),
        ("", tr(f"Läuft seit {up // 3600:02d}:{up // 60 % 60:02d}:{up % 60:02d}")),
    ]
    if new and new["available"]:
        lines.append(("33", tr(f"Update     {new['latest']} ist da, im Dashboard installieren")))
    lines += [("", ""), ("2", "-" * (cols - 1))]
    room = max(1, rows - len(lines) - 3)
    lines += [("2", x) for x in list(log_lines)[-room:]]
    lines += [("", "")] * (rows - len(lines) - 2)
    lines.append(("7", tr(" D  Dashboard öffnen    Q  Beenden ")))
    body = "\n".join(f"\033[{c}m{t[:cols - 1]}\033[0m\033[K" for c, t in lines)
    sys.stdout.write("\033[H" + body + "\033[J")
    sys.stdout.flush()


def terminal(url, stopped):
    def key_action(ch):
        if ch in ("q", "Q", "\x03"):
            stop_soon(0)
            return True
        if ch in ("d", "D"):
            webbrowser.open(url)
        return False

    if os.name == "nt":
        import msvcrt
        os.system("")  # schaltet Farben in der Windows-Konsole ein
        while not stopped.is_set():
            draw(url)
            if msvcrt.kbhit() and key_action(msvcrt.getwch()):
                return
            stopped.wait(0.5)
        return
    import select
    import termios
    import tty
    fd = sys.stdin.fileno()
    old = termios.tcgetattr(fd)
    try:
        tty.setcbreak(fd)
        sys.stdout.write("\033[?1049h\033[?25l")
        while not stopped.is_set():
            draw(url)
            if select.select([fd], [], [], 0.5)[0]:
                ch = os.read(fd, 1)
                if not ch or key_action(ch.decode("latin-1")):
                    return
    finally:
        sys.stdout.write("\033[?25h\033[?1049l")
        sys.stdout.flush()
        termios.tcsetattr(fd, termios.TCSADRAIN, old)


def already_running(port):
    try:
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        with opener.open(f"http://127.0.0.1:{port}/api/state", timeout=1) as r:
            return json.loads(r.read()).get("app") == "3d-avatar"
    except (OSError, ValueError, AttributeError):
        return False


class Server(ThreadingHTTPServer):
    daemon_threads = True
    # Unter Windows würde True zwei Server auf demselben Port erlauben
    allow_reuse_address = os.name != "nt"

    def handle_error(self, request, client_address):
        pass  # Browser bricht Downloads beim Neuladen ab, das ist normal


def stop_when_unused():
    """Als App gibt es kein Fenster zum Schließen. Ist 15 Minuten keine Seite mehr offen, beenden."""
    idle = 0
    while idle < 15 * 60:
        before = last_contact
        time.sleep(10)
        # Schritte zählen statt Uhrzeit vergleichen, sonst endet die App nach dem Ruhezustand
        idle = 0 if last_contact != before else idle + 10
    log("Seit 15 Minuten ist keine Seite offen, beende mich")
    stop_soon(0)


def serve():
    global httpd, previous
    open_browser = "--no-browser" not in sys.argv
    for port in PORTS:
        try:
            httpd = Server(("127.0.0.1", port), Handler)
            break
        except OSError:
            if already_running(port):
                print(tr(f"Läuft schon: http://127.0.0.1:{port}"))
                if open_browser:
                    webbrowser.open(f"http://127.0.0.1:{port}/")
                return 0
    else:
        print(tr(f"Kein freier Port: {PORTS[0]} bis {PORTS[-1]}."))
        return 1
    url = f"http://127.0.0.1:{httpd.server_port}/"
    log(f"Gestartet auf {url}")
    stopped = threading.Event()

    def run():
        httpd.serve_forever(poll_interval=0.2)
        stopped.set()

    threading.Thread(target=run, daemon=True).start()
    previous = previous_version()
    finish_swaps()
    threading.Thread(target=check_update, daemon=True).start()
    start_hotkeys()
    twitch_tokens.update(read_tokens())
    if twitch_tokens:
        twitch_connect()
    if as_app:
        threading.Thread(target=stop_when_unused, daemon=True).start()
    if open_browser:
        webbrowser.open(url)
    try:
        if not plain_output and sys.stdin and sys.stdin.isatty():
            terminal(url, stopped)
        stopped.wait()
    except KeyboardInterrupt:
        httpd.shutdown()
    httpd.server_close()
    if exit_code != RESTART:
        print(tr("VTuber Engine ist beendet. Du kannst dieses Fenster schließen."))
    return exit_code


def supervise():
    """Startet den Server und nach einem Update gleich die neue Version."""
    args = [a for a in sys.argv[1:] if a != "--serve"]
    while True:
        child = subprocess.Popen([sys.executable, str(ROOT / "server.py"), "--serve", *args])
        # Wird nur dieser Prozess beendet, soll der Server nicht verwaist weiterlaufen
        signal.signal(signal.SIGTERM, lambda *_: (child.terminate(), sys.exit(0)))
        while True:
            try:
                code = child.wait()
                break
            except KeyboardInterrupt:
                continue  # Strg+C erreicht auch den Server, der räumt selbst auf
        if code != RESTART:
            return code
        args = sorted({*args, "--no-browser"})


if __name__ == "__main__":
    if sys.version_info < (3, 9):
        sys.exit("Python 3.9 oder neuer wird gebraucht: https://www.python.org/downloads/")
    if "--hotkeys" in sys.argv:
        sys.exit(hotkey_process())
    if "--serve" in sys.argv:
        settings = read_settings()
        sys.exit(serve())
    sys.exit(supervise())
