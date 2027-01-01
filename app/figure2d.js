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

  const api = {
    active: false,

    show(id, images) {
      const key = id + Object.values(images || {}).join();
      if (key === current) return;
      current = key;
      api.active = id !== "builtin/comic";
      box.hidden = !api.active;
      svg.classList.toggle("figure-mode", api.active);
      box.replaceChildren();
      rig = null;
      for (const k of Object.keys(imgs)) delete imgs[k];
      for (const [slot, url] of Object.entries(images || {})) {
        if (slot === "rig") {
          loadRig(url, key);
          continue;
        }
        imgs[slot] = new Image();
        imgs[slot].alt = "";
        imgs[slot].src = url;
        box.append(imgs[slot]);
      }
    },

    // m: Regler aus dem Dashboard, jeweils 0 (aus) bis 2 (stark)
    // mood: Stimmung, mit eigenem Bild oder wenigstens mit passender Kopfhaltung
    // asleep: 0 wach bis 1 schläft, breath: ruhiges Atmen dabei
    update(v, ts, m, mood, asleep = 0, breath = 0) {
      const dt = Math.min((ts - last) / 1000 || 0, 0.1);
      last = ts;
      if (!api.active) return;
      // Ein- und Ausschalten bei verschiedenen Werten, damit das Bild nicht flackert
      // Stimme zählt direkt, damit auch I und U den Mund öffnen. Größer als sie ist jaw nur durch die Kamera.
      const mouth = Math.max(v.voice.v * 0.55, v.jaw.v > v.voice.v ? v.jaw.v : 0);
      talking = mouth > (talking ? 0.07 : 0.12);
      const blink = (blinkScale(v.blinkL.v) + blinkScale(v.blinkR.v)) / 2;
      closed = blink > (closed ? 0.4 : 0.65);
      const sleeping = asleep > 0.5 && !!imgs.afk;
      const own = imgs["mood_" + mood.name] && "mood_" + mood.name;
      const has = (end) => (own ? imgs[`${own}_${end}`] && `${own}_${end}` : imgs[end] && end);
      const slot = (sleeping && "afk") || (talking && closed && has("both")) || (talking && has("mouth")) || (closed && has("blink")) || own || "normal";
      if (rig) rig.draw(ts, talking, closed, m.bounce);
      for (const [k, img] of Object.entries(imgs)) img.classList.toggle("on", k === slot);

      // Beim Reden hüpfen und schwingen, danach weich auslaufen
      energy += ((talking ? 1 : 0) - energy) * (1 - Math.exp(-dt * (talking ? 14 : 5)));
      if (talking || energy > 0.02) phase += dt;
      else phase = 0;
      const hop = rig ? 0 : Math.abs(Math.sin(phase * 9)) * energy * m.bounce;
      const swing = Math.sin(phase * 5.5) * energy * m.sway;

      // Kopf folgen, auf Wunsch nur beim Reden
      const gate = m.talk_only ? energy : 1;
      const x = v.yaw.v * 14 * m.follow_x * gate + swing * 1.2;
      const pose = own || sleeping ? 0 : 1;
      const y = v.pitch.v * 12 * m.follow_y * gate - hop * 4 + mood.pitch * 25 * pose;
      const turn = v.roll.v * 30 * m.tilt * gate + swing * 3.5 + mood.roll * 50 * pose;
      const squash = (1 - hop) * energy * m.bounce * (rig ? 0 : 0.025) - breath * 0.012;
      box.style.transformOrigin = "50% 95%";
      box.style.transform = `translate(${x}%, ${y}%) rotate(${turn}deg) scale(${1 + squash}, ${1 - squash})`;
    },
  };
  return api;
}
