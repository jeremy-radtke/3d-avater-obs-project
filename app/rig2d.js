// Zeigt Avatare aus PNGTuber Plus (.save): bewegte Ebenen aus einzelnen PNGs.
// Bewegungsregeln nach dem gemeinfreien Original: github.com/kaiakairos/PNGTuber-Plus
import { t } from "./lang.js";
const MAX_LAYERS = 200;
const num = (v, fallback = 0) => (Number.isFinite(Number(v)) && v !== null ? Number(v) : fallback);
const vec = (v) => {
  const m = /Vector2i?\(\s*([-\d.e]+)\s*,\s*([-\d.e]+)\s*\)/.exec(String(v));
  return m ? [num(m[1]), num(m[2])] : [0, 0];
};

// Liest eine .save-Datei und behält nur, was gebraucht wird
export function parseSave(text) {
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error(t("Das ist keine PNGTuber-Plus-Datei."));
  }
  const layers = Object.values(raw || {}).filter((s) => s && s.type === "sprite" && typeof s.imageData === "string");
  if (!layers.length) throw new Error(t("In der Datei sind keine eingebetteten Bilder. Den Avatar in PNGTuber Plus neu speichern."));
  if (layers.length > MAX_LAYERS) throw new Error(t("Der Avatar hat zu viele Ebenen."));
  return {
    format: "pngtuber-plus",
    layers: layers
      // Das erste Kostüm
      .filter((s) => /^\[?\s*1/.test(String(s.costumeLayers ?? "1")))
      .map((s) => ({
        id: num(s.identification), parent: s.parentId === null || s.parentId === undefined ? null : num(s.parentId),
        image: s.imageData.replace(/[^A-Za-z0-9+/=]/g, ""),
        pos: vec(s.pos), offset: vec(s.offset), z: num(s.zindex), drag: num(s.drag),
        wobble: [num(s.xFrq), num(s.xAmp), num(s.yFrq), num(s.yAmp)],
        turn: num(s.rotDrag), turnMin: num(s.rLimitMin, -180), turnMax: num(s.rLimitMax, 180), stretch: num(s.stretchAmount),
        talk: num(s.showTalk), blink: num(s.showBlink), still: !!s.ignoreBounce,
        frames: Math.max(1, Math.round(num(s.frames, 1))), fps: num(s.animSpeed),
      })),
  };
}

const visible = (l, talking, closed) =>
  (l.talk === 0 || (l.talk === 1) === !talking) && (l.blink === 0 || (l.blink === 1) === !closed);

export async function createRig(data) {
  const nodes = await Promise.all(data.layers.map(async (l) => {
    const img = new Image();
    img.src = "data:image/png;base64," + l.image;
    await img.decode().catch(() => {
      throw new Error(t("Ein Bild in der Datei ist beschädigt."));
    });
    return { ...l, img, w: img.width / l.frames, h: img.height, at: null, rot: 0, sx: 1, sy: 1 };
  }));
  const byId = new Map(nodes.map((n) => [n.id, n]));
  // Eltern vor Kindern berechnen, Kreise und fehlende Eltern abfangen
  const order = [];
  const seen = new Set();
  const visit = (n) => {
    if (seen.has(n)) return;
    seen.add(n);
    const p = n.parent === null ? null : byId.get(n.parent);
    if (p && p !== n) {
      visit(p);
      n.up = order.includes(p) ? p : null;
    }
    order.push(n);
  };
  nodes.forEach(visit);
  const drawOrder = [...order].sort((a, b) => a.z - b.z);

  let tick = 0;
  let jump = 0;
  let speed = 0;
  let wasTalking = false;

  // Ein Schritt entspricht einem Bild bei 60 Bildern pro Sekunde
  function step(talking, bounce) {
    tick++;
    if (talking && !wasTalking && jump === 0) speed = -250 * bounce;
    wasTalking = talking;
    const before = jump;
    speed += 1000 / 60;
    jump = Math.min(0, jump + speed / 60);
    if (jump === 0) speed = 0;
    for (const n of order) {
      const m = n.up ? n.up.m : [1, 0, 0, 1, 0, jump];
      const x = n.pos[0] + Math.sin(tick * n.wobble[0]) * n.wobble[1];
      const y = n.pos[1] + Math.sin(tick * n.wobble[2]) * n.wobble[3];
      const gx = m[0] * x + m[2] * y + m[4];
      const gy = m[1] * x + m[3] * y + m[5];
      if (!n.at) n.at = [gx, gy];
      let old = n.at[1];
      if (n.still) old += jump - before;
      const k = n.drag > 1 ? 1 / n.drag : 1;
      n.at = [n.at[0] + (gx - n.at[0]) * k, n.at[1] + (gy - n.at[1]) * k];
      const moved = old - n.at[1];
      const want = Math.min(n.turnMax, Math.max(n.turnMin, moved * n.turn)) * (Math.PI / 180);
      n.rot += (want - n.rot) * 0.25;
      const s = moved * n.stretch * 0.01;
      n.sx += (1 - s - n.sx) * 0.5;
      n.sy += (1 + s - n.sy) * 0.5;
      const c = Math.cos(n.rot);
      const d = Math.sin(n.rot);
      n.m = [
        (m[0] * c + m[2] * d) * n.sx, (m[1] * c + m[3] * d) * n.sx,
        (m[2] * c - m[0] * d) * n.sy, (m[3] * c - m[1] * d) * n.sy, n.at[0], n.at[1],
      ];
    }
  }
  step(false, 1);

  // Bildausschnitt: alle Ebenen plus etwas Luft zum Wackeln
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const n of order) {
    const cx = n.m[4] + n.offset[0];
    const cy = n.m[5] + n.offset[1];
    x0 = Math.min(x0, cx - n.w / 2);
    x1 = Math.max(x1, cx + n.w / 2);
    y0 = Math.min(y0, cy - n.h / 2);
    y1 = Math.max(y1, cy + n.h / 2);
  }
  const size = Math.max(x1 - x0, y1 - y0) * 1.12;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = Math.min(1400, Math.max(300, Math.round(size)));
  const scale = canvas.width / size;
  const ctx = canvas.getContext("2d");
  let last = null;

  return {
    canvas,
    draw(ts, talking, closed, bounce = 1) {
      const steps = last === null ? 0 : Math.min(6, Math.max(0, Math.round(((ts - last) * 60) / 1000)));
      if (steps || last === null) last = ts;
      for (let i = 0; i < steps; i++) step(talking, bounce);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      for (const n of drawOrder) {
        if (!visible(n, talking, closed)) continue;
        ctx.setTransform(scale, 0, 0, scale, canvas.width / 2 - ((x0 + x1) / 2) * scale, canvas.height - (y1 + size * 0.02) * scale);
        ctx.transform(...n.m);
        const frame = n.fps > 0 ? Math.floor((tick / 60) * n.fps) % n.frames : 0;
        ctx.drawImage(n.img, frame * n.w, 0, n.w, n.h, n.offset[0] - n.w / 2, n.offset[1] - n.h / 2, n.w, n.h);
      }
    },
  };
}
