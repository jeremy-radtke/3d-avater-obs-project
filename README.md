# VTuber Engine für OBS

Ein 3D- oder 2D-Avatar, der live deinem Gesicht, deinen Händen und deiner Stimme folgt. Läuft lokal im Browser, mit Dashboard für Modelle, Hintergrund und OBS-Anleitung. Kamerabild und Ton werden weder gespeichert noch verschickt.

## Installieren

**Mac mit Apple-Chip**, einmal im Terminal:

```bash
curl -fsSL https://raw.githubusercontent.com/jeremy-radtke/vtuber-engine-project/main/install.sh | bash
```

Danach „VTuber Engine“ wie jede andere App öffnen, zum Beispiel über Spotlight.

**Windows:** [VTuber-Engine-Windows.exe](https://github.com/jeremy-radtke/vtuber-engine-project/releases/latest/download/VTuber-Engine-Windows.exe) herunterladen und doppelklicken. Die Datei ist nicht signiert, Windows warnt deshalb beim ersten Start: „Weitere Informationen“, dann „Trotzdem ausführen“.

Nötig sind ein aktueller Browser, eine Webcam und Internet für die 3D- und Erkennungsbibliotheken. Python ist in der App enthalten.

**Ohne App** (Intel-Mac, Linux, Entwicklung): Repo laden und `start.command` oder `start.bat` starten, dafür ist [Python 3.9 oder neuer](https://www.python.org/downloads/) nötig. Dort zeigt ein Terminal den Zustand, `D` öffnet das Dashboard, `Q` beendet.

## Benutzen

Beim Start öffnet sich das Dashboard. Dort stehen auch die Schritte für OBS und eigene Modelle. Unter „Programm“ kannst du neu starten, beenden und aktualisieren. Sind 15 Minuten lang keine Seiten mehr offen, beendet sich die App selbst.

Eigene 3D-Modelle brauchen das Format `.vrm`, eigene 2D-Figuren ein bis vier PNG-Bilder. Avatare aus veadotube mini (`.veado`, `.veadomini` ab 1.4) und PNGTuber Plus (`.save`) lassen sich importieren. Live2D ist nicht dabei, weil der Hersteller für solche Programme eine eigene Genehmigung verlangt.

Der Mund folgt der Kamera, dem Mikrofon oder beidem. Beim Mikrofon erkennt er auch A, E, I, O und U. Nur mit Mikrofon geht es auch ganz ohne Kamera. Einstellungen lassen sich im Dashboard als Profil speichern und als Datei weitergeben.

In OBS kommt der Avatar als Browser-Quelle mit durchsichtigem Hintergrund, `http://127.0.0.1:8420/obs.html`. Ob 2D, 3D oder beide zu sehen sind, wählst du im Dashboard. Die früheren Adressen `3d.html?obs=1` und `2d.html?obs=1` gehen weiter. Die Seite hat keine Kamera, sie zeichnet die Bewegungen aus dem Avatar-Fenster nach. Breite und Höhe der Quelle wie die Szene einstellen, den Platz des Avatars wählst du im Dashboard.

Tasten im Avatar-Fenster: `F1` bis `F10` Stimmungen, `9` kalibrieren, `8` AFK, `7` Mund stumm, `G` Greenscreen, `H` Hände, `V` Kamerabild, `D` Messwerte. Nur in 3D: `F` ganzer Körper, Pfeiltasten laufen, `Shift` rennen, `1` bis `5` Emotes, `0` zur Mitte. Stimmungen und Emotes sind im Dashboard umbelegbar und gehen mit Zusatztaste auch in Spielen. Dafür ist die App ab Version 1.4.0 nötig, ein Update über den Knopf reicht nicht.

Für Stream Deck und Ähnliches: `http://127.0.0.1:8420/do/mood/happy`, `/do/emote/wave`, `/do/calibrate`, `/do/afk`, `/do/mute`, `/do/item/1`.

## Update veröffentlichen

1. Änderungen machen und die Zahl in `VERSION` erhöhen, zum Beispiel `1.0.0` auf `1.1.0`. Oben in `app/neu.json` die Neuerungen dazu eintragen, sonst bricht der Build ab.
2. Auf `main` committen und pushen.

GitHub baut daraus automatisch Mac-App und EXE, testet beide und legt sie unter „Releases“ ab. Installierte Versionen zeigen das Update im Dashboard an, GitHub braucht dafür manchmal ein paar Minuten. Ohne neue Zahl in `VERSION` gibt es keinen Hinweis. Eigene Modelle und Einstellungen liegen in `data/` und bleiben erhalten. Die vorige Version liegt danach in `data/backup`. Der Ordner ist `~/Library/Application Support/3D-Avatar` auf dem Mac und `%LOCALAPPDATA%\3D-Avatar` unter Windows.

In einem Git-Ordner ist der Update-Knopf aus, dort `git pull` benutzen.

## Dateien

- `server.py`: lokaler Webserver, Terminal-Anzeige, Updater
- `app/index.html`, `dashboard.js`, `dashboard.css`: Dashboard
- `app/3d.html`, `avatar3d.js`: 3D-Avatar (VRM)
- `app/mic.js`, `vowels.js`: Mundbewegung über das Mikrofon
- `app/motion.js`: Laufen und Emotes
- `app/mood.js`: Stimmungen
- `app/items2d.js`, `items3d.js`: Gegenstände am Avatar, mitgelieferte in `app/items/`
- `app/emotion.js`: Stimmung am Gesicht erkennen
- `app/afk.js`: AFK erkennen und schlafen
- `app/place.js`: Platz in der OBS-Szene
- `app/obs.html`, `obs.js`: gemeinsame OBS-Quelle, lädt 2D und 3D nach Bedarf
- `app/power.js`: Leistungsstufen
- `app/remote.js`: überträgt die Bewegungen an die OBS-Quelle
- `app/arms3d.js`: Arme und Finger der 3D-Modelle
- `app/2d.html`, `avatar2d.js`, `arms2d.js`, `figure2d.js`, `rig2d.js`: 2D-Comic, Hände und eigene Figuren
- `app/tracking.js`, `hands.js`: Erkennung von Gesicht und Händen
- `launcher.py`, `build/`, `.github/workflows/`: Mac-App und Windows-EXE
- `install.sh`, `start.command`, `start.bat`: Installation und Start

## Verwendet

- [three.js](https://github.com/mrdoob/three.js) und [three-vrm](https://github.com/pixiv/three-vrm) (MIT), [MediaPipe](https://github.com/google-ai-edge/mediapipe) (Apache 2.0)
- Bewegungsregeln für `.save`-Avatare nach [PNGTuber Plus](https://github.com/kaiakairos/PNGTuber-Plus) (gemeinfrei)
- Testmodell `VRM1_Constraint_Twist_Sample`, © 2022 pixiv Inc., [VRM Public License 1.0](https://vrm.dev/licenses/1.0/)
