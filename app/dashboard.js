import { post, sendCommand } from "./link.js";
import { createRig, parseSave } from "./rig2d.js";

const $ = (id) => document.getElementById(id);
let models = [];
let figures = [];
let settings = null;
let has3d = false;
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
  if (changed) renderModels();
  if (figureChanged) renderFigures();

  has3d = state.windows.some((w) => w.kind === "3d");
  const cam = state.windows.find((w) => w.camera);
  $("live").classList.toggle("on", !!cam);
  $("live").textContent = cam
    ? `Live, ${cam.fps} FPS${cam.face ? "" : ", kein Gesicht im Bild"}`
    : state.windows.length ? "Fenster offen, Kamera noch aus" : "Avatar-Fenster ist zu";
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
    for (let i = 0; i < 40; i++) {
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
await poll();
setInterval(poll, 1000);
checkUpdate();
