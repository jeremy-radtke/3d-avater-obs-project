import { t } from "./lang.js";
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { VRMLoaderPlugin, VRMUtils } from "@pixiv/three-vrm";
import { createTracker, blinkScale, shouldHandleKey, addTrackingSource, resumeCamera, micThreshold, faceValues } from "./tracking.js";
import { createHandTracker } from "./hands.js";
import { createArmRig } from "./arms3d.js";
import { connect, applyBackground, onCommand, sendCommand, sendMove, freshMove, actionFor, run, tellReady, answerDrags, OBS, PREVIEW } from "./link.js";
import { createRemote, share, setReact } from "./remote.js";
import { createItems3d } from "./items3d.js";
import { viewerItems } from "./effects.js";
import { createMood } from "./mood.js";
import { createMoodReport } from "./emotion.js";
import { createWatch, createSleep, createZzz, createSleepImage } from "./afk.js";
import { createPlace } from "./place.js";
import { power, setPower, createGate, createMeter } from "./power.js";
import { createMotion } from "./motion.js";

const handTracker = createHandTracker();
addTrackingSource(handTracker.source);
let armRig = null;
let headY = 1.35;
let motion = null;
let modelTop = 1.6;
let fullView = 0; // 0 = Porträt, 1 = ganzer Körper
let fit = 1; // Abstand passend zur Kopfhöhe des Modells
let flip = 1; // VRM 0.x schaut in die andere Richtung, Nicken und Neigen sind dort umgekehrt
let handZoom = 0;
let obsOpen = false;
const mood = createMood();
const place = createPlace(); // nur auf der OBS-Seite, im Avatar-Fenster steht die Figur in der Mitte
let spot = null;
const due = createGate();
const drawn = createMeter();
const ALL = { mouth: true, head: true, hands: true, moods: true, emotes: true };
const NO_HANDS = { left: null, right: null };
let react = ALL; // einschränken geht nur auf der OBS-Seite
const zoom = () => (OBS ? 1 : settings.zoom);
let settings = { background: "dark", hands: false, zoom: 1, view: "portrait" };
const sleep = createSleep();
let afk = null;
let faceMood = "neutral"; // was der Server als erkannt kennt

const $ = (id) => document.getElementById(id);
const wrap = $("scene-wrap");
const video = $("cam");
const startBtn = $("startBtn");
const statusEl = $("status");
const debugEl = $("debug");

function setStatus(msg, ok = false) {
  statusEl.textContent = msg;
  statusEl.classList.toggle("ok", ok);
}

// Renderer mit transparentem Hintergrund, damit der Seitenhintergrund (auch Grün) durchscheint
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setClearColor(0x000000, 0);
wrap.appendChild(renderer.domElement);
const zzz = createZzz(wrap);
const sleepImage = createSleepImage(wrap);

const scene = new THREE.Scene();
const items = createItems3d(scene);

// Kamera vor dem Gesicht (+Z), Ausschnitt Kopf bis Brust
const camera = new THREE.PerspectiveCamera(25, window.innerWidth / window.innerHeight, 0.1, 500); // weit genug für 20 % Größe
camera.position.set(0, 1.37, 1.5);
camera.lookAt(0, 1.37, 0);

// Licht von vorn
scene.add(new THREE.HemisphereLight(0xffffff, 0x334455, 0.9));
const keyLight = new THREE.DirectionalLight(0xffffff, 2.0);
keyLight.position.set(0.4, 1.8, 2.5);
scene.add(keyLight);
const fillLight = new THREE.DirectionalLight(0xffffff, 0.5);
fillLight.position.set(-0.6, 1.2, 1.5);
scene.add(fillLight);

