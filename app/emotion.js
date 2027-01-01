// Stimmung aus dem Gesicht: fröhlich, wütend, traurig, überrascht.
// Nutzt nur die Gesichtswerte, die für den Avatar sowieso berechnet werden.
// Gewichte an 888 echten Fotos abgestimmt. „Nase rümpfen“ liefert das Modell nie, „Mundwinkel runter“ kaum,
// deshalb hängt viel an den Brauen, und die sitzen bei jedem anders. Darum wird die Ruhemiene abgezogen.
import { post, sendCommand } from "./link.js";

const FEATURES = {
  smile: ["mouthSmileLeft", "mouthSmileRight"],
  down: ["browDownLeft", "browDownRight"],
  inner: ["browInnerUp"],
  outer: ["browOuterUpLeft", "browOuterUpRight"],
  wide: ["eyeWideLeft", "eyeWideRight"],
  blink: ["eyeBlinkLeft", "eyeBlinkRight"],
  squint: ["eyeSquintLeft", "eyeSquintRight"],
  shrug: ["mouthShrugLower"],
  frown: ["mouthFrownLeft", "mouthFrownRight"],
  press: ["mouthPressLeft", "mouthPressRight"],
  jaw: ["jawOpen"],
};
const NAMES = Object.keys(FEATURES);
// Mittlere Ruhemiene, solange noch nicht kalibriert wurde
const USUAL = { smile: 0, down: 0.12, inner: 0.01, outer: 0.02, wide: 0.01, blink: 0.09, squint: 0.38, shrug: 0, frown: 0, press: 0.04, jaw: 0.02 };
const WEIGHTS = {
  happy: { smile: 1.2, jaw: -0.4, outer: -0.3 },
  angry: { down: 1.4, press: 0.3, inner: -1.2, outer: -0.6, smile: -1.5, wide: -0.3 },
  sad: { inner: 1.6, shrug: 2, frown: 1.1, blink: 0.3, outer: -0.5, smile: -1.1, down: -0.45, wide: -0.85, jaw: -0.7 },
  surprised: { inner: 1.1, outer: 0.8, wide: 1.4, blink: -0.6, squint: -0.6, smile: -0.85, down: -0.65 },
};

export const needed = (sensitivity) => 0.75 - 0.5 * sensitivity;
const HOLD = 0.5; // so lange muss eine Miene stehen, bevor die Stimmung wechselt
const RELEASE = 0.7; // und so lange weg sein
const MARGIN = 0.1; // eine andere Stimmung muss klar stärker sein, sonst springt es hin und her

export function createEmotion() {
  const now = Object.fromEntries(NAMES.map((n) => [n, null])); // geglättet, damit Silben und Blinzeln nicht zählen
  let candidate = "neutral";
  let since = 0;
  let missing = 0;
  const api = {
    name: "neutral",
    scores: { happy: 0, angry: 0, sad: 0, surprised: 0 },
    // Ruhemiene zum Speichern beim Kalibrieren
    get neutral() {
      return NAMES.map((n) => Math.round((now[n] ?? 0) * 1000) / 1000);
    },
    // Kein Gesicht da oder Kamera aus
    lost(dt) {
      if ((missing += dt) > 1) api.reset();
    },
    reset() {
      for (const n of NAMES) now[n] = null;
      for (const m in api.scores) api.scores[m] = 0;
      api.name = candidate = "neutral";
      since = 0;
    },
    // g: Gesichtswert nach Name, turned: Kopf stark gedreht, dann sind die Werte unzuverlässig
    feed(g, dt, turned, neutral, sensitivity) {
      missing = 0;
      const k = 1 - Math.exp(-dt / 0.25);
      const d = {};
      NAMES.forEach((n, i) => {
        const x = FEATURES[n].reduce((sum, key) => sum + g(key), 0) / FEATURES[n].length;
        now[n] = now[n] === null ? x : now[n] + (x - now[n]) * k;
        const base = Math.min(0.9, neutral?.length ? neutral[i] : USUAL[n]);
        d[n] = Math.max(0, (now[n] - base) / (1 - base));
      });
      if (turned) return; // Stimmung bleibt, wie sie ist
      const s = api.scores;
      for (const [m, w] of Object.entries(WEIGHTS)) s[m] = Math.max(0, Object.entries(w).reduce((sum, [n, f]) => sum + d[n] * f, 0));
      // Ein offener Mund zählt nur zusammen mit hochgezogenen Brauen
      s.surprised += 0.8 * d.jaw * Math.min(1, 1.5 * (d.inner + d.outer)) * (s.surprised > 0);
      // Ohne gemessene Ruhemiene wäre das geraten: Viele schauen ganz normal schon mit tiefen Brauen
      if (!neutral?.length) s.angry = 0;

      const on = needed(sensitivity);
      const [best, score] = Object.entries(s).sort((a, b) => b[1] - a[1])[0];
      const stays = api.name !== "neutral" && s[api.name] > on * 0.6;
      const want = score > on && (!stays || score > s[api.name] + MARGIN) ? best : stays ? api.name : "neutral";
      if (want !== candidate) {
        candidate = want;
        since = 0;
      } else since += dt;
      if (candidate !== api.name && since >= (candidate === "neutral" ? RELEASE : HOLD)) api.name = candidate;
    },
  };
  return api;
}

// Meldet die erkannte Stimmung an den Server, von dort geht sie an OBS und alle Fenster
export function createMoodReport(tracker) {
  let sent = "neutral";
  let at = 0;
  let told = 0;
  return (ts, settings, known) => {
    // Für die Balken in der Anleitung im Dashboard
    if (settings.auto_mood && tracker.camera && ts - told > 120) {
      told = ts;
      const { name, scores } = tracker.emotion;
      sendCommand({ faces: { name, scores, need: needed(settings.mood_sense), seen: tracker.faceSeen } });
    }
    const want = settings.auto_mood && tracker.running ? tracker.emotion.name : "neutral";
    // Nach einem Neustart des Servers weiß der nichts mehr davon
    const lost = known === "neutral" && want !== "neutral" && ts - at > 2000;
    if (want === sent && !lost) return;
    sent = want;
    at = ts;
    post("/api/command", { face_mood: want }).catch(() => (sent = null));
  };
}
