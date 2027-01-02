import { t, lang, decimal } from "./lang.js";
import { createEffect, effectOf } from "./effects.js";
import { playSounds, silence } from "./sound.js";
import { post, sendCommand, onCommand, sendMove } from "./link.js";
import { createRig, parseSave } from "./rig2d.js";
import { readVeado, isVeado, animatedPng, MAX_FRAMES, MAX_FRAME_PIXELS } from "./veado.js";
import { createMic, findDevice } from "./mic.js";
import { itemUrl } from "./items2d.js";
import { createArms, LOOKS, DEFAULT_LOOK } from "./arms2d.js";

const $ = (id) => document.getElementById(id);
let models = [];
let figures = [];
let windows = [];
let settings = null;
let has3d = false;
let mood = "neutral";
let byHand = false; // von Hand gewählt statt am Gesicht erkannt
let micLive = false;
let testMic = null; // eigenes Mikrofon nur für den Test im Dashboard
let testTimer = null;
let testTick = null;
let testing = false;
let testDone = false;
let calibrating = false; // Einpegeln läuft gerade
let cal = null; // { mic, phase, start, quiet: [], talk: [], tick, timer }
let micNoteErr = null; // { text, bad } oder null
let calResult = null; // Ergebnis vom Einpegeln, bleibt stehen, bis man etwas anderes macht
let busy = 0; // laufende Änderungen, solange überschreibt die Abfrage nichts
let wasOffline = false;
let loadedVersion = null;
let neuChecked = false; // "Neu in Version X" nur einmal pro Start prüfen
let stopped = false;

async function request(path, options) {
  const res = await fetch(path, options);
  const body = await res.json();
  if (!res.ok) throw new Error(body.error || t("Unbekannter Fehler"));
  return body;
}

function say(id, text, bad = false) {
  $(id).textContent = text;
  $(id).classList.toggle("bad", bad);
}

const POWER_NOTES = {
  low: t("Für Laptops und Spiele daneben: 30 Bilder pro Sekunde, Gesicht und Hände werden seltener ausgewertet."),
  normal: t("Bis 60 Bilder pro Sekunde. Ist OBS verbunden, zeichnet das Avatar-Fenster seltener, in OBS bleibt es flüssig."),
  high: t("Alles, was dein Rechner hergibt, mit voller Auflösung im Avatar-Fenster."),
};

// ---------- Zustand ----------

function show(state) {
  // Nach einem Update läuft noch die alte Seite, also einmal neu laden
  if (loadedVersion && loadedVersion !== state.version) return location.reload();
  loadedVersion = state.version;
  if (!busy && state.settings.lang !== lang) return location.reload(); // in einem anderen Tab umgestellt
  // Direkt nach einem Update antwortet kurz noch das alte Programm, das kennt „previous“ nicht
  if (!neuChecked && "previous" in state) {
    neuChecked = true;
    maybeShowNeu(state.version, state.previous);
  }

  const changed = !settings || settings.model !== state.settings.model;
  const figureChanged = !settings || settings.figure !== state.settings.figure;
  settings = state.settings;
  $("preview").dataset.bg = settings.background;
  document.querySelector(`[name=background][value=${settings.background}]`).checked = true;
  document.querySelector(`[name=view][value=${settings.view}]`).checked = true;
  $("hands").checked = settings.hands;
  if (document.activeElement !== $("zoom") || !busy) $("zoom").value = settings.zoom;
  showZoom();
  showInputs();
  windows = state.windows;
  if (changed) renderModels();
  if (figureChanged) renderFigures();
  renderPreview();

  kinds = kindsInPlay(state);
  renderMoods();
  mood = state.mood;
  byHand = state.moodByHand;
  showMood();
  showAutoMood(state);
  showAfk(state.afk);
  showMuted(state.muted);
  showSleep(state);
  showScenes(state);
  showItems();
  showLooks();
  showKeys(state.hotkeys);
  showTwitch(state);
  // Schon vor Version 1.12 angelegte Quellen zeigen fest 2D oder 3D
  const oldSource = state.obs > 0 && !state.obsScene;
  $("obsState").textContent = !state.obs && !state.obsScene
    ? t("OBS ist noch nicht verbunden.")
    : oldSource ? t("Deine OBS-Quelle nutzt noch die alte Adresse und läuft weiter. Zum Umschalten und für beide Avatare die neue von oben eintragen.")
    : state.windows.some((w) => w.camera || w.mic) ? t("OBS ist verbunden und bekommt deine Bewegungen.") : t("OBS ist verbunden. Jetzt noch das Avatar-Fenster öffnen und starten.");
  document.querySelector(`[name=power][value="${settings.power}"]`).checked = true;
  $("powerNote").textContent = POWER_NOTES[settings.power];
  showPlace(state.obsView);
  has3d = state.obsKinds.includes("3d") || state.windows.some((w) => w.kind === "3d");
  const cam = state.windows.find((w) => w.camera || w.mic);
  micLive = state.windows.some((w) => w.mic);
  $("live").classList.toggle("on", !!cam);
  $("live").textContent = cam
    ? `Live, ${cam.fps} FPS${!cam.camera ? t(", nur Mikrofon") : cam.face ? "" : t(", kein Gesicht im Bild")}`
    : state.windows.length ? t("Fenster offen, noch nicht gestartet") : t("Avatar-Fenster ist zu");
}

async function poll() {
  if (stopped) return;
  try {
    const before = busy;
    const state = await request("/api/state");
    $("offline").hidden = true;
    if (!before && !busy) show(state);
    if (wasOffline) {
      wasOffline = false;
      await loadModels();
      await loadFigures();
      await loadProfiles();
      await loadItems();
      checkUpdate();
    }
  } catch {
    wasOffline = true;
    $("offline").hidden = false;
    $("live").textContent = t("Nicht verbunden");
    $("live").classList.remove("on");
  }
}

// Ist weder OBS noch ein Avatar-Fenster offen, spielt das Dashboard den Ton
const hear = (sounds) => playSounds(sounds, () => say("itemMessage", t("Der Ton lässt sich nicht abspielen."), true));

async function change(changes) {
  busy++;
  try {
    const state = await post("/api/settings", changes);
    hear(state.sounds);
    say("message", "");
    if (busy === 1) show(state);
  } catch (err) {
    say("message", t("Nicht gespeichert: ") + err.message, true);
  } finally {
    busy--;
  }
}

for (const r of document.querySelectorAll("[name=lang]")) {
  r.checked = r.value === lang;
  r.onchange = async () => {
    await change({ lang: r.value });
    if (settings.lang !== lang) location.reload();
  };
}

// ---------- Steuerung ----------

// Eigenes Fenster ohne Tabs, das OBS sauber aufnehmen kann
function openAvatar(page) {
  const w = window.open(page, "avatar", "popup,width=900,height=900");
  if (!w) return say("message", t("Der Browser hat das Fenster blockiert. Bitte Pop-ups für diese Seite erlauben."), true);
  say("message", "");
  w.focus();
}
$("open3d").onclick = () => openAvatar("3d.html");
$("open2d").onclick = () => openAvatar("2d.html");

document.querySelectorAll("[name=background]").forEach((r) => (r.onchange = () => change({ background: r.value })));
document.querySelectorAll("[name=view]").forEach((r) => (r.onchange = () => change({ view: r.value })));
$("hands").onchange = (e) => change({ hands: e.target.checked });
const showZoom = () => ($("zoomOut").textContent = Math.round($("zoom").value * 100) + " %");
$("zoom").oninput = showZoom;
$("zoom").onchange = () => change({ zoom: Number($("zoom").value) });

// ---------- Mund und 2D-Bewegung ----------

const PRESETS = {
  pngtuber: { bounce: 1, sway: 0.5, follow_x: 0, follow_y: 0, tilt: 0, talk_only: false },
  head: { bounce: 0, sway: 0, follow_x: 1, follow_y: 1, tilt: 1, talk_only: false },
  both: { bounce: 1, sway: 0.5, follow_x: 0.6, follow_y: 0.6, tilt: 0.6, talk_only: false },
  off: { bounce: 0, sway: 0, follow_x: 0, follow_y: 0, tilt: 0, talk_only: false },
};
const fields = [...document.querySelectorAll("[data-setting]")];
const DB_MIN = -70; // linkes Ende der Pegelanzeige, rechts ist 0 dB
const dbToPercent = (db) => Math.min(100, Math.max(0, ((db - DB_MIN) / -DB_MIN) * 100));
const threshold = () => -20 - $("mic").value * 40; // wie micThreshold in tracking.js

function showField(f) {
  const out = document.querySelector(`output[for="${f.id}"]`);
  if (out) out.textContent = f.value === "0" && f.id !== "mic" ? t("aus") : Math.round(f.value * 100) + " %";
  if (f.id === "mic") $("threshold").style.left = dbToPercent(threshold()) + "%";
}

function showInputs() {
  document.querySelector(`[name=mouth][value=${settings.mouth}]`).checked = true;
  for (const f of fields) {
    if (f.type === "checkbox") f.checked = settings[f.id];
    else if (f.id === "mic" && calibrating) { /* Regler während des Einpegelns nicht überschreiben */ }
    else if (!f.matches(":active")) f.value = settings[f.id];
    showField(f);
  }
  // Pegel und Empfindlichkeit bleiben immer sichtbar, auch bei Mund "Kamera"
  $("micBox").hidden = false;
  refreshDeviceSelects();
  $("micUse").hidden = settings.mouth !== "camera" || !testDone;
  if (micLive) micNoteErr = null; // Avatar-Fenster liefert den Pegel, alte Fehlermeldung ist hinfällig
  if (calibrating) { /* Text und Regler während des Einpegelns nicht überschreiben */ }
  else if (micNoteErr || calResult) say("micNote", (micNoteErr || calResult).text, (micNoteErr || calResult).bad);
  else if (testing) say("micNote", micLive ? t("Das Mikrofon läuft schon im Avatar-Fenster, dessen Pegel zählt weiter.") : t("Sprich rein: Beim Reden soll der Balken über die Markierung gehen, in Ruhe darunter bleiben."));
  else if (micLive) say("micNote", t("Beim Reden soll der Balken über die Markierung gehen, in Ruhe darunter bleiben."));
  else say("micNote", t("Der Pegel erscheint, sobald das Avatar-Fenster läuft und das Mikrofon erlaubt ist, oder direkt über „Mikrofon testen“."));
  if (!micLive && !testing && !calibrating) $("level").style.width = 0;
  for (const b of document.querySelectorAll("[data-preset]")) {
    const on = Object.entries(PRESETS[b.dataset.preset]).every(([k, v]) => settings[k] === v);
    b.classList.toggle("primary", on);
    b.setAttribute("aria-pressed", on);
  }
}

for (const f of fields) {
  f.oninput = () => showField(f);
  f.onchange = () => {
    if (f.id === "mic") calResult = null;
    // Ganz ohne Kamera und Mikrofon würde nichts mehr passieren
    if (f.id === "camera" && !f.checked && settings.mouth === "camera") return change({ camera: false, mouth: "mic" });
    change({ [f.id]: f.type === "checkbox" ? f.checked : Number(f.value) });
  };
}
document.querySelectorAll("[name=mouth]").forEach((r) => (r.onchange = () =>
  change(r.value === "mic" ? { mouth: "mic" } : { mouth: r.value, camera: true })));
document.querySelectorAll("[data-preset]").forEach((b) => (b.onclick = () => change(PRESETS[b.dataset.preset])));
function setLevel(db) {
  $("level").style.width = dbToPercent(db) + "%";
  $("level").parentElement.classList.toggle("open", db >= threshold());
}

onCommand((c) => {
  if ("calibrated" in c) calibrated(c.calibrated);
  if (c.faces) showFaces(c.faces);
  if (typeof c.level !== "number") return;
  if (!micLive && settings) {
    micLive = true;
    showInputs();
  }
  // Läuft das Mikrofon schon im Avatar-Fenster, zählt weiter dessen Pegel; beim Einpegeln der eigene
  if (!calibrating && (!testing || micLive)) setLevel(c.level);
});

// ---------- Mikrofon testen (eigenes Mikrofon direkt im Dashboard) ----------

const MIC_ERRORS = {
  NotAllowedError: t("Mikrofon wurde nicht erlaubt. Bitte im Browser für diese Seite erlauben und nochmal auf „Mikrofon testen“ klicken."),
  NotFoundError: t("Kein Mikrofon gefunden. Ist eines angeschlossen?"),
  NotReadableError: t("Das Mikrofon wird gerade von einem anderen Programm benutzt."),
};
MIC_ERRORS.SecurityError = MIC_ERRORS.NotAllowedError;
MIC_ERRORS.OverconstrainedError = MIC_ERRORS.NotFoundError;

function stopMicTest() {
  if (!testing) return;
  testing = false;
  clearTimeout(testTimer);
  clearInterval(testTick);
  testMic?.stop();
  testMic = null;
  $("micTest").textContent = t("Mikrofon testen");
  if (!micLive) setLevel(-100);
  showInputs();
}

$("micTest").onclick = async () => {
  if (calibrating) stopCalibration(); // Einpegeln läuft: erst stoppen, nie beides gleichzeitig
  calResult = null;
  if (testing) return stopMicTest(); // nochmal klicken stoppt
  const mic = createMic();
  $("micTest").disabled = true; // sonst startet ein zweiter Klick noch ein Mikrofon
  try {
    // dieselbe Auswahl wie im Avatar-Fenster, sonst Standardgerät
    await mic.start(settings?.mic_device); // fragt sofort nach der Erlaubnis, Ton wird nur gemessen
    fillDevices(); // nach der Erlaubnis sind die Gerätenamen da
  } catch (err) {
    mic.stop(); // auch nach Fehlern immer aus
    micNoteErr = { text: MIC_ERRORS[err?.name] || t("Mikrofon startet nicht: ") + (err?.message || String(err)), bad: true };
    showInputs();
    return;
  } finally {
    $("micTest").disabled = false;
  }
  testMic = mic;
  testing = true;
  testDone = true;
  micNoteErr = null;
  $("micTest").textContent = t("Test stoppen");
  // Ohne laufendes Avatar-Fenster zeigt der Balken den Pegel des Dashboard-Mikrofons
  testTick = setInterval(() => {
    if (!testMic?.on) return stopMicTest(); // Mikrofon abgezogen
    if (micLive) return; // Avatar-Fenster liefert weiter dessen Pegel
    testMic.read(performance.now(), threshold());
    setLevel(testMic.db);
  }, 100);
  testTimer = setTimeout(stopMicTest, 30000); // nach 30 Sekunden von selbst stoppen
  showInputs();
};

// Nach dem Test: Mikrofon direkt als Mundquelle anbieten
$("micUse").onclick = () => change({ mouth: "mic" });

// ---------- Mikrofon automatisch einpegeln ----------

const CAL_QUIET_MS = 3000; // erst still sein …
const CAL_TALK_MS = 5000; // … dann normal reden
// Hoher Wert: q Anteil der Messungen liegt darunter, einzelne Geräusche verfälschen nichts
const percentile = (arr, q) => {
  if (!arr.length) return -100;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
};

function stopCalibration() {
  if (!calibrating) return;
  calibrating = false;
  clearInterval(cal?.tick);
  clearTimeout(cal?.timer);
  cal?.mic?.stop(); // Mikrofon immer aus, auch nach Fehlern oder Abbruch
  cal = null;
  $("micCal").disabled = false;
  $("micCal").textContent = t("Einpegeln");
  if (!micLive) setLevel(-100);
  showInputs();
}