window.addEventListener("resize", () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

// Auflösung je nach Stufe im Dashboard
let ratio = 0;
function usePower(level) {
  setPower(level, OBS, obsOpen);
  const next = Math.min(window.devicePixelRatio, power.ratio);
  if (next !== ratio) renderer.setPixelRatio((ratio = next));
}

let vrm = null;
let headBone = null;
let neckBone = null;

const loader = new GLTFLoader();
loader.register((parser) => new VRMLoaderPlugin(parser));

// Arme aus der T-Pose senken
function applyArmPose(v) {
  if (!v.humanoid) return;
  const left = v.humanoid.getNormalizedBoneNode("leftUpperArm");
  const right = v.humanoid.getNormalizedBoneNode("rightUpperArm");
  if (left) left.rotation.z = -1.2 * flip;
  if (right) right.rotation.z = 1.2 * flip;
}

function addVrm(v) {
  VRMUtils.rotateVRM0(v);
  flip = v.meta?.metaVersion === "0" ? -1 : 1;
  scene.add(v.scene);
  armRig = v.humanoid ? createArmRig(v) : null;
  motion = v.humanoid ? createMotion(v, flip) : null;
  frameCamera(v);
  items.attach(v, Math.max(0.1, modelTop - headY)); // in der Grundhaltung, bevor die Arme sinken
  applyArmPose(v);
  headBone = v.humanoid ? v.humanoid.getNormalizedBoneNode("head") : null;
  neckBone = v.humanoid ? v.humanoid.getNormalizedBoneNode("neck") : null;
}

// Kamera nach jedem Laden am Kopf des Modells ausrichten
function frameCamera(v) {
  headY = 1.35;
  const head = v.humanoid
    ? v.humanoid.getRawBoneNode("head") || v.humanoid.getNormalizedBoneNode("head")
    : null;
  if (head) {
    v.scene.updateMatrixWorld(true);
    const p = new THREE.Vector3();
    head.getWorldPosition(p);
    headY = p.y;
    // Bananen und Hüte: bei hohen Köpfen weiter weg, damit oben nichts abgeschnitten wird
    const top = new THREE.Box3().setFromObject(v.scene).max.y;
    modelTop = top;
    fit = THREE.MathUtils.clamp((top - headY + 0.06) / 0.35, 1, 8);
  } else {
    fit = 1;
  }
}

function removeVrm() {
  if (!vrm) return;
  items.detach();
  scene.remove(vrm.scene);
  VRMUtils.deepDispose(vrm.scene);
  vrm = null;
  armRig = null;
  motion = null;
  headBone = null;
  neckBone = null;
}

function loadVrmUrl(url) {
  return new Promise((resolve, reject) => {
    loader.load(url, (gltf) => resolve(gltf.userData.vrm), undefined, reject);
  });
}

// Modell aus dem Dashboard laden. Wird währenddessen ein anderes gewählt, gewinnt das letzte.
let currentModel = null;
async function showModel(id, url) {
  if (id === currentModel) return;
  currentModel = id;
  const name = id.split("/")[1];
  setStatus(name + t(" wird geladen ..."));
  try {
    const v = await loadVrmUrl(url);
    if (!v) throw new Error(t("kein VRM-Avatar"));
    if (id !== currentModel) {
      VRMUtils.deepDispose(v.scene);
      return;
    }
    removeVrm();
    vrm = v;
    addVrm(vrm);
    setStatus(tracker.running ? t("Läuft.") : name + t(" ist bereit. Jetzt starten."), true);
    tellReady("3d");
  } catch (err) {
    if (id === currentModel) {
      setStatus(name + t(" lässt sich nicht laden. Bitte im Dashboard ein anderes Modell wählen."));
      tellReady("3d");
    }
  }
}

// Ausdruck setzen, fehlende Ausdrücke im Modell werden übersprungen
function setExpr(name, value) {
  if (!vrm || !vrm.expressionManager) return;
  vrm.expressionManager.setValue(exprName(name), value);
}
// Manche VRM-0-Modelle schreiben eigene Ausdrücke groß, zum Beispiel „Surprised“
function exprName(name) {
  const big = name[0].toUpperCase() + name.slice(1);
  return !vrm.expressionManager.getExpression(name) && vrm.expressionManager.getExpression(big) ? big : name;
}
const canExpr = (name) => !!vrm?.expressionManager?.getExpression(exprName(name));

// Gelegentliches Blinzeln in der Ruhepose (ohne erkanntes Gesicht)
let idleBlink = 0;
let blinkStart = -1;
let nextBlinkAt = performance.now() + 2500;
function updateIdleBlink(now) {
  if (tracker.faceSeen) {
    idleBlink = 0;
    blinkStart = -1;
    nextBlinkAt = now + 2000 + Math.random() * 3000;
    return;
  }
  if (blinkStart < 0 && now >= nextBlinkAt) blinkStart = now;
  if (blinkStart >= 0) {
    const p = (now - blinkStart) / 260;
    idleBlink = p < 0.5 ? p * 2 : (1 - p) * 2;
    if (p >= 1) {
      blinkStart = -1;
      idleBlink = 0;
      nextBlinkAt = now + 2000 + Math.random() * 3000;
    }
  }
}

function applyTracking(m) {
  const v = sleep.values(tracker.values);
  const yaw = v.yaw.v;
  const pitch = v.pitch.v + m.pitch;
  const roll = v.roll.v + m.roll;

  // Kopf/Neck: 70 % head, 30 % neck
  if (headBone) {
    headBone.rotation.x = pitch * 0.7 * flip;
    headBone.rotation.y = yaw * 0.7;
    headBone.rotation.z = -roll * 0.7 * flip;
  }
  if (neckBone) {
    neckBone.rotation.x = pitch * 0.3 * flip;
    neckBone.rotation.y = yaw * 0.3;
    neckBone.rotation.z = -roll * 0.3 * flip;
  }

  // Blinzeln gespiegelt: blinkL steuert blinkRight, blinkR steuert blinkLeft
  const bL = Math.max(tracker.faceSeen ? blinkScale(v.blinkL.v) : idleBlink, m.lidL);
  const bR = Math.max(tracker.faceSeen ? blinkScale(v.blinkR.v) : idleBlink, m.lidR);
  if (vrm?.expressionManager?.getExpression("blinkLeft")) {
    setExpr("blinkRight", bL);
    setExpr("blinkLeft", bR);
  } else {
    setExpr("blink", Math.min(bL, bR));
  }

  // Blick über lookAt, ohne target
  if (vrm && vrm.lookAt) {
    vrm.lookAt.yaw = v.gazeX.v * 70;
    vrm.lookAt.pitch = -v.gazeY.v * 60;
  }

  // Mund: Summe der Mundformen höchstens 1
  let aa = Math.max(v.jaw.v, canExpr("surprised") ? 0 : m.jaw);
  let ou = v.mouthPucker.v;
  let oh = v.mouthFunnel.v;
  let ee = v.ee.v;
  let ih = v.ih.v;
  const sum = aa + ou + oh + ee + ih;
  if (sum > 1) {
    const f = 1 / sum;
    aa *= f;
    ou *= f;
    oh *= f;
    ee *= f;
    ih *= f;
  }
  setExpr("aa", aa);
  setExpr("ou", ou);
  setExpr("oh", oh);
  setExpr("ee", ee);
  setExpr("ih", ih);

  // Lächeln begrenzt, sonst kneift das Modell die Augen zu
  // Stimmungen etwas abschwächen, solange geredet wird, sonst verzieht sich der Mund
  const room = 1 - 0.4 * Math.min(aa * 1.5, 1);
  const free = 1 - m.on;
  setExpr("happy", Math.max(Math.min(v.smile.v, 0.4) * free, m.expr.happy * room));

  // Brauen schwach auf angry (surprised nicht steuern, öffnet beim Testmodell den Mund)
  setExpr("angry", Math.max(Math.min((v.browDownL.v + v.browDownR.v) / 2, 0.3) * free, m.expr.angry * room));
  for (const e of ["sad", "relaxed", "surprised"]) setExpr(e, m.expr[e] * room);
}

// Das „Zzz“ neben den Kopf setzen, so groß wie der Kopf im Bild
const headPos = new THREE.Vector3();
const crown = new THREE.Vector3();
function placeSleep() {
  if (spot && !sleepImage.img.hidden) {
    // In OBS genau auf dem Platz des Avatars, im Avatar-Fenster füllt es die Fläche
    const center = spot.mirror ? innerWidth - spot.center : spot.center;
    Object.assign(sleepImage.img.style, { inset: "auto", left: center - spot.size / 2 + "px", bottom: spot.bottom + "px", width: spot.size + "px", height: spot.size + "px" });
  }
  const bone = vrm?.humanoid?.getRawBoneNode("head");
  zzz.show(bone && !sleepImage.used ? sleep.level : 0);
  if (!bone || zzz.box.hidden) return;
  bone.getWorldPosition(headPos);
  crown.copy(headPos).setY(headPos.y + Math.max(0.15, modelTop - headY));
  headPos.project(camera);
  crown.project(camera);
  const size = Math.max(24, ((crown.y - headPos.y) / 2) * innerHeight * 0.55);
  const x = ((headPos.x + 1) / 2) * innerWidth;
  const left = Math.min(innerWidth - size * 1.1, (spot?.mirror ? innerWidth - x : x) + size * 1.1); // nicht aus dem Bild
  Object.assign(zzz.box.style, { width: size + "px", left: left + "px", top: Math.max(size * 0.1, ((1 - crown.y) / 2) * innerHeight - size * 0.35) + "px" });
}

let lastDebugDraw = 0;
function maybeDrawDebug(ts) {
  if (debugEl.classList.contains("hidden")) return;
  if (ts - lastDebugDraw < 250) return;
  lastDebugDraw = ts;
  const deg = 57.2958;
  const v = tracker.values;
  debugEl.textContent =
    t`Bilder ${drawn.rate}/s | Gesicht: ${tracker.faceSeen ? t("ja") : t("nein")} (${tracker.faceInfo}) | Hände: ${handTracker.enabled ? handTracker.ms.toFixed(0) + " ms" : t("aus")}\n` +
    `yaw ${(v.yaw.v * deg).toFixed(1)}° pitch ${(v.pitch.v * deg).toFixed(1)}° roll ${(v.roll.v * deg).toFixed(1)}°\n` +
    `jaw ${v.jaw.v.toFixed(2)} smile ${v.smile.v.toFixed(2)} blink L${v.blinkL.v.toFixed(2)} R${v.blinkR.v.toFixed(2)}\n` +
    t`Blick ${v.gazeX.v.toFixed(2)}/${v.gazeY.v.toFixed(2)}\n` +
    t`Mikro ${tracker.micOn ? t("an") : t("aus")} | Pegel ${tracker.micDb.toFixed(1)} dB | Schwellwert ${micThreshold(settings.mic ?? 0.7).toFixed(0)} dB | Mund ${v.jaw.v > 0.12 ? t("offen") : t("zu")} | Vokal ${tracker.micVowel}` +
    (tracker.emotion ? t`\nMiene ${tracker.emotion.name} | ${Object.entries(tracker.emotion.scores).map(([m, v]) => `${m} ${v.toFixed(2)}`).join(" ")} | ab ${(0.75 - 0.5 * (settings.mood_sense ?? 0.6)).toFixed(2)}${settings.neutral_face?.length ? "" : t(" | nicht kalibriert")}` : "");
}

// Abstand, bei dem der ganze Körper mit etwas Luft zum Springen ins Bild passt
const fullDistance = () => (modelTop * 1.5) / (2 * Math.tan((camera.fov * Math.PI) / 360)) / zoom();

// So weit darf die Figur laufen, ohne aus dem Bild zu verschwinden. Vorn ist weniger Platz.
function walkLimits(z) {
  const half = Math.tan((camera.fov * Math.PI) / 360) * (fullDistance() - z);
  const room = modelTop * 0.32;
  // Auf der OBS-Seite bis zu den Rändern der Szene, auch wenn die Figur in der Ecke steht
  const toLeft = spot ? (spot.center / spot.size) * 2 * half : half * camera.aspect;
  const toRight = spot ? ((innerWidth - spot.center) / spot.size) * 2 * half : half * camera.aspect;
  return { left: -Math.max(0, toLeft - room), right: Math.max(0, toRight - room), front: modelTop * 0.3, back: -modelTop * 1.5 };
}

let lastTs = 0;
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
    lastTs = ts;
    updateIdleBlink(ts);
    applyTracking(sleep.update(dt, mood.update(dt)));
    const full = settings.view === "full";
    fullView += ((full ? 1 : 0) - fullView) * (1 - Math.exp(-dt * 5));
    const armPose = motion?.update(dt, full, walkLimits, sleep);
    if (armRig) armRig(react.hands && !sleep.on ? handTracker.hands : NO_HANDS, ts, dt, armPose);
    // Mit Händen etwas weiter weg, damit sie ins Bild passen
    handZoom += ((handTracker.enabled ? 1 : 0) - handZoom) * (1 - Math.exp(-dt * 4));
    const y = headY + (0.02 - 0.1 * handZoom) * fit;
    const near = ((1.5 + 0.7 * handZoom) * fit) / zoom();
    const lookY = THREE.MathUtils.lerp(y, modelTop * 0.52, fullView);
    camera.position.set(0, lookY, THREE.MathUtils.lerp(near, fullDistance(), fullView));
    camera.lookAt(0, lookY, 0);
    if (OBS) {
      spot = place.update(dt);
      renderer.domElement.style.transform = spot.mirror ? "scaleX(-1)" : "";
      if (spot.mirror) spot.center = innerWidth - spot.center;
      // Im ganzen Körper ist unter den Füßen Luft, die soll in der Szene nicht stören
      const sink = 0.14 * fullView * spot.size;
      const top = innerHeight - spot.bottom - spot.size + sink;
      // Nur der Bildausschnitt wandert, die Figur selbst bleibt unverzerrt
      camera.setViewOffset(spot.size, spot.size, spot.size / 2 - spot.center, -top, innerWidth, innerHeight);
    }
    items.update(dt);
    if (vrm) vrm.update(dt);
    if (!document.hidden) renderer.render(scene, camera);
    renderer.domElement.style.opacity = sleepImage.show(sleep, !!spot?.mirror);
    placeSleep();
    maybeDrawDebug(ts);
  },
});

