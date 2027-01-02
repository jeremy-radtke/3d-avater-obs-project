// Transparente Seite für die OBS-Browser-Quelle (?obs=1). Sie hat keine eigene Kamera,
// sondern zeichnet die Bewegungen nach, die das Avatar-Fenster über den lokalen Server schickt.
import { t } from "./lang.js";
import { onCommand, post } from "./link.js";

const round = (x) => Math.round(x * 1000) / 1000;
const SIDES = ["left", "right"];

// ---------- Senden (Avatar-Fenster) ----------

const pack = (h, ts) =>
  h && ts - h.t < 1000
    ? { x: round(h.x), y: round(h.y), a: Math.round(ts - h.t), p: h.pts.flatMap((p) => [round(p.x), round(p.y), round(p.z)]), f: h.flat.flatMap((p) => [round(p.x), round(p.y)]) }
    : null;

let sending = false;
let sent = 0;
export function share(tracker, hands, ts) {
  if (sending || !tracker.running || ts - sent < 30) return;
  sent = ts;
  sending = true;
  const v = Object.values(tracker.values).map((s) => round(s.v));
  post("/api/track", { track: { v, face: tracker.faceSeen, h: SIDES.map((s) => pack(hands[s], ts)) } })
    .catch(() => {})
    .finally(() => (sending = false));
}

// ---------- Empfangen (OBS) ----------

// Worauf dieser Avatar reagiert, im Dashboard einstellbar
const GROUPS = { mouth: ["jaw", "mouthPucker", "mouthFunnel", "ee", "ih", "voice"], head: ["yaw", "pitch", "roll", "gazeX", "gazeY"] };
let still = new Set();
export function setReact(react) {
  still = new Set(Object.keys(GROUPS).filter((g) => !react[g]).flatMap((g) => GROUPS[g]));
}

const group = (list, n, make) => Array.from({ length: list.length / n }, (_, i) => make(...list.slice(i * n, i * n + n)));

export function createRemote({ values, hands, onUpdate }) {
  const keys = Object.keys(values);
  let target = null;
  let seen = -1e9;
  let last = 0;
  let frames = 0;
  let since = 0;
  const api = { values, faceSeen: false, running: true, camera: false, emotion: null, micOn: false, micDb: -100, micVowel: "-", faceInfo: t("aus"), fps: 0, setInput() {}, start() {} };

  onCommand(({ track }) => {
    if (!track) return;
    target = track;
    seen = performance.now();
    SIDES.forEach((s, i) => {
      const h = track.h[i];
      hands[s] = h && {
        x: h.x, y: h.y, t: seen - h.a,
        pts: group(h.p, 3, (x, y, z) => ({ x, y, z })),
        flat: group(h.f, 2, (x, y) => ({ x, y })),
      };
    });
  });

  function loop(ts) {
    requestAnimationFrame(loop);
    const dt = Math.min((ts - last) / 1000, 0.1);
    last = ts;
    frames++;
    if (ts - since >= 500) {
      api.fps = Math.round((frames * 1000) / (ts - since));
      frames = 0;
      since = ts;
    }
    // Avatar-Fenster zu oder gestoppt: zurück in die Ruhepose
    const live = ts - seen < 1000;
    api.faceSeen = live && target.face;
    keys.forEach((k, i) => {
      const want = live && !still.has(k) ? target.v[i] ?? 0 : 0;
      const speed = !live ? 4 : /^(jaw|blink)/.test(k) ? 60 : 30;
      values[k].v += (want - values[k].v) * (1 - Math.exp(-dt * speed));
    });
    onUpdate(ts, api);
  }
  requestAnimationFrame(loop);
  return api;
}