function calSay(text, bad = false) {
  if (calibrating) say("micNote", text, bad); // showInputs überschreibt den Text währenddessen nicht
}

function calTick() {
  if (!calibrating || !cal) return;
  if (!cal.mic.on) return stopCalibration(); // Mikrofon abgezogen, ist schon aus
  cal.mic.read(performance.now(), threshold());
  setLevel(cal.mic.db); // Pegelanzeige läuft mit, auch wenn das Avatar-Fenster gerade läuft
  const now = performance.now();
  const left = (ms) => Math.max(0, Math.ceil((ms - (now - cal.start)) / 1000));
  if (cal.phase === "quiet") {
    cal.quiet.push(cal.mic.db);
    if (now - cal.start >= CAL_QUIET_MS) {
      cal.phase = "talk";
      cal.start = now;
      calSay(t`Jetzt ${CAL_TALK_MS / 1000} Sekunden normal reden …`);
    } else calSay(t`Bitte ${CAL_QUIET_MS / 1000} Sekunden still sein … ${left(CAL_QUIET_MS)}`);
  } else {
    cal.talk.push(cal.mic.db);
    if (now - cal.start >= CAL_TALK_MS) return finishCalibration();
    calSay(t`Normal reden … ${left(CAL_TALK_MS)}`);
  }
}

function calDone(text, bad) {
  calResult = { text, bad };
  showInputs();
}

async function finishCalibration() {
  const c = cal;
  // Ruhe: hoher Wert (95 % liegen darunter), nicht der Durchschnitt
  const quiet = percentile(c.quiet, 0.95);
  // Stimme: nur die lauten Anteile werten, Sprechpausen zählen nicht
  const loud = c.talk.filter((db) => db >= quiet + 6);
  const voice = loud.length ? loud.reduce((a, b) => a + b, 0) / loud.length : -100;
  const spread = voice - quiet;
  stopCalibration(); // Mikrofon aus, egal wie es weitergeht
  if (loud.length < Math.max(4, c.talk.length * 0.1))
    return calDone(t("Beim Reden war kaum etwas zu hören. Tipp: näher ans Mikrofon oder lauter reden. Nichts gespeichert."), true);
  if (spread < 10)
    return calDone(t`Ruhe und Stimme liegen zu nah beieinander (${Math.round(spread)} dB). Tipp: näher ans Mikrofon, Lüfter aus. Nichts gespeichert.`, true);
  // Schwelle mit Abstand zur Ruhe, im leisen Raum aber nah an der Stimme, sonst öffnet jedes Tippen den Mund
  const thDb = Math.max(quiet + Math.max(6, spread * 0.3), voice - 22);
  // Umkehrung von -20 - Empfindlichkeit * 40, auf 0 bis 1 begrenzt und auf den Regler-Schritt gerundet
  const sens = Math.round(Math.min(1, Math.max(0, (-20 - thDb) / 40)) * 20) / 20; // Regler-Schritt 0.05
  $("mic").value = sens;
  await change({ mic: sens });
  calDone(t`Empfindlichkeit auf ${Math.round(sens * 100)} % gesetzt (Ruhe ${Math.round(quiet)} dB, Stimme ${Math.round(voice)} dB). Der Regler bleibt von Hand änderbar.`, false);
}

$("micCal").onclick = async () => {
  if (calibrating) return stopCalibration(); // zweiter Klick bricht ab, Mikrofon geht aus
  if (testing) stopMicTest(); // Test und Einpegeln nie gleichzeitig
  const mic = createMic();
  $("micCal").disabled = true; // sonst startet ein zweiter Klick noch ein Mikrofon
  try {
    await mic.start(settings?.mic_device); // gewähltes Mikrofon wie beim Test, Ton wird nur gemessen
    fillDevices(); // nach der Erlaubnis sind die Gerätenamen da
  } catch (err) {
    mic.stop(); // auch nach Fehlern immer aus
    $("micCal").disabled = false;
    micNoteErr = { text: MIC_ERRORS[err?.name] || t("Mikrofon startet nicht: ") + (err?.message || String(err)), bad: true };
    showInputs();
    return;
  }
  calibrating = true;
  micNoteErr = calResult = null;
  $("micCal").disabled = false; // zweiter Klick soll abbrechen können
  $("micCal").textContent = t("Abbrechen");
  cal = { mic, phase: "quiet", start: performance.now(), quiet: [], talk: [], tick: 0, timer: 0 };
  cal.tick = setInterval(calTick, 100);
  cal.timer = setTimeout(() => stopCalibration(), 30000); // Sicherheit, falls ein Tick hängen bleibt
  showInputs();
  calTick();
};

// ---------- Kamera und Mikrofon auswählen ----------

let deviceList = [];

// Auswahllisten füllen. Läuft jede Sekunde, deshalb nur bei Änderungen anfassen, sonst klappt die Liste beim Auswählen zu.
function refreshDeviceSelects() {
  if (!settings) return;
  for (const [id, kind, saved] of [["camDevice", "videoinput", settings.cam_device], ["micDevice", "audioinput", settings.mic_device]]) {
    const sel = $(id);
    if (document.activeElement === sel && (busy || calibrating)) continue;
    // „default“ und „communications“ sind nur Zweitnamen echter Geräte
    const list = deviceList.filter((d) => d.kind === kind && d.label && !/^(|default|communications)$/.test(d.deviceId));
    const found = findDevice(list, kind, saved);
    const options = [["", t("Standard des Systems")], ...list.map((d) => [d.deviceId, d.label])];
    if (saved?.id && !found) options.push([saved.id, (saved.label || t("Gewähltes Gerät")) + (list.length ? t(" (nicht angeschlossen)") : "")]);
    const key = JSON.stringify(options);
    if (sel.dataset.list !== key) {
      sel.dataset.list = key;
      sel.replaceChildren(...options.map(([value, text]) => new Option(text, value)));
    }
    sel.value = found ? found.deviceId : saved?.id || "";
  }
  $("showDevices").hidden = ["videoinput", "audioinput"].every((kind) => deviceList.some((d) => d.kind === kind && d.label));
}

async function fillDevices() {
  deviceList = (await navigator.mediaDevices?.enumerateDevices().catch(() => null)) || deviceList;
  refreshDeviceSelects();
}

function pickDevice(key, id) {
  const d = deviceList.find((x) => x.deviceId === id);
  if (d || !id) change({ [key]: d ? { id: d.deviceId, label: d.label } : "" });
}
$("camDevice").onchange = (e) => pickDevice("cam_device", e.target.value);
$("micDevice").onchange = (e) => pickDevice("mic_device", e.target.value);

// Gerätenamen gibt es erst nach der Erlaubnis. Einzeln fragen, damit es auch ohne Kamera geht.
$("showDevices").onclick = async () => {
  $("showDevices").disabled = true;
  const denied = [];
  for (const [type, name] of [["audio", t("Mikrofon")], ["video", t("Kamera")]]) {
    try {
      const s = await navigator.mediaDevices.getUserMedia({ [type]: true });
      s.getTracks().forEach((t) => t.stop());
    } catch (err) {
      denied.push(name + (err?.name === "NotFoundError" ? t(" nicht gefunden") : t(" nicht erlaubt")));
    }
  }
  await fillDevices();
  say("inputMessage", denied.length ? denied.join(", ") + "." : "", true);
  $("showDevices").disabled = false;
};
// Neue Geräte erscheinen von selbst
navigator.mediaDevices?.addEventListener?.("devicechange", () => fillDevices());

// ---------- Profile ----------

function button(text, label, onclick, quiet) {
  const b = document.createElement("button");
  b.type = "button";
  b.textContent = text;
  b.setAttribute("aria-label", label);
  b.className = quiet ? "quiet" : "";
  b.onclick = onclick;
  return b;
}

async function loadProfiles() {
  try {
    const all = await request("/api/profiles");
    $("profiles").replaceChildren(...Object.entries(all).map(([name, data]) => {
      const li = document.createElement("li");
      const b = document.createElement("b");
      b.textContent = name;
      li.append(
        b,
        button(t("Laden"), t`Profil ${name} laden`, () => useProfile(name)),
        button(t("Als Datei"), t`Profil ${name} als Datei speichern`, () => saveFile(name, data), true),
        button(t("Löschen"), t`Profil ${name} löschen`, () => dropProfile(name), true),
      );
      return li;
    }));
  } catch (err) {
    say("profileMessage", t("Profile lassen sich nicht laden: ") + err.message, true);
  }
}

async function useProfile(name) {
  busy++;
  try {
    const state = await post("/api/profiles/load", { name });
    show(state);
    say("profileMessage", state.missing.length
      ? t`„${name}“ ist geladen, aber ${state.missing.map((m) => t(m)).join(t(" und "))} fehlt auf diesem Rechner.`
      : t`„${name}“ ist geladen.`, state.missing.length > 0);
  } catch (err) {
    say("profileMessage", t("Laden hat nicht geklappt: ") + err.message, true);
  } finally {
    busy--;
  }
}

function saveFile(name, data) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([JSON.stringify({ app: "3d-avatar", name, settings: data }, null, 2)], { type: "application/json" }));
  a.download = name.replace(/[^\wäöüÄÖÜß -]/g, "_") + ".json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

async function dropProfile(name) {
  if (!confirm(t`Profil „${name}“ löschen?`)) return;
  try {
    await request("/api/profiles?id=" + encodeURIComponent(name), { method: "DELETE", headers: { "X-Avatar": "1" } });
    say("profileMessage", t`„${name}“ ist gelöscht.`);
    loadProfiles();
  } catch (err) {
    say("profileMessage", t("Löschen hat nicht geklappt: ") + err.message, true);
  }
}

$("profileForm").onsubmit = async (e) => {
  e.preventDefault();
  const name = $("profileName").value.trim();
  try {
    if (name in (await request("/api/profiles")) && !confirm(t`„${name}“ gibt es schon. Überschreiben?`)) return;
    await post("/api/profiles", { name });
    $("profileName").value = "";
    say("profileMessage", t`„${name}“ ist gespeichert.`);
    loadProfiles();
  } catch (err) {
    say("profileMessage", t("Speichern hat nicht geklappt: ") + err.message, true);
  }
};
$("profileImport").onclick = () => $("profileFile").click();
$("profileFile").onchange = async (e) => {
  const file = e.target.files[0];
  e.target.value = "";
  if (!file) return;
  try {
    const data = file.size < 20000 ? JSON.parse(await file.text()) : null;
    if (data?.app !== "3d-avatar" || typeof data.name !== "string") throw new Error(t("Das ist keine Profil-Datei der VTuber Engine."));
    if (data.name in (await request("/api/profiles")) && !confirm(t`„${data.name}“ gibt es schon. Überschreiben?`)) return;
    await post("/api/profiles", { name: data.name, settings: data.settings });
    await loadProfiles();
    await useProfile(data.name.trim());
  } catch (err) {
    say("profileMessage", err instanceof SyntaxError ? t("Das ist keine Profil-Datei der VTuber Engine.") : err.message, true);
  }
};

// ---------- Kalibrieren ----------

function poseSay(text, bad) {
  say("calibrateMessage", text, bad);
  say("guideCal", text, bad);
}
let calibrateTimer = null;
$("calibrate").onclick = async () => {
  if (!$("live").classList.contains("on") || !settings.camera) return poseSay( t("Erst das Avatar-Fenster mit Kamera starten."), true);
  $("calibrate").disabled = true;
  for (const n of [3, 2, 1]) {
    poseSay( t`Setz dich normal hin und schau entspannt auf deinen Bildschirm … ${n}`);
    await new Promise((r) => setTimeout(r, 1000));
  }
  $("calibrate").disabled = false;
  act("calibrate");
  calibrateTimer = setTimeout(() => calibrated(false), 2000);
};
function calibrated(ok) {
  clearTimeout(calibrateTimer);
  poseSay( ok ? t("Kalibriert. Das ist jetzt deine normale Haltung und Miene.") : t("Dein Gesicht war nicht zu sehen, bitte nochmal."), !ok);
}
$("uncalibrate").onclick = () => {
  change({ calibration: [0, 0, 0, 0, 0], neutral_face: [] });
  poseSay(t("Zurückgesetzt."));
};

// ---------- Stimmungen und Tasten ----------

const act = (action) => post("/api/command", { do: action }).then((r) => {
  hear(r.sounds);
  if (action === "silence") silence();
  mood = r.mood;
  byHand = r.moodByHand;
  showMood();
  showAfk(r.afk);
  showMuted(r.muted);
}).catch((err) => say("message", err.message, true));

const IS_MAC = /Mac/.test(navigator.userAgent);
const KEYS = [...Array.from({ length: 12 }, (_, i) => "F" + (i + 1)), ..."1234567890"];
const MOODS = [...document.querySelectorAll("[data-mood]")].map((b) => [b.dataset.mood, b.lastChild.textContent.trim()]);
const ACTIONS = [
  ...MOODS.map(([m, name]) => ["mood:" + m, name]),
  ...[...document.querySelectorAll("[data-emote]")].map((b) => ["emote:" + b.dataset.emote, b.lastChild.textContent.trim()]),
  ["center", t("Zur Mitte")],
  ["calibrate", t("Kalibrieren")],
  ["afk", t("AFK an/aus")],
  ["mute", t("Mund stumm an/aus")],
  ...Array.from({ length: 20 }, (_, i) => ["item:" + (i + 1), t("Gegenstand ") + (i + 1)]),
  ...Array.from({ length: 10 }, (_, i) => ["scene:" + (i + 1), t("Szene ") + (i + 1)]),
  ["silence", t("Alle Töne stoppen")],
  ["viewers:stop", t("Twitch-Notstopp")],
  ["viewers:go", t("Twitch wieder freigeben")],
  ["show:3d", t("OBS zeigt 3D")],
  ["show:2d", t("OBS zeigt 2D")],
  ["show:both", t("OBS zeigt beide")],
  ["show:none", t("OBS zeigt keinen")],
];
const DEFAULT_KEYS = Object.fromEntries([
  ...MOODS.slice(0, 10).map(([m], i) => ["mood:" + m, "F" + (i + 1)]),
  ...["wave", "cheer", "dance", "bow", "jump"].map((e, i) => ["emote:" + e, String(i + 1)]),
  ["center", "0"],
  ["calibrate", "9"],
  ["afk", "8"],
  ["mute", "7"],
]);

function showMuted(muted) {
  $("mute").classList.toggle("primary", !!muted);
  $("mute").setAttribute("aria-pressed", !!muted);
  $("mute").lastElementChild.textContent = muted ? t("Mund wieder einschalten") : t("Mund stumm schalten");
  $("muteState").textContent = muted ? t("Der Mund bleibt zu. Dein Mikrofon in OBS ist davon nicht betroffen.") : "";
}
$("mute").onclick = () => act("mute");

// ---------- Was die Figur kann ----------

let kinds = new Set(["2d", "3d"]); // welche Avatare gerade zu sehen sind
function kindsInPlay(state) {
  const open = state.obsKinds.length ? state.obsKinds : state.windows.map((w) => w.kind);
  return new Set(open.length ? open : { both: ["2d", "3d"], none: ["2d", "3d"] }[state.settings.show] || [state.settings.show]);
}
const figureNow = () => [COMIC, ...figures].find((f) => f.id === settings?.figure);
const moodLabel = (m) => MOODS.find(([k]) => k === m)?.[1];
const stateLabel = (f, m) => f.names?.[m] || moodLabel(m);
const statesOf = (f) => MOODS.slice(1).map(([m]) => m).filter((m) => f.images["mood_" + m]);

