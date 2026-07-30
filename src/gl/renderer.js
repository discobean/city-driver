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
//   skids:   [{x,y,fx,fy,lx,ly,length,width,a}] (local contact-cell stamps)
//   world:   mp RemoteWorld (players with x,y,h,st,color,dims,skids)
//   track:   baked OSM json (ways of [x,y] metre points)
// The physics never sees this module. The 2D canvas stays stacked on top purely as a transparent
// overlay (HUD arrows, debug vectors, input surface); its ground-plane content is projected through
// THIS camera (see project()), so the two layers stay registered under perspective.
//
// Body/wheel placement: floor-pivot group (hRot = zClear), pitch->roll->yaw order, wheels hung at
// r - strokeZ. world = Rz(heading) . Rx(roll) . Ry(-pitch) . local  ->  Euler 'ZXY' with
// (x=roll, y=-pitch, z=heading). Height is real 3D geometry -- no oblique-skew fake.

import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { stripNodes, buildBrakeLights, setBrake } from "./modelMods.js";
import { skidStampCorners } from "../skids.js";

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

// ---- Ground-decal draw order (the "z-index") -----------------------------
// EVERY flat thing painted on the ground -- OSM scenery, the track, kerbs,
// skids -- shares this one stack, composited by PAINTER'S ORDER:
//   * Every layer sits at the SAME height (DECAL_Z) -- the whole ground is one
//     flat plane. Nothing stands proud of the tyre contact (z = 0), so no decal
//     can bite into the bottom of a wheel/body at a grazing camera angle.
//   * Who paints over whom is decided by renderOrder (RANK), NOT height.
//   * No layer writes depth, and none uses polygonOffset. So (a) the carpets
//     never z-fight each other (no depth-buffer contest at all) and (b) they
//     can never occlude the 3D car -- they still depth-TEST honestly, so the
//     car, which DOES write depth, hides the ground behind it.
// (The old approach stacked heights 0.004..0.102 and wrote depth + a negative
// polygonOffset to win the buffer. Two bugs fell out: the slope-scaled offset
// blew up at grazing angles and sliced the tyres, and the raised grey road/
// asphalt planes -- 6-8 cm up -- literally stood in front of the wheel's lower
// third. Flat + painter's order kills both. Same reason the base ground plane
// is depthWrite:false; the whole floor now follows suit.)
//
// The order, bottom -> top: base land < landuse carpets < water < public
// streets < buildings < THE CIRCUIT < kerbs < skid marks. The track sits above
// the public roads/buildings on purpose, so an OSM street that happens to cross
// the raceway can't paint a stripe through the racing surface.
const DECAL_Z = 0.004; // the single height of the entire ground plane (~4 mm; cosmetic, well
                       // under the tyre so it's never visible as a step). Order is RANK, not this.
const Z = {
  base: DECAL_Z, urban: DECAL_Z, grass: DECAL_Z, sand: DECAL_Z, wood: DECAL_Z, water: DECAL_Z,
  path: DECAL_Z, road_minor: DECAL_Z, road_mid: DECAL_Z, road_major: DECAL_Z, building: DECAL_Z,
  trackHalo: DECAL_Z, trackAsphalt: DECAL_Z, trackCenter: DECAL_Z, terrain: DECAL_Z, skid: DECAL_Z,
};
// renderOrder rank per layer (higher = painted later = on top). This -- not height
// -- is what actually stacks the ground now.
const RANK = {
  base: 1, urban: 2, grass: 3, sand: 4, wood: 5, water: 6,
  path: 7, road_minor: 8, road_mid: 9, road_major: 10, building: 11,
  trackHalo: 12, trackAsphalt: 13, trackCenter: 14, terrain: 15, skid: 16,
};
const SCENERY_LAND = 0x404a37; // base carpet under ALL scenery: fills the unmapped gaps
                               //   (verges, strips) so bare ground grid never shows through.
// Flat colour per OSM `kind` baked by tools/fetch-scenery.mjs; its height/order lives in Z above.
const SCENERY_STYLE = {
  urban: 0x3c3f47, grass: 0x47613f, sand: 0x7d7350, wood: 0x38512f, water: 0x37566e, // areas
  path: 0x574d3c, road_minor: 0x43464e, road_mid: 0x4b4e57, road_major: 0x53565f, building: 0x615b64,
};
const SKID_CAP = 180000; // footprint stamps from the longer local + remote histories
const SKID_ALPHA_SCALE = 0.1; // UI 50% = 5% deposited alpha; overlaps build real darkness
const PERSP_FOV = 55; // vertical field of view (deg) for the perspective camera

// Dark rubber warming to orange with slip -- same ramp as the 2D renderer.
function wheelColor(spin) {
  if (spin < 0.12) return COL.wheel;
  const s = Math.min(1, (spin - 0.12) / 0.88);
  return (Math.round(21 + s * 224) << 16) | (Math.round(23 + s * 90) << 8) | Math.round(27 - s * 10);
}