const watch = OBS ? null : createWatch(tracker);
const report = OBS ? null : createMoodReport(tracker);

startBtn.addEventListener("click", () => tracker.start(startBtn, statusEl));

// Beim Schlafen ruht die Stimmung, danach kommt sie zurück
let currentMood = "neutral";
function showMood() {
  mood.set(react.moods && !afk && !currentMood.startsWith("x") ? currentMood : "neutral");
}
function setAfk(next) {
  if (next && !afk) motion?.rest();
  afk = next;
  sleep.set(afk);
  showMood();
}

// Einstellungen kommen vom Dashboard, Tasten ändern sie ebenfalls dort
let resumed = false;
const change = connect("3d", tracker, (state) => {
  if (settings.view === "full" && state.settings.view !== "full") motion?.reset();
  settings = state.settings;
  if (!resumed) {
    resumed = true;
    if (!OBS) resumeCamera(startBtn); // erst jetzt ist klar, ob Kamera oder Mikrofon gefragt sind
  }
  obsOpen = !OBS && state.obs > 0;
  usePower(settings.power);
  if (OBS) setReact((react = settings.react_3d));
  sleepImage.set(state.sleep3d);
  currentMood = state.mood;
  faceMood = state.faceMood;
  setAfk(state.afk);
  place.set(PREVIEW ? [0.5, 0, 0.85, 0] : settings.place_3d);
  items.set([...settings.items.filter((i) => i.avatar === settings.model), ...viewerItems("3d", state)]);
  applyBackground(settings.background, tracker.running);
  showModel(settings.model, state.modelUrl);
  if (OBS) handTracker.enabled = settings.hands && react.hands;
  else if (settings.hands !== handTracker.enabled) {
    handTracker.toggle().catch(() => {
      setStatus(t("Die Handerkennung lässt sich nicht laden. Internet prüfen und nochmal einschalten."));
      save({ hands: false });
    });
  }
});
const save = (changes) => change(changes).catch((err) => setStatus(t("Nicht gespeichert: ") + err.message));

