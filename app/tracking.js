import { t } from "./lang.js";
import { FaceLandmarker, FilesetResolver } from "@mediapipe/tasks-vision";
import { createMic, openDevice, findDevice } from "./mic.js";
import { createEmotion } from "./emotion.js";
import { power, createGate, createMeter } from "./power.js";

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
  // Nur aus der Stimme: Mundformen für E und I, und wie laut gerade geredet wird
  ee: 0.4,
  ih: 0.4,
  voice: 0.4,
};
const smooth = {};
for (const k of Object.keys(ALPHA)) smooth[k] = { v: 0, a: ALPHA[k] };

// Die Werte oben gelten für 30 Auswertungen pro Sekunde. Bei weniger wird pro Schritt mehr übernommen,
// damit der Avatar im Sparmodus nicht träge wird.
let step = 1;
let lastResult = 0;
const scaled = (a) => 1 - (1 - a) ** step;

function sm(key, target, idle = false) {
  const s = smooth[key];
  const a = scaled(idle ? Math.min(s.a, 0.07) : s.a);
  s.v += (target - s.v) * a;
  return s.v;
}

// Quellen-Architektur: das Gesicht ist die eingebaute Quelle.
// Hände/Arme können später als weitere Quelle per addTrackingSource angehängt werden.
const sources = [];

// Ruhehaltung: [yaw, pitch, roll, Blick x, Blick y] wird von allem abgezogen
let rest = [0, 0, 0, 0, 0];
const raw = [0, 0, 0, 0, 0];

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

  [yaw, pitch, roll, gazeX / 2, gazeY / 2].forEach((v, i) => (raw[i] += (v - raw[i]) * scaled(0.15)));
  sm("yaw", clamp(yaw - rest[0], -0.7, 0.7));
  sm("pitch", clamp(pitch - rest[1], -0.5, 0.5));
  sm("roll", clamp(roll - rest[2], -0.6, 0.6));
  sm("jaw", g("jawOpen"));
  sm("smile", (g("mouthSmileLeft") + g("mouthSmileRight")) / 2);
  sm("blinkL", g("eyeBlinkLeft"));
  sm("blinkR", g("eyeBlinkRight"));
  sm("browInnerUp", g("browInnerUp"));
  sm("browDownL", g("browDownLeft"));
  sm("browDownR", g("browDownRight"));
  sm("browOuterL", g("browOuterUpLeft"));
  sm("browOuterR", g("browOuterUpRight"));
  sm("gazeX", clamp(gazeX / 2 - rest[3], -1, 1));
  sm("gazeY", clamp(gazeY / 2 - rest[4], -1, 1));
  sm("mouthPucker", g("mouthPucker"));
  sm("mouthFunnel", g("mouthFunnel"));
}

sources.push(faceSource);

// Weitere Tracking-Quellen (z.B. Hände/Arme) können hier angehängt werden
export function addTrackingSource(fn) {
  sources.push(fn);
}

// Mundformen aus Lautstärke und Vokalen. Ist kein Vokal klar zu hören, geht der Mund einfach auf und zu.
function mouthShapes(level, w) {
  const k = level * 0.75;
  const unclear = 1 - w.a - w.e - w.i - w.o - w.u;
  return {
    jaw: k * (unclear + w.a + 0.35 * w.e + 0.2 * w.i + 0.4 * w.o + 0.15 * w.u),
    mouthFunnel: k * 0.9 * w.o,
    mouthPucker: k * 1.1 * w.u,
    ee: k * 1.1 * w.e,
    ih: k * 1.1 * w.i,
    voice: k,
  };
}
const CAM = ["jaw", "mouthFunnel", "mouthPucker"]; // diese Werte liefert auch die Kamera