// Nur Stimmungen zeigen, bei denen sich etwas tut, mit Bild und Namen aus der Figur
function renderMoods() {
  if (!settings) return;
  const f = figureNow();
  const model = models.find((m) => m.id === settings.model);
  const png = kinds.has("2d") && f && !f.builtin ? f : null;
  const shown = [];
  for (const b of document.querySelectorAll("[data-mood]")) {
    const m = b.dataset.mood;
    const free = /^x\d/.test(m); // freie Zustände gibt es nur bei eigenen Figuren
    const in3d = !free && kinds.has("3d") && (!model?.moods || model.moods.includes(m));
    const in2d = kinds.has("2d") && ((!png && !free) || m === "neutral" || !!png?.images["mood_" + m]);
    const own = png && in2d && m !== "neutral" ? png.names?.[m] : "";
    const text = !own || own === moodLabel(m) ? moodLabel(m) : in3d ? `${moodLabel(m)} (${own})` : own;
    b.hidden = m !== "neutral" && !in3d && !in2d;
    b.lastElementChild.textContent = text;
    const img = b.querySelector("img");
    const src = png && in2d ? png.images[m === "neutral" ? "normal" : "mood_" + m] : "";
    img.hidden = !src;
    if (src && img.getAttribute("src") !== src) img.src = src;
    const row = document.querySelector(`[data-row="mood:${m}"]`);
    row.hidden = b.hidden;
    row.firstElementChild.textContent = text;
    if (!b.hidden) shown.push([m, text]);
  }
  const who = [kinds.has("3d") && model && (model.title || model.file), kinds.has("2d") && f && f.title].filter(Boolean).map((name) => t`„${name}“`).join(t(" und "));
  $("moodNote").textContent = shown.length > 1 ? t`Hier steht nur, was ${who || t("dein Avatar")} kann.` : t`${who || t("Dein Avatar")} hat keine eigenen Stimmungen. Bei 2D-Figuren kannst du unter „2D-Figuren“ Bilder dafür hinzufügen.`;
  $("linkNames").textContent = t("Weitere Namen: ") + [
    ...shown.map(([m, text]) => `mood/${m}${text === moodLabel(m) ? "" : t` für ${text}`}`),
    ...ACTIONS.filter(([a]) => !/^(mood|item):/.test(a)).map(([a]) => a.replace(":", "/")),
    t("item/1 bis item/10"),
  ].join(", ");
  $("askBox").hidden = !png?.ask;
  if (png?.ask) $("askText").textContent = t`Bei „${png.title}“ ist nicht klar, welches Bild zu welcher Miene gehört. Ordne sie einmal zu, damit die Erkennung das richtige zeigt.`;
  $("assignRow").hidden = !png || png.ask || !statesOf(png).length;
  for (const li of document.querySelectorAll("[data-face]")) {
    const m = li.dataset.face;
    const to = png ? png.faces[m] : m;
    const only3d = png && kinds.has("3d") && (!model?.moods || model.moods.includes(m));
    const src = png && to ? png.images["mood_" + to] : "";
    const img = li.querySelector(".result img");
    img.hidden = !src;
    if (src && img.getAttribute("src") !== src) img.src = src;
    li.querySelector(".result span").textContent = !png ? "" : to ? t`Zeigt „${stateLabel(png, to)}“` : only3d ? t("Nur im 3D-Avatar zu sehen") : t("Zeigt bei dieser Figur nichts");
  }
}
for (const b of document.querySelectorAll("[data-mood]")) {
  const text = Object.assign(document.createElement("span"), { textContent: b.lastChild.textContent.trim() });
  b.lastChild.remove();
  b.append(Object.assign(new Image(), { alt: "", hidden: true }), text);
}

// Live-Balken in der Anleitung
let facesAt = 0;
for (const li of document.querySelectorAll("[data-face]")) {
  const meter = document.createElement("div");
  meter.className = "meter";
  meter.setAttribute("aria-hidden", "true");
  meter.append(document.createElement("i"), Object.assign(document.createElement("b"), { style: "left: 70%" }));
  const result = Object.assign(document.createElement("div"), { className: "result" });
  result.append(Object.assign(new Image(), { alt: "", hidden: true }), document.createElement("span"));
  li.append(meter, result);
}
function showFaces(live) {
  if (live) facesAt = Date.now();
  for (const li of document.querySelectorAll("[data-face]")) {
    const score = live?.seen ? live.scores[li.dataset.face] : 0;
    li.querySelector(".meter i").style.width = Math.min(100, (score / (live?.need || 1)) * 70) + "%";
    li.querySelector(".meter").classList.toggle("open", !!live && score > live.need);
    li.classList.toggle("hit", live?.name === li.dataset.face);
  }
}
$("guideCalibrate").onclick = () => $("calibrate").click();

// Zustände den erkannten Mienen zuordnen
let faceTarget = null;
function openFaces(id) {
  const f = figures.find((x) => x.id === id);
  if (!f) return;
  faceTarget = id;
  $("faceTitle").textContent = t`Mienen für „${f.title}“`;
  $("faceRows").replaceChildren(...Object.keys(f.faces).map((face) => {
    const set = document.createElement("fieldset");
    set.append(Object.assign(document.createElement("legend"), { textContent: moodLabel(face) }));
    for (const m of ["", ...statesOf(f)]) {
      const label = document.createElement("label");
      const input = Object.assign(document.createElement("input"), { type: "radio", name: face, value: m, checked: (f.faces[face] || "") === m });
      const box = document.createElement("span");
      if (m) box.append(Object.assign(new Image(), { src: f.images["mood_" + m], alt: "" }), Object.assign(document.createElement("small"), { textContent: stateLabel(f, m) }));
      else box.textContent = t("nichts");
      label.append(input, box);
      set.append(label);
    }
    return set;
  }));
  say("faceError", "", true);
  $("faceDialog").showModal();
  $("faceRows").querySelector("input:checked").focus();
}
async function saveFaces(id, faces) {
  try {
    await post("/api/figures/states", { id, faces });
    if ($("faceDialog").open) $("faceDialog").close();
    await loadFigures();
  } catch (err) {
    say($("faceDialog").open ? "faceError" : "message", t("Hat nicht geklappt: ") + err.message, true);
  }
}
const NO_FACES = { happy: null, angry: null, sad: null, surprised: null };
$("faceForm").onsubmit = (e) => {
  e.preventDefault();
  const form = new FormData(e.target);
  saveFaces(faceTarget, Object.fromEntries(Object.keys(NO_FACES).map((m) => [m, form.get(m) || null])));
};
$("faceSkip").onclick = () => saveFaces(faceTarget, NO_FACES);
$("askOpen").onclick = $("assign").onclick = () => openFaces(settings.figure);
$("askSkip").onclick = () => saveFaces(settings.figure, NO_FACES);

function showMood() {
  for (const b of document.querySelectorAll("[data-mood]")) {
    const on = b.dataset.mood === mood;
    b.classList.toggle("primary", on);
    b.setAttribute("aria-pressed", on);
  }
}
document.querySelectorAll("[data-mood]").forEach((b) => (b.onclick = () => act("mood:" + b.dataset.mood)));

// Stimmung am Gesicht erkennen
function showAutoMood(state) {
  $("auto_mood").checked = settings.auto_mood;
  $("autoBox").hidden = !settings.auto_mood;
  if (!$("mood_sense").matches(":active")) $("mood_sense").value = settings.mood_sense;
  document.querySelector("output[for=mood_sense]").textContent = Math.round($("mood_sense").value * 100) + " %";
  const name = (m) => MOODS.find(([k]) => k === m)?.[1];
  const live = state.windows.some((w) => w.camera);
  $("autoState").textContent = !settings.camera || !live ? t("Braucht ein offenes Avatar-Fenster mit Kamera.")
    : byHand ? t`„${name(mood)}“ ist von Hand gewählt und bleibt, bis du auf Neutral gehst.`
    : t`Gerade erkannt: ${name(state.faceMood)}.${settings.neutral_face.length ? "" : t(" Noch nicht kalibriert, das ist der wichtigste Schritt in der Anleitung.")}`;
  if (Date.now() - facesAt > 1500) showFaces(null);
}
$("auto_mood").onchange = (e) => change({ auto_mood: e.target.checked });
$("mood_sense").oninput = () => (document.querySelector("output[for=mood_sense]").textContent = Math.round($("mood_sense").value * 100) + " %");
$("mood_sense").onchange = (e) => change({ mood_sense: Number(e.target.value) });

// AFK
let sleepKey = "";
let sleepTarget = null;
let sleepRate = 6; // Bilder pro Sekunde für Serien
function showSleep(state) {
  const rows = [];
  if (kinds.has("3d")) rows.push([t("3D-Avatar"), settings.model, state.sleep3d]);
  if (kinds.has("2d")) rows.push([`2D: ${figureNow()?.title || t("Figur")}`, settings.figure, state.sleep2d]);
  const key = JSON.stringify(rows);
  if (key === sleepKey) return; // nicht jede Sekunde neu bauen, sonst verliert man den Fokus
  sleepKey = key;
  $("sleepList").replaceChildren(...rows.map(([title, id, image]) => {
    const li = document.createElement("li");
    const pic = Object.assign(document.createElement("span"), { className: "pic" });
    if (image) pic.append(Object.assign(new Image(), { src: image.url, alt: "" }));
    else pic.textContent = "–";
    const pick = button(image ? t("Ersetzen") : t("Bild oder Serie wählen"), t`${title}: Schlafbild wählen`, () => {
      sleepTarget = id;
      $("sleepFile").click();
    });
    li.append(pic, Object.assign(document.createElement("b"), { textContent: title }), pick);
    if (image) {
      const mode = document.createElement("select");
      mode.setAttribute("aria-label", t`${title}: Wie das Bild erscheint`);
      mode.append(new Option(t("statt des Avatars"), ""), new Option(t("über dem Avatar"), "1"));
      mode.value = image.over ? "1" : "";
      mode.onchange = () => change({ afk_over: [...settings.afk_over.filter((i) => i !== id), ...(mode.value ? [id] : [])] });
      li.append(mode, button(t("Entfernen"), t`${title}: Schlafbild entfernen`, () => sleepRequest(id, { method: "DELETE" }, t("Schlafbild entfernt.")), true));
    }
    return li;
  }));
}
async function sleepRequest(id, options, done) {
  try {
    await request("/api/afk-image?id=" + encodeURIComponent(id), { ...options, headers: { "X-Avatar": "1" } });
    say("sleepMessage", done);
    await loadFigures();
    poll();
  } catch (err) {
    say("sleepMessage", t("Hat nicht geklappt: ") + err.message, true);
  }
}
// Mehrere Einzelbilder zu einem animierten PNG verbinden, alle auf die Größe des ersten
async function seriesOf(files) {
  const list = [...files].sort((a, b) => a.name.localeCompare(b.name, "de", { numeric: true }));
  const first = await createImageBitmap(list[0]);
  const { width: w, height: h } = first;
  if (list.length > MAX_FRAMES || list.length * w * h > MAX_FRAME_PIXELS) throw new Error(t`Das sind zu viele Bilder für diese Größe. Höchstens ${Math.min(MAX_FRAMES, Math.floor(MAX_FRAME_PIXELS / (w * h)))}.`);
  const canvas = Object.assign(document.createElement("canvas"), { width: w, height: h });
  const ctx = canvas.getContext("2d");
  const pngs = [];
  for (const file of list) {
    const image = await createImageBitmap(file);
    const k = Math.min(w / image.width, h / image.height);
    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(image, (w - image.width * k) / 2, h - image.height * k, image.width * k, image.height * k);
    image.close();
    const blob = await new Promise((ok) => canvas.toBlob(ok, "image/png"));
    pngs.push(new Uint8Array(await blob.arrayBuffer()));
  }
  return new Blob([animatedPng(pngs, pngs.map(() => 1 / sleepRate), 0, w, h)], { type: "image/png" });
}
$("sleepRate").oninput = (e) => {
  sleepRate = Number(e.target.value);
  document.querySelector("output[for=sleepRate]").textContent = t`${sleepRate} ${sleepRate === 1 ? t("Bild") : t("Bilder")} pro Sekunde`;
};
$("sleepFile").onchange = async (e) => {
  const files = [...e.target.files];
  e.target.value = "";
  if (!files.length) return;
  const wrong = files.find((f) => !/^image\/(png|webp)$/.test(f.type));
  if (wrong) return say("sleepMessage", t`„${wrong.name}“ ist kein PNG oder WebP.`, true);
  const id = sleepTarget;
  say("sleepMessage", t("Wird gespeichert …"));
  try {
    const body = files.length > 1 ? await seriesOf(files) : files[0];
    if (body.size > 20 * 1024 * 1024) throw new Error(t("Zusammen sind das mehr als 20 MB. Nimm weniger oder kleinere Bilder."));
    await sleepRequest(id, { method: "POST", body }, files.length > 1 ? t`Serie aus ${files.length} Bildern gespeichert. Mit „Schlafen legen“ kannst du sie ansehen.` : t("Gespeichert. Mit „Schlafen legen“ kannst du es ansehen."));
  } catch (err) {
    say("sleepMessage", t("Hat nicht geklappt: ") + err.message, true);
  }
};

const seconds = (s) => (s < 60 ? t`${s} Sekunden` : `${decimal(Math.round((s / 60) * 10) / 10)} ${s === 60 ? t("Minute") : t("Minuten")}`);
function showAfk(afk) {
  $("afk").classList.toggle("primary", !!afk);
  $("afk").lastElementChild.textContent = afk ? t("Aufwecken") : t("Schlafen legen");
  const ears = settings.mouth !== "camera";
  $("afkState").textContent = !afk ? ""
    : afk === "auto" ? t("Schläft, weil niemand da ist.")
    : ears || settings.camera ? t("Schläft, bis du redest oder aufweckst.") : t("Schläft, bis du aufweckst.");
  $("afk_auto").checked = settings.afk_auto;
  $("afkHow").textContent = ears && settings.camera ? t("Wenn weder Gesicht noch Stimme da sind. Wacht auf, sobald eins davon zurück ist.")
    : ears ? t("Ohne Kamera zählt nur deine Stimme. Wacht auf, sobald du redest.")
    : t("Wenn kein Gesicht im Bild ist. Wacht auf, sobald du zurück bist.");
  $("afkAfter").hidden = !settings.afk_auto;
  if (!$("afk_after").matches(":active")) $("afk_after").value = settings.afk_after;
  showAfter();
}
const showAfter = () => (document.querySelector("output[for=afk_after]").textContent = seconds(Number($("afk_after").value)));
$("afk").onclick = () => act("afk");
$("afk_auto").onchange = (e) => change({ afk_auto: e.target.checked });
$("afk_after").oninput = showAfter;
$("afk_after").onchange = (e) => change({ afk_after: Number(e.target.value) });

