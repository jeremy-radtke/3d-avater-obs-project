// Liest Mini-Avatare aus veadotube (.veado). Format: https://veado.tube/docs/tech/file/
// Animierte Bilder werden zu animierten PNGs.
import { t } from "./lang.js";
const BAD = t("Die Datei ist beschädigt oder aus einer Version, die wir nicht kennen.");
const MAX_SIDE = 8192;

function reader(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let p = 0;
  const r = {
    get left() {
      return bytes.length - p;
    },
    u8: () => view.getUint8(p++),
    u32: () => view.getUint32((p += 4) - 4, true),
    f64: () => view.getFloat64((p += 8) - 8, true),
    text4: () => String.fromCharCode(...r.take(4)),
    skip: (n) => (p += n),
    take(n) {
      if (n > r.left) throw new Error(BAD);
      return bytes.subarray(p, (p += n));
    },
    varint() {
      let v = 0;
      for (let shift = 0; shift < 35; shift += 7) {
        const b = r.u8();
        v += (b & 127) * 2 ** shift;
        if (b < 128) return v;
      }
      throw new Error(BAD);
    },
    string: () => new TextDecoder().decode(r.take(r.varint())),
  };
  return r;
}

// „VeadoDelta“: Unterschiede von Pixel zu Pixel, mit kurzen Codes und Läufen von Nullen
function readChannel(words, out, channel, pixels, start, alpha) {
  let value = start;
  let word = 0;
  let bit = 0;
  const next = () => {
    if (word >= words.length) throw new Error(BAD);
    const b = (words[word] >>> bit) & 1;
    if (++bit === 32) {
      bit = 0;
      word++;
    }
    return b;
  };
  const bits = (n) => {
    let v = 0;
    for (let i = 0; i < n; i++) v |= next() << i;
    return v;
  };
  let zeros = 0;
  for (let i = 0; i < pixels; i++) {
    if (alpha && !out[i * 4 + 3]) continue;
    if (zeros) zeros--;
    else if (next()) {
      if (next()) value += delta(1, 1);
    } else if (next()) value += next() ? delta(5, 2) : delta(3, 1);
    else if (next()) value += next() ? delta(17, 4) : delta(9, 3);
    else if (next()) value += next() ? delta(65, 6) : delta(33, 5);
    else zeros = bits(8) + 6;
    out[i * 4 + channel] = value &= 255;
  }
  function delta(from, n) {
    const size = from + bits(n);
    return next() ? size : -size;
  }
}

function pixelsOf(chunk) {
  const r = reader(chunk);
  const w = r.u32();
  const h = r.u32();
  if (!w || !h || w > MAX_SIDE || h > MAX_SIDE) throw new Error(BAD);
  const format = r.text4();
  let out = new Uint8ClampedArray(w * h * 4);
  if (format === "RAW.") out.set(r.take(out.length));
  else if (format === "VDD.") {
    const data = r.take(r.left & ~3).slice();
    const words = new Uint32Array(data.buffer);
    let at = 4;
    [3, 0, 1, 2].forEach((channel, i) => {
      const size = words[i];
      if (size >= 0xffffff00) {
        for (let k = channel; k < out.length; k += 4) out[k] = size & 255;
        return;
      }
      if (at + size > words.length) throw new Error(BAD);
      readChannel(words.subarray(at, at + size), out, channel, w * h, channel === 3 ? 255 : 0, channel !== 3);
      at += size;
    });
  } else throw new Error(BAD);
  // Gespeichert wird von unten nach oben
  const image = new ImageData(w, h);
  for (let y = 0; y < h; y++) image.data.set(out.subarray(y * w * 4, (y + 1) * w * 4), (h - 1 - y) * w * 4);
  return image;
}

// Ein Bild der Animation auf die volle Fläche setzen und als PNG liefern
async function framePng(chunks, { texture, x, y }, w, h) {
  const chunk = chunks.get(texture);
  if (chunk?.type !== "ABMP") throw new Error(BAD);
  const image = pixelsOf(chunk.data);
  const canvas = Object.assign(document.createElement("canvas"), { width: w, height: h });
  canvas.getContext("2d").putImageData(image, x, h - y - image.height);
  const blob = await new Promise((done) => canvas.toBlob(done, "image/png"));
  return new Uint8Array(await blob.arrayBuffer());
}

const CRC = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});
function pngChunk(type, ...parts) {
  const size = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(size + 12);
  const view = new DataView(out.buffer);
  view.setUint32(0, size);
  out.set([...type].map((c) => c.charCodeAt(0)), 4);
  let at = 8;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  let crc = 0xffffffff;
  for (let i = 4; i < at; i++) crc = CRC[(crc ^ out[i]) & 255] ^ (crc >>> 8);
  view.setUint32(at, (crc ^ 0xffffffff) >>> 0);
  return out;
}
function pngParts(png) {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const out = { head: null, data: [] };
  for (let at = 8; at + 12 <= png.length; ) {
    const size = view.getUint32(at);
    const type = String.fromCharCode(...png.subarray(at + 4, at + 8));
    const body = png.subarray(at + 8, at + 8 + size);
    if (type === "IHDR") out.head = body;
    if (type === "IDAT") out.data.push(body);
    at += 12 + size;
  }
  return out;
}
const u32s = (...list) => {
  const out = new Uint8Array(list.length * 4);
  list.forEach((n, i) => new DataView(out.buffer).setUint32(i * 4, n));
  return out;
};