// Gehen mit gehaltenen Pfeiltasten, Shift zum Rennen
const held = new Set();
const ARROWS = { arrowleft: [-1, 0], arrowright: [1, 0], arrowup: [0, -1], arrowdown: [0, 1] };
let goal = "";
function walk(fast) {
  let x = 0;
  let z = 0;
  for (const k of held) {
    x += ARROWS[k][0];
    z += ARROWS[k][1];
  }
  if (goal === (goal = [x, z, fast && !!held.size].join())) return;
  sendMove(x, z, fast);
}

window.addEventListener("keydown", (e) => {
  const k = (e.key || "").toLowerCase();
  if (k in ARROWS && !e.metaKey && !e.ctrlKey && !e.altKey) {
    e.preventDefault();
    held.add(k);
    walk(e.shiftKey);
    return;
  }
  if (!shouldHandleKey(e)) return;
  if (k === " " && e.target === startBtn && !tracker.running) return; // Leertaste drückt dort den Knopf
  const action = k === " " ? "emote:jump" : actionFor(e, settings.keys);
  if (action) {
    e.preventDefault();
    run(action);
  } else if (k === "v") video.classList.toggle("show");
  else if (k === "d") debugEl.classList.toggle("hidden");
  else if (k === "g") save({ background: settings.background === "dark" ? "green" : "dark" });
  else if (k === "h") save({ hands: !settings.hands });
  else if (k === "f") save({ view: settings.view === "full" ? "portrait" : "full" });
});
window.addEventListener("keyup", (e) => {
  held.delete((e.key || "").toLowerCase());
  walk(e.shiftKey);
});
window.addEventListener("blur", () => {
  held.clear();
  walk(false);
});