for (const o of $("modifier").options) o.textContent = IS_MAC ? o.dataset.mac : o.dataset.win;
$("fnNote").hidden = !IS_MAC;
$("modifier").onchange = (e) => change({ modifier: e.target.value });
$("global_keys").onchange = (e) => change({ global_keys: e.target.checked });
$("keysReset").onclick = () => change({ keys: DEFAULT_KEYS });
$("keys").replaceChildren(...ACTIONS.map(([action, name]) => {
  const label = document.createElement("label");
  const select = document.createElement("select");
  select.dataset.action = action;
  select.append(new Option(t("keine"), ""), ...KEYS.map((k) => new Option(k, k)));
  select.onchange = () => {
    const keys = { ...settings.keys };
    // Ist die Taste schon vergeben, tauschen die beiden
    const other = Object.keys(keys).find((a) => select.value && keys[a] === select.value);
    if (other) keys[other] = keys[action];
    keys[action] = select.value || null;
    change({ keys });
  };
  label.dataset.row = action;
  label.append(Object.assign(document.createElement("span"), { textContent: name }), select);
  return label;
}));
$("links").replaceChildren(...["mood:happy", "emote:wave", "afk", "show:both", "item:1", "scene:1"].map((a) => {
  const li = document.createElement("li");
  const code = document.createElement("code");
  code.textContent = `${location.origin}/do/${a.replace(":", "/")}`;
  li.append(code);
  return li;
}), Object.assign(document.createElement("li"), { id: "linkNames" }));

function showKeys(hotkeys) {
  for (const k of document.querySelectorAll("[data-key]")) {
    const key = settings.keys[k.dataset.key];
    k.hidden = !key;
    k.textContent = key || "";
  }
  for (const s of document.querySelectorAll("[data-action]")) if (document.activeElement !== s) s.value = settings.keys[s.dataset.action] || "";
  $("global_keys").checked = settings.global_keys;
  $("globalBox").hidden = !settings.global_keys;
  $("modifier").value = settings.modifier;
  const combo = $("modifier").selectedOptions[0].textContent;
  const example = settings.keys["mood:happy"] || Object.values(settings.keys).find(Boolean) || "F2";
  if (hotkeys.error) say("hotkeyNote", t(hotkeys.error), true);
  else if (!hotkeys.ready) say("hotkeyNote", t("Wird eingerichtet …"));
  else if (hotkeys.failed.length) say("hotkeyNote", t`Diese Tasten belegt schon ein anderes Programm: ${hotkeys.failed.join(", ")}. Nimm eine andere Zusatztaste oder ändere sie unten.`, true);
  else say("hotkeyNote", t`Aktiv. Im Spiel zum Beispiel ${combo} + ${example}. Im Avatar-Fenster reicht ${example}.`);
}

// ---------- Laufen und Emotes ----------

function ready() {
  say("moveMessage", has3d ? "" : t("Erst oben den 3D-Avatar öffnen oder in OBS zeigen."), !has3d);
  return has3d;
}
document.querySelectorAll("[data-emote]").forEach((b) => (b.onclick = () => ready() && act("emote:" + b.dataset.emote)));
$("center").onclick = () => ready() && act("center");
document.querySelectorAll("[data-move]").forEach((b) => {
  const [x, z] = b.dataset.move.split(",").map(Number);
  let down = false;
  const go = () => {
    if (down || !ready()) return;
    down = true;
    if (settings.view !== "full") change({ view: "full" });
    sendMove(x, z, false);
  };
  const stop = () => {
    if (down) sendMove(0, 0, false);
    down = false;
  };
  b.onpointerdown = (e) => {
    b.setPointerCapture(e.pointerId);
    go();
  };
  b.onpointerup = b.onpointercancel = b.onblur = stop;
  b.onkeydown = (e) => (e.key === " " || e.key === "Enter") && go();
  b.onkeyup = stop;
  b.oncontextmenu = (e) => e.preventDefault();
});

// ---------- Programm ----------

$("reloadAvatar").onclick = () => {
  sendCommand({ reload: true });
  say("appMessage", t("Das Avatar-Fenster lädt neu."));
};

$("restart").onclick = async () => {
  $("restart").disabled = true;
  say("appMessage", t("Startet neu …"));
  try {
    const { started } = await request("/api/log");
    await post("/api/restart");
    for (let i = 0; i < 120; i++) {
      // bis zu 60 Sekunden auf den Neustart warten (120 * 500 ms)
      await new Promise((r) => setTimeout(r, 500));
      const log = await request("/api/log").catch(() => null);
      if (log && log.started !== started) {
        sendCommand({ reload: true });
        return say("appMessage", t("Läuft wieder."));
      }
    }
    say("appMessage", t("Das dauert ungewöhnlich lange. Bitte die VTuber Engine per Doppelklick öffnen."), true);
  } catch (err) {
    say("appMessage", t("Neustart hat nicht geklappt: ") + err.message, true);
  } finally {
    $("restart").disabled = false;
  }
};

$("quit").onclick = async () => {
  if (!confirm(t("VTuber Engine beenden?"))) return;
  try {
    await post("/api/quit");
    stopped = true;
    $("offline").textContent = t("Die VTuber Engine ist beendet. Zum Starten wieder doppelklicken und diese Seite neu laden.");
    $("offline").hidden = false;
    $("live").textContent = t("Beendet");
    $("live").classList.remove("on");
    scrollTo(0, 0);
  } catch (err) {
    say("appMessage", t("Beenden hat nicht geklappt: ") + err.message, true);
  }
};

async function showLog() {
  if (!$("logBox").open || stopped) return;
  const log = await request("/api/log").catch(() => null);
  if (!log) return;
  const atEnd = $("log").scrollHeight - $("log").scrollTop - $("log").clientHeight < 20;
  $("log").textContent = log.lines.join("\n");
  if (atEnd) $("log").scrollTop = $("log").scrollHeight;
}
$("logBox").ontoggle = showLog;
setInterval(showLog, 2000);

// ---------- Modelle ----------

const thumbUrl = (m) => `/api/thumb?id=${encodeURIComponent(m.id)}&v=${m.thumbV ?? m.size}`;
const title = (m) => (m.title || m.file.replace(/\.vrm$/i, "")).replace(/_/g, " ");

// Große Vorschau oben: die 2D-Figur, wenn das 2D-Fenster offen ist, sonst das 3D-Modell
function renderPreview() {
  if (!settings) return;
  const img = $("previewImg");
  const ph = $("previewPh");
  const win2d = windows.some((w) => w.kind === "2d");
  let src = null;
  let name = t("Dein Avatar");
  let fig = false;
  if (win2d && settings.figure) {
    const f = [COMIC, ...figures].find((x) => x.id === settings.figure);
    if (f) {
      src = f.images.normal;
      name = f.title;
      fig = true;
    }
  } else {
    const m = models.find((x) => x.id === settings.model);
    if (m) {
      name = title(m);
      if (m.hasThumb) src = thumbUrl(m);
    }
  }
  $("modelName").textContent = name;
  img.classList.toggle("fig", fig && !!src);
  if (src) {
    if (img.getAttribute("src") !== src) img.src = src; // läuft jede Sekunde, nur bei Wechsel laden
    img.hidden = false;
    ph.hidden = true;
  } else {
    img.hidden = true;
    ph.hidden = false;
    ph.textContent = name; // Platzhalter mit dem Namen, bis ein Bild da ist
  }
}

function renderModels() {
  const active = models.find((m) => settings && m.id === settings.model);
  $("models").replaceChildren(...models.map((m) => {
    const li = $("card").content.cloneNode(true).firstElementChild;
    const q = (s) => li.querySelector(s);
    const on = m === active;
    li.classList.toggle("active", on);
    q("h3").textContent = title(m);
    if (m.hasThumb) {
      q("img").src = thumbUrl(m);
      q("img").hidden = false;
      q(".ph").hidden = true;
    } else {
      // noch kein Bild: Platzhalter mit dem Namen
      q("img").hidden = true;
      q(".ph").hidden = false;
      q(".ph").textContent = title(m);
    }
    const mb = (m.size / 1e6).toFixed(0) + " MB";
    q(".meta").textContent = m.error ? t(m.error) : [m.author && t("von ") + m.author, "VRM " + m.vrm, mb].filter(Boolean).join(", ");
    if (!m.error) {
      for (const [ok, yes, no] of [
        [m.blink, t("Zwinkern"), t("Zwinkern")],
        [m.mouth, t("Mund"), t("Mund")],
        [m.fingers, t("Finger"), t("Finger")],
      ]) {
        const c = document.createElement("li");
        c.textContent = ok ? yes : no;
        c.className = ok ? "" : "no";
        if (!ok) c.title = t("Kann dieses Modell nicht");
        q(".can").append(c);
      }
      q(".license").textContent = t("Laut Datei nutzbar ") + t(m.use) + (m.commercial ? t(", auch kommerziell") : t(", nicht kommerziell")) + (m.credit ? t(", Namensnennung nötig") : "") + ".";
    }
    q(".use").textContent = on ? t("Ausgewählt") : t("Verwenden");
    q(".use").disabled = on || !!m.error;
    q(".use").setAttribute("aria-label", `${title(m)} ${on ? t("ist ausgewählt") : t("verwenden")}`);
    q(".use").onclick = () => change({ model: m.id });
    q(".remove").hidden = m.builtin;
    q(".remove").setAttribute("aria-label", title(m) + t(" entfernen"));
    q(".remove").onclick = () => remove(m);
    return li;
  }));
}

async function loadModels() {
  try {
    models = await request("/api/models");
    renderModels();
    renderPreview();
    renderMoods();
    ensureThumbs();
  } catch (err) {
    say("modelMessage", t("Modelle lassen sich nicht laden: ") + err.message, true);
  }
}

// ---------- Vorschaubilder rendern ----------

// Modelle, bei denen das Rendern nicht klappt: nicht bei jedem Laden neu versuchen
const noThumb = new Set();
try {
  for (const id of JSON.parse(sessionStorage.getItem("noThumb") || "[]")) noThumb.add(id);
} catch {}
const markNoThumb = (id) => {
  noThumb.add(id);
  try {
    sessionStorage.setItem("noThumb", JSON.stringify([...noThumb]));
  } catch {}
};

const modelUrl = (m) => (m.id.startsWith("user/") ? "/models/user/" : "/models/") + encodeURIComponent(m.id.split("/")[1]);

let thumbQueue = [];
const thumbQueued = new Set();
let thumbBusy = false;
function ensureThumbs() {
  for (const m of models) {
    if (!m.hasThumb && !m.error && !noThumb.has(m.id) && !thumbQueued.has(m.id)) {
      thumbQueued.add(m.id);
      thumbQueue.push(m);
    }
  }
  pumpThumbs();
}
// Ein Modell nach dem anderen, damit das Dashboard flüssig bleibt
async function pumpThumbs() {
  if (thumbBusy) return;
  thumbBusy = true;
  while (thumbQueue.length) {
    const m = thumbQueue.shift();
    thumbQueued.delete(m.id);
    if (m.hasThumb || m.error || noThumb.has(m.id)) continue;
    try {
      await renderThumb(m);
      await loadModels(); // Liste neu holen, da steht jetzt das fertige Bild drin
    } catch {
      markNoThumb(m.id); // Platzhalter mit dem Namen, kein erneuter Versuch
      renderModels();
      renderPreview();
    }
  }
  thumbBusy = false;
}

// three.js wird erst geladen, wenn wirklich ein Bild fehlt
let threeLibs = null;
async function loadThree() {
  if (!threeLibs) {
    const THREE = await import("three");
    const { GLTFLoader } = await import("three/addons/loaders/GLTFLoader.js");
    const { VRMLoaderPlugin, VRMUtils } = await import("@pixiv/three-vrm");
    threeLibs = { THREE, GLTFLoader, VRMLoaderPlugin, VRMUtils };
  }
  return threeLibs;
}

// Rendert das Modell einmal in ein PNG und schickt es an den Server (Speicher: data/, nicht die VRM-Datei)
async function renderThumb(m) {
  const { THREE, GLTFLoader, VRMLoaderPlugin, VRMUtils } = await loadThree();
  const loader = new GLTFLoader();
  loader.register((parser) => new VRMLoaderPlugin(parser));
  const gltf = await new Promise((res, rej) => loader.load(modelUrl(m), res, undefined, rej));
  const v = gltf.userData.vrm;
  if (!v) throw new Error(t("kein VRM-Avatar"));
  VRMUtils.rotateVRM0(v); // VRM 0.x schaut sonst in die falsche Richtung
  const flip = v.meta?.metaVersion === "0" ? -1 : 1;
  // Arme aus der T-Pose senken
  if (v.humanoid) {
    const l = v.humanoid.getNormalizedBoneNode("leftUpperArm");
    const r = v.humanoid.getNormalizedBoneNode("rightUpperArm");
    if (l) l.rotation.z = -1.2 * flip;
    if (r) r.rotation.z = 1.2 * flip;
  }
  v.update(0); // überträgt die Haltung erst auf das sichtbare Modell
  const scene = new THREE.Scene();
  scene.add(v.scene);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x334455, 0.9));
  const key = new THREE.DirectionalLight(0xffffff, 2.0);
  key.position.set(0.4, 1.8, 2.5);
  scene.add(key);
  const fill = new THREE.DirectionalLight(0xffffff, 0.5);
  fill.position.set(-0.6, 1.2, 1.5);
  scene.add(fill);
  let renderer = null;
  let blob = null;
  try {
    // Ganze Figur möglichst groß ins Bild, auch hohe und breite Modelle
    v.scene.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(v.scene, true);
    const size = box.getSize(new THREE.Vector3());
    const mid = box.getCenter(new THREE.Vector3());
    const fov = 25;
    const dist = (Math.max(size.x, size.y) * 1.1) / (2 * Math.tan((fov * Math.PI) / 360)) + size.z / 2;
    if (!(dist > 0 && dist < 1e4)) throw new Error(t("Modell ohne sichtbare Form"));
    const camera = new THREE.PerspectiveCamera(fov, 1, dist / 100, dist * 3);
    camera.position.set(mid.x, mid.y, mid.z + dist);
    camera.lookAt(mid);
    const canvas = document.createElement("canvas");
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: true });
    renderer.setSize(512, 512, false);
    renderer.setClearColor(0x000000, 0);
    renderer.render(scene, camera);
    blob = await new Promise((done) => canvas.toBlob(done, "image/png"));
  } finally {
    // Modell, Texturen und WebGL-Kontext auch nach einem Fehler freigeben
    VRMUtils.deepDispose(v.scene);
    renderer?.dispose();
    renderer?.forceContextLoss();
  }
  if (!blob) throw new Error(t("kein Bild entstanden"));
  await request("/api/model-thumb?id=" + encodeURIComponent(m.id), { method: "POST", headers: { "X-Avatar": "1" }, body: blob });
}

async function remove(m) {
  if (!confirm(t`„${title(m)}“ von diesem Rechner löschen?`)) return;
  try {
    await request("/api/models?id=" + encodeURIComponent(m.id), { method: "DELETE", headers: { "X-Avatar": "1" } });
    say("modelMessage", t`„${title(m)}“ ist gelöscht.`);
    await loadModels();
    poll();
  } catch (err) {
    say("modelMessage", t("Löschen hat nicht geklappt: ") + err.message, true);
  }
}

async function upload(file) {
  if (!file) return;
  if (!/\.vrm$/i.test(file.name)) return say("modelMessage", t("Bitte eine .vrm-Datei nehmen, andere Formate gehen nicht."), true);
  if (file.size > 300 * 1024 * 1024) return say("modelMessage", t("Die Datei ist größer als 300 MB."), true);
  $("addModel").disabled = true;
  say("modelMessage", t`„${file.name}“ wird hinzugefügt …`);
  try {
    const { id } = await request("/api/models?name=" + encodeURIComponent(file.name), { method: "POST", headers: { "X-Avatar": "1" }, body: file });
    await loadModels();
    await change({ model: id });
    say("modelMessage", t`„${file.name}“ ist da und ausgewählt.`);
  } catch (err) {
    say("modelMessage", t("Hinzufügen hat nicht geklappt: ") + err.message, true);
  } finally {
    $("addModel").disabled = false;
  }
}

