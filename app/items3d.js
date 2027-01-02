// Gegenstände an 3D-Modellen: GLB-Dateien, Bilder, GIFs oder Effekte, befestigt an Kopf, Brust, Hand oder fest im Raum.
// Alle Maße in Kopfgrößen des Modells, damit dieselben Werte bei großen und kleinen Figuren passen.
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { itemUrl, sharp } from "./items2d.js";
import { createEffect, effectOf } from "./effects.js";

const BONES = { head: ["head"], chest: ["upperChest", "chest", "spine"], left: ["leftHand", "leftLowerArm"], right: ["rightHand", "rightLowerArm"] };
const DEG = Math.PI / 180;
const loader = new GLTFLoader();
const textures = new THREE.TextureLoader();

// Bild auf einer Fläche mit Kantenlänge 1
function plane(map, w, h, soft) {
  map.colorSpace = THREE.SRGBColorSpace;
  const k = 1 / Math.max(w, h);
  // alphaTest lässt Haare und Bild sauber ineinandergreifen, weicher Rauch würde damit ausgestanzt
  const material = new THREE.MeshBasicMaterial({ map, transparent: true, alphaTest: soft ? 0.01 : 0.05, depthWrite: !soft, side: THREE.DoubleSide, toneMapped: false });
  return new THREE.Mesh(new THREE.PlaneGeometry(w * k, h * k), material);
}
function crisp(map) {
  map.magFilter = map.minFilter = THREE.NearestFilter;
  map.generateMipmaps = false;
}

// Bewegte GIFs, PNGs und WebPs: Bild für Bild auf eine Zeichenfläche. null heißt: steht still oder der Browser kann es nicht.
async function loadAnimated(file) {
  if (!("ImageDecoder" in window)) return null;
  const res = await fetch(itemUrl(file));
  const type = res.headers.get("Content-Type") || "";
  if (!res.ok || !(await ImageDecoder.isTypeSupported(type))) return null;
  const decoder = new ImageDecoder({ data: await res.arrayBuffer(), type });
  await decoder.tracks.ready; // erst danach steht die Anzahl der Bilder fest
  await decoder.completed;
  const count = decoder.tracks.selectedTrack?.frameCount || 1;
  if (count < 2) return decoder.close(), null;
  const canvas = document.createElement("canvas");
  const g = canvas.getContext("2d");
  const map = new THREE.CanvasTexture(canvas);
  let index = 0;
  let next = 0;
  let busy = false;
  async function step() {
    busy = true;
    try {
      const { image } = await decoder.decode({ frameIndex: index });
      if (!canvas.dataset.ready) {
        const k = Math.min(1, 640 / Math.max(image.displayWidth, image.displayHeight));
        canvas.width = Math.max(1, Math.round(image.displayWidth * k));
        canvas.height = Math.max(1, Math.round(image.displayHeight * k));
        canvas.dataset.ready = 1;
      }
      g.clearRect(0, 0, canvas.width, canvas.height);
      g.drawImage(image, 0, 0, canvas.width, canvas.height);
      // Nach einer Pause nicht alles nachholen
      next = Math.max(next, performance.now() - 200) + (image.duration || 100000) / 1000;
      image.close();
      map.needsUpdate = true;
      index = (index + 1) % count;
    } catch {
      next = Infinity; // kaputtes Bild: beim letzten guten stehen bleiben
    } finally {
      busy = false;
    }
  }
  await step();
  if (sharp(canvas.width, canvas.height)) crisp(map);
  const mesh = plane(map, canvas.width, canvas.height);
  mesh.userData = { tick: () => !busy && performance.now() >= next && step(), close: () => decoder.close() };
  return mesh;
}
function loadEffect(file) {
  const effect = createEffect(file);
  const map = new THREE.CanvasTexture(effect.canvas);
  map.generateMipmaps = false;
  map.minFilter = THREE.LinearFilter;
  let width = 0;
  const mesh = plane(map, 1, effect.h, true);
  mesh.userData.tick = (item) => {
    if (!effect.update(item)) return;
    map.magFilter = item.pixel ? THREE.NearestFilter : THREE.LinearFilter;
    if (width && width !== effect.canvas.width) map.dispose(); // andere Größe braucht einen neuen Speicherplatz
    width = effect.canvas.width;
    map.needsUpdate = true;
  };
  return mesh;
}

