// Gegenstände an 2D-Figuren: Bilder, GIFs und Effekte vor oder hinter der Figur.
// Werte in Anteilen der Figurbreite, Nullpunkt ist die Mitte der Figur.
import { createEffect, effectOf } from "./effects.js";

export const itemUrl = (file) => (file.startsWith("builtin/") ? "items/" + file.slice(8) : "/api/item?file=" + encodeURIComponent(file));

export const sharp = (w, h) => Math.max(w, h) <= 200;

export function createItems2d(wrap) {
  const layers = {};
  for (const key of ["back", "front", "fixedBack", "fixedFront"]) {
    layers[key] = document.createElement("div");
    layers[key].className = "items" + (/back/i.test(key) ? " behind" : "");
    wrap.append(layers[key]);
  }
  const shown = new Map(); // Nummer: Bild oder Zeichenfläche
  const effects = new Map(); // Nummer: { effect, item }
  const drop = (n) => {
    shown.get(n)?.remove();
    shown.delete(n);
    effects.delete(n);
  };

  return {
    set(list) {
      list = list.filter((i) => i.file !== i.sound); // reine Töne haben kein Bild
      for (const [n, img] of shown) if (!list.some((i) => i.n === n && i.file === img.dataset.file)) drop(n);
      for (const item of list) {
        let img = shown.get(item.n);
        if (!img) {
          if (effectOf(item.file)) {
            const effect = createEffect(item.file);
            effects.set(item.n, { effect });
            img = effect.canvas;
          } else if (/\.fx$/.test(item.file)) continue;
          else {
            img = new Image();
            img.alt = "";
            img.draggable = false;
            // Kleine Pixelbilder scharf vergrößern
            img.onload = () => (img.style.imageRendering = sharp(img.naturalWidth, img.naturalHeight) ? "pixelated" : "");
            img.src = itemUrl(item.file);
          }
          img.dataset.file = item.file;
          shown.set(item.n, img);
        }
        if (effects.has(item.n)) {
          effects.get(item.n).item = item;
          img.style.imageRendering = item.pixel ? "pixelated" : "";
        }
        const layer = layers[item.follow ? (item.behind ? "back" : "front") : item.behind ? "fixedBack" : "fixedFront"];
        if (img.parentNode !== layer) layer.append(img);
        Object.assign(img.style, {
          left: 50 + item.x * 100 + "%",
          width: item.size * 100 + "%",
          // top bezieht sich auf die Höhe, deshalb über die Breite gerechnet
          marginTop: -item.y * 100 + "%",
          transform: `translate(-50%, -50%) rotate(${item.rz}deg) scale(${item.on ? 1 : 0})`,
          opacity: item.on ? 1 : 0,
        });
      }
    },
    // pose: dieselbe Bewegung wie Kopf oder Figur
    update(pose, opacity) {
      for (const { effect, item } of effects.values()) if (item.on) effect.update(item);
      for (const [key, el] of Object.entries(layers)) {
        el.style.opacity = opacity;
        if (key.startsWith("fixed")) continue;
        el.style.transformOrigin = pose.origin;
        el.style.transform = pose.transform;
      }
    },
  };
}
