import { post, sendCommand, onCommand } from "./link.js";
import { createRig, parseSave } from "./rig2d.js";
import { createMic } from "./mic.js";

const $ = (id) => document.getElementById(id);
let models = [];
let figures = [];
let settings = null;
let has3d = false;
let micLive = false;
let testMic = null; // eigenes Mikrofon nur für den Test im Dashboard
let testTimer = null;
let testTick = null;
let testing = false;
let testDone = false;
let micNoteErr = null;
let busy = 0; // laufende Änderungen, solange überschreibt die Abfrage nichts
let wasOffline = false;
let loadedVersion = null;
let stopped = false;

async function request(path, options) {
  const res = await fetch(path, options);
  const body = await res.json();
  if (!res.ok) throw new Error(body.error || "Unbekannter Fehler");
  return body;
}

function say(id, text, bad = false) {
  $(id).textContent = text;
  $(id).classList.toggle("bad", bad);
}

// ---------- Zustand ----------

function show(state) {
  // Nach einem Update läuft noch die alte Seite, also einmal neu laden
  if (loadedVersion && loadedVersion !== state.version) return location.reload();
  loadedVersion = state.version;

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
  if (changed) renderModels();
  if (figureChanged) renderFigures();

  has3d = state.windows.some((w) => w.kind === "3d");
  const cam = state.windows.find((w) => w.camera || w.mic);
  micLive = state.windows.some((w) => w.mic);
  $("live").classList.toggle("on", !!cam);
  $("live").textContent = cam
    ? `Live, ${cam.fps} FPS${!cam.camera ? ", nur Mikrofon" : cam.face ? "" : ", kein Gesicht im Bild"}`
    : state.windows.length ? "Fenster offen, noch nicht gestartet" : "Avatar-Fenster ist zu";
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
      checkUpdate();
    }
  } catch {
    wasOffline = true;
    $("offline").hidden = false;
    $("live").textContent = "Nicht verbunden";
    $("live").classList.remove("on");
  }
}

async function change(changes) {
  busy++;
  try {
    const state = await post("/api/settings", changes);
    sendCommand({ sync: true });
    say("message", "");
    if (busy === 1) show(state);
  } catch (err) {
    say("message", "Nicht gespeichert: " + err.message, true);
  } finally {
    busy--;
  }
}

// ---------- Steuerung ----------

// Eigenes Fenster ohne Tabs, das OBS sauber aufnehmen kann
function openAvatar(page) {
  const w = window.open(page, "avatar", "popup,width=900,height=900");
  if (!w) return say("message", "Der Browser hat das Fenster blockiert. Bitte Pop-ups für diese Seite erlauben.", true);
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
  if (out) out.textContent = f.value === "0" && f.id !== "mic" ? "aus" : Math.round(f.value * 100) + " %";
  if (f.id === "mic") $("threshold").style.left = dbToPercent(threshold()) + "%";
}

function showInputs() {
  document.querySelector(`[name=mouth][value=${settings.mouth}]`).checked = true;
  for (const f of fields) {
    if (f.type === "checkbox") f.checked = settings[f.id];
    else if (!f.matches(":active")) f.value = settings[f.id];
    showField(f);
  }
  // Pegel und Empfindlichkeit bleiben immer sichtbar, auch bei Mund "Kamera"
  $("micBox").hidden = false;
  $("micUse").hidden = settings.mouth !== "camera" || !testDone;
  if (micLive) micNoteErr = null; // Avatar-Fenster liefert den Pegel, alte Fehlermeldung ist hinfällig
  if (micNoteErr) say("micNote", micNoteErr, true);
  else if (testing) say("micNote", micLive ? "Das Mikrofon läuft schon im Avatar-Fenster, dessen Pegel zählt weiter." : "Sprich rein: Beim Reden soll der Balken über die Markierung gehen, in Ruhe darunter bleiben.");
  else if (micLive) say("micNote", "Beim Reden soll der Balken über die Markierung gehen, in Ruhe darunter bleiben.");
  else say("micNote", "Der Pegel erscheint, sobald das Avatar-Fenster läuft und das Mikrofon erlaubt ist, oder direkt über „Mikrofon testen“.");
  if (!micLive && !testing) $("level").style.width = 0;
  for (const b of document.querySelectorAll("[data-preset]")) {
    const on = Object.entries(PRESETS[b.dataset.preset]).every(([k, v]) => settings[k] === v);
    b.classList.toggle("primary", on);
    b.setAttribute("aria-pressed", on);
  }
}

