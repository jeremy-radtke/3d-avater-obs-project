import * as THREE from "three";

// Gehen und Emotes, komplett berechnet, funktioniert mit jedem VRM-Körper.
// Winkel gelten für eine Figur in T-Pose mit Blick nach vorn:
// Bein vor = -x, Knie beugen = +x, linker Arm runter = -z, rechter Arm runter = +z.
const ARM_DOWN = 1.2;
const BONES = [
  "spine", "chest",
  "leftUpperLeg", "leftLowerLeg", "leftFoot", "rightUpperLeg", "rightLowerLeg", "rightFoot",
  "leftUpperArm", "leftLowerArm", "rightUpperArm", "rightLowerArm",
];
const { sin, cos, abs, max, PI } = Math;

function standing(t, sleep) {
  const s = sleep?.level || 0;
  const breath = sin(t * 1.6) * 0.012 * (1 - s) + (sleep?.breath || 0) * 0.045;
  return { spine: [breath + 0.07 * s, 0, 0], leftUpperArm: [0, 0, -ARM_DOWN - breath], rightUpperArm: [0, 0, ARM_DOWN + breath] };
}

function walking(phase, run) {
  const s = sin(phase);
  const c = cos(phase);
  const leg = run ? 0.75 : 0.45;
  const arm = run ? 0.8 : 0.4;
  const knee = run ? 1.3 : 0.75;
  return {
    spine: [run ? 0.16 : 0.04, s * 0.08, 0],
    chest: [0, s * 0.06, 0],
    leftUpperLeg: [-s * leg, 0, 0],
    rightUpperLeg: [s * leg, 0, 0],
    leftLowerLeg: [max(0, c) * knee + 0.06, 0, 0],
    rightLowerLeg: [max(0, -c) * knee + 0.06, 0, 0],
    leftUpperArm: [s * arm, 0, -ARM_DOWN],
    rightUpperArm: [-s * arm, 0, ARM_DOWN],
    leftLowerArm: [0, run ? -1.3 : -0.35, 0],
    rightLowerArm: [0, run ? 1.3 : 0.35, 0],
    lift: -abs(s) * (run ? 0.05 : 0.035) + (run ? abs(c) * 0.06 : 0),
  };
}

const squat = (a) => ({
  leftUpperLeg: [-a, 0, 0], rightUpperLeg: [-a, 0, 0],
  leftLowerLeg: [a * 2, 0, 0], rightLowerLeg: [a * 2, 0, 0],
  leftFoot: [-a, 0, 0], rightFoot: [-a, 0, 0],
  lift: cos(a) - 1,
});

// lift ist in Beinlängen angegeben
export const EMOTES = {
  wave: {
    time: 2.6,
    pose: (t) => ({
      spine: [0, 0, -0.05],
      leftUpperArm: [0, 0, -ARM_DOWN],
      rightUpperArm: [0, 0, -0.15],
      rightLowerArm: [-1.5, 0, -1.25 + sin(t * 10) * 0.35],
    }),
  },
  cheer: {
    time: 2.4,
    pose: (t) => {
      const hop = abs(sin(t * 6.5));
      return {
        ...squat((1 - hop) * 0.35),
        leftUpperArm: [0, 0, 0.95 + hop * 0.2], rightUpperArm: [0, 0, -0.95 - hop * 0.2],
        leftLowerArm: [-1.2, 0, 0.35], rightLowerArm: [-1.2, 0, -0.35],
        lift: hop * 0.16 - (1 - hop) * 0.06,
      };
    },
  },
  dance: {
    time: 8,
    pose: (t) => {
      const b = t * 2 * PI; // 120 Schläge pro Minute
      const side = sin(b / 2);
      const q = squat(0.16 + abs(sin(b / 2)) * 0.2);
      return {
        ...q,
        spine: [0.05, side * 0.25, side * 0.14],
        chest: [0, side * 0.15, -side * 0.1],
        leftUpperArm: [0, 0, -0.35 + side * 0.75], rightUpperArm: [0, 0, 0.35 + side * 0.75],
        leftLowerArm: [-1, 0, 1.3], rightLowerArm: [-1, 0, -1.3],
        turn: side * 0.3,
      };
    },
  },
  bow: {
    time: 2.4,
    pose: (t) => {
      const a = sin(Math.min(1, t / 0.7, max(0, 2.4 - t) / 0.7) * (PI / 2));
      return { spine: [a * 0.5, 0, 0], chest: [a * 0.3, 0, 0], leftUpperArm: [-a * 0.5, 0, -1.3], rightUpperArm: [-a * 0.5, 0, 1.3] };
    },
  },
  jump: {
    time: 1,
    pose: (t) => {
      if (t < 0.25 || t > 0.8) return { ...squat(0.5), leftUpperArm: [0.5, 0, -ARM_DOWN], rightUpperArm: [0.5, 0, ARM_DOWN] };
      const p = (t - 0.25) / 0.55;
      return { ...squat(0.12), leftUpperArm: [0, 0, 0.3], rightUpperArm: [0, 0, -0.3], lift: 4 * p * (1 - p) * 0.55 };
    },
  },
};

