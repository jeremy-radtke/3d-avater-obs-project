import * as THREE from "three";
import { HandLandmarker, FilesetResolver } from "@mediapipe/tasks-vision";
import { WASM_BASE } from "./tracking.js";

const MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task";
const FACE_WIDTH_M = 0.15; // angenommene Gesichtsbreite, rechnet Bild in Meter um
const REACH_Z = 0.22; // Hand liegt so weit vor der Schulter
const HOLD_MS = 300; // so lange bleibt eine verlorene Hand stehen
const SPEED = 14; // höher = direkter, niedriger = ruhiger

const FINGERS = {
  Thumb: ["Metacarpal", "Proximal", "Distal", 1],
  Index: ["Proximal", "Intermediate", "Distal", 5],
  Middle: ["Proximal", "Intermediate", "Distal", 9],
  Ring: ["Proximal", "Intermediate", "Distal", 13],
  Little: ["Proximal", "Intermediate", "Distal", 17],
};

// ---------- Erkennung ----------
// hands.left / hands.right = Seite auf dem Bildschirm (Spiegelbild)
export function createHandTracker() {
  let landmarker = null;
  let loading = null;
  let frame = 0;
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
    if (!state.enabled || !landmarker || frame++ % 2) return;

    const t0 = performance.now();
    const r = landmarker.detectForVideo(video, ts);
    state.ms = performance.now() - t0;

    const found = r.landmarks.map((lm, i) => {
      const k = FACE_WIDTH_M / face.w;
      return {
        // Meter relativ zur Gesichtsmitte, gespiegelt, y nach oben
        x: -(lm[0].x - face.x) * k,
        y: (-(lm[0].y - face.y) * k) / aspect,
        // Handform: gespiegelt, y nach oben, z zur Kamera
        pts: r.worldLandmarks[i].map((p) => new THREE.Vector3(-p.x, -p.y, -p.z)),
        t: ts,
      };
    });
    assign(found, ts);
  };

  function assign(found, ts) {
    const fresh = (s) => hands[s] && ts - hands[s].t < 400;
    const d = (h, s) => Math.hypot(h.x - hands[s].x, h.y - hands[s].y);
    if (found.length >= 2) {
      let [a, b] = found;
      const keep = fresh("left") && fresh("right");
      const swap = keep ? d(a, "left") + d(b, "right") > d(b, "left") + d(a, "right") : a.x > b.x;
      if (swap) [a, b] = [b, a];
      hands.left = a;
      hands.right = b;
    } else if (found.length === 1) {
      const h = found[0];
      let s = h.x < 0 ? "left" : "right";
      const l = fresh("left");
      const r = fresh("right");
      if (l && r) s = d(h, "left") < d(h, "right") ? "left" : "right";
      else if (l && d(h, "left") < 0.25) s = "left";
      else if (r && d(h, "right") < 0.25) s = "right";
      hands[s] = h;
    }
  }
  return state;
}

