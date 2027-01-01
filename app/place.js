// Platz des Avatars in der OBS-Szene. Gespeichert als [x, y, Größe, gespiegelt]:
// x = Mitte der Figur (0 links, 1 rechts), y = Abstand vom unteren Rand, Größe = Anteil der Bildhöhe.
export function createPlace() {
  const now = [0.5, 0, 1];
  let want = [0.5, 0, 1, 0];
  let first = true;
  return {
    set(list) {
      if (!list) return;
      want = list;
      if (first) list.slice(0, 3).forEach((v, i) => (now[i] = v));
      first = false;
    },
    // Quadrat in Pixeln, in dem die Figur steht. Es darf über den Rand ragen.
    update(dt) {
      const k = 1 - Math.exp(-dt * 16);
      for (let i = 0; i < 3; i++) now[i] += (want[i] - now[i]) * k;
      const size = now[2] * innerHeight;
      return { center: now[0] * innerWidth, bottom: now[1] * innerHeight, size, mirror: !!want[3] };
    },
  };
}
