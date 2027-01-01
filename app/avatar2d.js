import { createTracker, blinkScale, shouldHandleKey, addTrackingSource, resumeCamera, micThreshold } from "./tracking.js";
import { createHandTracker } from "./hands.js";
import { createArms } from "./arms2d.js";
import { createFigure } from "./figure2d.js";
import { connect, applyBackground } from "./link.js";

const $ = (id) => document.getElementById(id);
const video = $("cam");
const startBtn = $("startBtn");
const statusEl = $("status");
const debugEl = $("debug");

const headG = $("headG");
const hairG = $("hairG");
const featuresG = $("featuresG");
const pupilL = $("pupilL");
const pupilR = $("pupilR");
const lidL = $("lidL");
const lidR = $("lidR");
const browL = $("browL");
const browR = $("browR");
const mouthLine = $("mouthLine");
const mouthOpen = $("mouthOpen");
const blushL = $("blushL");
const blushR = $("blushR");

const handTracker = createHandTracker();
addTrackingSource(handTracker.source);
const drawArms = createArms($("armsG"));
const figure = createFigure($("figure"), $("avatar"));
let settings = { background: "dark", hands: false, zoom: 1, figure: "builtin/comic", follow_x: 0, follow_y: 0, tilt: 0, bounce: 1, sway: 0.5, talk_only: false };
let lastTs = 0;

// Kamera, FaceLandmarker und Glättung kommen aus tracking.js (geteilt mit der VRM-Version)
const tracker = createTracker({
  video,
  onUpdate: (ts) => {
    maybeDrawDebug(ts);
    render(ts);
    figure.update(S, ts, settings);
    // Gezeichnete Figuren haben eigene Arme im Bild, dort nur die Hände zeigen
    drawArms(handTracker.hands, ts, Math.min((ts - lastTs) / 1000 || 0, 0.1), !figure.active);
    lastTs = ts;
  },
});
const S = tracker.values;

startBtn.addEventListener("click", () => tracker.start(startBtn, statusEl));

const startMs = performance.now();

function render(now) {
  const t = (now - startMs) / 1000;
  const idle = !tracker.faceSeen;
  const yaw = S.yaw.v;
  const pitch = S.pitch.v;
  const roll = S.roll.v;

  // Kopf neigt/dreht sich, leichter Atem-Versatz in der Ruhepose
  const headTx = yaw * 10 + (idle ? Math.sin(t * 0.8) * 2 : 0);
  const headTy = pitch * 14 + (idle ? Math.cos(t * 0.6) * 1.5 : 0);
  const rollDeg = roll * 40;
  const sx = 1 - Math.min(Math.abs(yaw), 0.6) * 0.25;
  headG.setAttribute(
    "transform",
    `translate(${160 + headTx} ${150 + headTy}) rotate(${rollDeg}) scale(${sx} 1) translate(-160 -150)`
  );

  // Parallax: Gesichtsteile bewegen sich mit der Drehung, Haare schwächer in dieselbe Richtung
  featuresG.setAttribute("transform", `translate(${yaw * 25} ${pitch * 18})`);
  hairG.setAttribute("transform", `translate(${yaw * 12} ${pitch * 9})`);

  // Pupillen folgen dem Blick
  const px = S.gazeX.v * 6;
  const py = -S.gazeY.v * 5;
  pupilL.setAttribute("transform", `translate(${px} ${py})`);
  pupilR.setAttribute("transform", `translate(${px} ${py})`);

  // Lider schließen die Augen einzeln, umgerechnet damit die Augen ganz zugehen
  const bL = blinkScale(S.blinkL.v);
  const bR = blinkScale(S.blinkR.v);
  lidL.setAttribute("transform", `translate(0 ${bL * 44})`);
  lidR.setAttribute("transform", `translate(0 ${bR * 44})`);

  // Brauen links/rechts einzeln: innen und außen heben (auch nach oben versetzen), browDown zieht runter
  const iu = S.browInnerUp.v;
  const dl = S.browDownL.v;
  const dr = S.browDownR.v;
  const ol = S.browOuterL.v;
  const orr = S.browOuterR.v;
  browL.setAttribute(
    "transform",
    `translate(0 ${dl * 5 - (iu + ol) * 4}) rotate(${dl * 8 - iu * 12 + ol * 12} 125 110)`
  );
  browR.setAttribute(
    "transform",
    `translate(0 ${dr * 5 - (iu + orr) * 4}) rotate(${iu * 12 - orr * 12 - dr * 8} 195 110)`
  );

  // Mund: jawOpen öffnet, smile lächelt
  const s = S.smile.v;
  const j = S.jaw.v;
  mouthLine.setAttribute("d", `M136 ${212 - s * 8} Q160 ${212 + s * 14} 184 ${212 - s * 8}`);
  mouthLine.setAttribute("opacity", String(1 - Math.min(j * 1.6, 1)));
  if (j > 0.02) {
    mouthOpen.setAttribute(
      "d",
      `M138 ${210 - s * 6} Q160 ${204 - s * 4} 182 ${210 - s * 6} Q180 ${210 + j * 22} 160 ${212 + j * 26} Q140 ${210 + j * 22} 138 ${210 - s * 6} Z`
    );
    mouthOpen.setAttribute("visibility", "visible");
  } else {
    mouthOpen.setAttribute("visibility", "hidden");
  }
  blushL.setAttribute("opacity", String(s * 0.55));
  blushR.setAttribute("opacity", String(s * 0.55));
}

