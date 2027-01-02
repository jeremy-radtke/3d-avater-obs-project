import { t } from "./lang.js";
import { createTracker, blinkScale, shouldHandleKey, addTrackingSource, resumeCamera, micThreshold, faceValues } from "./tracking.js";
import { createHandTracker } from "./hands.js";
import { createArms } from "./arms2d.js";
import { createFigure } from "./figure2d.js";
import { connect, applyBackground, onCommand, sendCommand, actionFor, run, tellReady, answerDrags, OBS, PREVIEW } from "./link.js";
import { createRemote, share, setReact } from "./remote.js";
import { createItems2d } from "./items2d.js";
import { viewerItems } from "./effects.js";
import { createMood } from "./mood.js";
import { createMoodReport } from "./emotion.js";
import { createWatch, createSleep, createZzz, createSleepImage } from "./afk.js";
import { createPlace } from "./place.js";
import { power, setPower, createGate, createMeter } from "./power.js";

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
const eyes = [$("eyeL"), $("eyeR")];
const asleep = $("asleep");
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
let obsOpen = false;
const mood = createMood();
const place = createPlace(); // nur auf der OBS-Seite, im Avatar-Fenster steht die Figur in der Mitte
const due = createGate();
const drawn = createMeter();
const NO_HANDS = { left: null, right: null };
let react = { mouth: true, head: true, hands: true, moods: true }; // einschränken geht nur auf der OBS-Seite
const wrap = document.querySelector(".avatar-wrap");
const sleep = createSleep();
const zzz = createZzz(wrap);
const sleepImage = createSleepImage(wrap);
const items = createItems2d(wrap);
let headPose = { transform: "", origin: "50% 44%" };
let afk = null;
let faceMood = "neutral"; // was der Server als erkannt kennt

// Kamera, FaceLandmarker und Glättung kommen aus tracking.js (geteilt mit der VRM-Version)
const tracker = (OBS ? createRemote : createTracker)({
  video,
  values: faceValues(),
  hands: handTracker.hands,
  onUpdate: (ts) => {
    if (obsOpen) share(tracker, handTracker.hands, ts); // läuft immer, auch wenn dieses Fenster seltener zeichnet
    watch?.(ts, settings, afk);
    report?.(ts, settings, faceMood);
    if (!due(ts, power.draw)) return;
    drawn.hit(ts);
    const dt = Math.min((ts - lastTs) / 1000 || 0, 0.1);
    const m = sleep.update(dt, mood.update(dt));
    if (OBS) {
      const { center, bottom, size, mirror } = place.update(dt);
      const width = (size * 320) / 340;
      Object.assign(wrap.style, { width: width + "px", left: center - width / 2 + "px", bottom: bottom + "px", transform: mirror ? "scaleX(-1)" : "" });
      zzz.box.style.transform = mirror ? "scaleX(-1)" : ""; // sonst steht das Z falsch herum
    }
    maybeDrawDebug(ts);
    if (!document.hidden) {
      const v = sleep.values(S);
      render(ts, m, v);
      figure.update(v, ts, moves[m.name] ? { ...settings, ...moves[m.name] } : settings, m, sleep.breath);
      const seen = sleepImage.show(sleep);
      $("avatar").style.opacity = $("figure").style.opacity = seen;
      items.update(figure.active ? figure.pose : headPose, seen);
      zzz.show(sleepImage.used ? 0 : sleep.level);
    }
    // Gezeichnete Figuren haben eigene Arme im Bild, dort nur die Hände zeigen
    drawArms(react.hands && !sleep.on ? handTracker.hands : NO_HANDS, ts, dt, !figure.active, settings.hand_looks?.[settings.figure]);
    lastTs = ts;
  },
});
const S = faceValues();
const watch = OBS ? null : createWatch(tracker);
const report = OBS ? null : createMoodReport(tracker);

startBtn.addEventListener("click", () => tracker.start(startBtn, statusEl));

const startMs = performance.now();

