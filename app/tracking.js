import { FaceLandmarker, FilesetResolver } from "@mediapipe/tasks-vision";

export const WASM_BASE = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm";
export const MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task";

export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// Blinzelwert umrechnen, damit die Augen ganz zugehen
export const blinkScale = (v) => clamp((v - 0.15) / 0.45, 0, 1);

// Tastendruck nur werten ohne Modifikatoren und ohne Autorepeat
export function shouldHandleKey(e) {
  return !(e.metaKey || e.ctrlKey || e.altKey || e.repeat);
}

// Glättung pro Wert, Blinzeln bewusst schnell (hoher Faktor)
const ALPHA = {
  yaw: 0.18,
  pitch: 0.18,
  roll: 0.18,
  jaw: 0.4,
  smile: 0.3,
  blinkL: 0.8,
  blinkR: 0.8,
  browInnerUp: 0.35,
  browDownL: 0.35,
  browDownR: 0.35,
  browOuterL: 0.35,
  browOuterR: 0.35,
  gazeX: 0.35,
  gazeY: 0.35,
  mouthPucker: 0.4,
  mouthFunnel: 0.4,
};
const smooth = {};
for (const k of Object.keys(ALPHA)) smooth[k] = { v: 0, a: ALPHA[k] };

function sm(key, target, idle = false) {
  const s = smooth[key];
  const a = idle ? Math.min(s.a, 0.07) : s.a;
  s.v += (target - s.v) * a;
  return s.v;
}

// Quellen-Architektur: das Gesicht ist die eingebaute Quelle.
// Hände/Arme können später als weitere Quelle per addTrackingSource angehängt werden.
const sources = [];

function faceSource({ g, m }) {
  if (!m) return;

  // Kopfpose aus der 4x4 Transformationsmatrix (spaltenweise stored)
  const yawP = Math.atan2(m[8], m[10]);
  const pitchP = -Math.asin(clamp(m[9], -1, 1));
  const rollP = Math.atan2(m[1], m[5]);

  // Spiegelbildlich wie ein Spiegel: yaw wird gespiegelt, roll nicht
  const yaw = -yawP;
  const roll = rollP;
  const pitch = pitchP;

  // Blickrichtung aus den eyeLook-Blendshapes
  const gazeX = g("eyeLookInLeft") + g("eyeLookOutRight") - g("eyeLookOutLeft") - g("eyeLookInRight");
  const gazeY = g("eyeLookUpLeft") + g("eyeLookUpRight") - g("eyeLookDownLeft") - g("eyeLookDownRight");

  sm("yaw", clamp(yaw, -0.7, 0.7));
  sm("pitch", clamp(pitch, -0.5, 0.5));
  sm("roll", clamp(roll, -0.6, 0.6));
  sm("jaw", g("jawOpen"));
  sm("smile", (g("mouthSmileLeft") + g("mouthSmileRight")) / 2);
  sm("blinkL", g("eyeBlinkLeft"));
  sm("blinkR", g("eyeBlinkRight"));
  sm("browInnerUp", g("browInnerUp"));
  sm("browDownL", g("browDownLeft"));
  sm("browDownR", g("browDownRight"));
  sm("browOuterL", g("browOuterUpLeft"));
  sm("browOuterR", g("browOuterUpRight"));
  sm("gazeX", clamp(gazeX / 2, -1, 1));
  sm("gazeY", clamp(gazeY / 2, -1, 1));
  sm("mouthPucker", g("mouthPucker"));
  sm("mouthFunnel", g("mouthFunnel"));
}

sources.push(faceSource);

// Weitere Tracking-Quellen (z.B. Hände/Arme) können hier angehängt werden
export function addTrackingSource(fn) {
  sources.push(fn);
}

function handleResults(res, state, video, ts) {
  let blend = null;
  let m = null;
  if (res.faceBlendshapes && res.faceBlendshapes.length > 0) {
    blend = new Map(res.faceBlendshapes[0].categories.map((c) => [c.categoryName, c.score]));
  }
  if (res.facialTransformationMatrixes && res.facialTransformationMatrixes.length > 0) {
    m = res.facialTransformationMatrixes[0].data;
  }
  const g = (name) => (blend && blend.has(name) ? blend.get(name) : 0);

  state.faceSeen = !!m;
  if (!m) {
    // Kein Gesicht erkannt: sanft zurück in die Ruhepose
    for (const k of Object.keys(smooth)) sm(k, 0, true);
  }
  for (const src of sources) src({ g, m, res, video, ts });
}