// ---------- Arme und Finger am Modell ----------
// Direkt nach dem Laden in T-Pose aufrufen, VOR applyArmPose
export function createArmRig(vrm) {
  vrm.scene.updateMatrixWorld(true);
  const node = (n) => vrm.humanoid.getNormalizedBoneNode(n);
  const wpos = (n) => n.getWorldPosition(new THREE.Vector3());
  const head = node("head");
  const faceY = head ? wpos(head).y + 0.07 : 1.45;

  // Bildschirm links = rechter Arm der Figur
  const arms = { left: build("right"), right: build("left") };

  function build(side) {
    const upper = node(side + "UpperArm");
    const lower = node(side + "LowerArm");
    const hand = node(side + "Hand");
    if (!upper || !lower || !hand) return null;
    const S = wpos(upper);
    const E = wpos(lower);
    const W = wpos(hand);
    const out = W.clone().sub(E).normalize();
    const bones = [];
    const add = (n) => {
      const q0 = n.getWorldQuaternion(new THREE.Quaternion());
      const b = { n, q0, rest: n.quaternion.clone(), target: n.quaternion.clone() };
      bones.push(b);
      return b;
    };
    const arm = {
      S, l1: S.distanceTo(E), l2: E.distanceTo(W), out, bones,
      base: upper.parent.getWorldQuaternion(new THREE.Quaternion()),
      upper: add(upper), lower: add(lower), hand: add(hand), fingers: [],
    };
    const down = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), out.x > 0 ? -1.2 : 1.2);
    arm.upper.rest = localOf(arm.base, down, arm.upper.q0);

    for (const [name, [a, b, c, i]] of Object.entries(FINGERS)) {
      const ns = [a, b, c].map((p) => node(side + name + p));
      if (ns.some((n) => !n)) continue;
      const p = ns.map(wpos);
      const d1 = p[1].clone().sub(p[0]).normalize();
      const d2 = p[2].clone().sub(p[1]).normalize();
      arm.fingers.push({ name, i, pos: p[0], dirs: [d1, d2, d2.clone()], bones: ns.map(add) });
    }
    const f = (n) => arm.fingers.find((x) => x.name === n);
    if (f("Index") && f("Middle") && f("Little")) {
      arm.palm = basis(f("Middle").pos.clone().sub(W), f("Index").pos.clone().sub(f("Little").pos));
    }
    return arm;
  }

  function basis(fwd, across) {
    const x = fwd.clone().normalize();
    const z = x.clone().cross(across).normalize();
    const y = z.clone().cross(x);
    return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
  }

  // delta = Drehung in der Welt gegenüber der T-Pose
  function localOf(parentWorld, delta, q0) {
    return parentWorld.clone().invert().multiply(delta.clone().multiply(q0));
  }
  const world = (delta, b) => delta.clone().multiply(b.q0);
  const swing = (from, to, limit = Math.PI) => {
    const q = new THREE.Quaternion().setFromUnitVectors(from, to);
    const ang = 2 * Math.acos(Math.min(1, Math.abs(q.w)));
    return ang > limit ? new THREE.Quaternion().slerp(q, limit / ang) : q;
  };

  function solve(arm, h) {
    const T = new THREE.Vector3(h.x, faceY + h.y, arm.S.z + REACH_Z);
    const d = T.clone().sub(arm.S);
    const max = (arm.l1 + arm.l2) * 0.985;
    const len = THREE.MathUtils.clamp(d.length(), Math.abs(arm.l1 - arm.l2) + 0.05, max);
    d.normalize();
    // Ellbogen zeigt nach unten und leicht nach außen
    const pole = new THREE.Vector3(Math.sign(arm.out.x) * 0.5, -1, -0.2);
    pole.addScaledVector(d, -pole.dot(d)).normalize();
    const cos = THREE.MathUtils.clamp((arm.l1 ** 2 + len ** 2 - arm.l2 ** 2) / (2 * arm.l1 * len), -1, 1);
    const u = d.clone().multiplyScalar(cos).addScaledVector(pole, Math.sqrt(1 - cos * cos));
    const fore = d.clone().multiplyScalar(len).addScaledVector(u, -arm.l1).normalize();

    const qU = swing(arm.out, u);
    const qL = swing(arm.out.clone().applyQuaternion(qU), fore).multiply(qU);
    arm.upper.target = localOf(arm.base, qU, arm.upper.q0);
    arm.lower.target = localOf(world(qU, arm.upper), qL, arm.lower.q0);

    const P = h.pts;
    if (!arm.palm) return;
    const qH = basis(P[9].clone().sub(P[0]), P[5].clone().sub(P[17])).multiply(arm.palm.clone().invert());
    arm.hand.target = localOf(world(qL, arm.lower), qH, arm.hand.q0);

    for (const f of arm.fingers) {
      let q = qH;
      let parent = arm.hand;
      f.bones.forEach((b, k) => {
        const dir = P[f.i + k + 1].clone().sub(P[f.i + k]).normalize();
        const cur = f.dirs[k].clone().applyQuaternion(q);
        const next = swing(cur, dir, f.name === "Thumb" ? 0.9 : 1.75).multiply(q);
        b.target = localOf(world(q, parent), next, b.q0);
        q = next;
        parent = b;
      });
    }
  }

  // Jeden Frame vor vrm.update(dt) aufrufen
  return function update(hands, ts, dt) {
    for (const s of ["left", "right"]) {
      const arm = arms[s];
      if (!arm) continue;
      const h = hands[s];
      const on = h && ts - h.t < HOLD_MS;
      if (on) solve(arm, h);
      const k = 1 - Math.exp(-dt * (on ? SPEED : 5));
      for (const b of arm.bones) b.n.quaternion.slerp(on ? b.target : b.rest, k);
    }
  };
}
