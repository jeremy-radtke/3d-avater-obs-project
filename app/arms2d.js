export const HOLD_MS = 300; // so lange bleibt eine verlorene Hand stehen

// Hände und Comic-Arme für 2D, gezeichnet aus den 21 Handpunkten.
// Maße in SVG-Einheiten von 2d.html: Gesichtsmitte 160/150, Gesicht 152 breit.
const FACE = { x: 160, y: 150, w: 152 };
const INK = "#20242e";
const SHIRT = "#3f6df0";
const SHOULDER = { left: { x: 84, y: 318 }, right: { x: 236, y: 318 } };
const UPPER = 120;
const FORE = 125;
const PALM = [0, 1, 5, 9, 13, 17];
const FINGERS = [
  [17, 18, 19, 20],
  [13, 14, 15, 16],
  [9, 10, 11, 12],
  [5, 6, 7, 8],
  [1, 2, 3, 4],
];
const INKW = 5; // Dicke der Umrandung

// Aussehen pro Figur, einstellbar im Dashboard
export const DEFAULT_LOOK = { style: "comic", color: "#ffcf9e" };
export const LOOKS = [
  ["comic", "Comic-Hand"],
  ["paw", "Pfote"],
  ["claws", "Pfote mit Krallen"],
  ["glove", "Handschuh"],
];

