# 3D-Avatar für OBS

Ein 3D- oder 2D-Avatar, der live deinem Gesicht und deinen Händen folgt. Läuft lokal im Browser, mit Dashboard für Modelle, Hintergrund und OBS-Anleitung. Das Kamerabild wird weder gespeichert noch verschickt.

## Installieren

**macOS**, im Terminal:

```bash
curl -fsSL https://raw.githubusercontent.com/jeremy-radtke/3d-avater-obs-project/main/install.sh | bash
```

Danach auf dem Schreibtisch „3D-Avatar starten“ doppelklicken. Installiert wird nach `~/3D-Avatar`, ohne Admin-Passwort.

**Windows** (noch nicht auf einem Windows-Rechner getestet): auf GitHub „Code“, „Download ZIP“, entpacken und `start.bat` doppelklicken.

Nötig sind [Python 3.9 oder neuer](https://www.python.org/downloads/), ein aktueller Browser, eine Webcam und Internet für die 3D- und Erkennungsbibliotheken.

## Benutzen

Beim Start öffnet sich das Dashboard. Dort stehen auch die Schritte für OBS und eigene Modelle. Das Terminal zeigt, ob alles läuft: `D` öffnet das Dashboard, `Q` beendet.

Eigene 3D-Modelle brauchen das Format `.vrm`, eigene 2D-Figuren ein bis vier PNG-Bilder. Live2D ist nicht dabei, weil der Hersteller für solche Programme eine eigene Genehmigung verlangt.

Tasten im Avatar-Fenster: `G` Greenscreen, `H` Hände, `V` Kamerabild, `D` Messwerte. Nur in 3D: `F` ganzer Körper, Pfeiltasten laufen, `Shift` rennen, `1` bis `5` Emotes, `0` zur Mitte.

## Update veröffentlichen

1. Änderungen machen und die Zahl in `VERSION` erhöhen, zum Beispiel `1.0.0` auf `1.1.0`.
2. Auf `main` committen und pushen.

Installierte Versionen zeigen das Update im Dashboard an, GitHub braucht dafür manchmal ein paar Minuten. Ohne neue Zahl in `VERSION` gibt es keinen Hinweis. Eigene Modelle und Einstellungen liegen in `data/` und bleiben erhalten. Die vorige Version liegt danach in `data/backup`.

In einem Git-Ordner ist der Update-Knopf aus, dort `git pull` benutzen.

## Dateien

- `server.py`: lokaler Webserver, Terminal-Anzeige, Updater
- `app/index.html`, `dashboard.js`, `dashboard.css`: Dashboard
- `app/3d.html`, `avatar3d.js`: 3D-Avatar (VRM)
- `app/motion.js`: Laufen und Emotes
- `app/arms3d.js`: Arme und Finger der 3D-Modelle
- `app/2d.html`, `avatar2d.js`, `arms2d.js`, `figure2d.js`: 2D-Comic, Hände und eigene PNG-Figuren
- `app/tracking.js`, `hands.js`: Erkennung von Gesicht und Händen
- `install.sh`, `start.command`, `start.bat`: Installation und Start

## Verwendet

- [three.js](https://github.com/mrdoob/three.js) und [three-vrm](https://github.com/pixiv/three-vrm) (MIT), [MediaPipe](https://github.com/google-ai-edge/mediapipe) (Apache 2.0)
- Testmodell `VRM1_Constraint_Twist_Sample`, © 2022 pixiv Inc., [VRM Public License 1.0](https://vrm.dev/licenses/1.0/)
