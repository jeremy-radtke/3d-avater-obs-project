import { vowelShares } from "./vowels.js";

// Lautstärke und Vokale vom Mikrofon als Mundbewegung. Der Ton wird nur gemessen, nie aufgenommen oder gesendet.
export function createMic() {
  let stream = null;
  let audio = null;
  let analyser = null;
  let buffer = null;
  let open = 0;
  let db = -100;
  let last = 0;
  let peak = -100; // lautester Ton gerade eben
  // Anteile der Vokale, geglättet. Was zu 1 fehlt, ist „unklar“.
  const vowels = { a: 0, e: 0, i: 0, o: 0, u: 0 };

  // Browser halten Ton ohne Klick manchmal an
  const wake = () => audio && audio.state === "suspended" && audio.resume();
  addEventListener("pointerdown", wake);
  addEventListener("keydown", wake);

  return {
    get on() {
      return !!stream;
    },
    get db() {
      return db;
    },
    vowels,
    async start() {
      if (stream) return;
      const s = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: true, autoGainControl: false },
      });
      stream = s;
      audio = new (window.AudioContext || window.webkitAudioContext)();
      analyser = audio.createAnalyser();
      analyser.fftSize = 2048;
      buffer = new Float32Array(analyser.fftSize);
      audio.createMediaStreamSource(s).connect(analyser);
      // Mikrofon abgezogen: beim nächsten Abgleich neu starten
      s.getAudioTracks()[0].onended = () => this.stop();
      wake();
    },
    stop() {
      stream?.getTracks().forEach((t) => t.stop());
      audio?.close();
      stream = audio = analyser = null;
      open = 0;
      db = -100;
      for (const v in vowels) vowels[v] = 0;
    },
    // Liefert 0 (zu) bis 1 (weit offen). threshold in dB, darunter bleibt der Mund zu.
    read(ts, threshold) {
      if (!analyser) return 0;
      const dt = Math.min((ts - last) / 1000 || 0, 0.1);
      last = ts;
      analyser.getFloatTimeDomainData(buffer);
      let sum = 0;
      // Nur die letzten rund 20 ms, sonst verschwimmen die Silben
      const from = buffer.length / 2;
      for (let i = from; i < buffer.length; i++) sum += buffer[i] * buffer[i];
      db = Math.max(-100, 10 * Math.log10(sum / from + 1e-10));
      // Zwischen zwei Silben wird es kurz leiser. Der Mund folgt deshalb dem Abstand zur lautesten Stelle
      // gerade eben, nicht nur der Schwelle. Sonst bliebe er einen ganzen Satz lang offen.
      peak = Math.max(db, peak - dt * 25);
      const syllable = Math.max(0, Math.min(1, (db - peak + 6) / 4.2));
      const want = db < threshold ? 0 : syllable * Math.min(1, 0.6 + (db - threshold) / 48);
      const heard = db < threshold ? null : vowelShares(buffer, audio.sampleRate);
      for (const v in vowels) vowels[v] += ((heard?.[v] || 0) - vowels[v]) * (1 - Math.exp(-dt * 18));
      // Schnell auf, etwas weicher zu
      open += (want - open) * (1 - Math.exp(-dt * (want > open ? 40 : 26)));
      return open;
    },
  };
}
