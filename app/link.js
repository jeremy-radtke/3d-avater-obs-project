// Verbindung zwischen Avatar-Fenster, Dashboard und lokalem Server
import { t, lang } from "./lang.js";
import { playSounds, silence } from "./sound.js";
const win = Math.random().toString(36).slice(2);

// Direkter Draht zwischen Dashboard und Avatar-Fenster im selben Browser, ohne Umweg über den Server
const local = new Set();
const deliver = (c) => local.forEach((fn) => fn(c));
const channel = "BroadcastChannel" in window ? new BroadcastChannel("avatar") : null;
export const sendCommand = (command) => channel?.postMessage(command);
export const onCommand = (fn) => local.add(fn);
channel?.addEventListener("message", (e) => deliver(e.data));

// Als Browser-Quelle in OBS: durchsichtig, ohne Bedienelemente und ohne eigene Kamera
const obsMode = new URLSearchParams(location.search).get("obs"); // "part" steckt in obs.html
export const OBS = obsMode !== null;
export const PREVIEW = obsMode === "preview"; // Vorschau im Dashboard
if (OBS) document.documentElement.classList.add("obs");

export async function post(path, data) {
  const res = await fetch(path, {
    method: "POST",
    headers: { "X-Avatar": "1", "Content-Type": "application/json" },
    body: JSON.stringify(data || {}),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(body.error || t("Unbekannter Fehler"));
  return body;
}

// Meldet das Fenster jede Sekunde beim Server und holt die Einstellungen
export function connect(kind, tracker, onState) {
  let changes = 0; // Antworten von vor einer eigenen Änderung sind veraltet
  let waiting = false;
  let again = false;
  let version = null;
  onCommand((c) => {
    if (c.reload) location.reload();
    if (c.sounds) playSounds(c.sounds);
    if (c.silence) silence();
    if (c.sync) sync(); // im Dashboard wurde etwas geändert
  });
  // Erst Kamera und Mikrofon abgleichen, dann zeichnen lassen
  function apply(state) {
    const s = state.settings;
    tracker.setInput({ muted: state.muted, camera: s.camera, mouth: s.mouth, mic: s.mic, calibration: s.calibration, neutral: s.neutral_face, moodSense: s.mood_sense, camDevice: s.cam_device, micDevice: s.mic_device });
    onState(state);
  }
  // Befehle aus Dashboard, Tasten und Stream Deck kommen über den Server, verbindet sich selbst neu
  new EventSource("/api/events" + (OBS ? `?obs=${obsMode === "part" || PREVIEW ? obsMode : 1}&kind=${kind}` : "")).onmessage = (e) => deliver(JSON.parse(e.data));
  // Pegelanzeige im Dashboard
  setInterval(() => tracker.micOn && sendCommand({ level: tracker.micDb }), 100);
  async function sync() {
    if (waiting) return (again = true); // danach nochmal, sonst fehlt die letzte Änderung
    waiting = true;
    const before = changes;
    const q = new URLSearchParams({
      kind,
      win,
      camera: tracker.camera ? "1" : "0",
      mic: tracker.micOn ? "1" : "0",
      face: tracker.faceSeen ? "1" : "0",
      fps: String(tracker.fps),
    });
    try {
      const res = await fetch("/api/state" + "?" + (obsMode === "part" || PREVIEW ? "" : OBS ? `obs=${kind}&w=${innerWidth}&h=${innerHeight}` : q)); // OBS zählt nicht als Avatar-Fenster
      const state = await res.json();
      if (!res.ok) return;
      // Nach einem Update mit den neuen Dateien weitermachen
      if (version && version !== state.version) return location.reload();
      version = state.version;
      if (!OBS && state.settings.lang !== lang) return location.reload(); // im Dashboard umgestellt, die Kamera startet von selbst wieder
      if (before === changes) apply(state);
    } catch {
      // Server beendet oder startet neu, das Bild läuft einfach weiter
    } finally {
      waiting = false;
      if (again) {
        again = false;
        sync();
      }
    }
  }
  sync();
  setInterval(sync, 1000);
  return async (values) => {
    changes++;
    apply(await post("/api/settings", values));
  };
}

// Sagt obs.html, dass der Avatar geladen ist und eingeblendet werden kann
let told = false;
export function tellReady(kind) {
  if (told || parent === window) return;
  told = true;
  setTimeout(() => parent.postMessage({ ready: kind }, location.origin), 150);
}

// Vorschau: Das Dashboard schickt, wie weit gezogen wurde, und bekommt die neuen Werte zurück.
// unit() sagt, wie viele Pixel eine Einheit gerade groß ist.
export function answerDrags(unit, drag) {
  if (!PREVIEW) return;
  addEventListener("message", (e) => {
    if (e.origin !== location.origin || e.source !== parent || !e.data?.drag) return;
    const { n, from, dx, dy } = e.data.drag;
    const u = unit() || 1;
    parent.postMessage({ dragged: { n, ...drag(n, from, dx / u, -dy / u) } }, location.origin);
  });
}

// Laufen: nr sortiert Anfragen aus, die sich unterwegs überholt haben
let nr = Date.now();
export const sendMove = (x, z, run) => post("/api/command", { move: [x, z], run, from: win, nr: ++nr }).catch(() => {});
const lastNr = {};
export function freshMove(c) {
  if (c.nr <= (lastNr[c.from] || 0)) return false;
  lastNr[c.from] = c.nr;
  return true;
}

// Belegte Tasten im Avatar-Fenster. Dasselbe geht mit Zusatztaste auch in anderen Programmen.
export function actionFor(e, keys) {
  const key = /^F\d+$/.test(e.code) ? e.code : /^Digit\d$/.test(e.code) ? e.code.slice(5) : null;
  return key && Object.keys(keys || {}).find((a) => keys[a] === key);
}
export const run = (action) => post("/api/command", { do: action }).catch(() => {});

// Hintergrund setzen. Bedienelemente verschwinden erst, wenn alles läuft.
export function applyBackground(name, running) {
  if (OBS) return;
  const b = document.body.classList;
  b.toggle("green", name === "green");
  b.toggle("magenta", name === "magenta");
  b.toggle("clean", name !== "dark" && running);
}