let lastDebugDraw = 0;
function maybeDrawDebug(ts) {
  if (debugEl.classList.contains("hidden")) return;
  if (ts - lastDebugDraw < 250) return;
  lastDebugDraw = ts;
  const deg = 57.2958;
  debugEl.textContent =
    `FPS ${tracker.fps} | Gesicht: ${tracker.faceSeen ? "ja" : "nein"} | Hände: ${handTracker.enabled ? handTracker.ms.toFixed(0) + " ms" : "aus"}\n` +
    `yaw ${(S.yaw.v * deg).toFixed(1)}° pitch ${(S.pitch.v * deg).toFixed(1)}° roll ${(S.roll.v * deg).toFixed(1)}°\n` +
    `jaw ${S.jaw.v.toFixed(2)} smile ${S.smile.v.toFixed(2)} blink L${S.blinkL.v.toFixed(2)} R${S.blinkR.v.toFixed(2)}\n` +
    `browIn ${S.browInnerUp.v.toFixed(2)} browOut L${S.browOuterL.v.toFixed(2)} R${S.browOuterR.v.toFixed(2)} down L${S.browDownL.v.toFixed(2)} R${S.browDownR.v.toFixed(2)}\n` +
    `Blick ${S.gazeX.v.toFixed(2)}/${S.gazeY.v.toFixed(2)}\n` +
    `Mikro ${tracker.micOn ? "an" : "aus"} | Pegel ${tracker.micDb.toFixed(1)} dB | Schwellwert ${micThreshold(settings.mic ?? 0.5).toFixed(0)} dB | Mund ${S.jaw.v > 0.12 ? "offen" : "zu"}`;
}

function setStatus(text) {
  statusEl.textContent = text;
  statusEl.classList.remove("ok");
}

// Einstellungen kommen vom Dashboard, Tasten ändern sie ebenfalls dort
let resumed = false;
const change = connect("2d", tracker, (state) => {
  settings = state.settings;
  if (!resumed) {
    resumed = true;
    resumeCamera(startBtn); // erst jetzt ist klar, ob Kamera oder Mikrofon gefragt sind
  }
  applyBackground(settings.background, tracker.running);
  document.body.classList.toggle("with-hands", settings.hands);
  document.body.style.setProperty("--zoom", settings.zoom);
  figure.show(settings.figure, state.figureImages);
  if (settings.hands !== handTracker.enabled) {
    handTracker.toggle().catch(() => {
      setStatus("Die Handerkennung lässt sich nicht laden. Internet prüfen und nochmal einschalten.");
      save({ hands: false });
    });
  }
});
const save = (changes) => change(changes).catch((err) => setStatus("Nicht gespeichert: " + err.message));

window.addEventListener("keydown", (e) => {
  if (!shouldHandleKey(e)) return;
  const k = (e.key || "").toLowerCase();
  if (k === "v") video.classList.toggle("show");
  else if (k === "d") debugEl.classList.toggle("hidden");
  else if (k === "g") save({ background: settings.background === "dark" ? "green" : "dark" });
  else if (k === "h") save({ hands: !settings.hands });
});