const mix = (a, b) => Math.max(a, b);
function render(now, m, S) {
  const t = (now - startMs) / 1000;
  const idle = !tracker.faceSeen;
  const yaw = S.yaw.v;
  const pitch = S.pitch.v + m.pitch;
  const roll = S.roll.v + m.roll;

  // Kopf neigt/dreht sich, leichter Atem-Versatz in der Ruhepose
  const headTx = yaw * 10 + (idle ? Math.sin(t * 0.8) * 2 : 0);
  const headTy = pitch * 14 + (idle ? Math.cos(t * 0.6) * 1.5 : 0) + sleep.breath * 4;
  const rollDeg = roll * 40;
  const sx = 1 - Math.min(Math.abs(yaw), 0.6) * 0.25;
  headG.setAttribute(
    "transform",
    `translate(${160 + headTx} ${150 + headTy}) rotate(${rollDeg}) scale(${sx} 1) translate(-160 -150)`
  );

  headPose.transform = `translate(${headTx / 3.2}%, ${headTy / 3.4}%) rotate(${rollDeg}deg)`;

  // Parallax: Gesichtsteile bewegen sich mit der Drehung, Haare schwächer in dieselbe Richtung
  featuresG.setAttribute("transform", `translate(${yaw * 25} ${pitch * 18})`);
  hairG.setAttribute("transform", `translate(${yaw * 12} ${pitch * 9})`);

  // Pupillen folgen dem Blick
  const px = S.gazeX.v * 6;
  const py = -S.gazeY.v * 5;
  const pupil = 1 - 0.45 * m.small;
  pupilL.setAttribute("transform", `translate(${130 + px} ${150 + py}) scale(${pupil}) translate(-130 -150)`);
  pupilR.setAttribute("transform", `translate(${190 + px} ${150 + py}) scale(${pupil}) translate(-190 -150)`);

  // Lider schließen die Augen einzeln, umgerechnet damit die Augen ganz zugehen
  const bL = mix(blinkScale(S.blinkL.v), m.lidL);
  const bR = mix(blinkScale(S.blinkR.v), m.lidR);
  lidL.setAttribute("transform", `translate(0 ${bL * 44})`);
  lidR.setAttribute("transform", `translate(0 ${bR * 44})`);

  // Im Schlaf werden aus den Augen geschwungene Linien
  for (const e of eyes) e.setAttribute("opacity", String(1 - sleep.level));
  asleep.setAttribute("opacity", String(sleep.level));

  // Brauen links/rechts einzeln: innen und außen heben (auch nach oben versetzen), browDown zieht runter
  const iu = mix(S.browInnerUp.v, m.browIn);
  const dl = mix(S.browDownL.v, m.browDownL);
  const dr = mix(S.browDownR.v, m.browDownR);
  const ol = mix(S.browOuterL.v, m.browUp);
  const orr = mix(S.browOuterR.v, mix(m.browUp, m.browUpR));
  browL.setAttribute(
    "transform",
    `translate(0 ${dl * 5 - (iu + ol) * 4}) rotate(${dl * 8 - iu * 12 + ol * 12} 125 110)`
  );
  browR.setAttribute(
    "transform",
    `translate(0 ${dr * 5 - (iu + orr) * 4}) rotate(${iu * 12 - orr * 12 - dr * 8} 195 110)`
  );

  // Mund: jawOpen öffnet, smile lächelt
  const s = S.smile.v * (1 - m.on) + m.smile; // unter 0 zieht die Mundwinkel runter
  // O und U machen den Mund rund, E und I breit
  const round = Math.min(1, S.mouthFunnel.v + S.mouthPucker.v);
  const wide = Math.min(1, S.ee.v + S.ih.v);
  const j = Math.max(S.jaw.v, m.jaw, round * 0.45, wide * 0.35);
  const w = 22 * (1 + 0.2 * wide - 0.6 * round);
  mouthLine.setAttribute("d", `M136 ${212 - s * 8} Q160 ${212 + s * 14} 184 ${212 - s * 8}`);
  mouthLine.setAttribute("opacity", String(1 - Math.min(j * (1.6 + 5 * round), 1)));
  if (j > 0.02) {
    mouthOpen.setAttribute(
      "d",
      `M${160 - w} ${210 - s * 6} Q160 ${204 - s * 4} ${160 + w} ${210 - s * 6} Q${158 + w} ${210 + j * 22} 160 ${212 + j * 26} Q${162 - w} ${210 + j * 22} ${160 - w} ${210 - s * 6} Z`
    );
    mouthOpen.setAttribute("visibility", "visible");
  } else {
    mouthOpen.setAttribute("visibility", "hidden");
  }
  const blush = String(Math.max(0, s * 0.55));
  blushL.setAttribute("opacity", blush);
  blushR.setAttribute("opacity", blush);
}

