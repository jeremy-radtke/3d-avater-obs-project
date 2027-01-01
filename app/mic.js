import { vowelShares } from "./vowels.js";

// Gespeichertes Gerät in einer Geräteliste finden: erst nach ID, dann nach Name, denn IDs können sich ändern
export const findDevice = (list, kind, saved) =>
  saved?.id ? list.find((d) => d.kind === kind && d.deviceId === saved.id) || list.find((d) => d.kind === kind && d.label && d.label === saved.label) : undefined;

// Öffnet Kamera ("video") oder Mikrofon ("audio"). saved ist {id, label} oder leer für den Standard des Systems.
// missing heißt: Das gewählte Gerät ist nicht da, der Standard läuft.
export async function openDevice(type, options, saved) {
  const open = (id) => navigator.mediaDevices.getUserMedia({ [type]: id ? { ...options, deviceId: { exact: id } } : options });
  if (!saved?.id) return { stream: await open(), missing: false };
  try {
    return { stream: await open(saved.id), missing: false };
  } catch (err) {
    if (err?.name === "NotAllowedError") throw err;
  }
  // Nach Namen suchen geht erst, wenn schon etwas erlaubt und offen ist
  const stream = await open();
  const found = findDevice(await navigator.mediaDevices.enumerateDevices(), type + "input", { ...saved, id: "-" });
  if (!found) return { stream, missing: true };
  if (stream.getTracks()[0].getSettings().deviceId === found.deviceId) return { stream, missing: false };
  stream.getTracks().forEach((t) => t.stop()); // nie zwei gleichzeitig offen
  try {
    return { stream: await open(found.deviceId), missing: false };
  } catch {
    return { stream: await open(), missing: true };
  }
}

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
    get open() {
      return open;
    },
    vowels,
    // Liefert true, wenn das gewählte Mikrofon fehlt und der Standard läuft
    async start(saved) {
      if (stream) return false;
      const { stream: s, missing } = await openDevice("audio", { echoCancellation: false, noiseSuppression: true, autoGainControl: false }, saved);
      stream = s;
      audio = new (window.AudioContext || window.webkitAudioContext)();
      analyser = audio.createAnalyser();
      analyser.fftSize = 2048;
      buffer = new Float32Array(analyser.fftSize);
      audio.createMediaStreamSource(s).connect(analyser);
      // Mikrofon abgezogen: beim nächsten Abgleich neu starten
      s.getAudioTracks()[0].onended = () => s === stream && this.stop();
      wake();
      return missing;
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