const line = (pts) => "M" + pts.map((p) => `${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join("L");
const dot = (p) => line([p, { x: p.x + 0.01, y: p.y }]); // mit rundem Strichende ein Kreis
const mix = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

// Hellere Ballen auf dunklem Fell, dunklere auf hellem
function padColor(color) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16));
  return r * 0.3 + g * 0.6 + b * 0.1 > 120 ? "#e07f92" : "#e9a0b0";
}

export function createArms(group) {
  const sides = { left: make("left"), right: make("right") };

  function make(side) {
    const g = document.createElementNS("http://www.w3.org/2000/svg", "g");
    g.setAttribute("stroke-linecap", "round");
    g.setAttribute("stroke-linejoin", "round");
    g.setAttribute("opacity", "0");
    group.append(g);
    return { side, g, paths: [], used: 0, pts: null, opacity: 0, palm: true };
  }

  // Striche der Reihe nach von hinten nach vorn. Die Elemente werden jedes Bild wiederverwendet.
  function put(s, d, color, width, fill = "none") {
    let p = s.paths[s.used];
    if (!p) {
      p = document.createElementNS("http://www.w3.org/2000/svg", "path");
      s.g.append(p);
      s.paths.push(p);
    }
    s.used++;
    p.setAttribute("d", d);
    p.setAttribute("stroke", color);
    p.setAttribute("stroke-width", width.toFixed(1));
    p.setAttribute("fill", fill);
    p.removeAttribute("visibility");
  }

  function elbow(a, b, side) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const length = Math.hypot(dx, dy) || 1;
    const len = Math.min(length, UPPER + FORE - 1);
    const along = (UPPER ** 2 - FORE ** 2 + len ** 2) / (2 * len);
    const off = Math.sqrt(Math.max(0, UPPER ** 2 - along ** 2));
    const out = side === "left" ? -1 : 1;
    // Von beiden möglichen Ellbogen den nehmen, der weiter unten und außen liegt
    const options = [1, -1].map((k) => ({
      x: a.x + (dx / length) * along - (dy / length) * off * k,
      y: a.y + (dy / length) * along + (dx / length) * off * k,
    }));
    return options.sort((p, q) => q.y + q.x * out * 0.6 - (p.y + p.x * out * 0.6))[0];
  }

  function drawArm(s, skin) {
    const P = s.pts;
    const a = SHOULDER[s.side];
    const e = elbow(a, P[0], s.side);
    const cuff = mix(e, P[0], 0.12);
    put(s, line([e, P[0]]), INK, 30 + INKW * 2);
    put(s, line([e, P[0]]), skin, 30);
    put(s, line([a, e, cuff]), INK, 42 + INKW * 2);
    put(s, line([a, e, cuff]), SHIRT, 42);
  }

  // Jeder Finger einzeln umrandet, was näher an der Kamera ist, liegt oben
  function comic(s, size, color) {
    const P = s.pts;
    const w = size * 0.27;
    const palm = line(PALM.map((i) => P[i])) + "Z";
    const depth = (ids) => ids.reduce((sum, k) => sum + P[k].z, 0) / ids.length;
    const parts = [
      [depth([0, 5, 17]), palm, w, true],
      ...FINGERS.map((ids, i) => [depth(ids.slice(1)), line(ids.map((k) => P[k])), w * (i === 0 ? 0.85 : i === 4 ? 1.1 : 1), false]),
    ];
    for (const [, d, width, filled] of parts.sort((a, b) => a[0] - b[0])) {
      put(s, d, INK, width + INKW * 2, filled ? INK : "none");
      put(s, d, color, width, filled ? color : "none");
    }
  }

  // Wie gestreckt ein Finger ist: 0 eingerollt, 1 gerade
  function stretch(P, ids) {
    const length = dist(P[ids[0]], P[ids[1]]) + dist(P[ids[1]], P[ids[2]]) + dist(P[ids[2]], P[ids[3]]);
    return dist(P[ids[0]], P[ids[3]]) / (length || 1);
  }
  // Handfläche mit breitem Gelenk, sonst läuft sie unten spitz zu
  function broadPalm(P, size) {
    const along = { x: P[0].x - P[9].x, y: P[0].y - P[9].y };
    const n = Math.hypot(along.x, along.y) || 1;
    const across = { x: -along.y / n, y: along.x / n };
    const way = (P[5].x - P[17].x) * across.x + (P[5].y - P[17].y) * across.y > 0 ? 1 : -1;
    const r = size * 0.15 * way;
    return line([{ x: P[0].x - across.x * r, y: P[0].y - across.y * r }, { x: P[0].x + across.x * r, y: P[0].y + across.y * r }, P[1], P[5], P[9], P[13], P[17]]) + "Z";
  }
  // Alles in einem Umriss: erst sämtliche Ränder, dann sämtliche Flächen
  function silhouette(s, color, parts) {
    for (const [d, w, filled] of parts) put(s, d, INK, w + INKW * 2, filled ? INK : "none");
    for (const [d, w, filled] of parts) put(s, d, color, w, filled ? color : "none");
  }

  function paw(s, size, color, claws) {
    const P = s.pts;
    const toes = FINGERS.map((ids, i) => {
      const e = stretch(P, ids);
      const tip = mix(P[ids[0]], P[ids[3]], i === 4 ? 0.7 : 0.62);
      return { root: P[ids[0]], tip, out: e > 0.6, thumb: i === 4 };
    });
    if (claws) {
      for (const { root, tip, out, thumb } of toes) {
        if (!out || thumb) continue;
        const n = dist(root, tip) || 1;
        const u = { x: (tip.x - root.x) / n, y: (tip.y - root.y) / n };
        const r = size * 0.1;
        const end = { x: tip.x + u.x * size * 0.34, y: tip.y + u.y * size * 0.34 };
        put(s, line([{ x: tip.x - u.y * r, y: tip.y + u.x * r }, end, { x: tip.x + u.y * r, y: tip.y - u.x * r }]) + "Z", INK, INKW, "#f4f1e6");
      }
    }
    silhouette(s, color, [[broadPalm(P, size), size * 0.44, true], ...toes.map((t) => [line([t.root, t.tip]), size * 0.36, false])]);
    if (!s.palm) return; // von hinten sieht man keine Ballen
    const pad = padColor(color);
    const middle = mix(mix(P[0], P[5], 0.5), mix(P[17], P[9], 0.5), 0.5);
    const wide = mix(P[17], P[5], 0.5);
    const dx = ((P[5].x - P[17].x) || 1) * 0.1;
    const dy = (P[5].y - P[17].y) * 0.1;
    const c = mix(middle, wide, 0.15);
    const curled = toes.filter((t) => !t.out && !t.thumb);
    if (curled.length < 3) put(s, line([{ x: c.x - dx, y: c.y - dy }, { x: c.x + dx, y: c.y + dy }]), pad, size * 0.4);
    // Eingerollte Zehen liegen als runde Kuppen vor der Pfote
    for (const t of curled) {
      const at = dot(mix(t.root, P[0], 0.14));
      put(s, at, INK, size * 0.19 + INKW * 2);
      put(s, at, color, size * 0.19);
    }
    for (const t of toes) if (t.out && !t.thumb) put(s, dot(mix(t.root, t.tip, 0.88)), pad, size * 0.2);
  }

  function glove(s, size, color) {
    const P = s.pts;
    const w = size * 0.3;
    const curled = [];
    const parts = [[broadPalm(P, size), size * 0.36, true]];
    FINGERS.forEach((ids, i) => {
      const d = line(ids.map((k) => P[k]));
      const width = w * (i === 4 ? 1.05 : 1);
      // Eingerollte Finger vor der Handfläche brauchen einen eigenen Rand, sonst sieht man sie nicht
      if (stretch(P, ids) < 0.75 && P[ids[2]].z > P[ids[0]].z) curled.push([P[ids[2]].z, d, width]);
      else parts.push([d, width, false]);
    });
    silhouette(s, color, parts);
    for (const [, d, width] of curled.sort((a, b) => a[0] - b[0])) {
      put(s, d, INK, width + INKW * 2);
      put(s, d, color, width);
    }
    if (!curled.length || !s.palm) for (const i of [5, 9, 13]) put(s, line([mix(P[i], P[0], 0.18), mix(P[i], P[0], 0.5)]), INK, INKW);
    // Bündchen
    const n = dist(P[0], P[9]) || 1;
    const u = { x: (P[0].x - P[9].x) / n, y: (P[0].y - P[9].y) / n };
    const m = { x: P[0].x + u.x * size * 0.22, y: P[0].y + u.y * size * 0.22 };
    const r = size * 0.34;
    const d = line([{ x: m.x - u.y * r, y: m.y + u.x * r }, { x: m.x + u.y * r, y: m.y - u.x * r }]);
    put(s, d, INK, size * 0.26 + INKW * 2);
    put(s, d, color, size * 0.26);
  }

  function draw(s, withArm, { style, color }) {
    const P = s.pts;
    // Von der Seite wirkt die Handfläche schmal, deshalb der größte Abstand
    const size = Math.max(dist(P[0], P[9]), dist(P[0], P[5]), dist(P[5], P[17]) * 1.2, 24);
    // Handfläche oder Handrücken? Dazwischen bleibt es, wie es war, sonst flackern die Ballen.
    const turn = ((P[5].x - P[0].x) * (P[17].y - P[0].y) - (P[5].y - P[0].y) * (P[17].x - P[0].x)) / size ** 2;
    const palm = s.side === "left" ? -turn : turn;
    if (Math.abs(palm) > 0.12) s.palm = palm > 0;

    s.used = 0;
    if (withArm) drawArm(s, style === "glove" ? DEFAULT_LOOK.color : color);
    if (style === "glove") glove(s, size, color);
    else if (style === "paw" || style === "claws") paw(s, size, color, style === "claws");
    else comic(s, size, color);
    for (const p of s.paths.slice(s.used)) p.setAttribute("visibility", "hidden");
  }

  return function update(hands, ts, dt, withArm, look = DEFAULT_LOOK) {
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
      if (s.pts && s.opacity > 0) draw(s, withArm, look);
    }
  };
}
