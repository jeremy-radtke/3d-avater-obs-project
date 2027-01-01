// Liest Mini-Avatare aus veadotube (.veado). Format: https://veado.tube/docs/tech/file/
// Übernommen wird von animierten Bildern das erste Bild.
const BAD = "Die Datei ist beschädigt oder aus einer Version, die wir nicht kennen.";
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

async function pngOf(chunks, id) {
  const info = chunks.get(id);
  if (info?.type !== "AIMG") return null;
  const r = reader(info.data);
  const w = r.u32();
  const h = r.u32();
  const frames = r.varint();
  if (frames > 1) r.varint();
  const texture = chunks.get(r.u32());
  const x = r.u32();
  const y = r.u32();
  if (!w || !h || w > MAX_SIDE || h > MAX_SIDE || texture?.type !== "ABMP") throw new Error(BAD);
  const image = pixelsOf(texture.data);
  const canvas = Object.assign(document.createElement("canvas"), { width: w, height: h });
  canvas.getContext("2d").putImageData(image, x, h - y - image.height);
  const url = canvas.toDataURL("image/png");
  return url.slice(url.indexOf(",") + 1);
}

// Ergebnis: [{ name, images: { normal, mouth, blink, both } }], Bilder als PNG in Base64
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
  if (!list) throw new Error("Das ist kein Mini-Avatar. Dynamische Avatare und Szenen aus der veadotube-Vollversion gehen nicht.");
  const states = [];
  const ids = reader(list);
  while (ids.left >= 4 && states.length < 10) {
    const state = chunks.get(ids.u32());
    if (state?.type !== "MSTA") continue;
    const s = reader(state.data);
    const name = s.string();
    s.skip(4 + 16); // Schalter und vier Vorschaubilder
    const images = {};
    for (const slot of ["normal", "mouth", "blink", "both"]) {
      const png = await pngOf(chunks, s.u32());
      if (png) images[slot] = png;
    }
    if (images.normal) states.push({ name, images });
  }
  if (!states.length) throw new Error("In der Datei sind keine passenden Bilder.");
  return states;
}

export const isVeado = async (file) => (await file.slice(0, 9).text()) === "VEADOTUBE";