const turnTo = (from, to, k) => from + Math.atan2(sin(to - from), cos(to - from)) * k;

// flip = -1 für VRM 0.x, dort zeigt das Skelett in die andere Richtung
export function createMotion(vrm, flip) {
  const node = Object.fromEntries(BONES.map((n) => [n, vrm.humanoid.getNormalizedBoneNode(n)]));
  const baseTurn = vrm.scene.rotation.y;
  const y = (n) => (n ? n.getWorldPosition(new THREE.Vector3()).y : 0);
  const leg = max(0.15, y(node.leftUpperLeg) - y(node.leftFoot)) || 0.8;

  const now = Object.fromEntries(BONES.map((n) => [n, [0, 0, 0]]));
  let lift = 0;
  let sway = 0;
  let phase = 0;
  let pace = 0;
  let heading = 0;
  let emote = null;
  let clock = 0;
  const goal = { x: 0, z: 0, run: false };
  const armPose = {};

  return {
    // x: -1 links bis 1 rechts, z: 1 nach vorn zur Kamera
    move(x, z, run) {
      goal.x = x;
      goal.z = z;
      goal.run = run;
      if (x || z) emote = null;
    },
    play(name) {
      if (EMOTES[name]) emote = { ...EMOTES[name], t: 0 };
    },
    // Stehen bleiben, zum Beispiel zum Schlafen
    rest() {
      goal.x = goal.z = 0;
      emote = null;
    },
    // Zurück in die Mitte
    reset() {
      goal.x = goal.z = 0;
      vrm.scene.position.set(0, 0, 0);
    },

    // Liefert die Armhaltung, die Arme setzt arms3d.js zusammen mit der Handerkennung
    update(dt, canWalk, limits, sleep) {
      clock += dt;
      const moving = canWalk && (goal.x || goal.z);
      const ease = (speed) => 1 - Math.exp(-dt * speed);
      const pos = vrm.scene.position;

      const speed = leg * (goal.run ? 3.6 : 1.5);
      pace += ((moving ? speed : 0) - pace) * ease(8);
      if (moving) {
        const n = Math.hypot(goal.x, goal.z);
        pos.x += (goal.x / n) * pace * dt;
        pos.z += (goal.z / n) * pace * dt;
        phase += (pace / (leg * (goal.run ? 2.7 : 1.75))) * 2 * PI * dt;
      }
      if (canWalk) {
        const { back, front, left, right } = limits(pos.z);
        pos.z = THREE.MathUtils.clamp(pos.z, back, front);
        pos.x = THREE.MathUtils.clamp(pos.x, left, right);
      }
      heading = turnTo(heading, moving ? Math.atan2(goal.x, goal.z) : 0, ease(9));

      let pose = moving ? walking(phase, goal.run) : standing(clock, sleep);
      if (emote) {
        emote.t += dt;
        if (emote.t >= emote.time) emote = null;
        else pose = emote.pose(emote.t);
      }

      const k = ease(emote ? 16 : 12);
      const q = new THREE.Quaternion();
      for (const name of BONES) {
        const cur = now[name];
        const want = pose[name] || [0, 0, 0];
        for (let i = 0; i < 3; i++) cur[i] += (want[i] - cur[i]) * k;
        // Unterarm: erst verdrehen, dann beugen
        q.setFromEuler(new THREE.Euler(cur[0], cur[1], cur[2], name.endsWith("LowerArm") ? "ZYX" : "XYZ"));
        q.x *= flip;
        q.z *= flip;
        if (name.includes("Arm")) armPose[name] = q.clone();
        else if (node[name]) node[name].quaternion.copy(q);
      }
      lift += ((pose.lift || 0) - lift) * ease(22);
      sway += ((pose.turn || 0) - sway) * ease(12);
      pos.y = lift * leg;
      vrm.scene.rotation.y = baseTurn + heading + sway;
      return armPose;
    },
  };
}
