import * as THREE from "three";
import { HOLD_MS } from "./hands.js";

const REACH_Z = 0.22; // Hand liegt so weit vor der Schulter
const SPEED = 14; // höher = direkter, niedriger = ruhiger
const DEG = Math.PI / 180;

const FINGERS = {
  Thumb: ["Metacarpal", "Proximal", "Distal", 1],
  Index: ["Proximal", "Intermediate", "Distal", 5],
  Middle: ["Proximal", "Intermediate", "Distal", 9],
  Ring: ["Proximal", "Intermediate", "Distal", 13],
  Little: ["Proximal", "Intermediate", "Distal", 17],
};

// Bewegt Arme und Finger eines VRM-Modells.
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
    const add = (n, name) => {
      const q0 = n.getWorldQuaternion(new THREE.Quaternion());
      const b = { n, name, q0, rest: n.quaternion.clone(), target: n.quaternion.clone() };
      bones.push(b);
      return b;
    };
    const arm = {
      S, l1: S.distanceTo(E), l2: E.distanceTo(W), out, bones,
      // Andere Körpermaße: Handweg an die Armlänge des Modells anpassen
      scale: THREE.MathUtils.clamp(S.distanceTo(W) / 0.43, 0.5, 4),
      // Breiter Körper: Hände nach außen schieben, damit sie nicht darin verschwinden
      side: Math.sign(out.x),
      base: upper.parent.getWorldQuaternion(new THREE.Quaternion()),
      upper: add(upper, side + "UpperArm"), lower: add(lower, side + "LowerArm"), hand: add(hand), fingers: [],
    };
    const down = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), out.x > 0 ? -1.2 : 1.2);
    arm.upper.rest = localOf(arm.base, down, arm.upper.q0);

    for (const [name, [a, b, c, i]] of Object.entries(FINGERS)) {
      const ns = [a, b, c].map((p) => node(side + name + p));
      if (ns.some((n) => !n)) continue;
      const p = ns.map(wpos);
      const d1 = p[1].clone().sub(p[0]).normalize();
      const d2 = p[2].clone().sub(p[1]).normalize();
      arm.fingers.push({ name, i, pos: p[0], dirs: [d1, d2, d2.clone()], bones: ns.map((n) => add(n)) });
    }
    const f = (n) => arm.fingers.find((x) => x.name === n);
    arm.hingeRest = basis(out, out.clone().cross(new THREE.Vector3(0, 0, 1)));
    if (f("Index") && f("Middle") && f("Little")) {
      const fwd = f("Middle").pos.clone().sub(W).normalize();
      const across = f("Index").pos.clone().sub(f("Little").pos);
      arm.palm = basis(fwd, across);
      // Richtung, in die die Handfläche zeigt. Spiegelt sich zwischen linker und rechter Hand.
      arm.sign = side === "left" ? 1 : -1;
      arm.palmDir = fwd.clone().cross(across).normalize().multiplyScalar(arm.sign);
      arm.curlAxis = fwd.clone().cross(arm.palmDir).normalize();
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
  const limit = (q, max) => {
    const ang = 2 * Math.acos(Math.min(1, Math.abs(q.w)));
    return ang > max ? new THREE.Quaternion().slerp(q, max / ang) : q;
  };
  const swing = (from, to, max = Math.PI) => limit(new THREE.Quaternion().setFromUnitVectors(from, to), max);

  function solve(arm, h) {
    const T = new THREE.Vector3(h.x * arm.scale + arm.side * Math.max(0, Math.abs(arm.S.x) - 0.13 * arm.scale), faceY + h.y * arm.scale, arm.S.z + REACH_Z * arm.scale);
    const d = T.clone().sub(arm.S);
    const max = (arm.l1 + arm.l2) * 0.985;
    const len = THREE.MathUtils.clamp(d.length(), Math.abs(arm.l1 - arm.l2) + 0.05, max);
    d.normalize();
    // Ellbogen zeigt nach unten und leicht nach außen
    const pole = new THREE.Vector3(Math.sign(arm.out.x) * 0.45, -1, -0.2);
    pole.addScaledVector(d, -pole.dot(d)).normalize();
    const cos = THREE.MathUtils.clamp((arm.l1 ** 2 + len ** 2 - arm.l2 ** 2) / (2 * arm.l1 * len), -1, 1);
    const u = d.clone().multiplyScalar(cos).addScaledVector(pole, Math.sqrt(1 - cos * cos));
    const fore = d.clone().multiplyScalar(len).addScaledVector(u, -arm.l1).normalize();

    // Ellbogen ist ein Scharnier: Ober- und Unterarm drehen sich passend zur Beugeachse.
    // Der Oberarm macht die Drehung nur halb mit, sonst verdreht sich die Schulter.
    const hinge = pole.clone().cross(d).normalize();
    const back = arm.hingeRest.clone().invert();
    const qU = swing(arm.out, u).slerp(basis(u, hinge).multiply(back), 0.5);
    const qF = basis(fore, hinge).multiply(back);

    if (!arm.palm) {
      arm.upper.target = localOf(arm.base, qU, arm.upper.q0);
      arm.lower.target = localOf(world(qU, arm.upper), qF, arm.lower.q0);
      return;
    }

    const P = h.pts.map((p) => new THREE.Vector3(p.x, p.y, p.z));
    const seg = (a, b) => P[b].clone().sub(P[a]).normalize();
    const hand = basis(seg(0, 9), seg(17, 5)).multiply(arm.palm.clone().invert());
    // Drehung der Hand gegen den Unterarm in Knicken und Verdrehen zerlegen
    const rel = qF.clone().invert().multiply(hand);
    const along = arm.out.x * rel.x + arm.out.y * rel.y + arm.out.z * rel.z;
    const twist = new THREE.Quaternion(arm.out.x * along, arm.out.y * along, arm.out.z * along, rel.w);
    if (twist.lengthSq() < 1e-6) twist.identity();
    twist.normalize();
    const bend = limit(rel.clone().multiply(twist.clone().invert()), 65 * DEG);
    // Elle und Speiche: den Großteil der Verdrehung übernimmt der Unterarm
    const qL = qF.clone().multiply(new THREE.Quaternion().slerp(twist, 0.6));
    const qH = qF.clone().multiply(bend).multiply(twist);

    arm.upper.target = localOf(arm.base, qU, arm.upper.q0);
    arm.lower.target = localOf(world(qU, arm.upper), qL, arm.lower.q0);
    arm.hand.target = localOf(world(qL, arm.lower), qH, arm.hand.q0);

    // Finger beugen sich nur zur Handfläche und nur so weit wie echte Finger
    const F = seg(0, 9);
    const N = F.clone().cross(seg(17, 5)).normalize().multiplyScalar(arm.sign);
    const A = N.clone().cross(F).multiplyScalar(arm.sign).normalize();
    for (const f of arm.fingers) {
      let parent = arm.hand;
      let q = qH;
      const put = (b, next) => {
        b.target = localOf(world(q, parent), next, b.q0);
        q = next;
        parent = b;
      };
      const d1 = seg(f.i, f.i + 1);
      const d2 = seg(f.i + 1, f.i + 2);
      const d3 = seg(f.i + 2, f.i + 3);
      if (f.name === "Thumb") {
        [d1, d2, d3].forEach((dir, k) => {
          // Landmarken der rohen Hand auf die begrenzte Hand übertragen
          const want = dir.applyQuaternion(hand.clone().invert()).applyQuaternion(qH);
          put(f.bones[k], swing(f.dirs[k].clone().applyQuaternion(q), want, [35, 45, 60][k] * DEG).multiply(q));
        });
        continue;
      }
      const clamp = THREE.MathUtils.clamp;
      const spread = clamp(Math.asin(clamp(d1.dot(A), -1, 1)) * Math.max(0, d1.dot(F)), -18 * DEG, 18 * DEG);
      const c1 = clamp(Math.atan2(d1.dot(N), d1.dot(F)), -12 * DEG, 88 * DEG);
      const c2 = clamp(d1.angleTo(d2), 0, 105 * DEG);
      const c3 = clamp(d2.angleTo(d3), 0, 70 * DEG);
      const fan = new THREE.Quaternion().setFromAxisAngle(arm.palmDir, arm.sign * spread);
      let sum = 0;
      [c1, c2, c3].forEach((c, k) => {
        sum += c;
        put(f.bones[k], qH.clone().multiply(fan).multiply(new THREE.Quaternion().setFromAxisAngle(arm.curlAxis, sum)));
      });
    }
  }

  // Jeden Frame vor vrm.update(dt) aufrufen. pose = Armhaltung aus motion.js,
  // gilt für jeden Arm, dessen Hand gerade nicht erkannt wird.
  return function update(hands, ts, dt, pose = {}) {
    for (const s of ["left", "right"]) {
      const arm = arms[s];
      if (!arm) continue;
      const h = hands[s];
      const on = h && ts - h.t < HOLD_MS;
      if (on) solve(arm, h);
      const k = 1 - Math.exp(-dt * (on ? SPEED : 11));
      for (const b of arm.bones) b.n.quaternion.slerp(on ? b.target : pose[b.name] || b.rest, k);
    }
  };
}