let lastDebugDraw = 0;
function maybeDrawDebug(ts) {
  if (debugEl.classList.contains("hidden")) return;
  if (ts - lastDebugDraw < 250) return;
  lastDebugDraw = ts;
  const deg = 57.2958;
  debugEl.textContent =
    t`Bilder ${drawn.rate}/s | Gesicht: ${tracker.faceSeen ? t("ja") : t("nein")} (${tracker.faceInfo}) | Hände: ${handTracker.enabled ? handTracker.ms.toFixed(0) + " ms" : t("aus")}\n` +
    `yaw ${(S.yaw.v * deg).toFixed(1)}° pitch ${(S.pitch.v * deg).toFixed(1)}° roll ${(S.roll.v * deg).toFixed(1)}°\n` +
    `jaw ${S.jaw.v.toFixed(2)} smile ${S.smile.v.toFixed(2)} blink L${S.blinkL.v.toFixed(2)} R${S.blinkR.v.toFixed(2)}\n` +
    `browIn ${S.browInnerUp.v.toFixed(2)} browOut L${S.browOuterL.v.toFixed(2)} R${S.browOuterR.v.toFixed(2)} down L${S.browDownL.v.toFixed(2)} R${S.browDownR.v.toFixed(2)}\n` +
    t`Blick ${S.gazeX.v.toFixed(2)}/${S.gazeY.v.toFixed(2)}\n` +
    t`Mikro ${tracker.micOn ? t("an") : t("aus")} | Pegel ${tracker.micDb.toFixed(1)} dB | Schwellwert ${micThreshold(settings.mic ?? 0.7).toFixed(0)} dB | Mund ${S.jaw.v > 0.12 ? t("offen") : t("zu")} | Vokal ${tracker.micVowel}` +
    (tracker.emotion ? t`\nMiene ${tracker.emotion.name} | ${Object.entries(tracker.emotion.scores).map(([m, v]) => `${m} ${v.toFixed(2)}`).join(" ")} | ab ${(0.75 - 0.5 * (settings.mood_sense ?? 0.6)).toFixed(2)}${settings.neutral_face?.length ? "" : t(" | nicht kalibriert")}` : "");
}

// Beim Schlafen ruht die Stimmung, danach kommt sie zurück
let currentMood = "neutral";
let byHand = false; // per Taste gewählt statt am Gesicht erkannt
let faces = null; // Zuordnung der Figur: Miene zu Zustand
let images = null;
let moves = {}; // eigene Bewegung einzelner Zustände
function showMood() {
  let name = react.moods && !afk ? currentMood : "neutral";
  if (figure.active) {
    // Am Gesicht erkannt: zeigen, was dieser Miene zugeordnet ist. Ohne eigenes Bild passiert nichts.
    if (!byHand) name = faces?.[name];
    if (!images?.["mood_" + name]) name = "neutral";
  } else if (name.startsWith("x")) name = "neutral";
  mood.set(name);
}
function setAfk(next) {
  afk = next;
  sleep.set(afk);
  showMood();
}

answerDrags(() => wrap.clientWidth, (n, from, dx, dy) => ({ x: from.x + dx, y: from.y + dy, z: from.z }));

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
    if (!OBS) resumeCamera(startBtn); // erst jetzt ist klar, ob Kamera oder Mikrofon gefragt sind
  }
  obsOpen = !OBS && state.obs > 0;
  setPower(settings.power, OBS, obsOpen);
  if (OBS) setReact((react = settings.react_2d));
  currentMood = state.mood;
  byHand = state.moodByHand;
  faces = state.figureFaces;
  images = state.figureImages;
  moves = state.figureMoves;
  figure.show(settings.figure, images);
  sleepImage.set(state.sleep2d);
  faceMood = state.faceMood;
  setAfk(state.afk);
  place.set(PREVIEW ? [0.5, 0, 0.85, 0] : settings.place_2d);
  items.set([...settings.items.filter((i) => i.avatar === settings.figure), ...viewerItems("2d", state)]);
  applyBackground(settings.background, tracker.running);
  document.body.classList.toggle("with-hands", settings.hands);
  document.body.style.setProperty("--zoom", settings.zoom);
  if (OBS) figure.ready.then(() => tellReady("2d"));
  if (OBS) handTracker.enabled = settings.hands && react.hands;
  else if (settings.hands !== handTracker.enabled) {
    handTracker.toggle().catch(() => {
      setStatus(t("Die Handerkennung lässt sich nicht laden. Internet prüfen und nochmal einschalten."));
      save({ hands: false });
    });
  }
});
const save = (changes) => change(changes).catch((err) => setStatus(t("Nicht gespeichert: ") + err.message));

window.addEventListener("keydown", (e) => {
  if (!shouldHandleKey(e)) return;
  const k = (e.key || "").toLowerCase();
  const action = actionFor(e, settings.keys);
  if (action) {
    e.preventDefault();
    run(action);
  } else if (k === "v") video.classList.toggle("show");
  else if (k === "d") debugEl.classList.toggle("hidden");
  else if (k === "g") save({ background: settings.background === "dark" ? "green" : "dark" });
  else if (k === "h") save({ hands: !settings.hands });
});

onCommand((c) => {
  if (c.mood) {
    currentMood = c.mood;
    byHand = !!c.byHand;
    showMood();
  }
  if ("afk" in c) setAfk(c.afk);
  if ("muted" in c) tracker.setInput({ muted: c.muted });
  if (c.calibrate && !OBS) {
    const pose = tracker.pose;
    if (pose) save({ calibration: pose, neutral_face: tracker.emotion.neutral });
    sendCommand({ calibrated: !!pose });
  }
});