// ---------- 2D-Figuren ----------

const COMIC = { id: "builtin/comic", title: t("Comic-Kopf"), images: { normal: "comic.svg" }, builtin: true };

function renderFigures() {
  $("figures").replaceChildren(...[COMIC, ...figures].map((f) => {
    const li = $("card").content.cloneNode(true).firstElementChild;
    const q = (s) => li.querySelector(s);
    const on = !!settings && settings.figure === f.id;
    li.classList.toggle("active", on);
    q("h3").textContent = f.title;
    q("img").src = f.images.normal;
    q("img").className = "fit";
    q("img").hidden = false;
    q(".can").remove();
    q(".license").remove();
    const n = Object.keys(f.images).filter((k) => k !== "rig" && k !== "afk" && !k.startsWith("mood_")).length;
    const moods = MOODS.filter(([m]) => f.images["mood_" + m]).length;
    q(".meta").textContent = f.builtin
      ? t("Folgt Mund, Augen, Brauen und Kopf genau.")
      : f.images.rig ? t("Bewegte Ebenen aus PNGTuber Plus.")
      : n === 1 ? t("1 Bild, bewegt sich nur als Ganzes.") : n + t(" Bilder, wechselt bei Mund und Augen.");
    if (Object.values(f.images).some((u) => u.includes("&anim="))) q(".meta").textContent += t(" Animiert.");
    if (f.images.afk) q(".meta").textContent += t(" Mit AFK-Bild.");
    if (moods) q(".meta").textContent += moods === 1 ? t(" Dazu 1 Stimmung.") : t` Dazu ${moods} Stimmungen.`;
    q(".moods").hidden = !!(f.builtin || f.images.rig);
    q(".moods").setAttribute("aria-label", t`Bilder für Stimmungen von ${f.title}`);
    q(".moods").onclick = () => openMoods(f.id);
    q(".use").textContent = on ? t("Ausgewählt") : t("Verwenden");
    q(".use").disabled = on;
    q(".use").setAttribute("aria-label", `${f.title} ${on ? t("ist ausgewählt") : t("verwenden")}`);
    q(".use").onclick = () => change({ figure: f.id });
    q(".remove").hidden = !!f.builtin;
    q(".remove").setAttribute("aria-label", f.title + t(" entfernen"));
    q(".remove").onclick = () => removeFigure(f);
    return li;
  }));
}

async function loadFigures() {
  try {
    figures = await request("/api/figures");
    renderFigures();
    renderPreview();
    renderMoods();
    showLooks();
  } catch (err) {
    say("figureMessage", t("2D-Figuren lassen sich nicht laden: ") + err.message, true);
  }
}

// Bilder für Stimmungen: jedes wird beim Auswählen sofort gespeichert
let moodTarget = null;
let added = new Set(); // gerade hinzugefügte, noch leere Plätze
const STATE_ENDS = ["", "_mouth", "_blink", "_both"];
const slotOf = (m, end) => (m === "afk" ? "afk" + end : m === "neutral" ? end.slice(1) || "normal" : "mood_" + m + end);
function openMoods(id) {
  const f = figures.find((x) => x.id === id);
  if (!f) return;
  const names = f.names || {};
  const filled = (m) => STATE_ENDS.some((end) => f.images[slotOf(m, end)]);
  const nextFree = MOODS.find(([m]) => m.startsWith("x") && !filled(m) && !added.has(m))?.[0];
  const row = ([m, label]) => {
    const li = document.createElement("li");
    const head = document.createElement("div");
    head.className = "state";
    const b = document.createElement("b");
    b.textContent = label;
    head.append(b);
    if (m !== "afk" && filled(m)) {
      const input = Object.assign(document.createElement("input"), { value: names[m] || "", placeholder: t("Eigener Name"), maxLength: 40 });
      input.setAttribute("aria-label", t`${label}: eigener Name`);
      input.onchange = () => stateRequest(id, { mood: m, name: input.value });
      const select = document.createElement("select");
      select.dataset.state = m;
      select.setAttribute("aria-label", t`${label}: Bilder einer anderen Stimmung zuordnen`);
      select.append(...MOODS.filter(([other]) => filled(other) || !other.startsWith("x") || other === nextFree).map(([other, text]) => {
        const o = new Option(other === m ? t("Verschieben nach …") : text + (filled(other) ? t(" (tauschen)") : ""), other);
        // Neutral darf nie leer werden, dafür braucht der andere Zustand ein Bild mit geschlossenem Mund
        o.disabled = (m === "neutral" && other !== m && !f.images[slotOf(other, "")]) || (other === "neutral" && !f.images[slotOf(m, "")]);
        return o;
      }));
      select.value = m;
      select.onchange = async () => {
        const to = select.value;
        await stateRequest(id, { from: m, to });
        document.querySelector(`[data-state="${to}"]`)?.focus();
      };
      head.append(input, select, movesOf(f, m));
    }
    li.append(head, ...(m === "afk" ? [["", t("Schläft")]] : [["", t("Mund zu")], ["_mouth", t("Mund offen")]]).map(([end, text]) => {
      const slot = slotOf(m, end);
      const cell = document.createElement("div");
      const url = f.images[slot];
      const pick = button(url ? "" : "+", t`${label}, ${text}: Bild wählen`, () => {
        moodTarget = { id, slot };
        $("moodFile").click();
      });
      pick.classList.add("pic");
      if (url) pick.append(Object.assign(new Image(), { src: url, alt: "" }));
      const small = document.createElement("small");
      small.textContent = text;
      cell.append(pick, small);
      if (url && m !== "neutral") cell.append(button(t("Entfernen"), t`${label}, ${text} entfernen`, () => moodRequest({ id, slot }, { method: "DELETE" }), true));
      return cell;
    }));
    return li;
  };
  $("moodTitle").textContent = t`Stimmungen für „${f.title}“`;
  $("moodList").replaceChildren(...MOODS.filter(([m]) => filled(m) || added.has(m)).map(row), row(["afk", "AFK"]));
  const free = MOODS.filter(([m]) => !filled(m) && !added.has(m) && (!m.startsWith("x") || m === nextFree));
  $("moodAdd").hidden = !free.length;
  $("moodAddSelect").replaceChildren(new Option(t("Platz wählen …"), ""), ...free.map(([m, text]) => new Option(text, m)));
  $("moodAddSelect").onchange = (e) => {
    added.add(e.target.value);
    openMoods(id);
  };
  if (!$("moodDialog").open) {
    say("moodError", "", true);
    $("moodDialog").showModal();
  }
}
// Bewegung eines Zustands: wie die Figur oder eigene Werte
const MOVE_NAMES = [["bounce", t("Hüpfen beim Reden"), 2], ["sway", t("Schwingen beim Reden"), 2], ["shake", t("Zittern"), 1], ["float", t("Schweben"), 1]];
const movesOpen = new Set(); // bleibt beim Neuzeichnen offen
function movesOf(f, m) {
  const box = document.createElement("details");
  box.className = "moves-of";
  const own = f.moves?.[m];
  box.open = movesOpen.has(m);
  box.ontoggle = () => movesOpen[box.open ? "add" : "delete"](m);
  const values = own || { bounce: settings.bounce, sway: settings.sway, shake: 0, float: 0 };
  const save = (moves) => stateRequest(f.id, { mood: m, moves });
  box.append(Object.assign(document.createElement("summary"), { textContent: own ? t("Eigene Bewegung") : t("Bewegung: wie eingestellt") }));
  for (const [key, text, max] of MOVE_NAMES) {
    const label = Object.assign(document.createElement("label"), { className: "slider" });
    const out = Object.assign(document.createElement("output"), { textContent: Math.round(values[key] * 100) + " %" });
    const title = document.createElement("span");
    title.append(text, out);
    const input = Object.assign(document.createElement("input"), { type: "range", min: 0, max, step: 0.1, value: values[key] });
    input.dataset.move = key;
    input.oninput = () => (out.textContent = Math.round(input.value * 100) + " %");
    input.onchange = () => save({ ...values, [key]: Number(input.value) });
    label.append(title, input);
    box.append(label);
  }
  if (own) box.append(button(t("Zurücksetzen"), t("Bewegung zurücksetzen"), () => save(null), true));
  return box;
}

async function stateRequest(id, data) {
  try {
    await post("/api/figures/states", { id, ...data });
    say("moodError", "", true);
  } catch (err) {
    say("moodError", t("Hat nicht geklappt: ") + err.message, true);
  }
  await loadFigures();
  openMoods(id);
}
async function moodRequest(target, options) {
  try {
    await request("/api/figures?" + new URLSearchParams(target), { ...options, headers: { "X-Avatar": "1" } });
    say("moodError", "", true);
    added.delete(target.slot.split("_")[1]);
    await loadFigures();
    openMoods(target.id);
  } catch (err) {
    say("moodError", t("Hat nicht geklappt: ") + err.message, true);
  }
}
$("moodFile").onchange = (e) => {
  const file = e.target.files[0];
  e.target.value = "";
  if (!file) return;
  if (!/^image\/(png|webp)$/.test(file.type)) return say("moodError", t`„${file.name}“ ist kein PNG oder WebP.`, true);
  if (file.size > 20 * 1024 * 1024) return say("moodError", t`„${file.name}“ ist größer als 20 MB.`, true);
  moodRequest(moodTarget, { method: "POST", body: file });
};
$("moodClose").onclick = () => $("moodDialog").close();
$("moodDialog").onclose = () => (added = new Set());

async function removeFigure(f) {
  if (!confirm(t`„${f.title}“ von diesem Rechner löschen?`)) return;
  try {
    await request("/api/figures?id=" + encodeURIComponent(f.id), { method: "DELETE", headers: { "X-Avatar": "1" } });
    say("figureMessage", t`„${f.title}“ ist gelöscht.`);
    await loadFigures();
    poll();
  } catch (err) {
    say("figureMessage", t("Löschen hat nicht geklappt: ") + err.message, true);
  }
}

async function importFigure(file) {
  if (!file) return;
  const name = file.name.replace(/\.[^.]+$/, "");
  const headers = { "X-Avatar": "1" };
  if (file.size > 100 * 1024 * 1024) return say("figureMessage", t("Die Datei ist größer als 100 MB."), true);
  $("importFigure").disabled = true;
  say("figureMessage", t`„${file.name}“ wird importiert …`);
  let id = null;
  try {
    let states = {};
    let still = 0;
    if (/\.save$/i.test(file.name)) {
      const data = parseSave(await file.text());
      const rig = await createRig(data);
      rig.draw(0, false, false);
      const still = await new Promise((done) => rig.canvas.toBlob(done, "image/png"));
      ({ id } = await request("/api/figures?" + new URLSearchParams({ name }), { method: "POST", headers, body: still }));
      await request("/api/figures?" + new URLSearchParams({ id, slot: "rig" }), { method: "POST", headers, body: JSON.stringify(data) });
    } else {
      const read = (await isVeado(file)) ? await readVeado(await file.arrayBuffer()) : null;
      still = read?.still || 0;
      const body = read ? JSON.stringify({ states: read.states }) : file;
      ({ id, moods: states } = await request("/api/figures/import?" + new URLSearchParams({ name }), { method: "POST", headers, body }));
    }
    await loadFigures();
    await change({ figure: id });
    // Zeigen, welcher Zustand auf welcher Stimmung gelandet ist
    const extra = MOODS.slice(1).filter(([m]) => m in states).map(([m]) => t`„${states[m]}“${settings.keys["mood:" + m] ? ` (${settings.keys["mood:" + m]})` : ""}`);
    say("figureMessage", t`„${name}“ ist da und ausgewählt.` + (extra.length ? t` Zustände: ${extra.join(", ")}.` : "") + (still ? t` ${still === 1 ? t("Eine Animation war") : still + t(" Animationen waren")} zu groß und ${still === 1 ? t("steht") : t("stehen")} still (höchstens 300 Bilder und 20 MB).` : "") + t(" Jetzt oben „2D-Avatar öffnen“."));
    if (figures.find((f) => f.id === id)?.ask) openFaces(id);
  } catch (err) {
    if (id) await request("/api/figures?id=" + encodeURIComponent(id), { method: "DELETE", headers }).catch(() => {});
    say("figureMessage", t("Import hat nicht geklappt: ") + err.message, true);
  } finally {
    $("importFigure").disabled = false;
  }
}
$("importFigure").onclick = () => $("figureFile").click();
$("figureFile").onchange = (e) => {
  importFigure(e.target.files[0]);
  e.target.value = "";
};

$("addFigure").onclick = () => {
  $("figureForm").reset();
  say("figureError", "", true);
  $("figureDialog").showModal();
};
$("figureCancel").onclick = () => $("figureDialog").close();
$("figureForm").onsubmit = async (e) => {
  e.preventDefault();
  const form = new FormData(e.target);
  const name = form.get("name").trim();
  const files = ["normal", "mouth", "blink", "both"].map((slot) => [slot, form.get(slot)]).filter(([, f]) => f && f.size);
  const big = files.find(([, f]) => f.size > 20 * 1024 * 1024);
  const wrong = files.find(([, f]) => !/^image\/(png|webp)$/.test(f.type));
  if (big) return say("figureError", t`„${big[1].name}“ ist größer als 20 MB.`, true);
  if (wrong) return say("figureError", t`„${wrong[1].name}“ ist kein PNG oder WebP.`, true);
  $("figureSave").disabled = true;
  let id = null;
  try {
    for (const [slot, file] of files) {
      const q = new URLSearchParams(id ? { id, slot } : { name, slot });
      ({ id } = await request("/api/figures?" + q, { method: "POST", headers: { "X-Avatar": "1" }, body: file }));
    }
    $("figureDialog").close();
    await loadFigures();
    await change({ figure: id });
    say("figureMessage", t`„${name}“ ist da und ausgewählt. Jetzt oben „2D-Avatar öffnen“.`);
  } catch (err) {
    // Halb angelegte Figur wieder entfernen
    if (id) await request("/api/figures?id=" + encodeURIComponent(id), { method: "DELETE", headers: { "X-Avatar": "1" } }).catch(() => {});
    say("figureError", t("Hat nicht geklappt: ") + err.message, true);
  } finally {
    $("figureSave").disabled = false;
  }
};

$("addModel").onclick = () => $("file").click();
$("file").onchange = (e) => {
  upload(e.target.files[0]);
  e.target.value = "";
};
let dragDepth = 0;
const drag = (d) => document.body.classList.toggle("dragging", (dragDepth = Math.max(0, d)) > 0);
addEventListener("dragenter", () => drag(dragDepth + 1));
addEventListener("dragleave", () => drag(dragDepth - 1));
addEventListener("dragover", (e) => e.preventDefault());
addEventListener("drop", (e) => {
  e.preventDefault();
  drag(0);
  const dropped = [...e.dataTransfer.files];
  const file = dropped[0];
  if (e.target.closest?.("#sachen") || (file && /\.(gif|glb|mp3|wav|ogg|m4a)$/i.test(file.name))) {
    $("sachen").scrollIntoView({ block: "nearest" });
    if (!file) say("itemMessage", t("Das kam ohne Datei an. Speicher das Bild erst und zieh es dann hierher."), true);
    return (async () => {
      for (const f of dropped) await uploadItem(f);
    })();
  }
  if (file && /\.(veadomini|veado|save)$/i.test(file.name)) importFigure(file);
  else upload(file);
});

// ---------- Update ----------

