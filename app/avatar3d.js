import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { VRMLoaderPlugin, VRMUtils } from "@pixiv/three-vrm";
import { createTracker, blinkScale, shouldHandleKey, addTrackingSource } from "./tracking.js";
import { createHandTracker, createArmRig } from "./hands.js";
import { connect, applyBackground } from "./link.js";

const handTracker = createHandTracker();
addTrackingSource(handTracker.source);
let armRig = null;
let headY = 1.35;
let handZoom = 0;
let settings = { background: "dark", hands: false, zoom: 1 };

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

const scene = new THREE.Scene();

// Kamera vor dem Gesicht (+Z), Ausschnitt Kopf bis Brust
const camera = new THREE.PerspectiveCamera(25, window.innerWidth / window.innerHeight, 0.1, 20);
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
  if (left) left.rotation.z = -1.2;
  if (right) right.rotation.z = 1.2;
}

function addVrm(v) {
  VRMUtils.rotateVRM0(v);
  scene.add(v.scene);
  armRig = v.humanoid ? createArmRig(v) : null;
  applyArmPose(v);
  headBone = v.humanoid ? v.humanoid.getNormalizedBoneNode("head") : null;
  neckBone = v.humanoid ? v.humanoid.getNormalizedBoneNode("neck") : null;
  frameCamera(v);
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
  }
  camera.fov = 25;
  camera.position.set(0, headY + 0.02, 1.5);
  camera.lookAt(0, headY + 0.02, 0);
  camera.updateProjectionMatrix();
}

function removeVrm() {
  if (!vrm) return;
  scene.remove(vrm.scene);
  VRMUtils.deepDispose(vrm.scene);
  vrm = null;
  armRig = null;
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
  setStatus(name + " wird geladen ...");
  try {
    const v = await loadVrmUrl(url);
    if (!v) throw new Error("kein VRM-Avatar");
    if (id !== currentModel) {
      VRMUtils.deepDispose(v.scene);
      return;
    }
    removeVrm();
    vrm = v;
    addVrm(vrm);
    setStatus(tracker.running ? "Kamera läuft." : name + " ist bereit. Jetzt Kamera starten.", true);
  } catch (err) {
    if (id === currentModel) {
      setStatus(name + " lässt sich nicht laden. Bitte im Dashboard ein anderes Modell wählen.");
    }
  }
}

// Ausdruck setzen, fehlende Ausdrücke im Modell werden übersprungen
function setExpr(name, value) {
  if (!vrm || !vrm.expressionManager) return;
  if (!vrm.expressionManager.getExpression(name)) return;
  vrm.expressionManager.setValue(name, value);
}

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

function applyTracking() {
  const v = tracker.values;
  const yaw = v.yaw.v;
  const pitch = v.pitch.v;
  const roll = v.roll.v;

  // Kopf/Neck: 70 % head, 30 % neck
  if (headBone) {
    headBone.rotation.x = pitch * 0.7;
    headBone.rotation.y = yaw * 0.7;
    headBone.rotation.z = -roll * 0.7;
  }
  if (neckBone) {
    neckBone.rotation.x = pitch * 0.3;
    neckBone.rotation.y = yaw * 0.3;
    neckBone.rotation.z = -roll * 0.3;
  }

  // Blinzeln gespiegelt: blinkL steuert blinkRight, blinkR steuert blinkLeft
  const bL = tracker.faceSeen ? blinkScale(v.blinkL.v) : idleBlink;
  const bR = tracker.faceSeen ? blinkScale(v.blinkR.v) : idleBlink;
  setExpr("blinkRight", bL);
  setExpr("blinkLeft", bR);

  // Blick über lookAt, ohne target
  if (vrm && vrm.lookAt) {
    vrm.lookAt.yaw = v.gazeX.v * 70;
    vrm.lookAt.pitch = -v.gazeY.v * 60;
  }

  // Mund: Summe der Mundformen höchstens 1
  let aa = v.jaw.v;
  let ou = v.mouthPucker.v;
  let oh = v.mouthFunnel.v;
  const sum = aa + ou + oh;
  if (sum > 1) {
    const f = 1 / sum;
    aa *= f;
    ou *= f;
    oh *= f;
  }
  setExpr("aa", aa);
  setExpr("ou", ou);
  setExpr("oh", oh);

  // Lächeln begrenzt, sonst kneift das Modell die Augen zu
  setExpr("happy", Math.min(v.smile.v, 0.4));

  // Brauen schwach auf angry (surprised nicht steuern, öffnet beim Testmodell den Mund)
  setExpr("angry", Math.min((v.browDownL.v + v.browDownR.v) / 2, 0.3));
}

let lastDebugDraw = 0;
function maybeDrawDebug(ts) {
  if (debugEl.classList.contains("hidden")) return;
  if (ts - lastDebugDraw < 250) return;
  lastDebugDraw = ts;
  const deg = 57.2958;
  const v = tracker.values;
  debugEl.textContent =
    `FPS ${tracker.fps} | Gesicht: ${tracker.faceSeen ? "ja" : "nein"} | Hände: ${handTracker.enabled ? handTracker.ms.toFixed(0) + " ms" : "aus"}\n` +
    `yaw ${(v.yaw.v * deg).toFixed(1)}° pitch ${(v.pitch.v * deg).toFixed(1)}° roll ${(v.roll.v * deg).toFixed(1)}°\n` +
    `jaw ${v.jaw.v.toFixed(2)} smile ${v.smile.v.toFixed(2)} blink L${v.blinkL.v.toFixed(2)} R${v.blinkR.v.toFixed(2)}\n` +
    `Blick ${v.gazeX.v.toFixed(2)}/${v.gazeY.v.toFixed(2)}`;
}

let lastTs = 0;
const tracker = createTracker({
  video,
  onUpdate: (ts) => {
    const dt = Math.min((ts - lastTs) / 1000 || 0, 0.1);
    lastTs = ts;
    updateIdleBlink(ts);
    applyTracking();
    if (armRig) armRig(handTracker.hands, ts, dt);
    // Mit Händen etwas weiter weg, damit sie ins Bild passen
    handZoom += ((handTracker.enabled ? 1 : 0) - handZoom) * (1 - Math.exp(-dt * 4));
    const y = headY + 0.02 - 0.1 * handZoom;
    camera.position.set(0, y, (1.5 + 0.7 * handZoom) / settings.zoom);
    camera.lookAt(0, y, 0);
    if (vrm) vrm.update(dt);
    renderer.render(scene, camera);
    maybeDrawDebug(ts);
  },
});

startBtn.addEventListener("click", () => tracker.start(startBtn, statusEl));

// Einstellungen kommen vom Dashboard, Tasten ändern sie ebenfalls dort
const change = connect("3d", tracker, (state) => {
  settings = state.settings;
  applyBackground(settings.background, tracker.running);
  showModel(settings.model, state.modelUrl);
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
