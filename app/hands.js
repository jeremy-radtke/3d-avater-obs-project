import { HandLandmarker, FilesetResolver } from "@mediapipe/tasks-vision";
import { WASM_BASE } from "./tracking.js";
import { power, createGate } from "./power.js";

const MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task";
const FACE_WIDTH_M = 0.15; // angenommene Gesichtsbreite, rechnet Bild in Meter um
export const HOLD_MS = 300; // so lange bleibt eine verlorene Hand stehen

// Handerkennung, gemeinsam für 2D und 3D
// hands.left / hands.right = Seite auf dem Bildschirm (Spiegelbild)
export function createHandTracker() {
  let landmarker = null;
  let loading = null;
  const due = createGate();
  const hands = { left: null, right: null };
  const state = { enabled: false, ms: 0, hands };

  async function load() {
    const fileset = await FilesetResolver.forVisionTasks(WASM_BASE);
    const make = (delegate) =>
      HandLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: MODEL_URL, delegate },
        runningMode: "VIDEO",
        numHands: 2,
      });
    try {
      landmarker = await make("GPU");
    } catch {
      landmarker = await make("CPU");
    }
  }

  state.toggle = async () => {
    state.enabled = !state.enabled;
    if (!state.enabled) {
      hands.left = hands.right = null;
      return;
    }
    if (landmarker) return;
    loading ??= load();
    try {
      await loading;
    } catch (err) {
      state.enabled = false;
      throw err;
    } finally {
      loading = null;
    }
  };

  let face = { x: 0.5, y: 0.4, w: 0.2 };

  // Als Quelle bei addTrackingSource anmelden
  state.source = ({ res, video, ts }) => {
    const aspect = video.videoWidth / video.videoHeight || 4 / 3;
    const f = res.faceLandmarks && res.faceLandmarks[0];
    if (f) {
      const a = f[234];
      const b = f[454];
      const w = Math.hypot(a.x - b.x, (a.y - b.y) / aspect, a.z - b.z);
      face = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, w: Math.max(w, 0.04) };
    }
    if (!state.enabled || !landmarker || !due(ts, power.hands)) return;

    const t0 = performance.now();
    const r = landmarker.detectForVideo(video, ts);
    state.ms = performance.now() - t0;

    update(r, aspect, ts);
  };

  function update(r, aspect, ts) {
    const k = FACE_WIDTH_M / face.w;
    const found = r.landmarks.map((lm, i) => ({
      // Meter relativ zur Gesichtsmitte, gespiegelt, y nach oben
      x: -(lm[0].x - face.x) * k,
      y: (-(lm[0].y - face.y) * k) / aspect,
      // Handform: gespiegelt, y nach oben, z zur Kamera. Bewusst die Bildpunkte,
      // bei worldLandmarks ist die Handfläche manchmal zusammengequetscht.
      pts: lm.map((p) => ({ x: -p.x, y: -p.y / aspect, z: -p.z })),
      // Umriss für 2D: Gesichtsbreiten relativ zur Gesichtsmitte, gespiegelt, y nach unten
      flat: lm.map((p) => ({ x: -(p.x - face.x) / face.w, y: (p.y - face.y) / aspect / face.w })),
      vote: r.handedness[i][0].score * (r.handedness[i][0].categoryName === "Left" ? 1 : -1),
      t: ts,
    }));
    assign(found, ts);
  }

  // Seite nach erkannter linker/rechter Hand, nicht nach Position: so stimmt
  // die Handform auch, wenn eine Hand auf die andere Seite greift.
  // Einzelne Fehlerkennungen überstimmt der bisherige Verlauf.
  function assign(found, ts) {
    const old = [hands.left, hands.right].filter((h) => h && ts - h.t < 400);
    for (const h of found) {
      let best = null;
      for (const o of old) {
        const d = Math.hypot(h.x - o.x, h.y - o.y);
        if (d < 0.2 && (!best || d < best.d)) best = { o, d };
      }
      if (best) h.vote += best.o.vote * 0.85;
    }
    found.sort((a, b) => Math.abs(b.vote) - Math.abs(a.vote));
    const taken = {};
    for (const h of found) {
      let side = h.vote > 0 ? "left" : "right";
      if (taken[side]) {
        // Dieselbe Hand doppelt erkannt
        if (Math.hypot(h.x - taken[side].x, h.y - taken[side].y) < 0.06) continue;
        side = side === "left" ? "right" : "left";
      }
      taken[side] = h;
      hands[side] = h;
      const other = side === "left" ? "right" : "left";
      // Seite hat sich geändert: alten Eintrag derselben Hand nicht stehen lassen
      if (!taken[other] && hands[other] && Math.hypot(h.x - hands[other].x, h.y - hands[other].y) < 0.1) hands[other] = null;
    }
  }
  state.update = update;
  return state;
}