// Aus Dashboard, Tasten, Stream Deck und diesem Fenster
onCommand((c) => {
  if (c.mood) {
    currentMood = c.mood;
    showMood();
  }
  if ("afk" in c) setAfk(c.afk);
  if ("muted" in c) tracker.setInput({ muted: c.muted });
  if (c.calibrate && !OBS) calibrate();
  if (c.emote && react.emotes && !afk) motion?.play(c.emote);
  if (c.center) motion?.reset();
  if (c.move && freshMove(c) && react.emotes) {
    const [x, z] = afk ? [0, 0] : c.move;
    motion?.move(spot?.mirror ? -x : x, z, c.run);
  }
});

// Pixel pro Kopfgröße, gemessen in der Ebene des Kopfes
const probe = new THREE.Vector3();
function pixelsPerHead() {
  const bone = vrm?.humanoid?.getRawBoneNode("head");
  if (!bone) return 100;
  bone.getWorldPosition(probe);
  const y = probe.clone().project(camera).y;
  probe.y += items.unit;
  return ((probe.project(camera).y - y) / 2) * innerHeight;
}
answerDrags(pixelsPerHead, items.drag);

function calibrate() {
  const pose = tracker.pose;
  if (pose) save({ calibration: pose, neutral_face: tracker.emotion.neutral });
  sendCommand({ calibrated: !!pose });
}