// Versionen als Zahlen vergleichen, nie als Text (sonst wäre 1.10 kleiner als 1.9)
const verTuple = (v) => String(v).split(".").map((x) => parseInt(x, 10) || 0);
const verAbove = (a, b) => {
  const A = verTuple(a), B = verTuple(b);
  for (let i = 0; i < Math.max(A.length, B.length); i++) {
    if ((A[i] || 0) !== (B[i] || 0)) return (A[i] || 0) > (B[i] || 0);
  }
  return false;
};

// Patch Notes rendern: Text aus dem Netz nur als textContent, nie als HTML
function renderNotes(container, entries) {
  container.replaceChildren();
  for (const e of (Array.isArray(entries) ? entries : []).slice(0, 60)) {
    if (!e || typeof e.version !== "string" || !Array.isArray(e.notes)) continue;
    const h = document.createElement("h3");
    h.textContent = "Version " + e.version;
    const ul = document.createElement("ul");
    for (const n of (lang === "en" && Array.isArray(e.en) ? e.en : e.notes).slice(0, 8)) {
      if (typeof n !== "string" || !n.trim()) continue;
      const li = document.createElement("li");
      li.textContent = n.slice(0, 300);
      ul.append(li);
    }
    if (ul.children.length) container.append(h, ul);
  }
}

// Die lokale neu.json (neueste zuerst), nach einem Update die neue Datei
async function loadNeuFile() {
  try {
    const res = await fetch("neu.json", { cache: "no-cache" });
    if (!res.ok) return [];
    const data = await res.json();
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

// Einmalig nach einem Update „Neu in Version X“ zeigen, wegklickbar. Beim allerersten Start nicht.
// previous kommt vom Programm und hilft, wenn dieser Browser noch keine Version kennt.
async function maybeShowNeu(current, previous) {
  let last = null;
  try {
    last = localStorage.getItem("avatarVersion") || previous;
    localStorage.setItem("avatarVersion", current);
  } catch {
    return; // privater Modus: dann lieber gar nichts zeigen
  }
  if (!last || last === current || !verAbove(current, last)) return;
  const entries = (await loadNeuFile()).filter(
    (e) => e && typeof e.version === "string" && verAbove(e.version, last) && !verAbove(e.version, current)
  );
  if (!entries.length) return;
  $("neuTitle").textContent = t`Neu in Version ${current}`;
  renderNotes($("neuDialogNotes"), entries);
  $("neuDialog").showModal();
}
$("neuDialog").addEventListener("click", (e) => {
  if (e.target === $("neuDialog")) $("neuDialog").close(); // Klick neben das Kästchen
});

async function checkUpdate(retry = false) {
  $("updateCheck").disabled = true;
  $("updateText").textContent = t("Suche nach Updates …");
  try {
    const u = await request("/api/update");
    $("updateDot").hidden = !u.available;
    $("updateApply").hidden = !u.available || u.git;
    $("updateBanner").hidden = !u.available;
    const notes = Array.isArray(u.notes) ? u.notes : [];
    if (u.available) {
      $("updateBannerTitle").textContent = t`Version ${u.latest} ist da.`;
      renderNotes($("updateBannerNotes"), notes);
      renderNotes($("updateNotes"), notes);
    }
    $("updateText").textContent = u.error
      ? t`Installiert ist Version ${u.current}. ${u.error}`
      : !u.available
        ? t`Version ${u.current} ist aktuell.`
        : u.git
          ? t`Version ${u.latest} ist da, du hast ${u.current}. Das hier ist ein Git-Ordner, also im Terminal „git pull“ ausführen.`
          : t`Version ${u.latest} ist da, du hast ${u.current}.`;
  } catch (err) {
    if (err instanceof TypeError && !retry) {
      // Programm startet wohl gerade neu, gleich nochmal versuchen
      setTimeout(() => checkUpdate(true), 3000);
      return;
    }
    $("updateText").textContent = t("Die Suche hat nicht geklappt: ") + err.message;
  } finally {
    $("updateCheck").disabled = false;
  }
}
$("updateCheck").onclick = () => checkUpdate();
$("updateApply").onclick = async () => {
  $("updateApply").disabled = $("updateCheck").disabled = true;
  $("updateText").textContent = t("Update wird installiert, das dauert einen Moment …");
  try {
    const { version } = await post("/api/update");
    $("updateText").textContent = t`Version ${version} ist installiert. Die App startet neu …`;
  } catch (err) {
    $("updateText").textContent = err.message;
    $("updateApply").disabled = $("updateCheck").disabled = false;
  }
};

// ---------- Platz in der OBS-Szene ----------

let view = null; // Größe der OBS-Quelle, sobald sie sich gemeldet hat
let shown = null; // was OBS zuletzt zeigen sollte
let placing = null; // Stand beim Ziehen, solange zählt die Abfrage nicht
let placeTimer = null;
let placeSent = Promise.resolve();
const sceneBoxes = [...document.querySelectorAll(".scene-box")];
const placeKind = () => document.querySelector("[name=placeKind]:checked").value;
const placeNow = () => placing || settings["place_" + placeKind()];

function pickKind(kind) {
  if (kind === placeKind()) return;
  placing = null;
  document.querySelector(`[name=placeKind][value="${kind}"]`).checked = true;
}
function showPlace(obsView) {
  view = obsView || view;
  if (shown !== settings.show) {
    shown = settings.show;
    if (shown === "2d" || shown === "3d") pickKind(shown);
  }
  document.querySelector(`[name=show][value="${settings.show}"]`).checked = true;
  document.querySelector(`[name=front][value="${settings.front}"]`).checked = true;
  $("frontBox").hidden = settings.show !== "both";
  for (const c of document.querySelectorAll("[data-react]")) c.checked = settings["react_" + c.dataset.react][c.value];
  drawPlace();
}
function drawPlace() {
  const { w, h } = view || { w: 1920, h: 1080 };
  const ratio = w / h;
  $("scene").style.aspectRatio = ratio;
  const m = models.find((k) => k.id === settings.model);
  for (const box of sceneBoxes) {
    const kind = box.dataset.kind;
    const on = kind === placeKind();
    const three = kind === "3d";
    const [x, y, size, mirror] = on ? placeNow() : settings["place_" + kind];
    const width = (size / ratio) * (three ? 1 : 320 / 340);
    box.hidden = !on && settings.show !== "both";
    box.classList.toggle("on", on);
    Object.assign(box.style, { left: (x - width / 2) * 100 + "%", bottom: y * 100 + "%", width: width * 100 + "%", height: size * 100 + "%", zIndex: kind === settings.front ? 2 : 1 });
    const src = three ? m?.hasThumb && thumbUrl(m) : [COMIC, ...figures].find((f) => f.id === settings.figure)?.images.normal;
    const img = box.firstElementChild;
    img.hidden = !src;
    if (src && img.getAttribute("src") !== src) img.src = src;
    img.style.transform = mirror ? "scaleX(-1)" : "";
  }
  const [, , size, mirror] = placeNow();
  if (!$("placeSize").matches(":active")) $("placeSize").value = size;
  $("placeSizeOut").textContent = Math.round(size * 100) + " %";
  $("placeMirror").checked = !!mirror;
  $("sceneNote").textContent = view
    ? t`Deine OBS-Quelle ist ${w} x ${h} groß.${Math.abs(ratio - 16 / 9) > 0.05 ? t(" Stell sie auf die Größe deiner Szene, dann hat der Avatar überall Platz.") : ""}`
    : t("Sobald die Quelle in OBS läuft, hat diese Fläche die gleiche Form.");
}
// ---------- Hände in 2D ----------

// Echte offene Hand als Muster: x, y, Tiefe der 21 Punkte
const SAMPLE = [[0.12, 0.44, 0], [-0.1, 0.39, 0.06], [-0.25, 0.24, 0.11], [-0.35, 0.09, 0.14], [-0.45, -0.01, 0.19], [-0.13, 0.03, 0.14], [-0.19, -0.2, 0.2], [-0.22, -0.35, 0.24], [-0.24, -0.47, 0.26], [0, 0, 0.14], [-0.02, -0.26, 0.2], [-0.03, -0.43, 0.23], [-0.04, -0.56, 0.26], [0.12, 0.01, 0.15], [0.14, -0.23, 0.21], [0.15, -0.39, 0.25], [0.16, -0.51, 0.28], [0.22, 0.05, 0.15], [0.27, -0.14, 0.2], [0.3, -0.25, 0.24], [0.33, -0.35, 0.26]];
const lookNow = () => settings.hand_looks[settings.figure] || DEFAULT_LOOK;
const setLook = (values) => change({ hand_looks: { ...settings.hand_looks, [settings.figure]: { ...lookNow(), ...values } } });
const lookDraw = {};
$("looks").replaceChildren(...LOOKS.map(([style, name]) => {
  const label = document.createElement("label");
  const input = Object.assign(document.createElement("input"), { type: "radio", name: "look", value: style });
  // Helle Farbe für den Handschuh, solange noch Hautfarbe eingestellt ist
  input.onchange = () => setLook({ style, ...(style === "glove" && lookNow().color === DEFAULT_LOOK.color ? { color: "#ffffff" } : {}) });
  const box = document.createElement("span");
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "50 30 220 240");
  svg.setAttribute("aria-hidden", "true");
  box.append(svg, t(name));
  label.append(input, box);
  lookDraw[style] = createArms(svg);
  return label;
}));
let looksKey = "";
function showLooks() {
  if (!settings) return;
  const f = figureNow();
  const look = lookNow();
  if (document.activeElement !== $("lookColor")) $("lookColor").value = look.color;
  const key = JSON.stringify([f?.id, look, settings.hands]);
  if (key === looksKey) return;
  looksKey = key;
  document.querySelector(`[name=look][value="${look.style}"]`).checked = true;
  $("lookNote").textContent = t`So sehen die Hände bei „${f?.title || t("deiner Figur")}“ aus. Jede Figur merkt sich ihre eigenen.${settings.hands ? "" : t(" Gerade sind Hände ganz oben ausgeschaltet.")}`;
  const right = { t: 0, flat: SAMPLE.map(([x, y]) => ({ x: x * 1.25, y: y * 1.25 })), pts: SAMPLE.map(([, , z]) => ({ z })) };
  for (const [style, draw] of Object.entries(lookDraw)) for (let i = 0; i < 2; i++) draw({ left: null, right }, 0, 10, false, { style, color: look.color });
  showSwatches(f);
}
// Häufigste Farben der Figur als Vorschlag, ohne Umriss und fast gleiche Töne
let swatchesFor = null;
async function showSwatches(f) {
  const src = f?.images.normal;
  if (src === swatchesFor) return;
  swatchesFor = src;
  const colors = [DEFAULT_LOOK.color, "#ffffff"];
  try {
    const img = Object.assign(new Image(), { src });
    await img.decode();
    const canvas = Object.assign(document.createElement("canvas"), { width: 64, height: 64 });
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, 64, 64);
    const { data } = ctx.getImageData(0, 0, 64, 64);
    const count = new Map();
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] < 250 || Math.max(data[i], data[i + 1], data[i + 2]) < 60) continue;
      const k = [0, 1, 2].map((c) => data[i + c] >> 4).join();
      const e = count.get(k) || [0, 0, 0, 0];
      [1, data[i], data[i + 1], data[i + 2]].forEach((v, n) => (e[n] += v));
      count.set(k, e);
    }
    const picked = [];
    for (const [n, ...sum] of [...count.values()].sort((a, b) => b[0] - a[0])) {
      const c = sum.map((v) => Math.round(v / n));
      if (picked.some((p) => Math.hypot(...p.map((v, i) => v - c[i])) < 48)) continue;
      picked.push(c);
      if (picked.length === 5) break;
    }
    colors.unshift(...picked.map((c) => "#" + c.map((v) => v.toString(16).padStart(2, "0")).join("")));
  } catch {
    // dann nur die festen Farben
  }
  if (src !== swatchesFor) return;
  $("lookSwatches").replaceChildren(...[...new Set(colors)].map((c) => {
    const b = button("", t`Farbe ${c}`, () => setLook({ color: c }));
    b.className = "swatch";
    b.style.background = c;
    return b;
  }));
}
$("lookColor").onchange = (e) => setLook({ color: e.target.value });

// ---------- Gegenstände ----------

let shelf = []; // mitgelieferte und hochgeladene Dateien
let itemKind = null;
let itemPick = null; // Nummer des gewählten Gegenstands
let itemDraft = null; // Stand beim Ziehen und Schieben, solange zählt die Abfrage nicht
let itemTimer = null;
let itemsKey = "";
let stageFrame = null;
const itemAvatar = () => (itemKind === "3d" ? settings.model : settings.figure);
const allItems = () => itemDraft || settings.items;
const myItems = () => allItems().filter((i) => i.avatar === itemAvatar()).sort((a, b) => a.n - b.n);
const fileInfo = (file) => shelf.find((f) => f.file === file) || {};
// Explosionen und Konfetti bringen ihren Ton gleich mit
const START_SOUND = { explosion: "bumm", konfetti: "tusch", puff: "plopp" };
const titleOf = (file) => shelf.find((f) => f.file === file)?.title || file.split("/")[1];
const nameOfItem = (i) => i.name || titleOf(i.file);
// Startwerte, damit die Beispiele gleich richtig sitzen
const START = {
  "2d": { feuer: { y: 0.5, size: 0.7, behind: true }, feuerwand: { y: -0.35, size: 1.5, follow: false }, rauch: { y: 0.55, size: 0.6, behind: true },
    glitzer: { y: 0.1, size: 1.2 }, herzen: { y: 0.4, size: 0.8 }, aura: { y: 0.05, size: 1.7, behind: true }, regen: { y: 0.45, size: 0.9 }, schnee: { size: 1.5, follow: false },
    explosion: { size: 1.6, follow: false }, konfetti: { y: 0.1, size: 1.8, follow: false }, puff: { size: 1.3, follow: false },
    partyhut: { y: 0.47, size: 0.36 }, brille: { y: 0.07, size: 0.48 }, tasse: { x: 0.34, y: -0.34, size: 0.26, follow: false } },
  "3d": {
    feuer: { y: 1.25, z: -0.2, size: 1.7 }, feuerwand: { anchor: "stage", y: -0.6, z: 1.2, size: 4 }, rauch: { y: 1.4, size: 1.3 }, glitzer: { z: 0.9, size: 2.6 },
    herzen: { y: 0.9, z: 0.7, size: 1.6 }, aura: { anchor: "chest", z: -0.8, size: 5 }, regen: { y: 1.5, z: 0.3, size: 2 }, schnee: { anchor: "stage", z: 1.2, size: 4 },
    explosion: { anchor: "stage", z: 1.2, size: 4 }, konfetti: { anchor: "stage", y: 0.7, z: 1.2, size: 4.5 }, puff: { anchor: "stage", z: 1.2, size: 3 },
    partyhut: { y: 1.15, size: 0.9 }, brille: { y: 0.23, z: 0.6, size: 0.75, front: true }, tasse: { anchor: "chest", x: 0.7, y: -0.1, z: 0.9, size: 0.6 } },
};

async function loadItems() {
  try {
    shelf = await request("/api/items");
    itemsKey = "";
    showItems();
  } catch (err) {
    say("itemMessage", t("Gegenstände lassen sich nicht laden: ") + err.message, true);
  }
}
// Standbild eines Effekts oder Zeichen für Dateien ohne Bild
function pictureOf(file) {
  if (fileInfo(file).sound) return "♪";
  if (/\.glb$/i.test(file)) return "3D";
  if (!effectOf(file)) return null;
  const effect = createEffect(file);
  effect.update({ pixel: true }, true);
  return effect.canvas;
}
const thumbOf = (file) => {
  const box = Object.assign(document.createElement("span"), { className: "item-thumb" });
  const art = pictureOf(file);
  if (typeof art === "string") box.textContent = art;
  else if (art) box.append(art);
  else box.append(Object.assign(new Image(), { src: itemUrl(file), alt: "" }));
  return box;
};

