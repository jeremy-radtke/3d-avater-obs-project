// Effekte als Gegenstand: Feuer, Rauch, Explosion und so weiter, gezeichnet statt als Bilddatei.
// Jeder Effekt hängt nur von der Zeit ab, deshalb sieht er in Avatar-Fenster, Vorschau und OBS gleich aus.
// Zeichenfläche: Breite 1, Höhe je nach Effekt, Nullpunkt oben links.
const TAU = Math.PI * 2;
const hash = (a, b) => {
  const v = Math.sin(a * 127.1 + b * 311.7) * 43758.5453;
  return v - Math.floor(v);
};
const mix = (a, b, p) => a + (b - a) * p;
const fade = (p, rise = 0.15, fall = 0.4) => Math.min(1, p / rise, (1 - p) / fall);

// Weicher Punkt, einmal pro Farbe vorgezeichnet
const dots = new Map();
function dot(color) {
  if (!dots.has(color)) {
    const c = Object.assign(document.createElement("canvas"), { width: 64, height: 64 });
    const g = c.getContext("2d");
    const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    grad.addColorStop(0, `rgb(${color})`);
    grad.addColorStop(0.45, `rgba(${color},.75)`);
    grad.addColorStop(1, `rgba(${color},0)`);
    g.fillStyle = grad;
    g.fillRect(0, 0, 64, 64);
    dots.set(color, c);
  }
  return dots.get(color);
}
function puff(g, x, y, r, color, alpha) {
  if (alpha <= 0 || r <= 0) return;
  g.globalAlpha = Math.min(1, alpha);
  g.drawImage(dot(color), x - r, y - r, r * 2, r * 2);
}
// n Teilchen in Dauerschleife, jedes lebt life Sekunden. p läuft von 0 bis 1, r(k) ist sein fester Zufall.
function stream(n, life, t, each) {
  for (let i = 0; i < n; i++) {
    const q = t / life + hash(i, 7);
    const round = Math.floor(q);
    each(q - round, (k) => hash(i + 1 + (round % 997) * 53, k), i);
  }
}
function star(g, x, y, r, color, alpha) {
  g.globalAlpha = Math.max(0, alpha);
  g.fillStyle = color;
  g.beginPath();
  for (let k = 0; k < 8; k++) {
    const a = (k * TAU) / 8;
    const d = k % 2 ? r * 0.28 : r;
    g.lineTo(x + Math.sin(a) * d, y - Math.cos(a) * d);
  }
  g.fill();
}
function heart(g, x, y, r, color, alpha) {
  g.globalAlpha = Math.max(0, alpha);
  g.fillStyle = color;
  g.beginPath();
  g.moveTo(x, y + r);
  g.bezierCurveTo(x - r * 1.7, y - r * 0.2, x - r * 0.9, y - r * 1.3, x, y - r * 0.45);
  g.bezierCurveTo(x + r * 0.9, y - r * 1.3, x + r * 1.7, y - r * 0.2, x, y + r);
  g.fill();
}
// Schmale Zungen: unten breit und heiß, nach oben spitz
function flames(g, t, n, width, h, size) {
  stream(n, 0.95, t, (p, r) => {
    const side = r(1) - 0.5;
    const high = mix(0.35, 0.95, r(3) ** 1.5) * (1 - side * side * 1.6);
    const x = 0.5 + side * width * (1 - p * 0.45) + Math.sin(t * 6 + r(2) * TAU + p * 5) * 0.022 * p;
    const s = size * (1 - p * 0.72);
    g.globalAlpha = Math.min(1, 0.75 * (1 - p) ** 0.8);
    g.drawImage(dot("255,255,255"), x - s * 0.62, h - size * 0.35 - p * h * high - s * 1.25, s * 1.24, s * 2.5);
  });
}

// Farbverläufe für Hitze: ab welcher Dichte welche Farbe
const FIRE = [[0.2, 168, 30, 6], [0.38, 222, 74, 8], [0.56, 246, 128, 14], [0.75, 255, 178, 34], [0.95, 255, 226, 110]];
const ENERGY = [[0.14, 40, 70, 210], [0.32, 50, 130, 255], [0.55, 90, 205, 255], [0.85, 225, 250, 255]];

const CONFETTI = ["#ff5d8f", "#ffd23f", "#4cc9f0", "#70e000", "#b388ff", "#ff8c42"];

