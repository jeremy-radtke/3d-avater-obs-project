// Erkennt A, E, I, O und U am Klang. Dazu wird aus dem Ton die Form des Mundraums geschätzt (LPC),
// deren erste zwei Resonanzen (Formanten) den Vokal verraten. Die Stimmhöhe stört dabei kaum.
const RATE = 11000; // mehr braucht es für Vokale nicht
const ORDER = 12;

// Mittlere Formanten in Hz, jeweils tiefe und hohe Stimme
const VOWELS = {
  a: [[730, 1250], [900, 1500], [1050, 1550]],
  e: [[400, 2050], [450, 2400], [520, 1900]],
  i: [[290, 2150], [320, 2550], [290, 3000]],
  o: [[400, 780], [470, 900], [560, 1000]],
  u: [[310, 780], [330, 870]],
};
const COS = Array.from({ length: 128 }, (_, k) => {
  const w = (2 * Math.PI * (150 + k * 25)) / RATE; // 150 bis 3325 Hz
  return Array.from({ length: ORDER + 1 }, (_, n) => [Math.cos(w * n), Math.sin(w * n)]);
});

export function formants(samples, rate) {
  // Herunterrechnen mit Mittelwert, damit hohe Töne nicht stören
  const step = rate / RATE;
  const n = Math.floor(samples.length / step);
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const from = Math.floor(i * step);
    const to = Math.max(from + 1, Math.floor((i + 1) * step));
    for (let k = from; k < to; k++) x[i] += samples[k] / (to - from);
  }
  for (let i = n - 1; i > 0; i--) x[i] = (x[i] - 0.95 * x[i - 1]) * (0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (n - 1)));
  x[0] = 0;
  const r = new Float64Array(ORDER + 1);
  for (let lag = 0; lag <= ORDER; lag++) for (let i = lag; i < n; i++) r[lag] += x[i] * x[i - lag];
  if (r[0] < 1e-9) return null;
  // Levinson-Durbin
  let a = [1];
  let err = r[0] * 1.0001;
  for (let i = 1; i <= ORDER; i++) {
    let acc = r[i];
    for (let j = 1; j < i; j++) acc += a[j] * r[i - j];
    const k = -acc / err;
    const next = a.slice();
    for (let j = 1; j < i; j++) next[j] = a[j] + k * a[i - j];
    next[i] = k;
    a = next;
    err *= 1 - k * k;
  }
  const gain = COS.map((row) => {
    let re = 0;
    let im = 0;
    for (let k = 0; k <= ORDER; k++) {
      re += a[k] * row[k][0];
      im += a[k] * row[k][1];
    }
    return -Math.log(re * re + im * im);
  });
  const peaks = [];
  for (let k = 1; k < gain.length - 1; k++) if (gain[k] > gain[k - 1] && gain[k] >= gain[k + 1]) peaks.push(150 + k * 25);
  return peaks;
}

// Anteile { a, e, i, o, u } mit Summe 1, oder null, wenn kein Vokal klar zu hören ist
export function vowelShares(samples, rate) {
  const peaks = formants(samples, rate);
  if (!peaks) return null;
  const f1 = peaks.find((f) => f >= 220 && f <= 1050);
  const f2 = f1 && peaks.find((f) => f > f1 + 150 && f <= 3150);
  if (!f2) return null;
  const out = {};
  let sum = 0;
  let best = Infinity;
  for (const [v, spots] of Object.entries(VOWELS)) {
    const d = Math.min(...spots.map(([c1, c2]) => Math.hypot(Math.log(f1 / c1) / 0.2, Math.log(f2 / c2) / 0.16)));
    best = Math.min(best, d);
    sum += out[v] = Math.exp(-d * d * 0.5);
  }
  if (best > 2.2) return null;
  for (const v in out) out[v] /= sum;
  return out;
}
