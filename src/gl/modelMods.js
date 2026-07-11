import * as THREE from "three";

// Interface for pre-load modifications to a GLB body mesh, driven by the per-car model config
// (src/assets/lpc_*.json "model" block, folded into cfg by src/lpc-presets.js). The renderer calls these
// from _fitModel BEFORE the mesh is measured/fitted, so removed geometry doesn't distort the fit and any
// synthesised geometry rides along in the same local space. Add new mod types here as declarative helpers.

// Remove nodes whose NAME matches the regex source (case-insensitive). Used to drop the DRIVE pack's
// FRW/FLW/RRW/RLW wheels (or baked wheel/brake meshes on the archived detailed models) so only our own
// procedural wheel cylinders show.
export function stripNodes(scene, stripSrc) {
  const strip = new RegExp(stripSrc, "i"); // no /g -- test() is stateless this way
  const drop = [];
  scene.traverse((o) => { if (o.name && strip.test(o.name)) drop.push(o); });
  for (const o of drop) if (o.parent) o.parent.remove(o);
}

// Synthesise brake lights. The DRIVE pack gives each car ONE white "Lights"/"Emission" mesh covering head
// AND tail lamps with no brake / indicator / reverse distinction (all map to a white palette swatch). We
// isolate that mesh's REAR faces (model-local -Z; the asset's nose faces +Z) into a red emissive overlay
// whose brightness the renderer drives from the brake pedal. Returns { mesh, material } to animate, or
// null if the model has no lights mesh / no rear faces. Operates in the lights mesh's local space and
// parents the overlay to it, so it inherits every later fit transform automatically.
export function buildBrakeLights(scene, region = "rear") {
  let lights = null;
  scene.traverse((o) => {
    if (lights || !o.isMesh) return;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    if (mats.some((m) => m && /light|emiss/i.test(m.name || ""))) lights = o;
  });
  if (!lights || !lights.geometry || !lights.geometry.attributes.position) return null;

  const geo = lights.geometry;
  const pos = geo.attributes.position;
  const nrm = geo.attributes.normal || null;
  geo.computeBoundingBox();
  const zmid = (geo.boundingBox.min.z + geo.boundingBox.max.z) / 2;
  const wantRear = region !== "front"; // default: rear faces = tail lamps

  const idx = geo.index ? geo.index.array : null;
  const triCount = idx ? idx.length / 3 : pos.count / 3;
  const vi = (t, k) => (idx ? idx[t * 3 + k] : t * 3 + k);
  const outPos = [];
  const outNrm = nrm ? [] : null;
  for (let t = 0; t < triCount; t++) {
    const a = vi(t, 0), b = vi(t, 1), c = vi(t, 2);
    const zc = (pos.getZ(a) + pos.getZ(b) + pos.getZ(c)) / 3;
    if (zc < zmid !== wantRear) continue;
    for (const w of [a, b, c]) {
      outPos.push(pos.getX(w), pos.getY(w), pos.getZ(w));
      if (outNrm) outNrm.push(nrm.getX(w), nrm.getY(w), nrm.getZ(w));
    }
  }
  if (outPos.length === 0) return null;

  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(outPos, 3));
  if (outNrm) g.setAttribute("normal", new THREE.Float32BufferAttribute(outNrm, 3));
  else g.computeVertexNormals();
  const material = new THREE.MeshStandardMaterial({
    color: 0x5a0000, emissive: 0xff1a1a, emissiveIntensity: 0, // dark-red lens at rest, glows on brake
    metalness: 0, roughness: 0.5,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, // sit just proud of the white lens
  });
  const mesh = new THREE.Mesh(g, material); // always visible -> the tail lamps read dark red even unlit
  lights.add(mesh); // child of the lights mesh -> same local space + every later transform
  return { mesh, material };
}

// Drive brake-light brightness from the pedal (0..1). The lens stays dark red at rest (emissive 0) and
// glows brighter red as the pedal goes down -- so the tail lamps always read red, lit or not.
export function setBrake(handle, amt) {
  if (!handle) return;
  handle.material.emissiveIntensity = amt * 2.5;
}