// seconds: nur einmal abspielen, sonst Dauerschleife
export const EFFECTS = {
  feuer: { ramp: FIRE, draw: (g, t) => flames(g, t, 60, 0.5, 1, 0.13) },
  feuerwand: { h: 0.45, px: 200, ramp: FIRE, draw: (g, t) => flames(g, t, 190, 1.02, 0.45, 0.058) },
  rauch: {
    draw(g, t) {
      stream(20, 3.2, t, (p, r) => {
        const grey = Math.round(mix(120, 205, r(4)) / 20) * 20;
        puff(g, 0.5 + (r(1) - 0.5) * 0.25 + Math.sin(p * 4 + r(2) * TAU) * 0.13 * p, 0.9 - p * 0.72, mix(0.07, 0.2, p), `${grey},${grey},${grey + 8}`, fade(p) * 0.7);
      });
    },
  },
  glitzer: {
    draw(g, t) {
      stream(14, 1.5, t, (p, r) => star(g, 0.1 + r(1) * 0.8, 0.1 + r(2) * 0.8, Math.sin(p * Math.PI) * mix(0.04, 0.09, r(3)), r(4) > 0.5 ? "#fff3b0" : "#ffd23f", 1));
    },
  },
  herzen: {
    draw(g, t) {
      stream(9, 2.4, t, (p, r) => heart(g, 0.18 + r(1) * 0.64 + Math.sin(p * 7 + r(2) * TAU) * 0.04, 0.9 - p * 0.78, mix(0.045, 0.085, r(3)) * Math.min(1, p * 6), r(4) > 0.5 ? "#ff4d7e" : "#ff8fb0", fade(p, 0.05, 0.25)));
    },
  },
  aura: {
    ramp: ENERGY,
    draw(g, t) {
      stream(90, 0.9, t, (p, r, i) => {
        const a = ((i + r(1)) / 90) * TAU;
        const d = 0.3 + p * 0.05;
        puff(g, 0.5 + Math.cos(a) * d * 0.85, 0.6 + Math.sin(a) * d - p * 0.2, 0.11 * (1 - p * 0.7), "255,255,255", 0.55 * (1 - p));
      });
    },
  },
  regen: {
    draw(g, t) {
      stream(8, 5, 2, (p, r, i) => puff(g, 0.16 + i * 0.097, 0.17 + Math.sin(t + i) * 0.012 - (i % 2) * 0.05, 0.13, i % 3 ? "150,162,185" : "118,130,155", 1));
      g.strokeStyle = "#5aa9ff";
      g.lineWidth = 0.016;
      stream(22, 0.75, t, (p, r) => {
        const x = 0.12 + r(1) * 0.76;
        g.globalAlpha = Math.min(1, (1 - p) * 3);
        g.beginPath();
        g.moveTo(x, 0.26 + p * 0.64);
        g.lineTo(x - 0.012, 0.33 + p * 0.64);
        g.stroke();
      });
    },
  },
  schnee: {
    px: 150,
    draw(g, t) {
      stream(34, 4, t, (p, r) => puff(g, 0.06 + r(1) * 0.88 + Math.sin(p * 6 + r(2) * TAU) * 0.04, 0.02 + p * 0.94, mix(0.014, 0.032, r(3)), "255,255,255", fade(p, 0.1, 0.15) * 1.4));
    },
  },
  explosion: {
    seconds: 1.5,
    draw(g, t) {
      const p = t / 1.5;
      const grow = 1 - (1 - p) ** 4;
      for (let i = 0; i < 26; i++) {
        const a = hash(i, 1) * TAU;
        const d = grow * mix(0.05, 0.33, hash(i, 2));
        puff(g, 0.5 + Math.cos(a) * d, 0.5 + Math.sin(a) * d - p * 0.08, mix(0.08, 0.17, hash(i, 3)) * Math.min(1, p * 9) * (1 - p * p * 0.8), i % 2 ? "70,64,66" : "104,96,98", (1 - p) * 1.1);
      }
      for (let i = 0; i < 24; i++) {
        const a = hash(i, 4) * TAU;
        const d = grow * mix(0, 0.27, hash(i, 5));
        const q = Math.min(1, p * mix(1.6, 2.4, hash(i, 6)));
        puff(g, 0.5 + Math.cos(a) * d, 0.5 + Math.sin(a) * d, mix(0.1, 0.17, hash(i, 7)) * Math.min(1, p * 12) * (1 - q * 0.6), q < 0.3 ? "255,240,170" : q < 0.6 ? "255,170,40" : "235,80,20", (1 - q) * 1.8);
      }
      for (let i = 0; i < 16; i++) {
        const a = hash(i, 8) * TAU;
        const d = grow * mix(0.3, 0.47, hash(i, 9));
        star(g, 0.5 + Math.cos(a) * d, 0.5 + Math.sin(a) * d + p * p * 0.1, 0.03 * (1 - p), "#ffc23c", 1 - p);
      }
      if (p < 0.09) puff(g, 0.5, 0.5, 0.45, "255,255,235", 1 - p / 0.09);
    },
  },
  konfetti: {
    px: 150,
    seconds: 3.2,
    draw(g, t) {
      for (let i = 0; i < 70; i++) {
        const a = -Math.PI / 2 + (hash(i, 1) - 0.5) * 2;
        const v = mix(0.5, 1.15, hash(i, 2));
        const slow = (1 - Math.exp(-t * 2.2)) / 2.2;
        const x = 0.5 + Math.cos(a) * v * slow * 1.3 + Math.sin(t * 4 + i) * 0.015;
        const y = 0.72 + Math.sin(a) * v * slow * 1.6 + 0.085 * t * t;
        g.globalAlpha = Math.max(0, Math.min(1, (3.2 - t) * 2));
        g.fillStyle = CONFETTI[i % CONFETTI.length];
        g.save();
        g.translate(x, y);
        g.rotate(t * mix(-5, 5, hash(i, 3)) + i);
        g.scale(1, Math.cos(t * mix(4, 9, hash(i, 4)) + i));
        g.fillRect(-0.018, -0.011, 0.036, 0.022);
        g.restore();
      }
    },
  },
  puff: {
    seconds: 1.1,
    draw(g, t) {
      const p = t / 1.1;
      const grow = 1 - (1 - p) ** 3;
      for (let i = 0; i < 20; i++) {
        const a = (i / 20 + hash(i, 1) * 0.05) * TAU;
        const d = grow * mix(0.16, 0.36, hash(i, 2));
        puff(g, 0.5 + Math.cos(a) * d, 0.5 + Math.sin(a) * d - p * 0.05, mix(0.1, 0.16, hash(i, 3)) * Math.min(1, p * 9) * (1 - p * 0.5), i % 3 ? "245,245,250" : "205,208,220", (1 - p) * 1.6);
      }
    },
  },
};

