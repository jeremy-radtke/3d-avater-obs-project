# VTuber Engine for OBS

A 3D or 2D avatar that follows your face, hands and voice live. Runs locally in your browser, with a dashboard for models, background and the OBS setup. Camera picture and sound are neither stored nor sent anywhere.

The app speaks German and English. It starts in German, switch to English with `EN` at the top right of the dashboard.

## Install

**Mac with Apple chip**, once in the terminal:

```bash
curl -fsSL https://raw.githubusercontent.com/jeremy-radtke/vtuber-engine-project/main/install.sh | bash
```

Then open "VTuber Engine" like any other app, for example with Spotlight.

**Windows:** download [VTuber-Engine-Windows.exe](https://github.com/jeremy-radtke/vtuber-engine-project/releases/latest/download/VTuber-Engine-Windows.exe) and double-click it. The file is not signed, so Windows shows a warning on the first start: "More info", then "Run anyway".

You need a current browser, a webcam and internet access for the 3D and detection libraries. Python is included in the app.

**Without the app** (Intel Mac, Linux, development): download the repo and start `start.command` or `start.bat`. This needs [Python 3.9 or newer](https://www.python.org/downloads/). A terminal shows the status, `D` opens the dashboard, `Q` quits.

## Use

The dashboard opens on start. It also has the steps for OBS and for your own models. Under "Program" you can restart, quit and update. If no page has been open for 15 minutes, the app quits by itself.

Your own 3D models need the `.vrm` format, your own 2D characters one to four PNG pictures. Avatars from veadotube mini (`.veado`, `.veadomini` from 1.4) and PNGTuber Plus (`.save`) can be imported. Live2D is not included because its maker requires a separate license for programs like this one.

The mouth follows the camera, the microphone or both. With the microphone it also recognizes A, E, I, O and U. Microphone only works without any camera. Settings can be saved as a profile in the dashboard and shared as a file.

In OBS the avatar is a browser source with a transparent background, `http://127.0.0.1:8420/obs.html`. You choose in the dashboard whether 2D, 3D or both are shown. The earlier addresses `3d.html?obs=1` and `2d.html?obs=1` still work. This page has no camera, it redraws the movements from the avatar window. Set width and height of the source to match your scene, the avatar's position is chosen in the dashboard.

Items on the avatar can be pictures, GIFs, GLB models, built-in effects (fire, smoke, explosion, confetti and more) and sounds. Like in OBS, you build scenes from them and switch between scenes with a click, a key or a Stream Deck.

Keys in the avatar window: `F1` to `F10` moods, `9` calibrate, `8` AFK, `7` mute mouth, `G` green screen, `H` hands, `V` camera picture, `D` readings. 3D only: `F` full body, arrow keys walk, `Shift` run, `1` to `5` emotes, `0` back to the center. Moods and emotes can be reassigned in the dashboard and also work inside games with a modifier key. That needs the app from version 1.4.0 on, updating with the button is not enough.

For Stream Deck and similar: `http://127.0.0.1:8420/do/mood/happy`, `/do/emote/wave`, `/do/calibrate`, `/do/afk`, `/do/mute`, `/do/item/1`, `/do/scene/1`, `/do/silence`, `/do/viewers/stop`.

Twitch viewers can trigger moods, emotes, effects and sounds with chat commands, channel points, follows or subs. You sign in with a code on twitch.tv and assign the triggers in the dashboard. The app can only read, and the sign-in is stored only in `data/twitch.json` on your computer, never in profiles or the log. There are pauses against spam and an emergency stop.

## Publish an update

1. Make your changes and raise the number in `VERSION`, for example from `1.0.0` to `1.1.0`. Add what's new at the top of `app/neu.json`, in German and under `en` in English. Without an entry the build stops.
2. Commit to `main` and push.

GitHub then builds the Mac app and the EXE, tests both and puts them under "Releases". Installed versions show the update in the dashboard, sometimes GitHub needs a few minutes for that. Without a new number in `VERSION` there is no notice. Your own models and settings are in `data/` and are kept. The previous version is in `data/backup` afterwards. The folder is `~/Library/Application Support/3D-Avatar` on the Mac and `%LOCALAPPDATA%\3D-Avatar` on Windows.

In a git folder the update button is off, use `git pull` there.

## Translations

Code comments and source texts are German, `app/en.json` holds the English version of every text. To add a text, write it in German as `t("…")` or `` t`… ${value}` `` and add the English line to `app/en.json`, with `{0}`, `{1}` for the values. Plain text in the HTML only needs the line in `app/en.json`. If a translation is missing, the German text is shown.

## Files

- `server.py`: local web server, terminal view, updater
- `app/index.html`, `dashboard.js`, `dashboard.css`: dashboard
- `app/lang.js`, `en.json`: language switch and English texts
- `app/3d.html`, `avatar3d.js`: 3D avatar (VRM)
- `app/mic.js`, `vowels.js`: mouth movement from the microphone
- `app/motion.js`: walking and emotes
- `app/mood.js`: moods
- `app/items2d.js`, `items3d.js`: items on the avatar, the included ones are in `app/items/`
- `app/effects.js`: drawn effects like fire and smoke
- `app/sound.js`: plays sounds in OBS, the avatar window or the dashboard
- `app/emotion.js`: detect the mood from the face
- `app/afk.js`: detect AFK and sleep
- `app/place.js`: position in the OBS scene
- `app/obs.html`, `obs.js`: shared OBS source, loads 2D and 3D when needed
- `app/power.js`: performance levels
- `app/remote.js`: sends the movements to the OBS source
- `app/arms3d.js`: arms and fingers of the 3D models
- `app/2d.html`, `avatar2d.js`, `arms2d.js`, `figure2d.js`, `rig2d.js`: 2D comic, hands and your own characters
- `app/tracking.js`, `hands.js`: face and hand detection
- `launcher.py`, `build/`, `.github/workflows/`: Mac app and Windows EXE
- `install.sh`, `start.command`, `start.bat`: install and start

## Credits

- [three.js](https://github.com/mrdoob/three.js) and [three-vrm](https://github.com/pixiv/three-vrm) (MIT), [MediaPipe](https://github.com/google-ai-edge/mediapipe) (Apache 2.0)
- Movement rules for `.save` avatars based on [PNGTuber Plus](https://github.com/kaiakairos/PNGTuber-Plus) (public domain)
- The included effects and sounds are generated by this project and may be used freely
- Test model `VRM1_Constraint_Twist_Sample`, © 2022 pixiv Inc., [VRM Public License 1.0](https://vrm.dev/licenses/1.0/)
