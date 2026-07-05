// WebGL scene renderer (three.js). Replaces the 2D-canvas *scene* drawing --
// ground/grid, track, terrain bumps, skid marks, cars -- with a true 3D scene
// where the GPU z-buffer resolves ALL occlusion per pixel (no painter's
// ordering, no sorting, no special cases; the exact class of bug the canvas
// renderer kept hitting is structurally impossible here).
//
// Isolation contract (mirrors src/mp/): this module reads ONLY public state --
//   camera:  x, y, scale, viewW, viewH, viewRot, viewTilt   (pose, not pixels)
//   vehicle: x, y, heading, cfg dims, chassis.{rollAngle,pitchAngle,
//            heightAboveGround,strokeZ}, wheels[i].{radius,steer,spin},
//            tyres[i].{width,rimRadius}, layout.wheels
//   skids:   [{x1,y1,x2,y2,a}]           (local, from main.js)
//   world:   mp RemoteWorld (players with x,y,h,st,color,dims,skids)
//   track:   baked OSM json (ways of [x,y] metre points)
// The physics never sees this module. The 2D canvas stays stacked on top as a
// transparent overlay (HUD arrows, debug vectors, input surface); its ground-
// plane transform (camera.applyTransform) matches this camera's projection of
// z=0 exactly, so the two layers stay registered.
//
// Body/wheel placement mirrors carDrawGeometry (renderer.js): same floor-pivot
// (hRot = zClear), same pitch->roll->yaw order, wheels hung at r - strokeZ.
// world = Rz(heading) . Rx(roll) . Ry(-pitch) . local  ->  Euler 'ZXY' with
// (x=roll, y=-pitch, z=heading). Height is real here -- no oblique-skew fake.

import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";

// One loader + a URL->Promise cache: a body mesh is loaded once and cloned per rig, so
// re-selecting a car (or a slider rebuild) never re-fetches or re-parses the GLB.
const _gltfLoader = new GLTFLoader();
const _gltfCache = new Map();
function loadGLTF(url) {
  let p = _gltfCache.get(url);
  if (!p) { p = _gltfLoader.loadAsync(url); _gltfCache.set(url, p); }
  return p;
}

const COL = {
  ground: 0x363b42,
  sky: 0x8a97a8, // horizon haze the far ground fades into (see _buildGround)
  asphalt: 0x23252a,
  body: 0xd23b3b,
  nose: 0xf0e3a0,
  wheel: 0x15171b,
  rim: 0x7c828c,
  centerline: 0xf5e178,
};
const SKID_CAP = 6000; // quad capacity (local ring 2600 + remote players)
const PERSP_FOV = 55; // vertical field of view (deg) for the perspective camera (?persp)

// Dark rubber warming to orange with slip -- same ramp as the 2D renderer.
function wheelColor(spin) {
  if (spin < 0.12) return COL.wheel;
  const s = Math.min(1, (spin - 0.12) / 0.88);
  return (Math.round(21 + s * 224) << 16) | (Math.round(23 + s * 90) << 8) | Math.round(27 - s * 10);
}

