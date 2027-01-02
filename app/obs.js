// Die eine Browser-Quelle für OBS. Zeigt 2D, 3D, beide oder keinen, je nach Dashboard.
// Jeder Avatar ist eine eigene Seite in einem Rahmen. Was nicht zu sehen ist, wird ganz entfernt
// und kostet damit weder Grafikleistung noch Speicher.
import { playSounds, silence } from "./sound.js";

const FADE = 400;
const frames = {}; // Art: { el, ready, timer }
let wanted = [];
let version = null;

function add(kind) {
  const el = document.createElement("iframe");
  el.src = `${kind}.html?obs=part`;
  el.title = kind;
  const f = (frames[kind] = { el, ready: false, timer: null });
  document.body.append(el);
  // Meldet sich der Avatar nicht, zum Beispiel ohne Internet, trotzdem weitermachen
  setTimeout(() => ready(f), 10000);
}
function ready(f) {
  if (f.ready) return;
  f.ready = true;
  settle();
}
addEventListener("message", (e) => {
  const f = frames[e.data?.ready];
  if (e.origin === location.origin && f && e.source === f.el.contentWindow) ready(f);
});

// Erst sind die neuen ganz da, dann gehen die alten. So ist der Stream nie leer.
function settle() {
  const on = wanted.map((k) => frames[k]);
  for (const f of on) {
    clearTimeout(f.timer);
    f.timer = null;
    f.el.classList.toggle("on", f.ready);
  }
  const done = on.every((f) => f.ready && Number(getComputedStyle(f.el).opacity) > 0.95);
  for (const [kind, f] of Object.entries(frames)) {
    if (wanted.includes(kind) || !done) continue;
    f.el.classList.remove("on");
    f.timer ??= setTimeout(() => {
      f.el.remove();
      delete frames[kind];
    }, FADE);
  }
}
addEventListener("transitionend", settle);

function show(settings) {
  wanted = { both: ["3d", "2d"], none: [] }[settings.show] || [settings.show];
  for (const kind of wanted) if (!frames[kind]) add(kind);
  for (const [kind, f] of Object.entries(frames)) f.el.style.zIndex = kind === settings.front ? 2 : 1;
  settle();
}

let waiting = false;
let again = false;
async function sync() {
  if (waiting) return (again = true);
  waiting = true;
  try {
    const res = await fetch(`/api/state?obs=scene&w=${innerWidth}&h=${innerHeight}`);
    const state = await res.json();
    if (version && version !== state.version) return location.reload();
    version = state.version;
    show(state.settings);
  } catch {
    // Programm beendet oder startet neu, das Bild bleibt stehen
  } finally {
    waiting = false;
    if (again) {
      again = false;
      sync();
    }
  }
}
new EventSource("/api/events?obs=scene").onmessage = (e) => {
  const c = JSON.parse(e.data);
  if (c.sync) sync();
  if (c.sounds) playSounds(c.sounds);
  if (c.silence) silence();
};
sync();
setInterval(sync, 1000);