// Animiertes PNG aus fertigen Einzelbildern, das spielen Browser und OBS von selbst ab
export function animatedPng(pngs, seconds, loops, w, h) {
  let nr = 0;
  const first = pngParts(pngs[0]);
  const out = [pngs[0].subarray(0, 8), pngChunk("IHDR", first.head), pngChunk("acTL", u32s(pngs.length, loops))];
  pngs.forEach((png, i) => {
    const { head, data } = i ? pngParts(png) : first;
    if (head.join() !== first.head.join()) throw new Error(BAD);
    const ms = Math.min(65535, Math.max(1, Math.round((seconds[i] > 0 ? seconds[i] : 0.1) * 1000)));
    // Dauer in Tausendstel, danach Fläche leeren und das nächste Bild ganz neu setzen
    out.push(pngChunk("fcTL", u32s(nr++, w, h, 0, 0), new Uint8Array([ms >> 8, ms & 255, 1000 >> 8, 1000 & 255, 1, 0])));
    for (const part of data) out.push(i ? pngChunk("fdAT", u32s(nr++), part) : pngChunk("IDAT", part));
  });
  out.push(pngChunk("IEND"));
  const all = new Uint8Array(out.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of out) {
    all.set(p, at);
    at += p.length;
  }
  return all;
}

const base64 = (bytes) =>
  new Promise((done) => {
    const r = new FileReader();
    r.onload = () => done(r.result.slice(r.result.indexOf(",") + 1));
    r.readAsDataURL(new Blob([bytes]));
  });

// Grenzen wie in server.py. Was größer ist, bleibt als Standbild.
export const MAX_FRAMES = 300;
export const MAX_FRAME_PIXELS = 300e6;
const MAX_BYTES = 20 * 1024 * 1024;

async function pngOf(chunks, id, cache) {
  const info = chunks.get(id);
  if (info?.type !== "AIMG") return null;
  if (cache.has(id)) return cache.get(id); // mehrere Zustände teilen sich oft ein Bild
  const r = reader(info.data);
  const w = r.u32();
  const h = r.u32();
  if (!w || !h || w > MAX_SIDE || h > MAX_SIDE) throw new Error(BAD);
  const count = r.varint();
  const loops = count > 1 ? r.varint() : 0;
  const frames = [];
  const big = count > MAX_FRAMES || count * w * h > MAX_FRAME_PIXELS;
  for (let i = 0; i < (big ? 1 : count); i++) frames.push({ texture: r.u32(), x: r.u32(), y: r.u32(), seconds: r.f64() });
  if (!frames.length) throw new Error(BAD);
  const pngs = [];
  const textures = new Map();
  for (const f of frames) {
    const key = [f.texture, f.x, f.y].join();
    if (!textures.has(key)) textures.set(key, await framePng(chunks, f, w, h));
    pngs.push(textures.get(key));
  }
  let bytes = pngs[0];
  let still = big;
  if (pngs.length > 1) {
    const moving = animatedPng(pngs, frames.map((f) => f.seconds), loops, w, h);
    if (moving.length > MAX_BYTES) still = true;
    else bytes = moving;
  }
  const out = { data: await base64(bytes), still, moving: count > 1 && !still };
  cache.set(id, out);
  return out;
}

// Ergebnis: { states: [{ name, images: { normal, mouth, blink, both } }], moving, still }, Bilder als PNG in Base64.
// moving zählt übernommene Animationen, still die, die zu groß waren.
export async function readVeado(buffer) {
  const bytes = new Uint8Array(buffer);
  const r = reader(bytes);
  r.skip(9); // VEADOTUBE
  const chunks = new Map();
  let list = null;
  while (r.left >= 12) {
    const id = r.u32();
    const type = r.text4();
    const size = r.u32();
    if (!id) break;
    const data = r.take(size);
    chunks.set(id, { type, data });
    if (type === "MLST") list = data;
  }
  if (!list) throw new Error(t("Das ist kein Mini-Avatar. Dynamische Avatare und Szenen aus der veadotube-Vollversion gehen nicht."));
  const states = [];
  const cache = new Map();
  const ids = reader(list);
  while (ids.left >= 4 && states.length < 30) {
    const state = chunks.get(ids.u32());
    if (state?.type !== "MSTA") continue;
    const s = reader(state.data);
    const name = s.string();
    s.skip(4 + 16); // Schalter und vier Vorschaubilder
    const images = {};
    for (const slot of ["normal", "mouth", "blink", "both"]) {
      const png = await pngOf(chunks, s.u32(), cache);
      if (png) images[slot] = png.data;
    }
    if (images.normal) states.push({ name, images });
  }
  if (!states.length) throw new Error(t("In der Datei sind keine passenden Bilder."));
  const all = [...cache.values()];
  return { states, moving: all.filter((i) => i.moving).length, still: all.filter((i) => i.still).length };
}

export const isVeado = async (file) => (await file.slice(0, 9).text()) === "VEADOTUBE";