// Speichert höchstens alle 100 ms, am Ende immer
let itemsSent = Promise.resolve();
function setItems(items, done = true) {
  itemDraft = items;
  const send = () => {
    itemTimer = null;
    const value = itemDraft;
    itemsSent = itemsSent.then(() => change({ items: value })).then(() => {
      if (itemDraft !== value) return;
      itemDraft = null;
      showItems();
    });
  };
  if (done) {
    clearTimeout(itemTimer);
    send();
  } else itemTimer ??= setTimeout(send, 100);
  showItems();
}
function editItem(values, done) {
  const avatar = itemAvatar();
  setItems(allItems().map((i) => (i.avatar === avatar && i.n === itemPick ? { ...i, ...values } : i)), done);
}
function addItem(file) {
  const used = myItems().map((i) => i.n);
  const n = Array.from({ length: 20 }, (_, i) => i + 1).find((i) => !used.includes(i));
  if (!n) return say("itemMessage", t("Mehr als 20 Gegenstände pro Avatar gehen nicht."), true);
  const normal = itemKind === "3d" ? { y: 1, size: 0.8 } : { y: 0.3, size: 0.35 };
  const builtin = /^builtin\/(\w+)/.exec(file)?.[1];
  const start = START[itemKind][builtin] || normal;
  const { sound, once } = fileInfo(file);
  const tone = sound ? file : START_SOUND[builtin] ? `builtin/${START_SOUND[builtin]}.wav` : "";
  itemPick = n;
  say("itemMessage", "");
  setItems([...allItems(), { n, file, avatar: itemAvatar(), name: "", anchor: "head", x: 0, y: 0, z: 0, rx: 0, ry: 0, rz: 0, on: true, follow: true, behind: false, front: false, pixel: true, auto: false, sound: tone, volume: 0.7, play: once ? Date.now() : 0, ...start }]);
  if (!sound) openStage();
}

const ANCHORS = { head: t("Kopf"), chest: t("Brust"), left: t("Hand rechts im Bild"), right: t("Hand links im Bild"), stage: t("Fest im Raum") };
function showItems() {
  if (!settings) return;
  if (!itemKind) itemKind = kinds.has("3d") ? "3d" : "2d";
  document.querySelector(`[name=itemKind][value="${itemKind}"]`).checked = true;
  const mine = myItems();
  // Namen der Tasten
  for (let n = 1; n <= 20; n++) {
    const names = settings.items.filter((i) => i.n === n && (i.avatar === settings.model || i.avatar === settings.figure)).map(nameOfItem);
    const row = document.querySelector(`[data-row="item:${n}"]`);
    row.hidden = !names.length;
    row.firstElementChild.textContent = t`Gegenstand ${n}${names.length ? `: ${[...new Set(names)].join(t(" und "))}` : ""}`;
  }
  if (!mine.some((i) => i.n === itemPick)) itemPick = mine[0]?.n ?? null;
  const item = mine.find((i) => i.n === itemPick);
  for (const input of $("itemEdit").querySelectorAll("[data-item]")) {
    if (!item || input.matches(":active")) continue;
    const key = input.dataset.item;
    if (input.type === "checkbox") input.checked = item[key];
    else if (document.activeElement !== input || input.type === "range") input.value = item[key];
    if (input.type === "range") input.previousElementSibling.lastElementChild.textContent = showValue(key, item[key]);
  }
  const key = JSON.stringify([itemKind, itemAvatar(), itemPick, mine.map((i) => [i.n, i.file, i.name, i.on, i.sound]), shelf, settings.keys]);
  if (key === itemsKey) return;
  itemsKey = key;
  const avatarName = itemKind === "3d" ? models.find((m) => m.id === settings.model)?.title || t("dein 3D-Modell") : figureNow()?.title || t("deine 2D-Figur");
  $("itemNote").textContent = t`Gerade für „${avatarName}“. Jeder Avatar hat seine eigenen Gegenstände, in Profilen werden sie mitgespeichert.`;
  $("itemTypes").textContent = itemKind === "3d" ? t("GIF, PNG, WebP, 3D-Modelle als GLB und Töne als MP3, WAV, OGG oder M4A, bis 50 MB. Du kannst sie auch einfach hierher ziehen.") : t("GIF, PNG, WebP und Töne als MP3, WAV, OGG oder M4A, bis 50 MB. Du kannst sie auch einfach hierher ziehen.");
  $("itemFile").accept = ".gif,.png,.webp,.mp3,.wav,.ogg,.m4a" + (itemKind === "3d" ? ",.glb" : "");
  $("itemList").replaceChildren(...mine.map((i) => {
    const li = document.createElement("li");
    li.classList.toggle("active", i.n === itemPick);
    const choose = button("", t`${nameOfItem(i)} bearbeiten`, () => {
      itemPick = i.n;
      showItems();
      if (!fileInfo(i.file).sound) openStage();
    });
    choose.className = "choose";
    const text = Object.assign(document.createElement("span"), { textContent: nameOfItem(i) });
    choose.append(thumbOf(i.file), text);
    const k = settings.keys["item:" + i.n];
    const kbd = Object.assign(document.createElement("kbd"), { textContent: k || "", hidden: !k });
    const once = fileInfo(i.file).once;
    const toggle = once ? button(t("Abspielen"), t`${nameOfItem(i)} abspielen`, () => setItems(allItems().map((x) => (x.avatar === i.avatar && x.n === i.n ? { ...x, on: true, play: Date.now() } : x)))) : button(i.on ? t("An") : t("Aus"), `${nameOfItem(i)} ${i.on ? t("ausschalten") : t("einschalten")}`, () => setItems(allItems().map((x) => (x.avatar === i.avatar && x.n === i.n ? { ...x, on: !x.on } : x))));
    if (!once) {
      toggle.setAttribute("aria-pressed", i.on);
      toggle.classList.toggle("primary", i.on);
    }
    li.append(choose, kbd, toggle);
    return li;
  }), ...(mine.length ? [] : [Object.assign(document.createElement("li"), { textContent: t("Noch nichts dran. Such dir unten etwas aus.") })]));
  drawItemEdit(item);
  const cellOf = (f) => {
    const cell = document.createElement("div");
    const pick = button("", t`${f.title} hinzufügen`, () => addItem(f.file));
    pick.classList.add("pic");
    pick.classList.toggle("tone", f.sound);
    pick.classList.toggle("fx", f.fx);
    pick.append(pictureOf(f.file) || Object.assign(new Image(), { src: itemUrl(f.file), alt: "" }));
    cell.append(pick, Object.assign(document.createElement("small"), { textContent: f.title, title: f.title }));
    if (!f.builtin) cell.append(button(t("Löschen"), t`${f.title} löschen`, () => deleteItemFile(f), true));
    return cell;
  };
  if (shelfKey === itemKind + JSON.stringify(shelf)) return;
  shelfKey = itemKind + JSON.stringify(shelf);
  $("fxShelf").replaceChildren(...shelf.filter((f) => f.fx).map(cellOf));
  $("soundShelf").replaceChildren(...shelf.filter((f) => f.sound).map(cellOf));
  $("itemShelf").replaceChildren(...shelf.filter((f) => !f.fx && !f.sound && (itemKind === "3d" || !f.glb)).map(cellOf));
}
let shelfKey = "";
const showValue = (key, v) => (/^r/.test(key) ? Math.round(v) + "°" : key === "size" || key === "volume" ? Math.round(v * 100) + " %" : decimal(Math.round(v * 100) / 100));
function drawItemEdit(item) {
  $("itemEdit").hidden = !item;
  if (!item) return $("itemEdit").replaceChildren();
  const three = itemKind === "3d";
  const flat = !/\.glb$/i.test(item.file);
  const slider = (key, text, min, max, step) => {
    const label = Object.assign(document.createElement("label"), { className: "slider" });
    const title = document.createElement("span");
    title.append(Object.assign(document.createElement("b"), { textContent: text }), Object.assign(document.createElement("output"), { textContent: showValue(key, item[key]) }));
    const input = Object.assign(document.createElement("input"), { type: "range", min, max, step, value: item[key] });
    input.dataset.item = key;
    input.oninput = () => editItem({ [key]: Number(input.value) }, false);
    input.onchange = () => editItem({ [key]: Number(input.value) });
    label.append(title, input);
    return label;
  };
  const check = (key, text) => {
    const label = document.createElement("label");
    const input = Object.assign(document.createElement("input"), { type: "checkbox", checked: item[key] });
    input.dataset.item = key;
    input.onchange = () => editItem({ [key]: input.checked });
    label.append(input, " " + text);
    return label;
  };
  const name = Object.assign(document.createElement("input"), { className: "text", value: item.name, placeholder: titleOf(item.file), maxLength: 40 });
  name.setAttribute("aria-label", t("Name des Gegenstands"));
  name.dataset.item = "name";
  name.onchange = () => editItem({ name: name.value.trim() });
  const info = fileInfo(item.file);
  const parts = [name];
  if (three && !info.sound) {
    const label = Object.assign(document.createElement("label"), { className: "pick", textContent: t("Befestigt an ") });
    const select = document.createElement("select");
    select.append(...Object.entries(ANCHORS).map(([v, text]) => new Option(text, v)));
    select.value = item.anchor;
    select.dataset.item = "anchor";
    select.onchange = () => editItem({ anchor: select.value, x: 0, y: select.value === "head" ? 1 : 0, z: { chest: 0.9, stage: -1.5 }[select.value] || 0 });
    label.append(select);
    parts.push(label);
  }
  const reach = three ? 4 : 1.5;
  if (!info.sound) parts.push(slider("x", t("Links oder rechts"), -reach, reach, 0.01), slider("y", t("Runter oder hoch"), -reach, reach, 0.01), slider("size", t("Größe"), 0.05, three ? 10 : 5, 0.01), slider("rz", t("Drehen"), -180, 180, 1));
  if (three && !info.sound) parts.push(slider("z", t("Nach hinten oder vorn"), -3, 3, 0.02), slider("ry", t("Seitlich drehen"), -180, 180, 1), slider("rx", t("Kippen"), -180, 180, 1));
  const checks = Object.assign(document.createElement("div"), { className: "checks" });
  if (info.sound) checks.append(check("auto", t("Beim Wechsel in diese Szene abspielen")));
  else if (three) checks.append(check("front", t("Immer vor Haaren und Gesicht")));
  else checks.append(check("follow", t("Bewegt sich mit")), check("behind", t("Hinter der Figur")));
  if (info.fx) checks.append(check("pixel", t("Pixel-Look")));
  if (info.once && !info.sound) checks.append(check("auto", t("Beim Wechsel in diese Szene abspielen")));
  if (!info.sound) {
    const label = Object.assign(document.createElement("label"), { className: "pick", textContent: t("Ton dazu ") });
    const select = document.createElement("select");
    select.append(new Option(t("keiner"), ""), ...shelf.filter((f) => f.sound).map((f) => new Option(f.title, f.file)));
    select.value = item.sound;
    select.dataset.item = "sound";
    select.onchange = () => editItem({ sound: select.value, ...(info.once ? { play: Date.now() } : {}) });
    label.append(select);
    parts.push(label);
  }
  if (item.sound) parts.push(slider("volume", t("Lautstärke"), 0, 1, 0.01));
  const remove = button(t("Abnehmen"), t`${nameOfItem(item)} abnehmen`, () => {
    itemPick = null;
    setItems(allItems().filter((x) => !(x.avatar === item.avatar && x.n === item.n)));
  }, true);
  parts.push(checks, remove);
  $("itemEdit").replaceChildren(...parts);
}

async function deleteItemFile(f) {
  if (!confirm(t`„${f.title}“ löschen? Er verschwindet dann bei allen Avataren.`)) return;
  try {
    await request("/api/items?id=" + encodeURIComponent(f.file), { method: "DELETE", headers: { "X-Avatar": "1" } });
    say("itemMessage", t`„${f.title}“ ist gelöscht.`);
    await loadItems();
    poll();
  } catch (err) {
    say("itemMessage", t("Hat nicht geklappt: ") + err.message, true);
  }
}
$("itemAdd").onclick = () => $("itemFile").click();
$("silence").onclick = () => act("silence");
$("itemFile").onchange = async (e) => {
  const list = [...e.target.files];
  e.target.value = "";
  for (const file of list) await uploadItem(file);
};
async function uploadItem(file) {
  if (file.size > 50 * 1024 * 1024) return say("itemMessage", t`„${file.name}“ ist größer als 50 MB.`, true);
  say("itemMessage", t`„${file.name}“ wird gespeichert …`);
  try {
    const { file: id } = await request("/api/items?name=" + encodeURIComponent(file.name), { method: "POST", headers: { "X-Avatar": "1" }, body: file });
    await loadItems();
    if (itemKind === "2d" && fileInfo(id).glb) {
      itemKind = "3d"; // 3D-Modelle gehen nur am 3D-Avatar
      itemPick = null;
      if (stageFrame) openStage();
    }
    addItem(id);
  } catch (err) {
    say("itemMessage", t("Hat nicht geklappt: ") + err.message, true);
  }
}

// ---------- Szenen ----------

let sceneList = [];
let sceneNow = null;
let sceneBusy = false;
function showScenes(state) {
  for (const r of document.querySelectorAll("[name=soundOut]")) r.checked = r.value === state.settings.sound_out;
  if (sceneBusy) return;
  const key = JSON.stringify([state.scenes, state.scene]);
  if (key === JSON.stringify([sceneList, sceneNow])) return;
  sceneList = state.scenes;
  sceneNow = state.scene;
  $("sceneList").replaceChildren(...sceneList.map((s) => {
    const b = button(s.name, t`Szene ${s.name} zeigen`, () => scene({ do: "use", n: s.n }));
    b.setAttribute("aria-pressed", s.n === sceneNow);
    return b;
  }));
  const name = sceneList.find((s) => s.n === sceneNow)?.name || "";
  if (document.activeElement !== $("sceneName")) $("sceneName").value = name;
  $("sceneDelete").disabled = sceneList.length < 2;
  for (let n = 1; n <= 10; n++) {
    const found = sceneList.find((s) => s.n === n);
    const row = document.querySelector(`[data-row="scene:${n}"]`);
    row.hidden = !found;
    row.firstElementChild.textContent = t`Szene ${n}${found ? `: ${found.name}` : ""}`;
  }
}
async function scene(job) {
  sceneBusy = true;
  busy++;
  try {
    // Erst die letzte Änderung sichern, sie gehört noch zur alten Szene
    if (itemTimer) {
      clearTimeout(itemTimer);
      setItems(itemDraft);
    }
    while (itemDraft) await itemsSent;
    const state = await post("/api/scenes", job);
    sceneBusy = false;
    if (job.do !== "rename") itemPick = null;
    hear(state.sounds);
    say("itemMessage", "");
    if (document.activeElement === $("sceneName")) $("sceneName").blur();
    show(state);
  } catch (err) {
    say("itemMessage", t("Hat nicht geklappt: ") + err.message, true);
  } finally {
    sceneBusy = false;
    busy--;
  }
}
$("sceneNew").onclick = () => scene({ do: "new" });
$("sceneCopy").onclick = () => scene({ do: "copy", name: t`${$("sceneName").value} Kopie` });
$("sceneDelete").onclick = () => confirm(t`Szene „${$("sceneName").value}“ löschen?`) && scene({ do: "delete", n: sceneNow });
$("sceneName").onchange = () => scene({ do: "rename", n: sceneNow, name: $("sceneName").value });
for (const r of document.querySelectorAll("[name=soundOut]")) r.onchange = () => change({ sound_out: r.value });
for (const radio of document.querySelectorAll("[name=itemKind]")) {
  radio.onchange = () => {
    itemKind = radio.value;
    itemPick = null;
    if (stageFrame) openStage();
    showItems();
  };
}

