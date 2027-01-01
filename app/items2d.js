// Gegenstände an 2D-Figuren: Bilder vor oder hinter der Figur.
// Werte in Anteilen der Figurbreite, Nullpunkt ist die Mitte der Figur.
export const itemUrl = (file) => (file.startsWith("builtin/") ? "items/" + file.slice(8) : "/api/item?file=" + encodeURIComponent(file));

export function createItems2d(wrap) {
  const layers = {};
  for (const key of ["back", "front", "fixedBack", "fixedFront"]) {
    layers[key] = document.createElement("div");
    layers[key].className = "items" + (/back/i.test(key) ? " behind" : "");
    wrap.append(layers[key]);
  }
  const shown = new Map(); // Nummer: Bild

  return {
    set(list) {
      for (const [n, img] of shown) {
        if (list.some((i) => i.n === n)) continue;
        img.remove();
        shown.delete(n);
      }
      for (const item of list) {
        let img = shown.get(item.n);
        if (!img) {
          img = new Image();
          img.alt = "";
          img.draggable = false;
          shown.set(item.n, img);
        }
        if (img.dataset.file !== item.file) {
          img.dataset.file = item.file;
          img.src = itemUrl(item.file);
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
      for (const [key, el] of Object.entries(layers)) {
        el.style.opacity = opacity;
        if (key.startsWith("fixed")) continue;
        el.style.transformOrigin = pose.origin;
        el.style.transform = pose.transform;
      }
    },
  };
}