for (const f of fields) {
  f.oninput = () => showField(f);
  f.onchange = () => {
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
  if (typeof c.level !== "number") return;
  if (!micLive && settings) {
    micLive = true;
    showInputs();
  }
  // Läuft das Mikrofon schon im Avatar-Fenster, zählt weiter dessen Pegel
  if (!testing || micLive) setLevel(c.level);
});

// ---------- Mikrofon testen (eigenes Mikrofon direkt im Dashboard) ----------

const MIC_ERRORS = {
  NotAllowedError: "Mikrofon wurde nicht erlaubt. Bitte im Browser für diese Seite erlauben und nochmal auf „Mikrofon testen“ klicken.",
  NotFoundError: "Kein Mikrofon gefunden. Ist eines angeschlossen?",
  NotReadableError: "Das Mikrofon wird gerade von einem anderen Programm benutzt.",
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
  $("micTest").textContent = "Mikrofon testen";
  if (!micLive) setLevel(-100);
  showInputs();
}

$("micTest").onclick = async () => {
  if (testing) return stopMicTest(); // nochmal klicken stoppt
  const mic = createMic();
  $("micTest").disabled = true; // sonst startet ein zweiter Klick noch ein Mikrofon
  try {
    await mic.start(); // fragt sofort nach der Erlaubnis, Ton wird nur gemessen
  } catch (err) {
    micNoteErr = MIC_ERRORS[err?.name] || "Mikrofon startet nicht: " + (err?.message || String(err));
    showInputs();
    return;
  } finally {
    $("micTest").disabled = false;
  }
  testMic = mic;
  testing = true;
  testDone = true;
  micNoteErr = null;
  $("micTest").textContent = "Test stoppen";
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
        button("Laden", `Profil ${name} laden`, () => useProfile(name)),
        button("Als Datei", `Profil ${name} als Datei speichern`, () => saveFile(name, data), true),
        button("Löschen", `Profil ${name} löschen`, () => dropProfile(name), true),
      );
      return li;
    }));
  } catch (err) {
    say("profileMessage", "Profile lassen sich nicht laden: " + err.message, true);
  }
}