// Auf Kantenlänge 1 bringen und mittig setzen
async function loadObject(file) {
  const root = new THREE.Group();
  if (/\.glb$/i.test(file)) {
    const { scene } = await loader.loadAsync(itemUrl(file));
    const box = new THREE.Box3().setFromObject(scene);
    const size = box.getSize(new THREE.Vector3());
    const k = 1 / (Math.max(size.x, size.y, size.z) || 1);
    scene.position.copy(box.getCenter(new THREE.Vector3())).multiplyScalar(-k);
    scene.scale.setScalar(k);
    root.add(scene);
  } else if (/\.fx$/i.test(file)) {
    if (effectOf(file)) root.add(loadEffect(file));
  } else {
    const moving = /\.svg$/i.test(file) ? null : await loadAnimated(file).catch(() => null);
    if (moving) root.add(moving);
    else {
      const map = await textures.loadAsync(itemUrl(file));
      const { width: w, height: h } = map.image;
      if (sharp(w, h)) crisp(map);
      root.add(plane(map, w, h));
    }
  }
  root.traverse((o) => o.isMesh && (o.frustumCulled = false));
  return root;
}
function dispose(object) {
  object.removeFromParent();
  object.traverse((o) => {
    o.userData.close?.();
    o.geometry?.dispose();
    for (const m of [o.material].flat()) {
      if (!m) continue;
      for (const v of Object.values(m)) if (v?.isTexture) v.dispose();
      m.dispose();
    }
  });
}

export function createItems3d(room) {
  let anchors = null; // Halter an den Knochen, ausgerichtet wie der Bildschirm in der Grundhaltung
  let list = [];
  let unit = 0.2; // eine Kopfgröße in Metern
  const shown = new Map(); // Nummer: { file, object, item, grow }

  function place(e) {
    const { object, item } = e;
    if (!object || !anchors) return;
    const holder = anchors[item.anchor] || anchors.head;
    if (holder && object.parent !== holder) holder.add(object);
    object.position.set(item.x, item.y, item.z);
    object.rotation.set(item.rx * DEG, item.ry * DEG, item.rz * DEG);
    object.traverse((o) => {
      if (!o.isMesh) return;
      // Immer davor: zum Beispiel eine Brille, die nicht in den Haaren verschwinden soll
      o.renderOrder = item.front ? 9000 : 0;
      for (const m of [o.material].flat()) m.depthTest = !item.front;
    });
  }

  const api = {
    get unit() {
      return unit;
    },
    // Direkt nach dem Laden aufrufen, solange das Modell noch in der Grundhaltung steht
    attach(vrm, headSize) {
      unit = headSize;
      anchors = {};
      // Fest im Raum: bleibt stehen, wenn sich der Avatar bewegt, zum Beispiel als Hintergrund
      const head = vrm.humanoid?.getRawBoneNode("head");
      const stage = new THREE.Group();
      vrm.scene.updateMatrixWorld(true);
      if (head) head.getWorldPosition(stage.position);
      stage.scale.setScalar(headSize);
      room.add(stage);
      anchors.stage = stage;
      for (const [name, bones] of Object.entries(BONES)) {
        const bone = bones.map((b) => vrm.humanoid?.getRawBoneNode(b)).find(Boolean);
        if (!bone) continue;
        const holder = new THREE.Group();
        holder.quaternion.copy(bone.getWorldQuaternion(new THREE.Quaternion()).invert());
        const scale = bone.getWorldScale(new THREE.Vector3());
        holder.scale.setScalar(headSize / (scale.x || 1));
        bone.add(holder);
        anchors[name] = holder;
      }
      shown.forEach(place);
    },
    // Vor dem Entfernen des Modells, sonst räumt es die Gegenstände mit weg
    detach() {
      shown.forEach((e) => e.object?.removeFromParent());
      anchors?.stage.removeFromParent();
      anchors = null;
    },
    set(items) {
      list = items.filter((i) => i.file !== i.sound); // reine Töne haben kein Bild
      for (const [n, e] of shown) {
        if (list.some((i) => i.n === n && i.file === e.file)) continue;
        if (e.object) dispose(e.object);
        shown.delete(n);
      }
      for (const item of list) {
        let e = shown.get(item.n);
        if (!e) {
          if (!item.on) continue; // erst laden, wenn es gebraucht wird
          e = { file: item.file, object: null, item, grow: 0 };
          shown.set(item.n, e);
          const mine = e;
          loadObject(item.file)
            .then((object) => {
              if (shown.get(item.n) !== mine) return dispose(object);
              mine.object = object;
              place(mine);
            })
            .catch(() => {}); // kaputte Datei: einfach nicht zeigen
        }
        e.item = item;
        place(e);
      }
    },
    update(dt) {
      for (const e of shown.values()) {
        if (!e.object) continue;
        e.grow += ((e.item.on ? 1 : 0) - e.grow) * (1 - Math.exp(-dt * 14));
        e.object.visible = e.grow > 0.02;
        if (e.item.on) for (const o of e.object.children) o.userData.tick?.(e.item);
        e.object.scale.setScalar(Math.max(0.001, e.item.size * e.grow));
      }
    },
    // Verschieben auf dem Bildschirm in Werte am Knochen umrechnen, dx und dy in Kopfgrößen
    drag(n, from, dx, dy) {
      const holder = anchors?.[list.find((i) => i.n === n)?.anchor];
      if (!holder) return from;
      const d = new THREE.Vector3(dx, dy, 0).applyQuaternion(holder.getWorldQuaternion(new THREE.Quaternion()).invert());
      return { x: from.x + d.x, y: from.y + d.y, z: from.z + d.z };
    },
  };
  return api;
}