export class GLRenderer {
  constructor(container, overlayCanvas) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    // Layering with NO explicit z-indexes, so the page's natural stacking is
    // preserved: the GL canvas sits in-flow as the bottom layer; the 2D canvas
    // floats above it (positioned, z-index auto); and every HUD panel -- all
    // LATER siblings or later-appended nodes -- stacks above the canvas by DOM
    // order, exactly as before the GL renderer existed. (An explicit z-index on
    // the transparent 2D canvas would lift it over the HUD: everything stays
    // visible through it but real clicks hit-test to the canvas -- menus look
    // fine yet nothing is clickable.)
    const el = this.renderer.domElement;
    el.style.cssText = "display:block;width:100%;height:100%;";
    container.insertBefore(el, container.firstChild);
    overlayCanvas.style.position = "absolute";
    overlayCanvas.style.inset = "0";

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(COL.sky); // shows only past the ground plane's fade -> sky/haze
    // The 2D canvas convention (world +x -> screen right, +y -> screen DOWN) is
    // a LEFT-handed view of the z-up world; no camera rotation alone reproduces
    // it -- it needs one reflection. Mirror the scene's y once here (three.js
    // supports negative scale natively: it flips face winding per object from
    // the matrixWorld determinant, so culling/lighting stay correct). Without
    // this the whole scene renders x-mirrored and steering READS reversed.
    this.scene.scale.y = -1;
    // Projection: a true PerspectiveCamera (default) for real convergence/parallax/horizon; `?ortho` keeps
    // the legacy orthographic camera (registers with the 2D affine overlay). Both are posed from the same
    // azimuth/elevation in _syncCamera; only perspective derives eye DISTANCE from zoom so a flat plane
    // frames the same. The 2D overlay projects through this camera either way (see project()).
    this.persp = !new URLSearchParams(location.search).has("ortho");
    this.camera = this.persp
      ? new THREE.PerspectiveCamera(PERSP_FOV, 1, 1, 30000)
      : new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 5000);

    // Up-left "sun" (matches the 2D face shading + down-right shadows).
    // Positions are in scene space (y-flipped): +60 here lights from world -y.
    this.scene.add(new THREE.AmbientLight(0xffffff, 0.62));
    const sun = new THREE.DirectionalLight(0xffffff, 0.85);
    sun.position.set(-60, 60, 110);
    this.scene.add(sun);

    this._buildGround();
    this._buildSkids();
    this.trackGroup = null;
    this.terrainGroup = null;
    this._terrainRef = null;
    this.localCar = null; // { group, shadow, wheels[], fp }
    this.remote = new Map(); // playerId -> rig
    this._projA = new THREE.Vector3(); this._projB = new THREE.Vector3(); // scratch for project()
    this._vw = 1; this._vh = 1;
  }

  resize(w, h) {
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(w, h);
  }

  // ---- ground plane with a world-space grid shader (infinite reference grid,
  // origin axes) -- one quad, AA'd lines via fwidth, no per-frame rebuilds.
  _buildGround() {
    const geo = new THREE.PlaneGeometry(200000, 200000);
    // Atmospheric horizon: perspective gives a real horizon (the ground plane recedes to a line, sky
    // beyond), and distance fog fades the far ground into the sky colour so the horizon reads soft and
    // natural -- true depth fog by CAMERA distance (uCam = the eye in ground/world coords + its height),
    // symmetric, not a directional fake. Near ground is untouched; the horizon dissolves into COL.sky.
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uGround: { value: new THREE.Color(COL.ground) },
        uSky: { value: new THREE.Color(COL.sky) },
        uCam: { value: new THREE.Vector3(0, 0, 100) }, // eye position in ground/world coords
        uFogNear: { value: 200.0 },
        uFogFar: { value: 1400.0 },
      },
      vertexShader: `
        varying vec2 vW;
        void main() { vW = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `
        uniform vec3 uGround; uniform vec3 uSky; uniform vec3 uCam; uniform float uFogNear; uniform float uFogFar;
        varying vec2 vW;
        float gridLine(float c, float spacing, float halfW) {
          float d = abs(fract(c / spacing + 0.5) - 0.5) * spacing;
          float aa = fwidth(c);
          return 1.0 - smoothstep(halfW, halfW + aa, d);
        }
        void main() {
          vec3 col = uGround;
          float minor = max(gridLine(vW.x, 5.0, 0.025), gridLine(vW.y, 5.0, 0.025));
          float major = max(gridLine(vW.x, 25.0, 0.05), gridLine(vW.y, 25.0, 0.05));
          col = mix(col, vec3(1.0), minor * 0.05);
          col = mix(col, vec3(1.0), major * 0.11);
          float ax = 1.0 - smoothstep(0.06, 0.06 + fwidth(vW.y), abs(vW.y)); // x-axis (y=0)
          float ay = 1.0 - smoothstep(0.06, 0.06 + fwidth(vW.x), abs(vW.x)); // y-axis (x=0)
          col = mix(col, vec3(0.91, 0.47, 0.47), ax * 0.35);
          col = mix(col, vec3(0.47, 0.78, 0.55), ay * 0.35);
          float dist = length(vec3(vW - uCam.xy, uCam.z)); // true distance from the eye to this ground point
          float haze = smoothstep(uFogNear, uFogFar, dist);
          col = mix(col, uSky, haze);
          gl_FragColor = vec4(col, 1.0);
        }`,
    });
    this.groundMat = mat;
    this.scene.add(new THREE.Mesh(geo, mat));
  }

  // ---- track: per way a flat ribbon (halo pass + asphalt) + dashed centreline.
  setTrack(track) {
    if (this.trackGroup) this.scene.remove(this.trackGroup);
    this.trackGroup = new THREE.Group();
    if (track) {
      const dflt = track.width || 12;
      for (const way of track.ways) {
        const pts = way.points;
        if (pts.length < 2) continue;
        const w = way.w || dflt;
        this.trackGroup.add(this._ribbon(pts, w + 1.6, 0xffffff, 0.05, 0.01));
        this.trackGroup.add(this._ribbon(pts, w, COL.asphalt, 1.0, 0.02));
        // Dashed centre reference line.
        const lgeo = new THREE.BufferGeometry().setFromPoints(pts.map(([x, y]) => new THREE.Vector3(x, y, 0.03)));
        const line = new THREE.Line(lgeo, new THREE.LineDashedMaterial({
          color: COL.centerline, transparent: true, opacity: 0.3, dashSize: 3, gapSize: 4, depthWrite: false,
        }));
        line.computeLineDistances();
        this.trackGroup.add(line);
      }
    }
    this.scene.add(this.trackGroup);
  }

  // Flat ribbon mesh along a polyline (miter-less: per-vertex normal from the
  // averaged adjacent segment directions -- fine at road curvature).
  _ribbon(pts, width, color, opacity, z) {
    const n = pts.length;
    const pos = new Float32Array(n * 2 * 3);
    const idx = [];
    const hw = width / 2;
    for (let i = 0; i < n; i++) {
      const p = pts[i];
      const a = pts[Math.max(0, i - 1)], b = pts[Math.min(n - 1, i + 1)];
      let dx = b[0] - a[0], dy = b[1] - a[1];
      const L = Math.hypot(dx, dy) || 1;
      dx /= L; dy /= L;
      const nx = -dy, ny = dx;
      pos.set([p[0] + nx * hw, p[1] + ny * hw, z, p[0] - nx * hw, p[1] - ny * hw, z], i * 6);
      if (i) idx.push(2 * i - 2, 2 * i - 1, 2 * i, 2 * i - 1, 2 * i + 1, 2 * i);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    geo.setIndex(idx);
    const mat = new THREE.MeshBasicMaterial({ color, transparent: opacity < 1, opacity, depthWrite: opacity >= 1, side: THREE.DoubleSide });
    return new THREE.Mesh(geo, mat);
  }

  // ---- terrain bumps: gradient strips + crest/lip lines (ports drawTerrain).
  _syncTerrain(terrain) {
    if (terrain === this._terrainRef) return;
    this._terrainRef = terrain;
    if (this.terrainGroup) this.scene.remove(this.terrainGroup);
    this.terrainGroup = new THREE.Group();
    for (const b of terrain?.visualBumps || []) {
      const L = b.halfLen, W = b.halfWidth;
      const crest = Math.min(0.82, 0.22 + b.H * 4.8);
      const down = b.face === "down";
      const rgb = down ? [70, 76, 86] : b.face === "up" ? [220, 224, 232] : [206, 210, 218];
      const aMid = down ? Math.min(0.7, 0.3 + b.H * 3) : crest;
      // Two quads sharing the centre column; alpha fades to 0 at the flanks.
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array([
        -L, -W, 0, -L, W, 0, 0, -W, 0, 0, W, 0, L, -W, 0, L, W, 0,
      ]), 3));
      const [r, g, bl] = rgb.map((v) => v / 255);
      geo.setAttribute("color", new THREE.BufferAttribute(new Float32Array([
        r, g, bl, 0, r, g, bl, 0, r, g, bl, aMid, r, g, bl, aMid, r, g, bl, 0, r, g, bl, 0,
      ]), 4));
      geo.setIndex([0, 2, 1, 1, 2, 3, 2, 4, 3, 3, 4, 5]);
      const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide }));
      const grp = new THREE.Group();
      grp.add(mesh);
      // Yellow aim line: bold bar at a ramp lip, thin crest line on a plain bump.
      const bar = b.face === "lip" ? { hw: 0.14, a: 0.95 } : !b.face ? { hw: 0.07, a: Math.min(0.9, 0.35 + b.H * 4) } : null;
      if (bar) {
        const lm = new THREE.Mesh(new THREE.PlaneGeometry(bar.hw * 2, 2 * W),
          new THREE.MeshBasicMaterial({ color: 0xffd65a, transparent: true, opacity: bar.a, depthWrite: false }));
        lm.position.z = 0.002;
        grp.add(lm);
      }
      grp.position.set(b.cx, b.cy, 0.045);
      grp.rotation.z = Math.atan2(b.dy, b.dx);
      this.terrainGroup.add(grp);
    }
    this.scene.add(this.terrainGroup);
  }

  // ---- skid marks: one preallocated quad buffer, refilled each frame from the
  // local ring + every remote player's ring (cheap: < 6k quads of plain floats).
  _buildSkids() {
    const geo = new THREE.BufferGeometry();
    this._skidPos = new Float32Array(SKID_CAP * 4 * 3);
    this._skidCol = new Float32Array(SKID_CAP * 4 * 4);
    const idx = new Uint32Array(SKID_CAP * 6);
    for (let i = 0; i < SKID_CAP; i++) idx.set([4 * i, 4 * i + 2, 4 * i + 1, 4 * i + 1, 4 * i + 2, 4 * i + 3], 6 * i);
    geo.setAttribute("position", new THREE.BufferAttribute(this._skidPos, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute("color", new THREE.BufferAttribute(this._skidCol, 4).setUsage(THREE.DynamicDrawUsage));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    this.skidMesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide }));
    this.skidMesh.frustumCulled = false;
    this.skidMesh.renderOrder = 1;
    this.scene.add(this.skidMesh);
  }

  _fillSkids(lists) {
    const hw = 0.17; // 2D stroke was 0.34 m wide
    let q = 0;
    for (const list of lists) {
      if (!list) continue;
      for (const s of list) {
        if (q >= SKID_CAP) break;
        let dx = s.x2 - s.x1, dy = s.y2 - s.y1;
        const L = Math.hypot(dx, dy) || 1;
        const nx = (-dy / L) * hw, ny = (dx / L) * hw;
        this._skidPos.set([
          s.x1 + nx, s.y1 + ny, 0.06, s.x1 - nx, s.y1 - ny, 0.06,
          s.x2 + nx, s.y2 + ny, 0.06, s.x2 - nx, s.y2 - ny, 0.06,
        ], q * 12);
        const a = 0.55 * s.a;
        const c = [18 / 255, 16 / 255, 14 / 255, a];
        this._skidCol.set([...c, ...c, ...c, ...c], q * 16);
        q++;
      }
    }
    const geo = this.skidMesh.geometry;
    geo.attributes.position.needsUpdate = true;
    geo.attributes.color.needsUpdate = true;
    geo.setDrawRange(0, q * 6);
  }

  // ---- car rig: body box + nose + per-wheel steer group with tyre + rim
  // cylinders, all children of a floor-pivot group (mirrors carDrawGeometry).
  _makeRig({ cgToFront, cgToRear, halfWidth, cgHeight, color, wheels, modelUrl }) {
    const zRoof = 2.4 * cgHeight, zClear = 0.35 * cgHeight, hRot = zClear;
    const len = cgToFront + cgToRear, wid = halfWidth * 2, H = zRoof - zClear;
    const cx = (cgToFront - cgToRear) / 2; // body centre along the car's forward (+x) axis
    const group = new THREE.Group();

    const body = new THREE.Mesh(new THREE.BoxGeometry(len, wid, H),
      new THREE.MeshLambertMaterial({ color }));
    body.position.set(cx, 0, H / 2);
    group.add(body);

    const nose = new THREE.Mesh(new THREE.PlaneGeometry(0.7, Math.max(0.3, wid - 0.5)),
      new THREE.MeshBasicMaterial({ color: COL.nose }));
    nose.position.set(cgToFront - 0.55, 0, H + 0.005);
    group.add(nose);

    // Optional GLB body: fit to the SAME (len x wid x H) envelope as the box, then hide the box +
    // nose. Async -- the box shows until the mesh arrives, so a car is never invisible mid-load.
    if (modelUrl) {
      loadGLTF(modelUrl).then((gltf) => {
        const mf = this._fitModel(gltf.scene.clone(true), { len, wid, H, cx });
        group.add(mf.outer);
        group.userData.modelFit = mf; // live fore/aft/height/scale applied per frame in _syncLocalCar
        this._applyModelFit(mf, 0, 0, 1);
        body.visible = false;
        nose.visible = false;
      }).catch((e) => console.warn("body model load failed:", modelUrl, e));
    }

    const rigWheels = wheels.map((w) => {
      const wg = new THREE.Group(); // hub position (per-frame z from strokeZ)
      wg.position.set(w.x, w.y, w.r - hRot);
      const steer = new THREE.Group();
      wg.add(steer);
      const tyreMat = new THREE.MeshLambertMaterial({ color: COL.wheel });
      const tyre = new THREE.Mesh(new THREE.CylinderGeometry(w.r, w.r, w.width, 20), tyreMat); // axis = body +y = axle
      steer.add(tyre);
      const rim = new THREE.Mesh(new THREE.CylinderGeometry(w.rimR, w.rimR, w.width + 0.02, 20),
        new THREE.MeshLambertMaterial({ color: COL.rim }));
      steer.add(rim);
      group.add(wg);
      return { wg, steer, tyreMat, r: w.r };
    });

    // Ground shadow blob: separate flat quad (not a child -- it stays on the
    // ground plane; the gap to the body is the jump-height cue).
    const shadow = new THREE.Mesh(new THREE.PlaneGeometry(len, wid),
      new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.3, depthWrite: false }));
    shadow.renderOrder = 2;
    shadow.position.z = 0.07;

    group.rotation.order = "ZXY"; // Rz(heading) . Rx(roll) . Ry(-pitch)
    return { group, shadow, wheels: rigWheels, hRot };
  }

  // Orient + measure a loaded model for fitting into the body envelope: forward -> car +x, up -> +z.
  // Two nested groups apply the axis-convention rotation (glTF is y-up / forward -z; our world is
  // z-up / forward +x). Returns the oriented `outer` group plus the base-fit numbers (per-axis scale
  // to fill the envelope, oriented-bounds centre, floor); _applyModelFit turns those into the live
  // transform. Non-uniform (per-axis) scale keeps the silhouette registered to the physics skeleton
  // at any wheelbase/track (see the design note in DEFAULTS).
  _fitModel(scene, { len, wid, H, cx }) {
    const outer = new THREE.Group();
    const yaw = new THREE.Group(); yaw.rotation.z = Math.PI / 2; // model forward +z -> car +x (this asset faces +z)
    const tilt = new THREE.Group(); tilt.rotation.x = Math.PI / 2; // model up +y -> world +z
    tilt.add(scene); yaw.add(tilt); outer.add(yaw);
    outer.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(outer); // oriented bounds at unit scale
    const size = box.getSize(new THREE.Vector3());
    const ctr = box.getCenter(new THREE.Vector3());
    return {
      outer,
      sx: len / (size.x || 1), sy: wid / (size.y || 1), sz: H / (size.z || 1),
      cx: cx, ctrX: ctr.x, ctrY: ctr.y, minZ: box.min.z,
    };
  }

  // Apply the live cosmetic fit: uniform trim `mul` on the base per-axis scale, then position so the
  // mesh centres at (cx, 0), rests on z=0, and is nudged by (dx forward, dz up). Cheap (a few number
  // sets) -- run every frame from cfg, so the tuning sliders move the mesh with no rig rebuild/flicker.
  _applyModelFit(mf, dx, dz, mul) {
    const ex = mf.sx * mul, ey = mf.sy * mul, ez = mf.sz * mul;
    mf.outer.scale.set(ex, ey, ez);
    mf.outer.position.set(mf.cx - mf.ctrX * ex + dx, -mf.ctrY * ey, -mf.minZ * ez + dz);
  }

  _addRig(rig) { this.scene.add(rig.group); this.scene.add(rig.shadow); }
  _removeRig(rig) { this.scene.remove(rig.group); this.scene.remove(rig.shadow); }

  _placeShadow(rig, x, y, heading, lift) {
    const h = Math.max(0, lift);
    rig.shadow.position.x = x + 0.3 * (1 + 1.4 * h);
    rig.shadow.position.y = y + 0.3 * (1 + 1.4 * h);
    rig.shadow.rotation.z = heading;
    rig.shadow.material.opacity = 0.3 / (1 + 1.6 * h);
  }

  // Local car: rebuild the rig when dimensions/tyres change (tuning sliders),
  // then pose it from the live physics state.
  _syncLocalCar(v, bodyColor) {
    const cfg = v.cfg;
    const wheels = v.layout.wheels.map((lw, i) => ({
      x: lw.pos[0], y: lw.pos[1],
      r: v.wheels[i].radius,
      width: v.tyres[i] ? v.tyres[i].width : 0.225,
      rimR: v.tyres[i] ? v.tyres[i].rimRadius : 0.22,
    }));
    const color = bodyColor || COL.body;
    const modelUrl = cfg.bodyModelUrl || null;
    const fp = JSON.stringify([cfg.cgToFront, cfg.cgToRear, cfg.halfWidth, cfg.cgHeight, color, wheels, modelUrl]);
    if (!this.localCar || this.localCar.fp !== fp) {
      if (this.localCar) this._removeRig(this.localCar);
      this.localCar = this._makeRig({ cgToFront: cfg.cgToFront, cgToRear: cfg.cgToRear, halfWidth: cfg.halfWidth, cgHeight: cfg.cgHeight, color, wheels, modelUrl });
      this.localCar.fp = fp;
      this._addRig(this.localCar);
    }
    const rig = this.localCar;
    const mf = rig.group.userData.modelFit;
    if (mf) this._applyModelFit(mf, cfg.bodyModelDX || 0, cfg.bodyModelDZ || 0, cfg.bodyModelScale || 1);
    const ch = v.chassis;
    const lift = ch.heightAboveGround || 0;
    rig.group.position.set(v.x, v.y, rig.hRot + lift);
    rig.group.rotation.set(v.rollAngle || 0, -(v.pitchAngle || 0), v.heading);
    for (let i = 0; i < rig.wheels.length; i++) {
      const rw = rig.wheels[i], w = v.wheels[i];
      const stroke = ch.strokeZ ? ch.strokeZ(i) || 0 : 0;
      rw.wg.position.z = rw.r - stroke - rig.hRot;
      rw.steer.rotation.z = w.steer || 0;
      rw.tyreMat.color.setHex(wheelColor(w.spin || 0));
    }
    this._placeShadow(rig, v.x, v.y, v.heading, lift);
  }

  // Remote cars: simple rigs from the relayed state (position/heading/steer).
  _syncRemote(world) {
    const seen = new Set();
    if (world) {
      for (const [id, p] of world.players) {
        seen.add(id);
        let rig = this.remote.get(id);
        const [front, rear, hw] = p.dims;
        const fp = JSON.stringify([front, rear, hw, p.color]);
        if (!rig || rig.fp !== fp) {
          if (rig) this._removeRig(rig);
          const axF = front - 0.7, axR = -(rear - 0.7), ty = hw * 0.95;
          rig = this._makeRig({
            cgToFront: front, cgToRear: rear, halfWidth: hw, cgHeight: 0.55, color: p.color,
            wheels: [
              { x: axF, y: ty, r: 0.32, width: 0.24, rimR: 0.21 }, { x: axF, y: -ty, r: 0.32, width: 0.24, rimR: 0.21 },
              { x: axR, y: ty, r: 0.32, width: 0.24, rimR: 0.21 }, { x: axR, y: -ty, r: 0.32, width: 0.24, rimR: 0.21 },
            ],
          });
          rig.fp = fp;
          this.remote.set(id, rig);
          this._addRig(rig);
        }
        rig.group.position.set(p.x, p.y, rig.hRot);
        rig.group.rotation.set(0, 0, p.h);
        rig.wheels[0].steer.rotation.z = p.st || 0; // fronts steer
        rig.wheels[1].steer.rotation.z = p.st || 0;
        this._placeShadow(rig, p.x, p.y, p.h, 0);
      }
    }
    for (const [id, rig] of this.remote) {
      if (!seen.has(id)) { this._removeRig(rig); this.remote.delete(id); }
    }
  }

  // ---- camera: reproduce the 2D ground mapping exactly (orthographic, azimuth
  // = viewRot, elevation = viewTilt, scale = px/m), so the transparent 2D
  // overlay above stays registered with the scene for ground-plane drawing.
  _syncCamera(cam) {
    const c = this.camera;
    const az = cam.viewRot, el = cam.viewTilt;
    const dx = Math.sin(az), dy = Math.cos(az);
    // The scene is y-MIRRORED (see constructor), so the camera works at -y. Eye on the (sin az, -cos az)
    // side, elevation el, up = (-sin az, +cos az). For ORTHO this composes to the exact 2D-affine mapping
    //   screen_x = cos(az)wx - sin(az)wy ;  screen_y(down) = sin(el)(sin(az)wx + cos(az)wy) - cos(el)wz
    // (registers with the overlay). PERSPECTIVE keeps the same eye ray but derives DISTANCE from zoom so
    // the look-at (ground) plane frames identically, and gains real convergence/foreshortening + a true
    // horizon. up is never parallel to the view for el > 0, so top-down is safe too.
    if (this.persp) {
      // Distance so the vertical half-extent at the focus plane equals the ortho half-height (viewH/2/scale).
      const dist = (cam.viewH / 2 / cam.scale) / Math.tan((PERSP_FOV * Math.PI) / 360);
      c.fov = PERSP_FOV;
      c.aspect = cam.viewW / cam.viewH;
      c.near = Math.max(0.5, dist * 0.05);
      c.far = dist + 25000; // reach past the horizon (ground plane is 200000 m)
      c.position.set(cam.x + dist * Math.cos(el) * dx, -cam.y - dist * Math.cos(el) * dy, dist * Math.sin(el));
    } else {
      const hw = cam.viewW / 2 / cam.scale, hh = cam.viewH / 2 / cam.scale;
      c.left = -hw; c.right = hw; c.top = hh; c.bottom = -hh;
      const D = 400;
      c.position.set(cam.x + D * Math.cos(el) * dx, -cam.y - D * Math.cos(el) * dy, D * Math.sin(el));
    }
    c.up.set(-dx, dy, 0);
    c.lookAt(cam.x, -cam.y, 0);
    c.updateProjectionMatrix();
    this._vw = cam.viewW; this._vh = cam.viewH; // for project()
    // Atmospheric horizon fog fades by true distance from the eye. c.position is in scene coords
    // (y-mirrored), so the eye's ground/world position is (c.position.x, -c.position.y) at height z.
    if (this.groundMat) {
      this.groundMat.uniforms.uCam.value.set(c.position.x, -c.position.y, c.position.z);
    }
  }

  // World (game coords, z up) -> screen pixels {x, y, visible}, through the ACTIVE camera (ortho or
  // perspective). `visible` is false for points at/behind the near plane -- the perspective divide
  // flips those, so the caller must skip them (else vectors snap to the wrong side of the screen). Game
  // y maps to scene -y (the scene.scale.y = -1 mirror), so feed (x, -y, z).
  project(wx, wy, wz = 0) {
    const cam = this.camera;
    const view = this._projA.set(wx, -wy, wz).applyMatrix4(cam.matrixWorldInverse); // camera space (looks -z)
    const visible = view.z <= -cam.near;
    const ndc = this._projB.set(wx, -wy, wz).project(cam);
    return {
      x: (ndc.x * 0.5 + 0.5) * this._vw,
      y: (0.5 - ndc.y * 0.5) * this._vh,
      visible,
    };
  }

  // ---- frame entry point ---------------------------------------------------
  render({ camera, vehicle, skids, world, bodyColor }) {
    this._syncCamera(camera);
    this._syncTerrain(vehicle.terrain);
    const lists = [skids];
    if (world) for (const p of world.players.values()) lists.push(p.skids);
    this._fillSkids(lists);
    this._syncRemote(world);
    this._syncLocalCar(vehicle, bodyColor); // local last: rebuilds are cheap & rare
    this.renderer.render(this.scene, this.camera);
  }
}