async function createLandmarker() {
  const fileset = await FilesetResolver.forVisionTasks(WASM_BASE);
  const opts = (delegate) => ({
    baseOptions: { modelAssetPath: MODEL_URL, delegate },
    runningMode: "VIDEO",
    numFaces: 1,
    outputFaceBlendshapes: true,
    outputFacialTransformationMatrixes: true,
  });
  try {
    return await FaceLandmarker.createFromOptions(fileset, opts("GPU"));
  } catch (err) {
    return await FaceLandmarker.createFromOptions(fileset, opts("CPU"));
  }
}

// Lief die Kamera in diesem Fenster schon, nach dem Neuladen gleich wieder starten
function remember(on) {
  try {
    sessionStorage.setItem("camera", on ? "1" : "");
  } catch {
    // privater Modus, dann eben von Hand starten
  }
}
export function resumeCamera(startBtn) {
  try {
    if (sessionStorage.getItem("camera")) startBtn.click();
  } catch {
    // siehe oben
  }
}

// Erzeugt den Tracker: Kamera, FaceLandmarker, Glättung und rAF-Loop.
// onUpdate(ts, state) wird jeden Frame aufgerufen, Renderer lesen tracker.values.
export function createTracker({ video, onUpdate }) {
  const state = {
    faceSeen: false,
    running: false,
    fps: 0,
    landmarker: null,
    lastVideoTime: -1,
    fpsFrames: 0,
    fpsTime: performance.now(),
    statusEl: null,
  };

  function setStatus(msg, ok = false) {
    if (!state.statusEl) return;
    state.statusEl.textContent = msg;
    state.statusEl.classList.toggle("ok", ok);
  }

  async function start(startBtn, statusEl) {
    state.statusEl = statusEl;
    startBtn.disabled = true;
    try {
      setStatus("Modell wird geladen (einmalig, danach lokal)...");
      if (!state.landmarker) state.landmarker = await createLandmarker();

      setStatus("Kamera wird angefragt...");
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        const e = new Error("getUserMedia nicht verfügbar. Die Seite muss über http://127.0.0.1 oder HTTPS laufen.");
        e.name = "NotSupported";
        throw e;
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 640 }, height: { ideal: 480 } },
        audio: false,
      });
      video.srcObject = stream;
      await video.play();

      state.running = true;
      remember(true);
      startBtn.textContent = "Kamera läuft";
      setStatus("Kamera läuft. Bilder werden nur lokal verarbeitet, nichts wird gespeichert oder gesendet.", true);
    } catch (err) {
      remember(false);
      startBtn.disabled = false;
      startBtn.textContent = "Kamera starten";
      const name = err && err.name;
      if (name === "NotAllowedError" || name === "SecurityError") {
        setStatus('Kamerazugriff wurde verweigert. Bitte im Browser erlauben und erneut auf "Kamera starten" klicken.');
      } else if (name === "NotFoundError" || name === "OverconstrainedError" || name === "NotReadableError") {
        setStatus("Keine passende Kamera gefunden oder sie wird gerade von einer anderen App benutzt.");
      } else if (name === "NotSupported") {
        setStatus(err.message);
      } else {
        setStatus("Fehler: " + (err && err.message ? err.message : String(err)));
      }
    }
  }

  function loop(ts) {
    requestAnimationFrame(loop);
    state.fpsFrames++;
    if (ts - state.fpsTime >= 500) {
      state.fps = Math.round((state.fpsFrames * 1000) / (ts - state.fpsTime));
      state.fpsFrames = 0;
      state.fpsTime = ts;
    }
    if (state.running && state.landmarker && video.readyState >= 2 && video.currentTime !== state.lastVideoTime) {
      state.lastVideoTime = video.currentTime;
      try {
        handleResults(state.landmarker.detectForVideo(video, ts), state, video, ts);
      } catch (err) {
        setStatus("Tracking-Fehler: " + (err && err.message ? err.message : String(err)));
      }
    }
    if (onUpdate) onUpdate(ts, state);
  }
  requestAnimationFrame(loop);

  return {
    video,
    values: smooth,
    get faceSeen() {
      return state.faceSeen;
    },
    get fps() {
      return state.fps;
    },
    get running() {
      return state.running;
    },
    start,
  };
}
