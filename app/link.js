// Verbindung zwischen Avatar-Fenster, Dashboard und lokalem Server
const win = Math.random().toString(36).slice(2);

// Direkter Draht zwischen Dashboard und Avatar-Fenster im selben Browser, ohne Umweg über den Server
const channel = "BroadcastChannel" in window ? new BroadcastChannel("avatar") : null;
export const sendCommand = (command) => channel?.postMessage(command);
export const onCommand = (fn) => channel?.addEventListener("message", (e) => fn(e.data));

export async function post(path, data) {
  const res = await fetch(path, {
    method: "POST",
    headers: { "X-Avatar": "1", "Content-Type": "application/json" },
    body: JSON.stringify(data || {}),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(body.error || "Unbekannter Fehler");
  return body;
}

// Meldet das Fenster jede Sekunde beim Server und holt die Einstellungen
export function connect(kind, tracker, onState) {
  let changes = 0; // Antworten von vor einer eigenen Änderung sind veraltet
  let waiting = false;
  let version = null;
  onCommand((c) => {
    if (c.reload) location.reload();
    if (c.sync) sync(); // im Dashboard wurde etwas geändert
  });
  // Erst Kamera und Mikrofon abgleichen, dann zeichnen lassen
  function apply(state) {
    const s = state.settings;
    tracker.setInput({ camera: s.camera, mouth: s.mouth, mic: s.mic });
    onState(state);
  }
  // Pegelanzeige im Dashboard
  setInterval(() => tracker.micOn && sendCommand({ level: tracker.micDb }), 100);
  async function sync() {
    if (waiting) return;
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
      const res = await fetch("/api/state?" + q);
      const state = await res.json();
      if (!res.ok) return;
      // Nach einem Update mit den neuen Dateien weitermachen
      if (version && version !== state.version) return location.reload();
      version = state.version;
      if (before === changes) apply(state);
    } catch {
      // Server beendet oder startet neu, das Bild läuft einfach weiter
    } finally {
      waiting = false;
    }
  }
  sync();
  setInterval(sync, 1000);
  return async (values) => {
    changes++;
    apply(await post("/api/settings", values));
  };
}

// Hintergrund setzen. Bedienelemente verschwinden erst, wenn alles läuft.
export function applyBackground(name, running) {
  const b = document.body.classList;
  b.toggle("green", name === "green");
  b.toggle("magenta", name === "magenta");
  b.toggle("clean", name !== "dark" && running);
}