// Vorschau: der echte Avatar in einem Rahmen. Lädt erst auf Wunsch und verschwindet, wenn man wegscrollt.
function openStage() {
  if (stageFrame?.dataset.kind === itemKind) return;
  stageFrame?.remove();
  stageFrame = document.createElement("iframe");
  stageFrame.title = t("Vorschau");
  stageFrame.tabIndex = -1;
  stageFrame.dataset.kind = itemKind;
  stageFrame.src = itemKind + ".html?obs=preview";
  $("itemPreview").hidden = true;
  $("itemStage").append(stageFrame);
}
$("itemPreview").onclick = openStage;
new IntersectionObserver(([e]) => {
  if (e.isIntersecting || !stageFrame) return;
  stageFrame.remove();
  stageFrame = null;
  $("itemPreview").hidden = false;
}, { rootMargin: "300px" }).observe($("itemStage"));

let itemDrag = null;
let itemDragEnd = false;
const moveItem = (dx, dy, from) => stageFrame?.contentWindow.postMessage({ drag: { n: itemPick, from, dx, dy } }, location.origin);
const pickedItem = () => myItems().find((i) => i.n === itemPick);
const spotOf = ({ x, y, z }) => ({ x, y, z });
addEventListener("message", (e) => {
  if (e.origin !== location.origin || e.source !== stageFrame?.contentWindow || e.data?.dragged?.n !== itemPick) return;
  editItem(spotOf(e.data.dragged), itemDragEnd);
});
$("itemStage").onpointerdown = (e) => {
  const item = pickedItem();
  if (!item || !stageFrame) return;
  e.preventDefault();
  $("itemStage").focus({ preventScroll: true });
  $("itemStage").setPointerCapture(e.pointerId);
  itemDrag = { x: e.clientX, y: e.clientY, from: spotOf(item) };
  itemDragEnd = false;
};
$("itemStage").onpointermove = (e) => itemDrag && moveItem(e.clientX - itemDrag.x, e.clientY - itemDrag.y, itemDrag.from);
$("itemStage").onpointerup = $("itemStage").onpointercancel = (e) => {
  if (!itemDrag) return;
  itemDragEnd = true;
  moveItem(e.clientX - itemDrag.x, e.clientY - itemDrag.y, itemDrag.from);
  itemDrag = null;
};
$("itemStage").onkeydown = (e) => {
  const step = { ArrowLeft: [-3, 0], ArrowRight: [3, 0], ArrowUp: [0, -3], ArrowDown: [0, 3] }[e.key];
  const item = pickedItem();
  if (!step || !item) return;
  e.preventDefault();
  itemDragEnd = true;
  moveItem(...step, spotOf(item));
};

// Beim Ziehen höchstens alle 100 ms speichern, am Ende immer
function setPlace(next, done = true) {
  const low = [-0.3, -1, 0.15];
  const high = [1.3, 1, 3];
  placing = next.map((v, i) => (i < 3 ? Math.min(high[i], Math.max(low[i], v)) : v));
  drawPlace();
  const key = "place_" + placeKind();
  const send = () => {
    placeTimer = null;
    const value = placing;
    placeSent = placeSent.then(() => change({ [key]: value })).then(() => {
      if (placing === value && !dragFrom) placing = null;
    });
  };
  if (done) {
    clearTimeout(placeTimer);
    send();
  } else placeTimer ??= setTimeout(send, 100);
}

let dragFrom = null;
for (const box of sceneBoxes) {
  box.onpointerdown = (e) => {
    e.preventDefault(); // sonst markiert der Browser das Bild und bricht das Ziehen ab
    pickKind(box.dataset.kind);
    drawPlace();
    box.focus({ preventScroll: true });
    box.setPointerCapture(e.pointerId);
    dragFrom = { x: e.clientX, y: e.clientY, place: [...placeNow()] };
  };
  box.onpointermove = (e) => {
    if (!dragFrom) return;
    const r = $("scene").getBoundingClientRect();
    const [x, y, ...rest] = dragFrom.place;
    let up = y - (e.clientY - dragFrom.y) / r.height;
    if (Math.abs(up) < 0.03) up = 0; // am unteren Rand einrasten
    setPlace([x + (e.clientX - dragFrom.x) / r.width, up, ...rest], false);
  };
  box.onpointerup = box.onpointercancel = () => {
    if (!dragFrom) return;
    dragFrom = null;
    setPlace(placeNow());
  };
  box.onkeydown = (e) => {
    const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key];
    if (!step) return;
    e.preventDefault();
    pickKind(box.dataset.kind);
    const [x, y, ...rest] = placeNow();
    setPlace([x + step[0] * 0.01, y + step[1] * 0.01, ...rest]);
  };
}
for (const name of ["show", "front", "power"]) {
  for (const r of document.querySelectorAll(`[name=${name}]`)) r.onchange = () => change({ [name]: r.value });
}
for (const c of document.querySelectorAll("[data-react]")) {
  const key = "react_" + c.dataset.react;
  c.onchange = () => change({ [key]: { ...settings[key], [c.value]: c.checked } });
}
document.querySelectorAll("[name=placeKind]").forEach((r) => (r.onchange = () => {
  placing = null;
  drawPlace();
}));
document.querySelectorAll("[data-place]").forEach((b) => (b.onclick = () => {
  const [, , size, mirror] = placeNow();
  if (b.dataset.place === "reset") return setPlace([0.5, 0, 1, 0]);
  const edge = (0.38 * size * (view?.h || 9)) / (view?.w || 16); // Körper ganz im Bild, die Hände dürfen an den Rand
  setPlace([{ left: edge, middle: 0.5, right: 1 - edge }[b.dataset.place], 0, size, mirror]);
}));
$("placeSize").oninput = () => {
  const [x, y, , mirror] = placeNow();
  setPlace([x, y, Number($("placeSize").value), mirror], false);
};
$("placeSize").onchange = () => setPlace([...placeNow()]);
$("placeMirror").onchange = (e) => setPlace([...placeNow().slice(0, 3), e.target.checked ? 1 : 0]);

// ---------- Twitch ----------

const TWITCH_TIMES = ["twitch_pause", "twitch_user_pause", "twitch_hold"];
let twitch = null;
let twitchShown = ""; // läuft jede Sekunde, Listen nur bei Änderungen neu bauen

const showSeconds = (id) => (document.querySelector(`output[for=${id}]`).textContent = t`${$(id).value} Sekunden`);

function showTwitch(state) {
  twitch = state.twitch;
  const on = twitch.status === "live" || twitch.status === "connecting";
  $("twitchLogin").hidden = on;
  $("twitchLogin").disabled = !twitch.ready;
  $("twitchLogin").textContent = twitch.status === "code" ? t("Neuen Code holen") : t("Bei Twitch anmelden");
  $("twitchLogout").hidden = twitch.status === "off";
  $("twitchLogout").textContent = on ? t("Abmelden") : t("Abbrechen");
  $("twitchCode").hidden = twitch.status !== "code";
  if (twitch.code) {
    $("twitchCodeText").textContent = twitch.code;
    $("twitchUrl").href = twitch.url;
  }
  const text = !twitch.ready ? t("In dieser Version fehlt noch die Twitch-Kennung.")
    : twitch.status === "live" ? t`Verbunden als ${twitch.login}.`
    : twitch.status === "connecting" ? t("Verbinde mit Twitch …")
    : twitch.status === "code" ? t("Warte auf deine Bestätigung …") : t("Nicht angemeldet.");
  // Nur bei Änderung schreiben, sonst liest ein Screenreader es jede Sekunde vor
  const put = (id, value, bad) => $(id).textContent !== value && say(id, value, bad);
  put("twitchState", text);
  put("twitchMessage", twitch.error ? t(twitch.error) : "", true);
  const stop = settings.twitch_stop;
  $("twitchStop").classList.toggle("primary", stop);
  $("twitchStop").setAttribute("aria-pressed", stop);
  const label = stop ? t("Wieder freigeben") : t("Notstopp");
  if ($("twitchStop").textContent !== label) $("twitchStop").textContent = label;
  put("twitchStopState", stop ? t("Notstopp ist an. Zuschauer lösen nichts aus.") : "");
  for (const id of TWITCH_TIMES) {
    if (!$(id).matches(":active")) $(id).value = settings[id];
    showSeconds(id);
  }
  const key = JSON.stringify([settings.twitch_rules, settings.figure, twitch.rewards, twitch.points, twitch.status, twitch.extra, twitch.relogin]);
  if (key === twitchShown) return;
  twitchShown = key;
  renderTwitch();
}

const twitchTitle = (rule) => rule.kind === "follow" ? t("Neuer Follow") : rule.kind === "sub" ? t("Neuer Sub") : rule.title;
const twitchActionName = (action) => {
  const [kind, name] = action.split(":");
  return (kind === "mood" && stateLabel(figureNow() || COMIC, name)) || ACTIONS.find(([id]) => id === action)?.[1] || action;
};

function renderTwitch() {
  $("twitchEmpty").hidden = settings.twitch_rules.length > 0;
  $("twitchRules").replaceChildren(...settings.twitch_rules.map((rule) => {
    const li = document.createElement("li");
    const b = document.createElement("b");
    b.textContent = `${twitchTitle(rule)} → ${twitchActionName(rule.do)}`;
    li.append(
      b,
      button(t("Testen"), t`${twitchTitle(rule)} testen`, () => twitchPost("test", { do: rule.do }, "twitchFormMessage")),
      button(t("Entfernen"), t`${twitchTitle(rule)} entfernen`, () => change({ twitch_rules: settings.twitch_rules.filter((r) => r.kind !== rule.kind || r.match !== rule.match) }), true),
    );
    return li;
  }));
  const keep = (select, options) => {
    const before = select.value;
    select.replaceChildren(...options.map(([value, text]) => new Option(text, value)));
    if (options.some(([value]) => value === before)) select.value = before;
  };
  // Zusätzliche Zustände nur, wenn die gewählte Figur sie hat
  const extra = new Set(statesOf(figureNow() || COMIC));
  keep($("twitchDo"), ACTIONS.filter(([id]) => id.startsWith("emote:") || (id.startsWith("mood:") && id !== "mood:neutral" && (!/^mood:x/.test(id) || extra.has(id.slice(5)))))
    .map(([id]) => [id, twitchActionName(id)]));
  keep($("twitchReward"), twitch.rewards.map((r) => [r.id, r.title]));
  showTwitchKind();
}

function showTwitchKind() {
  const kind = $("twitchKind").value;
  const reward = kind === "reward";
  $("twitchCommand").hidden = kind !== "chat";
  $("twitchReward").hidden = !reward || !twitch.rewards.length;
  $("twitchReload").hidden = !reward || !twitch.login;
  if (kind === "follow" || kind === "sub") {
    return say("twitchFormMessage", twitch.relogin ? t("Für Follows und Subs einmal abmelden und neu anmelden.")
      : twitch.status === "live" && !twitch.extra.includes(kind) ? t("Twitch meldet das für deinen Kanal nicht. Subs gibt es erst als Affiliate oder Partner.")
      : kind === "follow" ? t("Jede Person zählt einmal, bis du die App neu startest.")
      : t("Zählt neue und verschenkte Subs, Verlängerungen nur, wenn sie im Chat geteilt werden. Ein Geschenk an mehrere zählt einmal."));
  }
  say("twitchFormMessage", !reward || twitch.rewards.length ? ""
    : !twitch.login ? t("Erst bei Twitch anmelden.")
    : twitch.points === false ? t("Kanalpunkte gibt es bei Twitch erst als Affiliate oder Partner. Chatbefehle gehen trotzdem.")
    : t("Noch keine Belohnungen gefunden. Leg sie bei Twitch an und lade sie hier neu."));
}

async function twitchPost(what, body = {}, where = "twitchMessage") {
  busy++;
  try {
    const state = await post("/api/twitch/" + what, body);
    say(where, "");
    if (busy === 1) show(state);
  } catch (err) {
    say(where, err.message, true);
  } finally {
    busy--;
  }
}

$("twitchLogin").onclick = () => twitchPost("login");
$("twitchLogout").onclick = () => twitchPost("logout");
$("twitchReload").onclick = () => twitchPost("rewards", {}, "twitchFormMessage");
$("twitchStop").onclick = async () => {
  await act(settings.twitch_stop ? "viewers:go" : "viewers:stop");
  poll();
};
$("twitchKind").onchange = showTwitchKind;
for (const id of TWITCH_TIMES) {
  $(id).oninput = () => showSeconds(id);
  $(id).onchange = () => change({ [id]: Number($(id).value) });
}
$("twitchForm").onsubmit = async (e) => {
  e.preventDefault();
  const kind = $("twitchKind").value;
  const command = "!" + $("twitchCommand").value.trim().replace(/^!+/, "").toLowerCase();
  const match = kind === "chat" ? command : kind === "reward" ? $("twitchReward").value : kind;
  if (kind === "chat" && !/^![\p{L}\p{N}_-]{1,30}$/u.test(match)) return say("twitchFormMessage", t("Ein Befehl ist ein einzelnes Wort aus Buchstaben und Zahlen, zum Beispiel !winken."), true);
  if (!match) return;
  if (settings.twitch_rules.some((r) => r.kind === kind && r.match === match)) return say("twitchFormMessage", t("Das ist schon zugeordnet. Entferne erst den alten Eintrag."), true);
  if (settings.twitch_rules.length >= 50) return say("twitchFormMessage", t("Mehr als 50 Zuordnungen gehen nicht."), true);
  const title = kind !== "reward" ? match : $("twitchReward").selectedOptions[0].textContent;
  await change({ twitch_rules: [...settings.twitch_rules, { kind, match, title, do: $("twitchDo").value }] });
  $("twitchCommand").value = "";
  showTwitchKind();
};

// ---------- OBS-Anleitung ----------

$("obsUrl").textContent = `${location.origin.replace("localhost", "127.0.0.1")}/obs.html`;
$("obsCopy").onclick = async () => {
  try {
    await navigator.clipboard.writeText($("obsUrl").textContent);
    $("obsCopy").textContent = t("Kopiert");
    setTimeout(() => ($("obsCopy").textContent = t("Adresse kopieren")), 1500);
  } catch {
    getSelection().selectAllChildren($("obsUrl")); // dann von Hand kopieren
  }
};

const showOs = (os) => (document.body.dataset.os = os);
document.querySelectorAll("[name=os]").forEach((r) => (r.onchange = () => showOs(r.value)));
if (/Windows/.test(navigator.userAgent)) document.querySelector("[name=os][value=win]").checked = true;
showOs(document.querySelector("[name=os]:checked").value);

await loadModels();
await loadFigures();
await loadProfiles();
await loadItems();
fillDevices();
await poll();
setInterval(poll, 1000);
checkUpdate();
// Patch Notes unter „Programm“ nachlesbar, neueste zuerst
loadNeuFile().then((all) => renderNotes($("neuList"), all));
