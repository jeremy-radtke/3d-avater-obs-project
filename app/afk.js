// AFK: erkennen, ob jemand da ist, und den Avatar schlafen lassen.
import { post } from "./link.js";

// ---------- Erkennen (nur im Avatar-Fenster, OBS hat keine Kamera) ----------

const FACE_BACK = 0.4; // Sekunden, ein kurzer Fehlalarm der Erkennung weckt nicht
const VOICE_BACK = 0.35; // so viel Sprache muss zusammenkommen, ein Huster reicht nicht
const QUIET = 4; // von Hand eingeschaltet: erst nach so viel Ruhe weckt Reden, sonst stört das „Bin gleich wieder da“

export function createWatch(tracker) {
  let was = null;
  let gone = 0; // Sekunden ohne Gesicht und Stimme
  let face = 0;
  let voice = 0;
  let quiet = 0;
  let moves = []; // wann der Mund zuletzt aufging, nur ohne Mikrofon wichtig
  let open = false;
  let last = 0;
  let asked = 0;
  let armed = false;

  function ask(on, ts) {
    if (ts - asked < 1000) return;
    asked = ts;
    post("/api/command", { afk: on }).catch(() => {});
  }

  return function watch(ts, settings, afk) {
    const dt = Math.min((ts - last) / 1000, 0.5); // nach dem Ruhezustand nicht gleich einschlafen
    last = ts;
    if (afk !== was) {
      was = afk;
      gone = face = voice = quiet = 0;
      moves = [];
    }
    if (!tracker.running || (!tracker.camera && !tracker.micOn)) return (gone = 0);

    face = tracker.faceSeen ? face + dt : 0;
    if (tracker.micOn) {
      voice = Math.min(1, Math.max(0, voice + (tracker.speaking ? dt : -dt * 0.35)));
    } else {
      // Ohne Mikrofon gilt ein Mund, der mehrmals kurz hintereinander aufgeht, als Reden
      const jaw = tracker.faceSeen ? tracker.values.jaw.v : 0;
      if (!open && jaw > 0.25) moves.push(ts);
      open = jaw > (open ? 0.12 : 0.25);
      moves = moves.filter((t) => ts - t < 2500);
      voice = moves.length >= 3 ? 1 : 0;
    }
    const talks = voice >= VOICE_BACK;
    quiet = tracker.speaking || open ? 0 : quiet + dt;
    gone = talks || face >= FACE_BACK ? 0 : gone + dt;

    if (afk === "auto" && gone === 0) ask(false, ts);
    if (afk === "manual") {
      if (!armed) {
        voice = 0;
        moves = [];
        armed = quiet >= QUIET;
      } else if (talks) ask(false, ts);
    } else armed = false;
    if (!afk && settings.afk_auto && gone >= settings.afk_after) ask(true, ts);
  };
}

// ---------- Schlafen (Avatar-Fenster und OBS) ----------

const WAKE = 0.9; // Sekunden, kurzes Aufschrecken

export function createSleep() {
  let on = false;
  let waking = 1;
  let clock = 0;
  const calm = {};
  const api = {
    level: 0, // 0 wach, 1 schläft
    breath: 0,
    set(afk) {
      if (on && !afk) waking = 0;
      on = !!afk;
    },
    get on() {
      return on;
    },
    // Werte aus dem Gesicht ausblenden und die Augen schließen
    values(v) {
      const awake = 1 - api.level;
      for (const k in v) (calm[k] ??= { v: 0 }).v = v[k].v * awake + (/^blink/.test(k) ? api.level : 0);
      return calm;
    },
    // Kopf sinkt und atmet ruhig, beim Aufwachen geht er kurz hoch
    update(dt, mood) {
      clock += dt;
      api.level += ((on ? 1 : 0) - api.level) * (1 - Math.exp(-dt * (on ? 2.2 : 9)));
      if (api.level < 0.002 && !on) api.level = 0;
      waking = Math.min(1, waking + dt / WAKE);
      const up = Math.sin(waking * Math.PI);
      const s = api.level;
      api.breath = Math.sin(clock * 1.5) * s;
      if (!s && waking === 1) return mood;
      return {
        ...mood,
        lidL: Math.max(mood.lidL, s),
        lidR: Math.max(mood.lidR, s),
        browIn: Math.max(mood.browIn, up * 0.8),
        browUp: Math.max(mood.browUp, up * 0.9),
        pitch: mood.pitch + 0.3 * s + 0.05 * api.breath - 0.13 * up * (1 - s),
        roll: mood.roll + 0.08 * s,
      };
    },
  };
  return api;
}

// Kleines „Zzz“ neben dem Kopf. Als SVG wächst es mit dem Avatar mit.
export function createZzz(parent) {
  const box = document.createElement("div");
  box.className = "zzz";
  box.hidden = true;
  const z = `<path d="M0 0H20L0 24H20" />`;
  box.innerHTML = `<svg viewBox="0 0 100 100" aria-hidden="true"><g>${z}</g><g>${z}</g><g>${z}</g></svg>`;
  parent.append(box);
  return {
    box,
    show(level) {
      box.hidden = level < 0.3;
      box.style.opacity = Math.min(1, (level - 0.3) / 0.5);
    },
  };
}

// Eigenes Schlafbild: ersetzt den Avatar oder liegt darüber
export function createSleepImage(parent) {
  const img = new Image();
  img.alt = "";
  img.className = "sleep-image";
  img.hidden = true;
  parent.append(img);
  let source = null; // Adresse vom Server
  let copy = null; // eigene Kopie, damit eine einmalige Animation neu starten kann
  let over = false;
  let ready = false;
  let asleep = false;
  let moving = false;
  const api = {
    img,
    get used() {
      return ready;
    },
    async set(data) {
      over = !!data?.over;
      const url = data?.url || null;
      if (url === source) return;
      source = url;
      if (!url) {
        ready = false;
        return;
      }
      try {
        const next = URL.createObjectURL(await (await fetch(url)).blob());
        if (url !== source) return URL.revokeObjectURL(next);
        if (copy) URL.revokeObjectURL(copy);
        img.src = copy = next;
        moving = url.includes("&anim=");
        await img.decode();
        ready = url === source;
      } catch {
        ready = false; // dann schläft der Avatar einfach selbst
      }
    },
    // Liefert, wie sichtbar der Avatar selbst noch ist
    show(sleep, mirror = false) {
      if (sleep.on && !asleep && ready && moving) {
        img.src = ""; // von vorn
        img.src = copy;
      }
      asleep = sleep.on;
      const level = ready ? sleep.level : 0;
      img.hidden = level < 0.02;
      img.style.opacity = level;
      // Ein Standbild atmet wenigstens
      const b = moving ? 0 : sleep.breath * 0.015;
      img.style.transform = `scale(${(mirror ? -1 : 1) * (1 - b / 2)}, ${1 + b})`;
      return ready && !over ? 1 - level : 1;
    },
  };
  return api;
}