export const effectOf = (file) => (/\.fx$/i.test(file) ? EFFECTS[file.split("/")[1].slice(0, -3)] : undefined);

export function createEffect(file) {
  const effect = effectOf(file);
  const canvas = document.createElement("canvas");
  const g = canvas.getContext("2d", { willReadFrequently: true });
  let last = -1;
  let empty = false;

  function paint(t, pixel) {
    const width = pixel ? effect.px || 96 : effect.ramp ? 200 : 300;
    const height = Math.round(width * (effect.h || 1));
    if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height });
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, width, height);
    g.setTransform(width, 0, 0, width, 0, 0);
    effect.draw(g, t);
    g.globalAlpha = 1;
    if (!pixel && !effect.ramp) return;
    const image = g.getImageData(0, 0, width, height);
    const px = image.data;
    for (let i = 0; i < px.length; i += 4) {
      let a = px[i + 3];
      if (!a) continue;
      if (effect.ramp) {
        const heat = a / 255;
        const at = effect.ramp.findLastIndex(([from]) => heat >= from);
        if (at < 0) {
          px[i + 3] = pixel ? 0 : (heat / effect.ramp[0][0]) * 200;
          for (let c = 0; c < 3; c++) px[i + c] = effect.ramp[0][c + 1];
          continue;
        }
        const here = effect.ramp[at];
        const next = effect.ramp[at + 1];
        const k = pixel || !next ? 0 : (heat - here[0]) / (next[0] - here[0]);
        for (let c = 1; c < 4; c++) px[i + c - 1] = next ? mix(here[c], next[c], k) : here[c];
        px[i + 3] = pixel ? 255 : Math.min(255, 200 + heat * 120);
      } else {
        a = a > 110 ? 255 : 0;
        const top = Math.max(px[i], px[i + 1], px[i + 2]) || 1;
        const k = (Math.ceil(top / 32) * 32) / top; // Helligkeit in Stufen, der Farbton bleibt
        for (let c = 0; c < 3; c++) px[i + c] = Math.min(255, px[i + c] * k);
        px[i + 3] = a;
      }
    }
    g.putImageData(image, 0, 0);
  }

  return {
    canvas,
    h: effect.h || 1,
    // Zeichnet, wenn ein neues Bild fällig ist, und meldet, ob sich etwas geändert hat
    update(item, still) {
      const pixel = item.pixel !== false;
      const now = Date.now();
      if (still) return paint(effect.seconds ? effect.seconds * 0.3 : 20, pixel), true;
      // Einmal-Effekte laufen ab dem Auslösen, ältere Auslöser sind vorbei
      const t = effect.seconds ? (now - (item.play || 0)) / 1000 : (now / 1000) % 3600;
      if (effect.seconds && (t < 0 || t >= effect.seconds)) {
        if (empty) return false;
        g.setTransform(1, 0, 0, 1, 0, 0);
        g.clearRect(0, 0, canvas.width, canvas.height);
        last = -1;
        return (empty = true);
      }
      const frame = Math.floor(now / (pixel ? 66 : 33));
      if (frame === last) return false;
      last = frame;
      empty = false;
      paint(t, pixel);
      return true;
    },
  };
}

