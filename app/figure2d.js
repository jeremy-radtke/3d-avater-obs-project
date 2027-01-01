// Eigene 2D-Figur aus bis zu vier Bildern (normal, Mund offen, Augen zu, beides) oder aus PNGTuber Plus.
import { blinkScale } from "./tracking.js";
import { createRig } from "./rig2d.js";

export function createFigure(box, svg) {
  const imgs = {};
  let current = "builtin/comic";
  let talking = false;
  let closed = false;
  let bounce = 0;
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

    update(v, ts) {
      const dt = Math.min((ts - last) / 1000 || 0, 0.1);
      last = ts;
      if (!api.active) return;
      // Ein- und Ausschalten bei verschiedenen Werten, damit das Bild nicht flackert
      talking = v.jaw.v > (talking ? 0.06 : 0.12);
      const blink = (blinkScale(v.blinkL.v) + blinkScale(v.blinkR.v)) / 2;
      closed = blink > (closed ? 0.4 : 0.65);
      const slot = (talking && closed && imgs.both && "both") || (talking && imgs.mouth && "mouth") || (closed && imgs.blink && "blink") || "normal";
      if (rig) rig.draw(ts, talking, closed);
      for (const [k, img] of Object.entries(imgs)) img.classList.toggle("on", k === slot);

      bounce += ((talking ? 1 : 0) - bounce) * (1 - Math.exp(-dt * 12));
      const x = v.yaw.v * 12;
      const y = v.pitch.v * 10 - (rig ? 0 : bounce * 1.5);
      const squash = 1 - Math.min(Math.abs(v.yaw.v), 0.6) * 0.12;
      box.style.transformOrigin = "50% 95%";
      box.style.transform = `translate(${x}%, ${y}%) rotate(${v.roll.v * 30}deg) scaleX(${squash})`;
    },
  };
  return api;
}
