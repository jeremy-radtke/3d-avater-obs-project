import { post } from "./link.js";

const $ = (id) => document.getElementById(id);
let models = [];
let settings = null;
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
  settings = state.settings;
  $("preview").dataset.bg = settings.background;
  document.querySelector(`[name=background][value=${settings.background}]`).checked = true;
  $("hands").checked = settings.hands;
  if (document.activeElement !== $("zoom") || !busy) $("zoom").value = settings.zoom;
  showZoom();
  if (changed) renderModels();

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
$("hands").onchange = (e) => change({ hands: e.target.checked });
const showZoom = () => ($("zoomOut").textContent = Math.round($("zoom").value * 100) + " %");
$("zoom").oninput = showZoom;
$("zoom").onchange = () => change({ zoom: Number($("zoom").value) });

$("quit").onclick = async () => {
  if (!confirm("3D-Avatar beenden? Der Avatar lässt sich danach erst nach einem Neustart wieder öffnen.")) return;
  try {
    await post("/api/quit");
    stopped = true;
    $("offline").textContent = "3D-Avatar ist beendet. Du kannst diese Seite schließen.";
    $("offline").hidden = false;
    $("live").textContent = "Beendet";
    $("live").classList.remove("on");
  } catch (err) {
    say("message", "Beenden hat nicht geklappt: " + err.message, true);
  }
};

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
  upload(e.dataTransfer.files[0]);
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
await poll();
setInterval(poll, 1000);
checkUpdate();