async function useProfile(name) {
  busy++;
  try {
    const state = await post("/api/profiles/load", { name });
    sendCommand({ sync: true });
    show(state);
    say("profileMessage", state.missing.length
      ? `„${name}“ ist geladen, aber ${state.missing.join(" und ")} fehlt auf diesem Rechner.`
      : `„${name}“ ist geladen.`, state.missing.length > 0);
  } catch (err) {
    say("profileMessage", "Laden hat nicht geklappt: " + err.message, true);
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
  if (!confirm(`Profil „${name}“ löschen?`)) return;
  try {
    await request("/api/profiles?id=" + encodeURIComponent(name), { method: "DELETE", headers: { "X-Avatar": "1" } });
    say("profileMessage", `„${name}“ ist gelöscht.`);
    loadProfiles();
  } catch (err) {
    say("profileMessage", "Löschen hat nicht geklappt: " + err.message, true);
  }
}

$("profileForm").onsubmit = async (e) => {
  e.preventDefault();
  const name = $("profileName").value.trim();
  try {
    if (name in (await request("/api/profiles")) && !confirm(`„${name}“ gibt es schon. Überschreiben?`)) return;
    await post("/api/profiles", { name });
    $("profileName").value = "";
    say("profileMessage", `„${name}“ ist gespeichert.`);
    loadProfiles();
  } catch (err) {
    say("profileMessage", "Speichern hat nicht geklappt: " + err.message, true);
  }
};
$("profileImport").onclick = () => $("profileFile").click();
$("profileFile").onchange = async (e) => {
  const file = e.target.files[0];
  e.target.value = "";
  if (!file) return;
  try {
    const data = file.size < 20000 ? JSON.parse(await file.text()) : null;
    if (data?.app !== "3d-avatar" || typeof data.name !== "string") throw new Error("Das ist keine Profil-Datei vom 3D-Avatar.");
    if (data.name in (await request("/api/profiles")) && !confirm(`„${data.name}“ gibt es schon. Überschreiben?`)) return;
    await post("/api/profiles", { name: data.name, settings: data.settings });
    await loadProfiles();
    await useProfile(data.name.trim());
  } catch (err) {
    say("profileMessage", err instanceof SyntaxError ? "Das ist keine Profil-Datei vom 3D-Avatar." : err.message, true);
  }
};

// ---------- Laufen und Emotes ----------

function ready() {
  say("moveMessage", has3d ? "" : "Erst oben den 3D-Avatar öffnen.", !has3d);
  return has3d;
}
document.querySelectorAll("[data-emote]").forEach((b) => (b.onclick = () => ready() && sendCommand({ emote: b.dataset.emote })));
$("center").onclick = () => ready() && sendCommand({ center: true });
document.querySelectorAll("[data-move]").forEach((b) => {
  const [x, z] = b.dataset.move.split(",").map(Number);
  let down = false;
  const go = () => {
    if (down || !ready()) return;
    down = true;
    if (settings.view !== "full") change({ view: "full" });
    sendCommand({ move: [x, z] });
  };
  const stop = () => {
    if (down) sendCommand({ move: [0, 0] });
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
  say("appMessage", "Das Avatar-Fenster lädt neu.");
};

$("restart").onclick = async () => {
  $("restart").disabled = true;
  say("appMessage", "Startet neu …");
  try {
    const { started } = await request("/api/log");
    await post("/api/restart");
    for (let i = 0; i < 120; i++) {
      // bis zu 60 Sekunden auf den Neustart warten (120 * 500 ms)
      await new Promise((r) => setTimeout(r, 500));
      const log = await request("/api/log").catch(() => null);
      if (log && log.started !== started) {
        sendCommand({ reload: true });
        return say("appMessage", "Läuft wieder.");
      }
    }
    say("appMessage", "Das dauert ungewöhnlich lange. Bitte den 3D-Avatar per Doppelklick öffnen.", true);
  } catch (err) {
    say("appMessage", "Neustart hat nicht geklappt: " + err.message, true);
  } finally {
    $("restart").disabled = false;
  }
};

$("quit").onclick = async () => {
  if (!confirm("3D-Avatar beenden?")) return;
  try {
    await post("/api/quit");
    stopped = true;
    $("offline").textContent = "3D-Avatar ist beendet. Zum Starten wieder doppelklicken und diese Seite neu laden.";
    $("offline").hidden = false;
    $("live").textContent = "Beendet";
    $("live").classList.remove("on");
    scrollTo(0, 0);
  } catch (err) {
    say("appMessage", "Beenden hat nicht geklappt: " + err.message, true);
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

const thumbUrl = (m) => `/api/thumb?id=${encodeURIComponent(m.id)}&v=${m.size}`;
const title = (m) => (m.title || m.file.replace(/\.vrm$/i, "")).replace(/_/g, " ");

function renderModels() {
  const active = models.find((m) => settings && m.id === settings.model);
  $("modelName").textContent = active ? title(active) : "Dein Avatar";
  $("previewImg").hidden = !(active && active.hasThumb);
  if (active && active.hasThumb) $("previewImg").src = thumbUrl(active);

  $("models").replaceChildren(...models.map((m) => {
    const li = $("card").content.cloneNode(true).firstElementChild;
    const q = (s) => li.querySelector(s);
    const on = m === active;
    li.classList.toggle("active", on);
    q("h3").textContent = title(m);
    if (m.hasThumb) {
      q("img").src = thumbUrl(m);
      q("img").hidden = false;
    }
    const mb = (m.size / 1e6).toFixed(0) + " MB";
    q(".meta").textContent = m.error ? m.error : [m.author && "von " + m.author, "VRM " + m.vrm, mb].filter(Boolean).join(", ");
    if (!m.error) {
      for (const [ok, yes, no] of [
        [m.blink, "Zwinkern", "Zwinkern"],
        [m.mouth, "Mund", "Mund"],
        [m.fingers, "Finger", "Finger"],
      ]) {
        const c = document.createElement("li");
        c.textContent = ok ? yes : no;
        c.className = ok ? "" : "no";
        if (!ok) c.title = "Kann dieses Modell nicht";
        q(".can").append(c);
      }
      q(".license").textContent = "Laut Datei nutzbar " + m.use + (m.commercial ? ", auch kommerziell" : ", nicht kommerziell") + (m.credit ? ", Namensnennung nötig" : "") + ".";
    }
    q(".use").textContent = on ? "Ausgewählt" : "Verwenden";
    q(".use").disabled = on || !!m.error;
    q(".use").setAttribute("aria-label", `${title(m)} ${on ? "ist ausgewählt" : "verwenden"}`);
    q(".use").onclick = () => change({ model: m.id });
    q(".remove").hidden = m.builtin;
    q(".remove").setAttribute("aria-label", title(m) + " entfernen");
    q(".remove").onclick = () => remove(m);
    return li;
  }));
}

async function loadModels() {
  try {
    models = await request("/api/models");
    renderModels();
  } catch (err) {
    say("modelMessage", "Modelle lassen sich nicht laden: " + err.message, true);
  }
}

async function remove(m) {
  if (!confirm(`„${title(m)}“ von diesem Rechner löschen?`)) return;
  try {
    await request("/api/models?id=" + encodeURIComponent(m.id), { method: "DELETE", headers: { "X-Avatar": "1" } });
    say("modelMessage", `„${title(m)}“ ist gelöscht.`);
    await loadModels();
    poll();
  } catch (err) {
    say("modelMessage", "Löschen hat nicht geklappt: " + err.message, true);
  }
}

async function upload(file) {
  if (!file) return;
  if (!/\.vrm$/i.test(file.name)) return say("modelMessage", "Bitte eine .vrm-Datei nehmen, andere Formate gehen nicht.", true);
  if (file.size > 300 * 1024 * 1024) return say("modelMessage", "Die Datei ist größer als 300 MB.", true);
  $("addModel").disabled = true;
  say("modelMessage", `„${file.name}“ wird hinzugefügt …`);
  try {
    const { id } = await request("/api/models?name=" + encodeURIComponent(file.name), { method: "POST", headers: { "X-Avatar": "1" }, body: file });
    await loadModels();
    await change({ model: id });
    say("modelMessage", `„${file.name}“ ist da und ausgewählt.`);
  } catch (err) {
    say("modelMessage", "Hinzufügen hat nicht geklappt: " + err.message, true);
  } finally {
    $("addModel").disabled = false;
  }
}

// ---------- 2D-Figuren ----------

const COMIC = { id: "builtin/comic", title: "Comic-Kopf", images: { normal: "comic.svg" }, builtin: true };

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
    const n = Object.keys(f.images).filter((k) => k !== "rig").length;
    q(".meta").textContent = f.builtin
      ? "Folgt Mund, Augen, Brauen und Kopf genau."
      : f.images.rig ? "Bewegte Ebenen aus PNGTuber Plus."
      : n === 1 ? "1 Bild, bewegt sich nur als Ganzes." : n + " Bilder, wechselt bei Mund und Augen.";
    q(".use").textContent = on ? "Ausgewählt" : "Verwenden";
    q(".use").disabled = on;
    q(".use").setAttribute("aria-label", `${f.title} ${on ? "ist ausgewählt" : "verwenden"}`);
    q(".use").onclick = () => change({ figure: f.id });
    q(".remove").hidden = !!f.builtin;
    q(".remove").setAttribute("aria-label", f.title + " entfernen");
    q(".remove").onclick = () => removeFigure(f);
    return li;
  }));
}

async function loadFigures() {
  try {
    figures = await request("/api/figures");
    renderFigures();
  } catch (err) {
    say("figureMessage", "2D-Figuren lassen sich nicht laden: " + err.message, true);
  }
}

async function removeFigure(f) {
  if (!confirm(`„${f.title}“ von diesem Rechner löschen?`)) return;
  try {
    await request("/api/figures?id=" + encodeURIComponent(f.id), { method: "DELETE", headers: { "X-Avatar": "1" } });
    say("figureMessage", `„${f.title}“ ist gelöscht.`);
    await loadFigures();
    poll();
  } catch (err) {
    say("figureMessage", "Löschen hat nicht geklappt: " + err.message, true);
  }
}

async function importFigure(file) {
  if (!file) return;
  const name = file.name.replace(/\.[^.]+$/, "");
  const headers = { "X-Avatar": "1" };
  if (file.size > 100 * 1024 * 1024) return say("figureMessage", "Die Datei ist größer als 100 MB.", true);
  $("importFigure").disabled = true;
  say("figureMessage", `„${file.name}“ wird importiert …`);
  let id = null;
  try {
    let count = 1;
    if (/\.save$/i.test(file.name)) {
      const data = parseSave(await file.text());
      const rig = await createRig(data);
      rig.draw(0, false, false);
      const still = await new Promise((done) => rig.canvas.toBlob(done, "image/png"));
      ({ id } = await request("/api/figures?" + new URLSearchParams({ name }), { method: "POST", headers, body: still }));
      await request("/api/figures?" + new URLSearchParams({ id, slot: "rig" }), { method: "POST", headers, body: JSON.stringify(data) });
    } else {
      ({ id, count } = await request("/api/figures/import?" + new URLSearchParams({ name }), { method: "POST", headers, body: file }));
    }
    await loadFigures();
    await change({ figure: id });
    say("figureMessage", (count > 1 ? `${count} Zustände aus „${file.name}“ importiert.` : `„${name}“ ist da und ausgewählt.`) + " Jetzt oben „2D-Avatar öffnen“.");
  } catch (err) {
    if (id) await request("/api/figures?id=" + encodeURIComponent(id), { method: "DELETE", headers }).catch(() => {});
    say("figureMessage", "Import hat nicht geklappt: " + err.message, true);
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
  if (big) return say("figureError", `„${big[1].name}“ ist größer als 20 MB.`, true);
  if (wrong) return say("figureError", `„${wrong[1].name}“ ist kein PNG oder WebP.`, true);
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
    say("figureMessage", `„${name}“ ist da und ausgewählt. Jetzt oben „2D-Avatar öffnen“.`);
  } catch (err) {
    // Halb angelegte Figur wieder entfernen
    if (id) await request("/api/figures?id=" + encodeURIComponent(id), { method: "DELETE", headers: { "X-Avatar": "1" } }).catch(() => {});
    say("figureError", "Hat nicht geklappt: " + err.message, true);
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
  const file = e.dataTransfer.files[0];
  if (file && /\.(veadomini|veado|save)$/i.test(file.name)) importFigure(file);
  else upload(file);
});

// ---------- Update ----------

async function checkUpdate() {
  $("updateCheck").disabled = true;
  $("updateText").textContent = "Suche nach Updates …";
  try {
    const u = await request("/api/update");
    $("updateDot").hidden = !u.available;
    $("updateApply").hidden = !u.available || u.git;
    $("updateText").textContent = u.error
      ? `Installiert ist Version ${u.current}. ${u.error}`
      : !u.available
        ? `Version ${u.current} ist aktuell.`
        : u.git
          ? `Version ${u.latest} ist da, du hast ${u.current}. Das hier ist ein Git-Ordner, also im Terminal „git pull“ ausführen.`
          : `Version ${u.latest} ist da, du hast ${u.current}.`;
  } catch (err) {
    $("updateText").textContent = "Die Suche hat nicht geklappt: " + err.message;
  } finally {
    $("updateCheck").disabled = false;
  }
}
$("updateCheck").onclick = checkUpdate;
$("updateApply").onclick = async () => {
  $("updateApply").disabled = $("updateCheck").disabled = true;
  $("updateText").textContent = "Update wird installiert, das dauert einen Moment …";
  try {
    const { version } = await post("/api/update");
    $("updateText").textContent = `Version ${version} ist installiert. Die App startet neu …`;
  } catch (err) {
    $("updateText").textContent = err.message;
    $("updateApply").disabled = $("updateCheck").disabled = false;
  }
};

// ---------- OBS-Anleitung ----------

const showOs = (os) => (document.body.dataset.os = os);
document.querySelectorAll("[name=os]").forEach((r) => (r.onchange = () => showOs(r.value)));
if (/Windows/.test(navigator.userAgent)) document.querySelector("[name=os][value=win]").checked = true;
showOs(document.querySelector("[name=os]:checked").value);

await loadModels();
await loadFigures();
await loadProfiles();
await poll();
setInterval(poll, 1000);
checkUpdate();
