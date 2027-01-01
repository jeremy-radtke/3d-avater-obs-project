// Gegenstände an 3D-Modellen: GLB-Dateien oder Bilder, befestigt an Kopf, Brust oder Hand.
// Alle Maße in Kopfgrößen des Modells, damit dieselben Werte bei großen und kleinen Figuren passen.
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { itemUrl } from "./items2d.js";

const BONES = { head: ["head"], chest: ["upperChest", "chest", "spine"], left: ["leftHand", "leftLowerArm"], right: ["rightHand", "rightLowerArm"] };
const DEG = Math.PI / 180;
const loader = new GLTFLoader();
const textures = new THREE.TextureLoader();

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
  } else {
    const map = await textures.loadAsync(itemUrl(file));
    map.colorSpace = THREE.SRGBColorSpace;
    const { width: w, height: h } = map.image;
    const k = 1 / Math.max(w, h);
    // alphaTest lässt Haare und Bild sauber ineinandergreifen
    const material = new THREE.MeshBasicMaterial({ map, transparent: true, alphaTest: 0.05, side: THREE.DoubleSide, toneMapped: false });
    root.add(new THREE.Mesh(new THREE.PlaneGeometry(w * k, h * k), material));
  }
  root.traverse((o) => o.isMesh && (o.frustumCulled = false));
  return root;
}
function dispose(object) {
  object.removeFromParent();
  object.traverse((o) => {
    o.geometry?.dispose();
    for (const m of [o.material].flat()) {
      if (!m) continue;
      for (const v of Object.values(m)) if (v?.isTexture) v.dispose();
      m.dispose();
    }
  });
}

export function createItems3d() {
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
      vrm.scene.updateMatrixWorld(true);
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
      anchors = null;
    },
    set(items) {
      list = items;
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
