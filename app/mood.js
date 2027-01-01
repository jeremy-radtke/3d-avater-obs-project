// Stimmungen für 2D und 3D. Alles wird weich überblendet.
// expr: Ausdrücke im 3D-Modell. Kopfhaltung wirkt auch, wenn ein Modell den Ausdruck nicht kann.
const MOODS = {
  neutral: {},
  happy: { expr: { happy: 0.85 }, smile: 1, browUp: 0.4, pitch: -0.05 },
  angry: { expr: { angry: 1 }, smile: -0.6, browDownL: 2, browDownR: 2, pitch: 0.08 },
  sad: { expr: { sad: 1 }, smile: -1, browIn: 1, pitch: 0.16, roll: 0.05 },
  relaxed: { expr: { relaxed: 0.9 }, smile: 0.6, lidL: 0.4, lidR: 0.4, roll: -0.06 },
  surprised: { expr: { surprised: 1 }, browIn: 1, browUp: 1, jaw: 0.35, pitch: -0.08 },
  tired: { expr: { relaxed: 0.3 }, smile: -0.2, lidL: 0.6, lidR: 0.6, pitch: 0.16, roll: 0.1 },
  wink: { expr: { happy: 0.4 }, smile: 0.8, lidR: 1, roll: 0.12 },
  skeptical: { expr: { angry: 0.4 }, smile: -0.3, browDownL: 1.6, browUpR: 1.3, lidL: 0.35, roll: 0.14 },
  shocked: { expr: { surprised: 1, sad: 0.3 }, smile: -0.3, browIn: 1, browUp: 1, jaw: 0.8, small: 1, pitch: -0.14 },
};
const PARAMS = ["smile", "browIn", "browUp", "browUpR", "browDownL", "browDownR", "jaw", "lidL", "lidR", "small", "pitch", "roll"];
const EXPRS = ["happy", "angry", "sad", "relaxed", "surprised"];

export function createMood() {
  const now = { name: "neutral", on: 0, expr: Object.fromEntries(EXPRS.map((e) => [e, 0])) };
  for (const p of PARAMS) now[p] = 0;
  return {
    now,
    set(name) {
      if (name in MOODS || /^x\d+$/.test(name)) now.name = name; // x1 bis x20 sind freie Zustände eigener Figuren
    },
    update(dt) {
      const want = MOODS[now.name] || {};
      const k = 1 - Math.exp(-dt * 10);
      now.on += ((now.name === "neutral" ? 0 : 1) - now.on) * k;
      for (const p of PARAMS) now[p] += ((want[p] || 0) - now[p]) * k;
      for (const e of EXPRS) now.expr[e] += ((want.expr?.[e] || 0) - now.expr[e]) * k;
      return now;
    },
  };
}