// ---- Deformable tyre: a CLOSED surface of revolution (axle = local +y) whose vertices are RESHAPED
// each frame to the live tyre state, so the wheel actually SQUATS and flattens instead of a rigid
// cylinder clipping the road. The lateral cross-section is a real tyre profile -- bead -> sidewall ->
// ROUNDED SHOULDER -> crowned tread -> shoulder -> sidewall -> bead -- so the tread's outer edge rolls
// smoothly into the sidewall instead of meeting it at a square corner. Cosmetic only; every dimension
// comes from the physics (loadedRadius, crownRadius, section width, rim radius).
const TYRE_AROUND = 48;                      // circumferential resolution
const TREAD_SEG = 12, SHOULDER_SEG = 4;      // lateral segments across the flat tread / each rounded shoulder
// Tread (the flat contact rubber) as a fraction of the section width; the remaining width per side is the
// shoulder that rounds tread into sidewall. Mirrors the physics tread/section split (PATCH_WIDTH_FRAC).
const TREAD_FRAC = 0.8;
// Columns: left bead + left shoulder arc + tread strip + right shoulder arc + right bead.
const TYRE_COLS = 1 + SHOULDER_SEG + (TREAD_SEG + 1) + SHOULDER_SEG + 1;
function makeTyreGeometry() {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(new Float32Array((TYRE_AROUND + 1) * TYRE_COLS * 3), 3));
  const idx = [];
  for (let i = 0; i < TYRE_AROUND; i++) for (let j = 0; j < TYRE_COLS - 1; j++) {
    const a = i * TYRE_COLS + j, b = (i + 1) * TYRE_COLS + j;
    idx.push(a, b, a + 1, b, b + 1, a + 1);
  }
  g.setIndex(idx);
  return g;
}
// Build the undeformed lateral profile: for each column its lateral offset u, base radius R (from the
// axle) and whether it is a rigid rim/bead point. Tread = a subtle crown BARREL (centre at the free
// radius, shoulders set back by the crown sagitta). Shoulder = a quarter-circle arc of radius rs =
// (section - tread) half-width, tangent to the flat tread at one end and vertical (into the sidewall) at
// the other, so the corner is genuinely ROUNDED, not chamfered. Bead = the rim radius (rigid).
function tyreProfile(freeRadius, crownRadius, sectionWidth, rimRadius) {
  const sectionHalf = sectionWidth / 2, treadHalf = sectionHalf * TREAD_FRAC;
  const rs = sectionHalf - treadHalf; // shoulder radius (rounds the tread edge down into the sidewall)
  const crownSag = (u) => (crownRadius > Math.abs(u) ? crownRadius - Math.sqrt(crownRadius * crownRadius - u * u) : crownRadius);
  const rEdge = freeRadius - crownSag(treadHalf); // tread radius where the shoulder begins
  const U = [], R = [], RIM = [];
  const push = (u, r, rim) => { U.push(u); R.push(r); RIM.push(rim); };
  push(-sectionHalf, rimRadius, true);                                   // left bead
  for (let k = SHOULDER_SEG; k >= 1; k--) {                              // left shoulder arc (down->up, a: pi/2 -> ~0)
    const a = (Math.PI / 2) * (k / SHOULDER_SEG);
    push(-(treadHalf + rs * Math.sin(a)), rEdge - rs * (1 - Math.cos(a)), false);
  }
  for (let j = 0; j <= TREAD_SEG; j++) {                                 // crowned tread
    const u = -treadHalf + (j / TREAD_SEG) * (2 * treadHalf);
    push(u, freeRadius - crownSag(u), false);
  }
  for (let k = 1; k <= SHOULDER_SEG; k++) {                              // right shoulder arc (up->down, a: ~0 -> pi/2)
    const a = (Math.PI / 2) * (k / SHOULDER_SEG);
    push(treadHalf + rs * Math.sin(a), rEdge - rs * (1 - Math.cos(a)), false);
  }
  push(sectionHalf, rimRadius, true);                                   // right bead
  return { U, R, RIM };
}
// Sweep the profile around the axle and apply the live squat:
//   squat -> the hub sits at loadedRadius, so any rubber vertex that would go below the road (local z
//            below -loadedRadius) is FLATTENED onto it -> the contact patch. Its length grows with
//            deflection and its width is crown-limited, matching the physics footprint;
//   sidewall -> the bead columns hold the RIGID rim circle (never flattened), so the shape stays closed
//            and the sidewall visibly compresses at the bottom on a soft tyre. (Flat-ground
//            approximation: the road is local z = -loadedRadius; exact under heading, ~exact under roll.)
function deformTyre(geom, freeRadius, loadedRadius, crownRadius, sectionWidth, rimRadius) {
  // Skip a transient frame with a not-yet-populated dimension (e.g. mid dev-HMR reload) rather than
  // writing NaN vertices -- the geometry keeps its last good (or seeded round) shape until inputs are sane.
  if (!(freeRadius > 0 && loadedRadius > 0 && crownRadius > 0 && sectionWidth > 0 && rimRadius > 0)) return;
  const pos = geom.attributes.position.array;
  const { U, R, RIM } = tyreProfile(freeRadius, crownRadius, sectionWidth, rimRadius);
  const roadZ = -loadedRadius, floor = loadedRadius * 0.4;
  let k = 0;
  for (let i = 0; i <= TYRE_AROUND; i++) {
    const th = (i / TYRE_AROUND) * Math.PI * 2, s = Math.sin(th), c = Math.cos(th); // th=0 at the bottom
    for (let col = 0; col < TYRE_COLS; col++) {
      const r = Math.max(floor, R[col]);
      const z = -r * c;
      pos[k++] = r * s;                                    // x (rolling direction)
      pos[k++] = U[col];                                   // y (across the axle)
      pos[k++] = (!RIM[col] && z < roadZ) ? roadZ : z;     // flatten rubber onto the road; rim stays rigid
    }
  }
  geom.attributes.position.needsUpdate = true;
  geom.computeVertexNormals();
  geom.computeBoundingSphere();
}