// Explosionen und Konfetti bringen ihren Ton gleich mit
const START_SOUND = { explosion: "bumm", konfetti: "tusch", puff: "plopp" };
// Startwerte, damit die Beispiele gleich richtig sitzen
const START = {
  "2d": { feuer: { y: 0.5, size: 0.7, behind: true }, feuerwand: { y: -0.35, size: 1.5, follow: false }, rauch: { y: 0.55, size: 0.6, behind: true },
    glitzer: { y: 0.1, size: 1.2 }, herzen: { y: 0.4, size: 0.8 }, aura: { y: 0.05, size: 1.7, behind: true }, regen: { y: 0.45, size: 0.9 }, schnee: { size: 1.5, follow: false },
    explosion: { size: 1.6, follow: false }, konfetti: { y: 0.1, size: 1.8, follow: false }, puff: { size: 1.3, follow: false },
    partyhut: { y: 0.47, size: 0.36 }, brille: { y: 0.07, size: 0.48 }, tasse: { x: 0.34, y: -0.34, size: 0.26, follow: false } },
  "3d": {
    feuer: { y: 1.25, z: -0.2, size: 1.7 }, feuerwand: { anchor: "stage", y: -0.6, z: 1.2, size: 4 }, rauch: { y: 1.4, size: 1.3 }, glitzer: { z: 0.9, size: 2.6 },
    herzen: { y: 0.9, z: 0.7, size: 1.6 }, aura: { anchor: "chest", z: -0.8, size: 5 }, regen: { y: 1.5, z: 0.3, size: 2 }, schnee: { anchor: "stage", z: 1.2, size: 4 },
    explosion: { anchor: "stage", z: 1.2, size: 4 }, konfetti: { anchor: "stage", y: 0.7, z: 1.2, size: 4.5 }, puff: { anchor: "stage", z: 1.2, size: 3 },
    partyhut: { y: 1.15, size: 0.9 }, brille: { y: 0.23, z: 0.6, size: 0.75, front: true }, tasse: { anchor: "chest", x: 0.7, y: -0.1, z: 0.9, size: 0.6 } },
};

const builtinName = (file) => /^builtin\/(\w+)/.exec(file)?.[1];
export const soundOf = (file) => (START_SOUND[builtinName(file)] ? `builtin/${START_SOUND[builtinName(file)]}.wav` : "");
// Ein Gegenstand mit allen Werten, so wie er neu auf der Bühne liegt
export const startItem = (kind, file) => ({
  file, name: "", anchor: "head", x: 0, y: 0, z: 0, rx: 0, ry: 0, rz: 0, on: true, follow: true, behind: false, front: false, pixel: true, auto: false, sound: "", volume: 0.7, play: 0,
  ...(START[kind][builtinName(file)] || (kind === "3d" ? { y: 1, size: 0.8 } : { y: 0.3, size: 0.35 })),
});
// Was Zuschauer gerade ausgelöst haben. Der Server nummeriert ab 1001, damit es keinem eigenen Gegenstand in die Quere kommt.
export const viewerItems = (kind, state) => (state.viewerEffects || []).map(({ n, file, play }) => ({ ...startItem(kind, file), n, play }));
