// Spielt Töne zu Gegenständen ab. Der Server sagt genau einer Seite Bescheid, damit nichts doppelt läuft.
const files = new Map(); // Datei: Adresse im Speicher
const playing = new Map(); // Gegenstand: laufender Ton

// Erst ganz laden: Safari spielt direkt vom Server nur, wenn der einzelne Abschnitte liefern kann
async function source(file) {
  if (!files.has(file)) {
    const res = await fetch(file.startsWith("builtin/") ? "items/" + file.slice(8) : "/api/item?file=" + encodeURIComponent(file));
    if (!res.ok) throw new Error(file);
    files.set(file, URL.createObjectURL(await res.blob()));
  }
  return files.get(file);
}
function stop(key) {
  const audio = playing.get(key);
  playing.delete(key);
  if (audio) audio.pause();
}
export function silence() {
  for (const key of [...playing.keys()]) stop(key);
}
export function playSounds(list, failed = () => {}) {
  for (const { key, file, volume, stop: end } of list || []) {
    stop(key);
    if (!end) start(key, file, volume).catch(failed);
  }
}
async function start(key, file, volume) {
  const audio = new Audio();
  const current = () => playing.get(key) === audio; // sonst inzwischen gestoppt oder neu gestartet
  playing.set(key, audio);
  try {
    audio.src = await source(file);
    if (!current()) return;
    audio.volume = volume;
    audio.onended = () => current() && playing.delete(key);
    await audio.play();
  } catch (err) {
    if (!current()) return;
    playing.delete(key);
    throw err;
  }
}
