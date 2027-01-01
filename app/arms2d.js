import { HOLD_MS } from "./hands.js";

// Comic-Arme und Hände im Stil des Kopfs, gezeichnet aus den 21 Handpunkten.
// Maße in SVG-Einheiten von 2d.html: Gesichtsmitte 160/150, Gesicht 152 breit.
const FACE = { x: 160, y: 150, w: 152 };
const INK = "#20242e";
const SKIN = "#ffcf9e";
const SHIRT = "#3f6df0";
const SHOULDER = { left: { x: 84, y: 318 }, right: { x: 236, y: 318 } };
const UPPER = 120;
const FORE = 125;
const FINGERS = [
  [17, 18, 19, 20],
  [13, 14, 15, 16],
  [9, 10, 11, 12],
  [5, 6, 7, 8],
  [1, 2, 3, 4],
];

const line = (pts) => "M" + pts.map((p) => `${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join("L");

export function createArms(group) {
  const sides = { left: make("left"), right: make("right") };

  function make(side) {
    const g = document.createElementNS("http://www.w3.org/2000/svg", "g");
    g.setAttribute("stroke-linecap", "round");
    g.setAttribute("stroke-linejoin", "round");
    g.setAttribute("opacity", "0");
    group.append(g);
    const path = (parent = g) => {
      const p = document.createElementNS("http://www.w3.org/2000/svg", "path");
      p.setAttribute("fill", "none");
      parent.append(p);
      return p;
    };
    const arm = [path(), path(), path(), path()];
    const layers = document.createElementNS("http://www.w3.org/2000/svg", "g");
    g.append(layers);
    const shape = () => {
      const s = document.createElementNS("http://www.w3.org/2000/svg", "g");
      const parts = { g: s, outer: path(s), inner: path(s) };
      layers.append(s);
      return parts;
    };
    return { side, g, arm, layers, palm: shape(), fingers: FINGERS.map(shape), pts: null, opacity: 0, order: "" };
  }

  function stroke(p, d, color, width, fill = "none") {
    p.setAttribute("d", d);
    p.setAttribute("stroke", color);
    p.setAttribute("stroke-width", width.toFixed(1));
    p.setAttribute("fill", fill);
  }

  function elbow(a, b, side) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dist = Math.hypot(dx, dy) || 1;
    const len = Math.min(dist, UPPER + FORE - 1);
    const along = (UPPER ** 2 - FORE ** 2 + len ** 2) / (2 * len);
    const off = Math.sqrt(Math.max(0, UPPER ** 2 - along ** 2));
    const out = side === "left" ? -1 : 1;
    // Von beiden möglichen Ellbogen den nehmen, der weiter unten und außen liegt
    const options = [1, -1].map((s) => ({
      x: a.x + (dx / dist) * along - (dy / dist) * off * s,
      y: a.y + (dy / dist) * along + (dx / dist) * off * s,
    }));
    return options.sort((p, q) => q.y + q.x * out * 0.6 - (p.y + p.x * out * 0.6))[0];
  }

  function draw(s, withArm) {
    const P = s.pts;
    const d = (a, b) => Math.hypot(P[a].x - P[b].x, P[a].y - P[b].y);
    // Von der Seite wirkt die Handfläche schmal, deshalb der größte Abstand
    const size = Math.max(d(0, 9), d(0, 5), d(5, 17) * 1.2, 24);
    const w = size * 0.27;
    const ink = 5;

    s.arm.forEach((p) => p.setAttribute("visibility", withArm ? "visible" : "hidden"));
    if (withArm) {
      const a = SHOULDER[s.side];
      const e = elbow(a, P[0], s.side);
      const cuff = { x: e.x + (P[0].x - e.x) * 0.12, y: e.y + (P[0].y - e.y) * 0.12 };
      stroke(s.arm[0], line([e, P[0]]), INK, 30 + ink * 2);
      stroke(s.arm[1], line([e, P[0]]), SKIN, 30);
      stroke(s.arm[2], line([a, e, cuff]), INK, 42 + ink * 2);
      stroke(s.arm[3], line([a, e, cuff]), SHIRT, 42);
    }
    const palm = line([0, 1, 5, 9, 13, 17].map((i) => P[i])) + "Z";
    stroke(s.palm.outer, palm, INK, w + ink * 2, INK);
    stroke(s.palm.inner, palm, SKIN, w, SKIN);
    FINGERS.forEach((ids, i) => {
      const f = line(ids.map((k) => P[k]));
      const fw = w * (i === 0 ? 0.85 : i === 4 ? 1.1 : 1);
      stroke(s.fingers[i].outer, f, INK, fw + ink * 2);
      stroke(s.fingers[i].inner, f, SKIN, fw);
    });
    // Was näher an der Kamera ist, liegt oben
    const depth = (ids) => ids.reduce((sum, k) => sum + P[k].z, 0) / ids.length;
    const items = [[s.palm.g, depth([0, 5, 17]), "p"], ...FINGERS.map((ids, i) => [s.fingers[i].g, depth(ids.slice(1)), i])];
    items.sort((a, b) => a[1] - b[1]);
    const order = items.map((i) => i[2]).join();
    if (order !== s.order) {
      s.order = order;
      s.layers.append(...items.map((i) => i[0]));
    }
  }

  return function update(hands, ts, dt, withArm) {
    for (const key of ["left", "right"]) {
      const s = sides[key];
      const h = hands[key];
      const on = h && ts - h.t < HOLD_MS;
      if (on) {
        const target = h.flat.map((p, i) => ({ x: FACE.x + p.x * FACE.w, y: FACE.y + p.y * FACE.w, z: h.pts[i].z }));
        if (!s.pts || s.opacity < 0.02) s.pts = target;
        const k = 1 - Math.exp(-dt * 16);
        s.pts = s.pts.map((p, i) => ({
          x: p.x + (target[i].x - p.x) * k,
          y: p.y + (target[i].y - p.y) * k,
          z: p.z + (target[i].z - p.z) * k,
        }));
      }
      s.opacity += ((on ? 1 : 0) - s.opacity) * (1 - Math.exp(-dt * 14));
      if (s.opacity < 0.02 && !on) s.opacity = 0;
      s.g.setAttribute("opacity", s.opacity.toFixed(2));
      if (s.pts && s.opacity > 0) draw(s, withArm);
    }
  };
}