// ---- Spoked wheel: a SOLID 3D rim (outer ring + 6 tapered spokes + centre hub, one connected piece)
// with 6 wedge WINDOWS and a centre bore cut clean THROUGH the metal -- an extruded shape, not a flat
// plate, so it has real depth and the windows are genuine openings (grey-walled recesses), not dark
// decals overlaid on the face. A dark drum behind them is the void/brake the windows look into. The
// whole rim is recessed inside the tyre bead (the sidewall stands proud, as on a real wheel). Built
// once per wheel; lives in the spin group so it turns.
const WHEEL_SPOKES = 6;
function makeSpokeShape(rimR) {
  // Outer radius = the tyre BEAD radius so the rim fills the tyre's bore exactly (the tyre seats on it,
  // no gap). Slightly over-filled so there's never a hairline gap the background peeks through.
  const R = rimR * 1.01;
  const rRim = R * 0.82;            // inner edge of the outer rim ring = windows' outer radius
  const rHub = R * 0.30;            // hub radius = windows' inner radius (spokes meet the hub here)
  const win = (Math.PI / WHEEL_SPOKES) * 0.66; // angular half-width of each window; the gaps are the spokes
  const shape = new THREE.Shape();
  shape.absarc(0, 0, R, 0, Math.PI * 2, false);
  const bore = new THREE.Path(); bore.absarc(0, 0, rHub * 0.42, 0, Math.PI * 2, true); // centre bore
  shape.holes.push(bore);
  for (let i = 0; i < WHEEL_SPOKES; i++) {
    const c = (i / WHEEL_SPOKES) * Math.PI * 2 + Math.PI / WHEEL_SPOKES; // window centre (between two spokes)
    const h = new THREE.Path();
    h.absarc(0, 0, rRim, c - win, c + win, false); // wedge: outer arc ...
    h.absarc(0, 0, rHub, c + win, c - win, true);  // ... back along the inner arc
    shape.holes.push(h);
  }
  return shape;
}
function buildWheelFace(spin, rimR, width) {
  // Extrude the spoke ring the FULL tyre width so its outer rim (radius = bead) seals against the tyre
  // bead all the way across -- no gap for the background to show through, and the tyre visibly sits ON
  // the wheel. The 6 wedge windows are cut clean THROUGH, with nothing behind them: genuine see-through
  // cut-outs (you see the road/scene through the spokes), not dark decals that read as "tyre showing".
  const depth = width;
  const geom = new THREE.ExtrudeGeometry(makeSpokeShape(rimR), { depth, bevelEnabled: false, curveSegments: 24, steps: 1 });
  geom.rotateX(-Math.PI / 2);       // shape's XY plane -> the wheel's X-Z face plane; extrude axis Z -> Y (axle)
  geom.translate(0, -depth / 2, 0); // recentre the extrusion on the wheel centreline
  const rim = new THREE.Mesh(geom, new THREE.MeshLambertMaterial({ color: COL.rim, side: THREE.DoubleSide }));
  spin.add(rim);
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
    // A real PerspectiveCamera -- true convergence, parallax and horizon. Posed from the view intent in
    // _syncCamera (near/far/aspect set there per frame). The 2D overlay projects through it (see project()).
    this.camera = new THREE.PerspectiveCamera(PERSP_FOV, 1, 1, 30000);

    // Up-left "sun" (matches the 2D face shading + down-right shadows).
    // Positions are in scene space (y-flipped): +60 here lights from world -y.
    this.scene.add(new THREE.AmbientLight(0xffffff, 0.62));
    const sun = new THREE.DirectionalLight(0xffffff, 0.85);
    sun.position.set(-60, 60, 110);
    this.scene.add(sun);

    this._buildGround();
    this._buildSkids();
    this.trackGroup = null;
    this.sceneryGroup = null;
    this.terrainGroup = null;
    this._terrainRef = null;
    this.localCar = null; // { group, shadow, wheels[], fp }
    this.remote = new Map(); // playerId -> rig
    this._projA = new THREE.Vector3(); this._projB = new THREE.Vector3(); // scratch for project()
    // Scratch for the cockpit camera (per-frame, allocation-free).
    this._ckE = new THREE.Euler(); this._ckM = new THREE.Matrix4();
    this._ckP = new THREE.Vector3(); this._ckF = new THREE.Vector3();
    this._ckU = new THREE.Vector3(); this._ckR = new THREE.Vector3();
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
        uMinorSp: { value: 5.0 }, // minor grid spacing (m) -- the garage shrinks these (see setGarage)
        uMajorSp: { value: 25.0 }, // major grid spacing (m)
      },
      vertexShader: `
        varying vec2 vW;
        void main() { vW = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `
        uniform vec3 uGround; uniform vec3 uSky; uniform vec3 uCam; uniform float uFogNear; uniform float uFogFar;
        uniform float uMinorSp; uniform float uMajorSp;
        varying vec2 vW;
        float gridLine(float c, float spacing, float halfW) {
          float d = abs(fract(c / spacing + 0.5) - 0.5) * spacing;
          float aa = fwidth(c);
          return 1.0 - smoothstep(halfW, halfW + aa, d);
        }
        void main() {
          vec3 col = uGround;
          float minor = max(gridLine(vW.x, uMinorSp, 0.025), gridLine(vW.y, uMinorSp, 0.025));
          float major = max(gridLine(vW.x, uMajorSp, 0.05), gridLine(vW.y, uMajorSp, 0.05));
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
      // The ground is the FLOOR of the world -- nothing is ever below it, so it never needs to occlude
      // anything. Not writing depth keeps it out of the depth-buffer contest with the coplanar scenery
      // carpets stacked ~mm above it (base land, park, water); otherwise the two fight and the grid
      // "shudders" through at distance. It still depth-TESTS, so real 3D geometry occludes it correctly.
      depthWrite: false,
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
        this.trackGroup.add(this._ribbon(pts, w + 1.6, 0xffffff, 0.05, Z.trackHalo, RANK.trackHalo));
        this.trackGroup.add(this._ribbon(pts, w, COL.asphalt, 1.0, Z.trackAsphalt, RANK.trackAsphalt));
        // Dashed centre reference line.
        const lgeo = new THREE.BufferGeometry().setFromPoints(pts.map(([x, y]) => new THREE.Vector3(x, y, Z.trackCenter)));
        const line = new THREE.Line(lgeo, new THREE.LineDashedMaterial({
          color: COL.centerline, transparent: true, opacity: 0.3, dashSize: 3, gapSize: 4, depthWrite: false,
        }));
        line.renderOrder = RANK.trackCenter;
        line.computeLineDistances();
        this.trackGroup.add(line);
      }
    }
    this.scene.add(this.trackGroup);
  }

  // ---- garage showroom: hide the track + OSM scenery (leaving the bare reference grid) and shrink
  // the grid spacing so the smaller floor reads at the close showroom framing. Reversible -- passing
  // false restores the track view. Pure cosmetics; physics never sees any of this.
  setGarage(on) {
    if (this.trackGroup) this.trackGroup.visible = !on;
    if (this.sceneryGroup) this.sceneryGroup.visible = !on;
    if (this.groundMat) {
      this.groundMat.uniforms.uMinorSp.value = on ? 1.0 : 5.0;
      this.groundMat.uniforms.uMajorSp.value = on ? 5.0 : 25.0;
    }
  }

  // ---- OSM scenery (cosmetic): buildings, greenery, water as flat filled
  // polygons + streets as ribbons. Every feature of one `kind` is triangulated/
  // extruded and MERGED into a single mesh, so the whole town is ~10 draw calls,
  // not one per building. Physics/goldens never read this -- pure decoration.
  setScenery(scenery) {
    if (this.sceneryGroup) this.scene.remove(this.sceneryGroup);
    this.sceneryGroup = new THREE.Group();
    if (scenery) {
      // Base land carpet: a single flat quad over the whole baked extent (+margin),
      // sitting just under every other layer. OSM doesn't tile the world, so without
      // this the dark ground grid shows through the gaps between mapped features.
      const b = scenery.bounds;
      if (b) {
        const m = 60; // metres of margin past the mapped bounds
        const geo = new THREE.PlaneGeometry(b.maxX - b.minX + 2 * m, b.maxY - b.minY + 2 * m);
        const base = this._sceneryMesh(geo, SCENERY_LAND, RANK.base);
        base.position.set((b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2, Z.base);
        this.sceneryGroup.add(base);
      }
      const bucket = (arr) => {
        const m = new Map();
        for (const x of arr || []) { let b = m.get(x.kind); if (!b) m.set(x.kind, (b = [])); b.push(x); }
        return m;
      };
      for (const [kind, items] of bucket(scenery.areas)) {
        const color = SCENERY_STYLE[kind]; if (color === undefined) continue;
        const mesh = this._sceneryMesh(this._areaGeo(items, Z[kind]), color, RANK[kind]);
        if (mesh) this.sceneryGroup.add(mesh);
      }
      for (const [kind, items] of bucket(scenery.roads)) {
        const color = SCENERY_STYLE[kind]; if (color === undefined) continue;
        const mesh = this._sceneryMesh(this._roadGeo(items, Z[kind]), color, RANK[kind]);
        if (mesh) this.sceneryGroup.add(mesh);
      }
    }
    this.scene.add(this.sceneryGroup);
  }

  // Triangulate each area polygon (THREE.Shape ear-clipping) and concatenate all
  // of one kind into a single indexed BufferGeometry, laid flat at height z.
  _areaGeo(areas, z) {
    const positions = [], indices = [];
    let base = 0;
    for (const a of areas) {
      const pts = a.points;
      if (!pts || pts.length < 3) continue;
      const shape = new THREE.Shape(pts.map(([x, y]) => new THREE.Vector2(x, y)));
      let geo;
      try { geo = new THREE.ShapeGeometry(shape); } catch { continue; }
      const p = geo.attributes.position.array, idx = geo.index ? geo.index.array : null;
      const vc = p.length / 3;
      if (!idx || vc < 3) { geo.dispose(); continue; }
      for (let i = 0; i < vc; i++) positions.push(p[i * 3], p[i * 3 + 1], z);
      for (let k = 0; k < idx.length; k++) indices.push(base + idx[k]);
      base += vc;
      geo.dispose();
    }
    return this._packGeo(positions, indices);
  }

  // Build merged ribbon geometry for a set of road polylines at height z (same
  // miter-less extrusion as _ribbon, but concatenated into one buffer).
  _roadGeo(roads, z) {
    const positions = [], indices = [];
    let base = 0;
    for (const r of roads) {
      const pts = r.points, n = pts ? pts.length : 0;
      if (n < 2) continue;
      const hw = (r.w || 5) / 2;
      for (let i = 0; i < n; i++) {
        const p = pts[i], a = pts[Math.max(0, i - 1)], b = pts[Math.min(n - 1, i + 1)];
        let dx = b[0] - a[0], dy = b[1] - a[1];
        const L = Math.hypot(dx, dy) || 1; dx /= L; dy /= L;
        const nx = -dy, ny = dx;
        positions.push(p[0] + nx * hw, p[1] + ny * hw, z, p[0] - nx * hw, p[1] - ny * hw, z);
        if (i) { const o = base + 2 * i; indices.push(o - 2, o - 1, o, o - 1, o + 1, o); }
      }
      base += 2 * n;
    }
    return this._packGeo(positions, indices);
  }

  _packGeo(positions, indices) {
    if (!indices.length) return null;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(positions), 3));
    geo.setIndex(indices.length > 65535 ? new THREE.Uint32BufferAttribute(indices, 1) : indices);
    return geo;
  }

  _sceneryMesh(geo, color, rank) {
    if (!geo) return null;
    // Flat ground carpet: no depth write (can't occlude the car), stacked by
    // renderOrder (see RANK). Honest depth-test still lets the car hide it.
    const mat = new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide, depthWrite: false });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.renderOrder = rank;
    return mesh;
  }

  // Flat ribbon mesh along a polyline (miter-less: per-vertex normal from the
  // averaged adjacent segment directions -- fine at road curvature).
  _ribbon(pts, width, color, opacity, z, rank = RANK.trackAsphalt) {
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
    // Flat ground decal: painter's order (renderOrder = RANK), never writes depth,
    // so it composites over the coplanar carpets below without a depth-buffer contest
    // and never bites into the 3D car above it (honest depth-test hides it behind the car).
    const mat = new THREE.MeshBasicMaterial({
      color, transparent: opacity < 1, opacity, depthWrite: false, side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.renderOrder = rank;
    return mesh;
  }

  // ---- terrain bumps: gradient strips + crest/lip lines (ports drawTerrain).
  _syncTerrain(terrain) {
    if (terrain === this._terrainRef) return;
    this._terrainRef = terrain;
    if (this.terrainGroup) this.scene.remove(this.terrainGroup);
    this.terrainGroup = new THREE.Group();
    for (const b of terrain?.visualBumps || []) {
      const L = b.halfLen, W = b.halfWidth;
      // Crest brightness tracks height, in two segments: linear through speed-bump scale
      // (3 cm -> subtle, 12 cm -> bold), then a gentler tail that KEEPS separating up to lip
      // scale. A hard clamp at 0.82 rendered every strip past ~12 cm identical, so a ramp's
      // whole climb read as one flat block.
      const crest = b.H < 0.125 ? 0.22 + b.H * 4.8 : Math.min(0.97, 0.82 + (b.H - 0.125) * 0.26);
      const down = b.face === "down";
      // Climb strips also whiten toward the lip, so the launch face steps visibly; the DROP
      // side stays dark (a face in shadow) and plain bumps (no `face`) keep the neutral tone.
      const w = b.hRef > 0 ? Math.min(1, b.H / b.hRef) : 0; // fraction of the lip height
      const rgb = down ? [70, 76, 86]
        : b.face ? [Math.round(206 + 49 * w), Math.round(210 + 45 * w), Math.round(218 + 37 * w)]
        : [206, 210, 218];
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
      mesh.renderOrder = RANK.terrain;
      const grp = new THREE.Group();
      grp.add(mesh);
      // Yellow aim line: bold bar at a ramp lip, thin crest line on a plain bump.
      const bar = b.face === "lip" ? { hw: 0.14, a: 0.95 } : !b.face ? { hw: 0.07, a: Math.min(0.9, 0.35 + b.H * 4) } : null;
      if (bar) {
        const lm = new THREE.Mesh(new THREE.PlaneGeometry(bar.hw * 2, 2 * W),
          new THREE.MeshBasicMaterial({ color: 0xffd65a, transparent: true, opacity: bar.a, depthWrite: false }));
        lm.position.z = 0.002;
        lm.renderOrder = RANK.terrain;
        grp.add(lm);
      }
      grp.position.set(b.cx, b.cy, Z.terrain);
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
    // Rubber sits at the top of the ground stack (RANK.skid): painted last over the
    // track asphalt/carpets, never writing depth, so it shows ON the road without
    // biting into the car (honest depth-test hides it behind the wheels/body).
    this.skidMesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide }));
    this.skidMesh.frustumCulled = false;
    this.skidMesh.renderOrder = RANK.skid;
    this.scene.add(this.skidMesh);
  }

  _fillSkids(lists, opacity = 0.4) {
    let q = 0;
    for (const list of lists) {
      if (!list) continue;
      for (const s of list) {
        if (q >= SKID_CAP) break;
        if (Number.isFinite(s.x) && s.length > 0 && s.width > 0) {
          const p = skidStampCorners(s);
          this._skidPos.set([
            p[0][0], p[0][1], Z.skid, p[1][0], p[1][1], Z.skid,
            p[2][0], p[2][1], Z.skid, p[3][0], p[3][1], Z.skid,
          ], q * 12);
        } else {
          // Backward compatibility for swept ribbons from older peers.
          let dx = s.x2 - s.x1, dy = s.y2 - s.y1;
          const L = Math.hypot(dx, dy) || 1;
          const hw = (s.w ?? 0.34) / 2;
          const n1x = (s.lx1 ?? -dy / L) * hw, n1y = (s.ly1 ?? dx / L) * hw;
          const n2x = (s.lx2 ?? -dy / L) * hw, n2y = (s.ly2 ?? dx / L) * hw;
          this._skidPos.set([
            s.x1 + n1x, s.y1 + n1y, Z.skid, s.x1 - n1x, s.y1 - n1y, Z.skid,
            s.x2 + n2x, s.y2 + n2y, Z.skid, s.x2 - n2x, s.y2 - n2y, Z.skid,
          ], q * 12);
        }
        const a = Math.min(1, SKID_ALPHA_SCALE * opacity * s.a);
        const c = [0, 0, 0, a]; // pure black rubber (darkness driven by cfg.skidOpacity)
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
  _makeRig({ cgToFront, cgToRear, halfWidth, cgHeight, color, wheels, modelUrl, modelStrip, modelBrake }) {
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
        const mf = this._fitModel(gltf.scene.clone(true), { len, wid, H, cx }, modelStrip, modelBrake);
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
      const tyreMat = new THREE.MeshLambertMaterial({ color: COL.wheel, side: THREE.DoubleSide });
      const tyreGeom = makeTyreGeometry(); // deformable closed section (axle = local +y), reshaped per frame
      deformTyre(tyreGeom, w.r, w.r, w.crownR || w.r * 4, w.width, w.rimR); // seed as round (unloaded)
      const tyre = new THREE.Mesh(tyreGeom, tyreMat);
      steer.add(tyre); // tyre stays in `steer`: it must NOT spin, so its contact patch stays pinned down
      // The spoked rim lives in `spin`, which rotates about the axle (local y) so the wheel visibly turns:
      // 6 light spokes + hub with dark wedge windows cut between them (recessed, so they read as spinning).
      const spin = new THREE.Group();
      steer.add(spin);
      buildWheelFace(spin, w.rimR, w.width);
      group.add(wg);
      return { wg, steer, spin, tyreMat, tyreGeom, r: w.r, width: w.width, rimR: w.rimR };
    });

    // Ground shadow blob: separate flat quad (not a child -- it stays on the
    // ground plane; the gap to the body is the jump-height cue, via x/y offset in
    // _placeShadow). Sits ON the flat ground (DECAL_Z) so it can't stand proud of
    // the tyre contact and darken the wheel at a grazing angle.
    const shadow = new THREE.Mesh(new THREE.PlaneGeometry(len, wid),
      new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.3, depthWrite: false }));
    shadow.renderOrder = 2;
    shadow.position.z = DECAL_Z;

    group.rotation.order = "ZXY"; // Rz(heading) . Rx(roll) . Ry(-pitch)
    // body/nose exposed so the local car's "Car body" toggle can hide the shell (box or, once loaded,
    // the GLB via group.userData.modelFit.outer) while the wheels stay -- see _syncLocalCar.
    return { group, shadow, wheels: rigWheels, hRot, body, nose };
  }

  // Orient + measure a loaded model for fitting into the body envelope: forward -> car +x, up -> +z.
  // Two nested groups apply the axis-convention rotation (glTF is y-up / forward -z; our world is
  // z-up / forward +x). Returns the oriented `outer` group plus the base-fit numbers (per-axis scale
  // to fill the envelope, oriented-bounds centre, floor); _applyModelFit turns those into the live
  // transform. Non-uniform (per-axis) scale keeps the silhouette registered to the physics skeleton
  // at any wheelbase/track (see the design note in DEFAULTS).
  _fitModel(scene, { len, wid, H, cx }, stripSrc, brakeRegion) {
    // GLB modifications happen BEFORE measuring (in the model's local space): stripping imported
    // wheel/brake nodes so (a) our own procedural cylinders are the only wheels and (b) the fit envelope
    // is the bare body; and synthesising brake lights so they ride along in the same local frame. See
    // src/gl/modelMods.js for the interface.
    if (stripSrc) stripNodes(scene, stripSrc);
    const brake = brakeRegion ? buildBrakeLights(scene, brakeRegion) : null;
    const outer = new THREE.Group();
    const yaw = new THREE.Group(); yaw.rotation.z = Math.PI / 2; // model forward +z -> car +x (this asset faces +z)
    const tilt = new THREE.Group(); tilt.rotation.x = Math.PI / 2; // model up +y -> world +z
    tilt.add(scene); yaw.add(tilt); outer.add(yaw);
    outer.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(outer); // oriented bounds at unit scale
    const size = box.getSize(new THREE.Vector3());
    const ctr = box.getCenter(new THREE.Vector3());
    return {
      outer, brake, // brake = { mesh, material } handle for the synthesised brake lights, or null
      sx: len / (size.x || 1), sy: wid / (size.y || 1), sz: H / (size.z || 1),
      cx: cx, ctrX: ctr.x, ctrY: ctr.y, minZ: box.min.z,
    };
  }

  // Apply the live cosmetic fit: uniform trim `mul` on the base per-axis scale (plus axis-only trims
  // `widthMul` on the width axis and `lengthMul` on the fore/aft axis, for meshes whose mirrors overshoot
  // the body or whose wheelbase doesn't match), then position so the mesh centres at (cx, 0), rests on
  // z=0, and is nudged by (dx forward, dz up). Cheap (a few number sets) -- run every frame from cfg, so
  // the tuning sliders move the mesh with no rig rebuild/flicker.
  _applyModelFit(mf, dx, dz, mul, widthMul = 1, lengthMul = 1) {
    const ex = mf.sx * mul * lengthMul, ey = mf.sy * mul * widthMul, ez = mf.sz * mul;
    mf.outer.scale.set(ex, ey, ez);
    mf.outer.position.set(mf.cx - mf.ctrX * ex + dx, -mf.ctrY * ey, -mf.minZ * ez + dz);
  }

  // Toggle the physics body box between opaque (the real body) and a translucent red "ghost" -- shown over
  // the loaded mesh while a model-size slider is dragged so you can compare mesh vs body envelope. Only
  // mutate the material on a STATE CHANGE: flipping `transparent` forces a shader recompile, so doing it
  // every frame would recompile every frame. depthWrite off lets the mesh read through the translucent box.
  _setGhostMaterial(rig, on) {
    if (rig._ghostOn === on) return;
    rig._ghostOn = on;
    const m = rig.body.material;
    m.transparent = on;
    m.opacity = on ? 0.5 : 1;
    m.depthWrite = !on;
    m.needsUpdate = true;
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
  _syncLocalCar(v, bodyColor, showBody = true) {
    const cfg = v.cfg;
    const wheels = v.layout.wheels.map((lw, i) => ({
      x: lw.pos[0], y: lw.pos[1],
      r: v.wheels[i].radius,
      width: v.tyres[i] ? v.tyres[i].width : 0.225,
      rimR: v.tyres[i] ? v.tyres[i].rimRadius : 0.22,
    }));
    const color = bodyColor || COL.body;
    const modelUrl = cfg.bodyModelUrl || null;
    const modelStrip = cfg.bodyModelStrip || null;
    const modelBrake = cfg.bodyBrakeLights || null;
    const fp = JSON.stringify([cfg.cgToFront, cfg.cgToRear, cfg.halfWidth, cfg.cgHeight, color, wheels, modelUrl, modelStrip, modelBrake]);
    if (!this.localCar || this.localCar.fp !== fp) {
      if (this.localCar) this._removeRig(this.localCar);
      this.localCar = this._makeRig({ cgToFront: cfg.cgToFront, cgToRear: cfg.cgToRear, halfWidth: cfg.halfWidth, cgHeight: cfg.cgHeight, color, wheels, modelUrl, modelStrip, modelBrake });
      this.localCar.fp = fp;
      this._addRig(this.localCar);
    }
    const rig = this.localCar;
    const mf = rig.group.userData.modelFit;
    if (mf) {
      // GLB body loaded: it owns the shell, the box + nose stay hidden. The toggle hides the mesh.
      this._applyModelFit(mf, cfg.bodyModelDX || 0, cfg.bodyModelDZ || 0, cfg.bodyModelScale || 1, cfg.bodyModelWidth || 1, cfg.bodyModelLength || 1);
      mf.outer.visible = showBody;
      setBrake(mf.brake, v._brakeAmt || 0); // synthesised brake lights follow the brake pedal
      // Ghost body box: while a "model" size slider is being dragged (v._ghostBody), overlay the physics
      // body envelope (the red box) at 50% opacity so you can see the mesh vs the physics size. Only when
      // the mesh is shown; otherwise the box stays hidden as usual.
      const ghost = showBody && !!v._ghostBody;
      this._setGhostMaterial(rig, ghost);
      rig.body.visible = ghost;
      rig.nose.visible = false;
    } else {
      // Procedural box body (or GLB not yet loaded): the toggle hides the box + its nose marker.
      this._setGhostMaterial(rig, false); // here the box IS the real body -- keep it opaque
      rig.body.visible = showBody;
      rig.nose.visible = showBody;
    }
    // The ground shadow is the body's shadow -- drop it too when the body is hidden (wheels-only view).
    rig.shadow.visible = showBody;
    const ch = v.chassis;
    const lift = ch.heightAboveGround || 0;
    rig.group.position.set(v.x, v.y, rig.hRot + lift);
    rig.group.rotation.set(v.rollAngle || 0, -(v.pitchAngle || 0), v.heading);
    for (let i = 0; i < rig.wheels.length; i++) {
      const rw = rig.wheels[i], w = v.wheels[i];
      const stroke = ch.strokeZ ? ch.strokeZ(i) || 0 : 0;
      // Hub follows the live loaded radius (the wheel-centre height above the road = the squat), and the
      // tread band is RESHAPED to match: crowned, and flattened onto the road over the contact patch.
      const loaded = w.loadedRadius || rw.r;
      rw.wg.position.z = loaded - stroke - rig.hRot;
      deformTyre(rw.tyreGeom, rw.r, loaded, w.crownRadius || rw.r * 4, rw.width, rw.rimR);
      rw.steer.rotation.z = w.steer || 0;
      // Spin the rim by integrating the wheel's angular velocity over wall-clock time (cosmetic; the
      // physics is untouched). Wrapped to keep the accumulator small and precise over a long drive.
      rw.spinAngle = ((rw.spinAngle || 0) + (w.omega || 0) * this._spinDt) % (Math.PI * 2);
      rw.spin.rotation.y = rw.spinAngle;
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

  // ---- cockpit camera: the eye is the DRIVER'S HEAD, welded to the body. Its position is the car
  // cfg's cockpit point (chosen seat + the user's strafe offsets) taken through the SAME floor-pivot
  // transform the body rig uses (_syncLocalCar) -- heading, roll, pitch and jump lift included -- so
  // the car is rock-steady in frame and only the WORLD moves: a yaw, slide or spin reads as scenery
  // swinging past, never as the car turning on screen. Aim = straight out the windscreen (car +x)
  // plus the user's look offsets, applied in the head's own frame. viewRot/viewTilt/scale/frameOffsetY
  // are ignored here; project() reads whatever matrices this leaves, so the 2D overlay stays registered.
  _syncCockpitCamera(cam, v) {
    const c = this.camera;
    const cfg = v.cfg, cp = cam.cockpit;
    const zClear = 0.35 * cfg.cgHeight; // the rig's floor pivot height (hRot in _makeRig)
    const seatSide = cp.seat === "C" ? 0 : (cp.seat === "L" ? -1 : 1) * (cfg.cockpitSide ?? 0.37);
    const lift = (v.chassis && v.chassis.heightAboveGround) || 0;
    // The rig's rotation (order ZXY: Rz(heading) . Rx(roll) . Ry(-pitch)), reused for the head.
    const R = this._ckM.makeRotationFromEuler(
      this._ckE.set(v.rollAngle || 0, -(v.pitchAngle || 0), v.heading, "ZXY"));
    // Head position in the rig's local frame (origin at the floor pivot under the CG; +x forward,
    // +y right, +z up), then out through the rig transform. The scene is y-MIRRORED (scene.scale.y
    // = -1), so like every camera here we work in world coords: world y = -(game y).
    const p = this._ckP
      .set((cfg.cockpitFwd ?? 0) + cp.dx, seatSide + cp.dy, (cfg.cockpitUp ?? 1.0) - zClear + cp.dz)
      .applyMatrix4(R);
    c.position.set(v.x + p.x, -(v.y + p.y), zClear + lift + p.z);
    // Aim: the head's forward/up in world coords (the mirror flips the y components), then the user's
    // look-around -- yaw about the head's up (+ = look right), pitch about the resulting right axis
    // (+ = look up). Orthonormal throughout (pure rotations of an orthonormal pair).
    const f = this._ckF.set(1, 0, 0).applyMatrix4(R); f.y = -f.y;
    const u = this._ckU.set(0, 0, 1).applyMatrix4(R); u.y = -u.y;
    if (cp.yaw) f.applyAxisAngle(u, -cp.yaw); // right-hand rule about up turns LEFT; negate for + = right
    const r = this._ckR.crossVectors(f, u).normalize();
    if (cp.pitch) { f.applyAxisAngle(r, cp.pitch); u.applyAxisAngle(r, cp.pitch); }
    c.quaternion.setFromRotationMatrix(this._ckM.makeBasis(r, u, f.negate())); // camera looks down its -z
    c.fov = cp.fov || 70;
    c.aspect = cam.viewW / cam.viewH;
    c.near = 0.1; // anything closer than a dashboard would be; keeps depth precision workable
    c.far = 2200; // past the fog horizon (uFogFar ~1400) -- the horizon is the fog, not a clip
    c.clearViewOffset();
    c.updateProjectionMatrix();
    this._vw = cam.viewW; this._vh = cam.viewH; // for project()
    if (this.groundMat) {
      this.groundMat.uniforms.uCam.value.set(c.position.x, -c.position.y, c.position.z);
    }
  }

  // ---- camera: pose a real PerspectiveCamera from the view intent (azimuth = viewRot, elevation =
  // viewTilt), so the world renders with true convergence/parallax and a real horizon.
  _syncCamera(cam, vehicle) {
    // The track-map overview (cam.overview) fits x/y/scale to the circuit and needs the orbit
    // projection below to honour that fit -- so it outranks the cockpit eye while it's up.
    if (cam.mode === "cockpit" && !cam.overview && vehicle) return this._syncCockpitCamera(cam, vehicle);
    const c = this.camera;
    const az = cam.viewRot, el = cam.viewTilt;
    const dx = Math.sin(az), dy = Math.cos(az);
    // The scene is y-MIRRORED (see constructor), so the camera works at -y. Eye on the (sin az, -cos az)
    // side at elevation el, up = (-sin az, +cos az); the car's forward maps to screen-up. Eye DISTANCE is
    // derived from zoom so the look-at (ground) plane frames the same at any scale:
    //   dist = (viewH/2/scale) / tan(fov/2)  -> the focus-plane half-height equals viewH/2/scale.
    const dist = (cam.viewH / 2 / cam.scale) / Math.tan((PERSP_FOV * Math.PI) / 360);
    c.fov = PERSP_FOV;
    c.aspect = cam.viewW / cam.viewH;
    // Near tracks the eye distance so a close-up doesn't clip the car: at the camera's push-in limit the
    // eye is about a bumper's width off the bodywork, and a fixed 1 m near ate the whole body (you saw the
    // rear wheels and nothing between them). The floor is what keeps near/far -- and so depth precision --
    // bounded when zoomed right in; 0.1 m is far closer than the eye is ever framed.
    c.near = Math.max(0.1, dist * 0.08);
    c.far = dist + 1800; // just past the fog (uFogFar ~1400) -- a tight range keeps depth precision high
    //                      so the ground/road/decals don't z-fight (the horizon is the fog, not a clip).
    c.position.set(cam.x + dist * Math.cos(el) * dx, -cam.y - dist * Math.cos(el) * dy, dist * Math.sin(el));
    c.up.set(-dx, dy, 0);
    c.lookAt(cam.x, -cam.y, 0);
    // Screen-space vertical framing: shift the whole frustum so the look-at (the car = orbit pivot) sits
    // low in the frame in the chase cams, WITHOUT moving the pivot -- an orbit still spins around the car.
    // setViewOffset builds the off-axis (skewed) frustum for us and persists across updateProjectionMatrix;
    // project() reads the same matrix, so the 2D overlay stays registered. frameOffsetY is normalized
    // (fraction of a half-view); positive pushes the car DOWN. Scene y is mirrored, hence the -offset.
    const off = cam.frameOffsetY || 0;
    if (off) c.setViewOffset(cam.viewW, cam.viewH, 0, -off * cam.viewH * 0.5, cam.viewW, cam.viewH);
    else c.clearViewOffset();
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
  render({ camera, vehicle, skids, world, bodyColor, showBody = true }) {
    // Wall-clock step for cosmetic wheel-spin integration; clamped so a tab-resume can't fling the rims.
    const now = typeof performance !== "undefined" ? performance.now() : 0;
    this._spinDt = this._lastSpinT != null ? Math.min(0.05, Math.max(0, (now - this._lastSpinT) / 1000)) : 0;
    this._lastSpinT = now;
    this._syncCamera(camera, vehicle);
    this._syncTerrain(vehicle.terrain);
    const lists = [skids];
    if (world) for (const p of world.players.values()) lists.push(p.skids);
    this._fillSkids(lists, vehicle.cfg.skidOpacity);
    this._syncRemote(world);
    this._syncLocalCar(vehicle, bodyColor, showBody); // local last: rebuilds are cheap & rare
    this.renderer.render(this.scene, this.camera);
  }
}
