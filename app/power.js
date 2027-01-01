// Wie viel Rechenleistung der Avatar nutzen darf, einstellbar im Dashboard.
// Zahlen sind Höchstwerte pro Sekunde, 0 heißt ohne Grenze.
// watched gilt fürs Avatar-Fenster, solange OBS verbunden ist: Zu sehen ist dann ja nur OBS.
const LEVELS = {
  low: { obs: 30, window: 30, watched: 10, face: 15, hands: 8, ratio: 1 },
  normal: { obs: 60, window: 60, watched: 20, face: 30, hands: 15, ratio: 1.5 },
  high: { obs: 0, window: 0, watched: 60, face: 0, hands: 30, ratio: 2 },
};
export const power = { ...LEVELS.normal, draw: 60 };

export function setPower(level, obs, watched) {
  Object.assign(power, LEVELS[level] || LEVELS.normal);
  power.draw = obs ? power.obs : watched ? power.watched : power.window;
  if (obs || watched) power.ratio = 1;
}

// Lässt höchstens rate Durchgänge pro Sekunde zu. Etwas Spielraum, weil Bilder nie ganz genau kommen.
export function createGate() {
  let next = 0;
  return (ts, rate) => {
    if (!rate) return true;
    if (ts < next - 4) return false;
    const step = 1000 / rate;
    next = ts > next + step ? ts + step : next + step;
    return true;
  };
}

// Zählt, wie oft pro Sekunde wirklich etwas passiert, für die Messwerte
export function createMeter() {
  let count = 0;
  let since = 0;
  const m = {
    rate: 0,
    hit(ts) {
      count++;
      if (ts - since < 1000) return;
      m.rate = Math.round((count * 1000) / (ts - since));
      count = 0;
      since = ts;
    },
  };
  return m;
}