function handleResults(res, state, video, ts) {
  const before = lastResult;
  step = clamp((ts - lastResult) / 33.3, 0.5, 4);
  lastResult = ts;
  let blend = null;
  let m = null;
  if (res.faceBlendshapes && res.faceBlendshapes.length > 0) {
    blend = new Map(res.faceBlendshapes[0].categories.map((c) => [c.categoryName, c.score]));
  }
  if (res.facialTransformationMatrixes && res.facialTransformationMatrixes.length > 0) {
    m = res.facialTransformationMatrixes[0].data;
  }
  const since = Math.min(0.5, (ts - before) / 1000);
  const g = (name) => (blend && blend.has(name) ? blend.get(name) : 0);

  state.faceSeen = !!m;
  if (!m) {
    // Kein Gesicht erkannt: sanft zurück in die Ruhepose
    for (const k of Object.keys(smooth)) sm(k, 0, true);
  }
  for (const src of sources) src({ g, m, res, video, ts });
  if (m) {
    const turned = Math.abs(raw[0] - rest[0]) > 0.5 || Math.abs(raw[1] - rest[1]) > 0.4;
    state.emotion.feed(g, since, turned, state.input.neutral, state.input.moodSense ?? 0.6);
  } else state.emotion.lost(since);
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

const MESSAGES = {
  NotAllowedError: t("Zugriff wurde verweigert. Bitte im Browser Kamera und Mikrofon erlauben und nochmal starten."),
  NotFoundError: t("Nichts gefunden. Ist Kamera oder Mikrofon angeschlossen?"),
  NotReadableError: t("Kamera oder Mikrofon wird gerade von einem anderen Programm benutzt."),
};
MESSAGES.SecurityError = MESSAGES.NotAllowedError;
MESSAGES.OverconstrainedError = MESSAGES.NotFoundError;

// Empfindlichkeit 0 bis 1 in einen Schwellwert in dB umrechnen
export const faceValues = () => smooth;
export const micThreshold = (sensitivity) => -20 - sensitivity * 40;

// Erzeugt den Tracker: Kamera, Mikrofon, Gesichtserkennung, Glättung und rAF-Loop.
// onUpdate(ts, state) wird jeden Frame aufgerufen, Renderer lesen tracker.values.
export function createTracker({ video, onUpdate }) {
  const mic = createMic();
  const state = {
    faceSeen: false,
    running: false,
    camera: false,
    fps: 0,
    ms: 0,
    landmarker: null,
    lastVideoTime: -1,
    fpsFrames: 0,
    fpsTime: performance.now(),
    statusEl: null,
    input: { camera: true, mouth: "camera", mic: 0.7, camDevice: "", micDevice: "" },
    emotion: createEmotion(),
    cam: { jaw: 0, mouthFunnel: 0, mouthPucker: 0 }, // Mund laut Kamera, ohne Stimme
  };
  let busy = false;
  let failed = null;
  // Für welche Auswahl Kamera und Mikrofon gerade offen sind, und ob das gewählte Gerät dabei fehlt
  const opened = { cam: null, mic: null };
  const missing = { cam: false, mic: false };
  const keyOf = (device) => device?.id || "";

  function setStatus(msg, ok = false) {
    if (!state.statusEl) return;
    state.statusEl.textContent = msg;
    state.statusEl.classList.toggle("ok", ok);
  }

  async function startCamera() {
    setStatus(t("Modell wird geladen (einmalig, danach lokal)..."));
    if (!state.landmarker) state.landmarker = await createLandmarker();
    setStatus(t("Kamera wird angefragt..."));
    opened.cam = keyOf(state.input.camDevice);
    const cam = await openDevice("video", { width: { ideal: 640 }, height: { ideal: 480 } }, state.input.camDevice);
    missing.cam = cam.missing;
    video.srcObject = cam.stream;
    // Abgezogen: beim nächsten Abgleich startet sie neu, notfalls mit dem Standardgerät
    cam.stream.getVideoTracks()[0].onended = () => video.srcObject === cam.stream && stopCamera();
    await video.play();
    state.camera = true;
  }

  function stopCamera() {
    video.srcObject?.getTracks().forEach((t) => t.stop());
    video.srcObject = null;
    state.camera = false;
    state.faceSeen = false;
    state.emotion.reset();
    for (const k of CAM) state.cam[k] = 0;
    for (const k of Object.keys(smooth)) smooth[k].v = 0;
  }

  // Kamera und Mikrofon so ein- und ausschalten, wie es im Dashboard steht
  async function applyInput() {
    const wantMic = state.input.mouth !== "camera";
    if (state.camera && (!state.input.camera || opened.cam !== keyOf(state.input.camDevice))) stopCamera();
    if (state.input.camera && !state.camera) await startCamera();
    if (mic.on && opened.mic !== keyOf(state.input.micDevice)) mic.stop();
    if (wantMic && !mic.on) {
      setStatus(t("Mikrofon wird angefragt..."));
      opened.mic = keyOf(state.input.micDevice);
      missing.mic = await mic.start(state.input.micDevice);
    }
    if (!wantMic && mic.on) mic.stop();
  }

  function showRunning(text) {
    const gone = [missing.cam && state.camera && state.input.camDevice.label, missing.mic && mic.on && state.input.micDevice.label].filter(Boolean);
    setStatus(gone.length ? t`Nicht angeschlossen: ${gone.join(t(" und "))}. So lange läuft das Standardgerät.` : text, !gone.length);
  }

  function report(err) {
    setStatus(MESSAGES[err?.name] || t("Fehler: ") + (err?.message || String(err)));
  }

  async function start(startBtn, statusEl) {
    state.statusEl = statusEl;
    startBtn.disabled = true;
    busy = true;
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error(t("Die Seite muss über http://127.0.0.1 oder HTTPS laufen."));
      if (!state.input.camera && state.input.mouth === "camera") throw new Error(t("Kamera und Mikrofon sind aus. Im Dashboard mindestens eins einschalten."));
      await applyInput();
      state.running = true;
      remember(true);
      startBtn.textContent = t("Läuft");
      showRunning(t("Läuft. Bild und Ton werden nur auf diesem Rechner ausgewertet, nichts wird gespeichert oder gesendet."));
    } catch (err) {
      remember(false);
      startBtn.disabled = false;
      startBtn.textContent = t("Starten");
      report(err);
    } finally {
      busy = false;
    }
  }

  async function setInput(input) {
    state.input = { ...state.input, ...input };
    if (input.calibration) rest = input.calibration;
    const cam = keyOf(state.input.camDevice);
    const micKey = keyOf(state.input.micDevice);
    const fits = state.input.camera === state.camera && (state.input.mouth !== "camera") === mic.on
      && (!state.camera || opened.cam === cam) && (!mic.on || opened.mic === micKey);
    const key = [state.input.camera, state.input.mouth, cam, micKey].join("|");
    if (fits) failed = null;
    // Nach einem Fehler nicht jede Sekunde neu nachfragen, erst wieder nach einer Änderung
    if (!state.running || busy || fits || failed === key) return;
    busy = true;
    try {
      await applyInput();
      showRunning(t("Läuft."));
    } catch (err) {
      failed = key;
      report(err);
    } finally {
      busy = false;
    }
  }

  // Ist ein fehlendes Gerät wieder da, beim nächsten Abgleich darauf zurückwechseln
  navigator.mediaDevices?.addEventListener?.("devicechange", async () => {
    failed = null;
    if (!missing.cam && !missing.mic) return;
    const list = await navigator.mediaDevices.enumerateDevices().catch(() => []);
    if (missing.cam && findDevice(list, "videoinput", state.input.camDevice)) opened.cam = null;
    if (missing.mic && findDevice(list, "audioinput", state.input.micDevice)) opened.mic = null;
  });

  const faceDue = createGate();
  const faceMeter = createMeter();
  let blinkAt = performance.now() + 3000;
  let lastFrame = 0;
  let lastTick = 0;
  function loop(ts) {
    requestAnimationFrame(loop);
    lastFrame = performance.now();
    tick(ts);
  }
  // Ist das Fenster verdeckt, hält der Browser das Zeichnen an. Ein Worker läuft weiter,
  // damit OBS trotzdem Bewegungen bekommt.
  const clock = new Worker(URL.createObjectURL(new Blob(["setInterval(() => postMessage(0), 33)"], { type: "text/javascript" })));
  clock.onmessage = () => {
    const now = performance.now();
    if (state.running && now - lastFrame > 150) tick(now);
  };
  function tick(ts) {
    if (ts <= lastTick) return;
    lastTick = ts;
    state.fpsFrames++;
    if (ts - state.fpsTime >= 500) {
      state.fps = Math.round((state.fpsFrames * 1000) / (ts - state.fpsTime));
      state.fpsFrames = 0;
      state.fpsTime = ts;
    }
    for (const k of CAM) smooth[k].v = state.cam[k];
    if (state.camera && state.landmarker && video.readyState >= 2 && video.currentTime !== state.lastVideoTime && faceDue(ts, power.face)) {
      state.lastVideoTime = video.currentTime;
      try {
        const t0 = performance.now();
        const found = state.landmarker.detectForVideo(video, ts);
        state.ms += (performance.now() - t0 - state.ms) * 0.1;
        faceMeter.hit(ts);
        handleResults(found, state, video, ts);
      } catch (err) {
        setStatus(t("Tracking-Fehler: ") + (err && err.message ? err.message : String(err)));
      }
    }
    for (const k of CAM) state.cam[k] = smooth[k].v;
    smooth.ee.v = smooth.ih.v = smooth.voice.v = 0;
    if (mic.on) {
      const level = mic.read(ts, micThreshold(state.input.mic));
      if (state.input.mouth !== "camera") {
        // „Beides“: das Stärkere aus Kamera und Stimme gewinnt
        for (const [k, v] of Object.entries(mouthShapes(level, mic.vowels))) smooth[k].v = state.input.mouth === "mic" ? v : Math.max(smooth[k].v, v);
      }
    }
    // Stumm: Mund bleibt zu. Ob jemand redet, zählt für AFK trotzdem weiter.
    if (state.input.muted) for (const k of [...CAM, "ee", "ih", "voice"]) smooth[k].v = 0;
    // Ohne Gesicht im Bild ab und zu von selbst blinzeln
    if (!state.faceSeen) {
      const p = ts - blinkAt;
      smooth.blinkL.v = smooth.blinkR.v = p > 0 && p < 160 ? 0.7 : 0;
      if (p >= 160) blinkAt = ts + 2000 + Math.random() * 3500;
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
    // Für die Messwerte: wie oft das Gesicht ausgewertet wird und wie lange es dauert
    get faceInfo() {
      return state.camera ? `${faceMeter.rate}/s, ${state.ms.toFixed(0)} ms` : t("aus");
    },
    get running() {
      return state.running;
    },
    get camera() {
      return state.camera;
    },
    get micOn() {
      return mic.on;
    },
    // Ob gerade gesprochen wird: laut genug und klingt nach einem Vokal. Tippen und Klopfen zählen so nicht.
    get speaking() {
      return mic.on && mic.open > 0.1 && Object.values(mic.vowels).reduce((a, b) => a + b) > 0.4;
    },
    get micDb() {
      return mic.db;
    },
    // Für die Messwerte: der Vokal, der gerade am deutlichsten ist
    get micVowel() {
      const [v, share] = Object.entries(mic.vowels).sort((a, b) => b[1] - a[1])[0];
      return share > 0.4 ? v.toUpperCase() : "-";
    },
    emotion: state.emotion,
    // Aktuelle Haltung zum Kalibrieren, nur mit Gesicht im Bild
    get pose() {
      return state.faceSeen ? raw.slice() : null;
    },
    start,
    setInput,
  };
}
