// Erkennt A, E, I, O und U am Klang: LPC liefert die ersten beiden Resonanzen des Mundraums
// (Formanten F1 und F2), die nächste bekannte Lage gewinnt. Nur Rechnen auf dem aktuellen Ton.
const ORDER = 12;
const RATE = 11025; // darüber liegt nichts, was Vokale unterscheidet

// Übliche Lagen deutscher Vokale in Hz [F1, F2], je einmal für tiefe und hohe Stimmen
const PLACES = {
  aa: [[680, 1080], [700, 1250], [780, 1400], [900, 1550], [800, 1200]],
  ee: [[390, 2100], [360, 2450], [540, 1850], [450, 2450], [650, 2150]],
  ih: [[270, 2200], [240, 2500], [290, 2350], [330, 2750]],
  oh: [[400, 750], [380, 560], [530, 680], [550, 1000], [460, 880], [600, 950]],
  ou: [[290, 750], [320, 850], [260, 650]],
};
const VOWELS = ["aa", "ih", "ou", "ee", "oh"];

const bark = (f) => (26.81 * f) / (1960 + f) - 0.53;
const POINTS = Object.entries(PLACES).flatMap(([v, list]) => list.map(([a, b]) => [v, bark(a), bark(b)]));

// Auf rund 11 kHz herunterrechnen, vorher alles darüber wegfiltern
function createDecimator(rate) {
  const step = Math.max(1, Math.round(rate / RATE));
  const half = step * 8;
  const taps = Array.from({ length: half * 2 + 1 }, (_, i) => {
    const x = (i - half) / step;
    const sinc = i === half ? 1 : Math.sin(Math.PI * x * 0.9) / (Math.PI * x * 0.9);
    return sinc * (0.54 + 0.46 * Math.cos((Math.PI * (i - half)) / half));
  });
  const sum = taps.reduce((a, b) => a + b, 0);
  return {
    rate: rate / step,
    run(x) {
      const out = new Float64Array(Math.max(0, Math.floor((x.length - taps.length) / step) + 1));
      for (let i = 0; i < out.length; i++) {
        let s = 0;
        for (let k = 0; k < taps.length; k++) s += x[i * step + k] * taps[k];
        out[i] = s / sum;
      }
      return out;
    },
  };
}

// Stimmhaft? Vokale wiederholen sich im Takt der Stimme, Zischen und Tastaturklappern nicht.
function voicing(x, rate) {
  let best = 0;
  for (let lag = Math.floor(rate / 400); lag <= rate / 75; lag++) {
    let c = 0;
    let a = 0;
    let b = 0;
    for (let i = lag; i < x.length; i++) {
      c += x[i] * x[i - lag];
      a += x[i] * x[i];
      b += x[i - lag] * x[i - lag];
    }
    best = Math.max(best, c / Math.sqrt(a * b + 1e-20));
  }
  return best;
}

function lpc(x) {
  const n = x.length;
  const w = new Float64Array(n);
  for (let i = 1; i < n; i++) w[i] = (x[i] - 0.95 * x[i - 1]) * (0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (n - 1)));
  const r = [];
  for (let lag = 0; lag <= ORDER; lag++) {
    let s = 0;
    for (let i = lag; i < n; i++) s += w[i] * w[i - lag];
    r.push(s);
  }
  if (!(r[0] > 1e-12)) return null;
  r[0] *= 1 + 1e-6;
  let a = [1];
  let err = r[0];
  for (let m = 1; m <= ORDER; m++) {
    let k = 0;
    for (let j = 0; j < m; j++) k -= a[j] * r[m - j];
    k /= err;
    const next = [...a, 0];
    for (let j = 1; j <= m; j++) next[j] += k * a[m - j];
    a = next;
    err *= 1 - k * k;
    if (!(err > 0)) return null;
  }
  return a;
}

// Alle Nullstellen gleichzeitig annähern (Durand-Kerner)
function roots(a) {
  const n = a.length - 1;
  const re = [];
  const im = [];
  for (let i = 0; i < n; i++) {
    re.push(0.9 * Math.cos((2 * Math.PI * i) / n + 0.4));
    im.push(0.9 * Math.sin((2 * Math.PI * i) / n + 0.4));
  }
  for (let it = 0; it < 60; it++) {
    let move = 0;
    for (let i = 0; i < n; i++) {
      let pr = 1;
      let pi = 0;
      for (let k = 1; k <= n; k++) [pr, pi] = [pr * re[i] - pi * im[i] + a[k], pr * im[i] + pi * re[i]];
      let qr = 1;
      let qi = 0;
      for (let j = 0; j < n; j++) {
        if (j === i) continue;
        const dr = re[i] - re[j];
        const di = im[i] - im[j];
        [qr, qi] = [qr * dr - qi * di, qr * di + qi * dr];
      }
      const d = qr * qr + qi * qi + 1e-30;
      const sr = (pr * qr + pi * qi) / d;
      const si = (pi * qr - pr * qi) / d;
      re[i] -= sr;
      im[i] -= si;
      move = Math.max(move, Math.abs(sr) + Math.abs(si));
    }
    if (move < 1e-7) break;
  }
  return re.map((x, i) => [x, im[i]]);
}

function createVowels(rate) {
  const decimator = createDecimator(rate);
  // Liefert { aa, ih, ou, ee, oh } mit Summe 1 und f1/f2, oder null, wenn nichts sicher erkannt ist
  return function detect(samples) {
    const x = decimator.run(samples);
    if (voicing(x, decimator.rate) < 0.25) return null;
    const a = lpc(x);
    if (!a) return null;
    const formants = roots(a)
      .filter(([, im]) => im > 0)
      .map(([re, im]) => ({
        f: (Math.atan2(im, re) * decimator.rate) / (2 * Math.PI),
        width: (-Math.log(Math.hypot(re, im)) * decimator.rate) / Math.PI,
      }))
      .filter(({ f, width }) => f > 200 && f < 3500 && width < (f < 1000 ? 850 : 500))
      .sort((p, q) => p.f - q.f);
    if (!formants.length) return null;
    let [f1, f2] = formants.map(({ f }) => f);
    // Beim U ist die zweite Resonanz oft zu schwach. Bei I und E liegt dagegen immer eine deutliche um 2000 Hz
    if (f1 < 480 && !(f2 < 2900)) f2 = f1 * 2;
    if (!f2) return null;
    if (f1 > 1200) return null;
    const near = Object.fromEntries(VOWELS.map((v) => [v, Infinity]));
    for (const [v, b1, b2] of POINTS) near[v] = Math.min(near[v], (1.3 * (bark(f1) - b1)) ** 2 + (bark(f2) - b2) ** 2);
    if (Math.min(...Object.values(near)) > 4) return null; // liegt bei keinem Vokal
    const out = {};
    let sum = 0;
    for (const v of VOWELS) sum += out[v] = Math.exp(-near[v] * 2.5);
    for (const v of VOWELS) out[v] /= sum;
    return { ...out, f1, f2 };
  };
}

// Kurzform für mic.js: Anteile { a, e, i, o, u } oder null
let detector = null;
let detectorRate = 0;
export function vowelShares(samples, rate) {
  if (rate !== detectorRate) detector = createVowels((detectorRate = rate));
  const v = detector(samples);
  return v && { a: v.aa, e: v.ee, i: v.ih, o: v.oh, u: v.ou };
}
