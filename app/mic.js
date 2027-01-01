// Lautstärke vom Mikrofon als Mundbewegung. Der Ton wird nur gemessen, nie aufgenommen oder gesendet.
export function createMic() {
  let stream = null;
  let audio = null;
  let analyser = null;
  let buffer = null;
  let open = 0;
  let db = -100;
  let last = 0;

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
    async start() {
      if (stream) return;
      const s = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: true, autoGainControl: false },
      });
      stream = s;
      audio = new (window.AudioContext || window.webkitAudioContext)();
      analyser = audio.createAnalyser();
      analyser.fftSize = 1024;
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
    },
    // Liefert 0 (zu) bis 1 (weit offen). threshold in dB, darunter bleibt der Mund zu.
    read(ts, threshold) {
      if (!analyser) return 0;
      const dt = Math.min((ts - last) / 1000 || 0, 0.1);
      last = ts;
      analyser.getFloatTimeDomainData(buffer);
      let sum = 0;
      for (const v of buffer) sum += v * v;
      db = Math.max(-100, 10 * Math.log10(sum / buffer.length + 1e-10));
      const want = db < threshold ? 0 : Math.min(1, 0.25 + (db - threshold) / 24);
      // Schnell auf, etwas langsamer zu
      open += (want - open) * (1 - Math.exp(-dt * (want > open ? 35 : 14)));
      return open;
    },
  };
}
