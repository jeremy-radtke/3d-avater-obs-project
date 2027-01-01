// Eigene 2D-Figur aus bis zu vier Bildern (normal, Mund offen, Augen zu, beides), Bildern für Stimmungen oder aus PNGTuber Plus.
import { blinkScale } from "./tracking.js";
import { createRig } from "./rig2d.js";

export function createFigure(box, svg) {
  const imgs = {};
  let current = "builtin/comic";
  let talking = false;
  let closed = false;
  let energy = 0; // 0 still, 1 redet
  let phase = 0;
  let last = 0;
  let rig = null;
  let shownSlot = null;
  let group = null; // Bilder der Stimmung, die gerade zu sehen ist
  let warmUntil = 0;
  let nextWarm = 0;

  async function loadRig(url, key) {
    try {
      const loaded = await createRig(await (await fetch(url)).json());
      if (key !== current) return;
      rig = loaded;
      box.replaceChildren(rig.canvas);
    } catch {
      // Dann bleibt das Standbild stehen
    }
  }

  // Animationen als eigene Kopie laden. Sonst teilt der Browser sie mit der Vorschau im Dashboard, und die läuft schon.
  let copies = [];
  async function load(img, url, key) {
    if (img.anim) {
      const blob = await (await fetch(url)).blob();
      if (key !== current) return;
      copies.push((url = URL.createObjectURL(blob)));
    }
    img.src = url;
    await img.decode();
  }

  const api = {
    active: false,
    pose: { transform: "", origin: "50% 95%" }, // dieselbe Bewegung bekommen die Gegenstände
    ready: Promise.resolve(),

    show(id, images) {
      const key = id + Object.values(images || {}).join();
      if (key === current) return;
      current = key;
      api.active = id !== "builtin/comic";
      box.hidden = !api.active;
      svg.classList.toggle("figure-mode", api.active);
      rig = null;
      shownSlot = group = null;
      for (const k of Object.keys(imgs)) delete imgs[k];
      const old = copies;
      copies = [];
      const loading = [];
      for (const [slot, url] of Object.entries(images || {})) {
        if (slot === "afk") continue; // zeigt afk.js
        if (slot === "rig") {
          loadRig(url, key);
          continue;
        }
        imgs[slot] = new Image();
        imgs[slot].alt = "";
        imgs[slot].anim = new URLSearchParams(url).get("anim");
        loading.push(load(imgs[slot], url, key));
      }
      // Alle auf einmal einsetzen, sonst starten die Animationen versetzt. So lange bleibt die alte Figur stehen.
      const list = Object.values(imgs);
      api.ready = Promise.allSettled(loading).then(() => {
        if (key === current && !rig) box.replaceChildren(...list);
        old.forEach((u) => URL.revokeObjectURL(u));
      });
    },

    // m: Regler aus dem Dashboard, jeweils 0 (aus) bis 2 (stark)
    // mood: Stimmung, mit eigenem Bild oder wenigstens mit passender Kopfhaltung
    // breath: ruhiges Atmen beim Schlafen
    update(v, ts, m, mood, breath = 0) {
      const dt = Math.min((ts - last) / 1000 || 0, 0.1);
      last = ts;
      if (!api.active) return;
      // Ein- und Ausschalten bei verschiedenen Werten, damit das Bild nicht flackert
      // Stimme zählt direkt, damit auch I und U den Mund öffnen. Größer als sie ist jaw nur durch die Kamera.
      const mouth = Math.max(v.voice.v * 0.55, v.jaw.v > v.voice.v ? v.jaw.v : 0);
      talking = mouth > (talking ? 0.07 : 0.12);
      const blink = (blinkScale(v.blinkL.v) + blinkScale(v.blinkR.v)) / 2;
      closed = blink > (closed ? 0.4 : 0.65);
      const own = imgs["mood_" + mood.name] && "mood_" + mood.name;
      const has = (end) => (own ? imgs[`${own}_${end}`] && `${own}_${end}` : imgs[end] && end);
      const slot = (talking && closed && has("both")) || (talking && has("mouth")) || (closed && has("blink")) || own || "normal";
      if (rig) rig.draw(ts, talking, closed, m.bounce);
      // Der Browser startet eine Animation erst, wenn sie gezeichnet wird. Damit Mund auf und Mund zu im Takt
      // bleiben, zeichnet er alle Bilder der Stimmung anfangs und dann jede Minute kurz mit, unsichtbar klein.
      const now = own || "normal";
      if (now !== group) {
        group = now;
        warmUntil = ts + 5000;
        nextWarm = ts + 60000;
      } else if (ts > nextWarm) {
        warmUntil = ts + 500;
        nextWarm = ts + 60000;
      }
      const mates = own ? [own, own + "_mouth", own + "_blink", own + "_both"] : ["normal", "mouth", "blink", "both"];
      for (const [k, img] of Object.entries(imgs)) {
        img.classList.toggle("on", k === slot);
        img.classList.toggle("warm", k !== slot && img.anim === "loop" && ts < warmUntil && mates.includes(k));
      }
      // Was nur einmal läuft, fängt bei jedem Zeigen von vorn an
      if (slot !== shownSlot) {
        const img = imgs[(shownSlot = slot)];
        if (img?.anim === "once") {
          const src = img.src;
          img.src = "";
          img.src = src;
        }
      }

      // Beim Reden hüpfen und schwingen, danach weich auslaufen
      energy += ((talking ? 1 : 0) - energy) * (1 - Math.exp(-dt * (talking ? 14 : 5)));
      if (talking || energy > 0.02) phase += dt;
      else phase = 0;
      const hop = rig ? 0 : Math.abs(Math.sin(phase * 9)) * energy * m.bounce;
      const swing = Math.sin(phase * 5.5) * energy * m.sway;

      // Kopf folgen, auf Wunsch nur beim Reden
      const gate = m.talk_only ? energy : 1;
      // Zittern und Schweben gibt es nur für einzelne Zustände, sie laufen auch ohne Reden
      const t = ts / 1000;
      const shake = m.shake || 0;
      const shakeX = (Math.sin(t * 47) + Math.sin(t * 71)) * 0.8 * shake;
      const shakeY = (Math.sin(t * 53) + Math.cos(t * 83)) * 0.6 * shake;
      const float = (Math.sin(t * 1.7) - 1) * 3 * (m.float || 0);
      const x = v.yaw.v * 14 * m.follow_x * gate + swing * 1.2 + shakeX;
      const pose = own ? 0 : 1;
      const y = v.pitch.v * 12 * m.follow_y * gate - hop * 4 + mood.pitch * 25 * pose + shakeY + float;
      const turn = v.roll.v * 30 * m.tilt * gate + swing * 3.5 + mood.roll * 50 * pose;
      const squash = (1 - hop) * energy * m.bounce * (rig ? 0 : 0.025) + breath * -0.022;
      box.style.transformOrigin = api.pose.origin;
      box.style.transform = api.pose.transform = `translate(${x}%, ${y}%) rotate(${turn}deg) scale(${1 + squash}, ${1 - squash})`;
    },
  };
  return api;
}
