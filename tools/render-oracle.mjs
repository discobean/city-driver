// Render-geometry oracle: the drawn car must be SELF-CONSISTENT. Wheels and
// body box go through ONE projection (carDrawGeometry in renderer.js), so the
// wheel-to-body gap on screen is bounded by real suspension travel at any
// attitude, over any terrain. These gates guard that invariant -- a
// reintroduced per-wheel road datum, or wheels that stop rotating with the
// body, breaks them.
//
//   node tools/render-oracle.mjs        exit 1 on any failed gate

import { Vehicle } from "../src/vehicle.js";
import { PHYSICS_DT } from "../src/config.js";
import { carDrawGeometry } from "../src/renderer.js";

let failed = false;
function check(name, ok, detail) {
  console.log(`${ok ? "PASS" : "FAIL"} [${name}] ${detail}`);
  if (!ok) failed = true;
}
const C = (o = {}) => ({ throttle: 0, brake: 0, steer: 0, ebrake: false, clutch: false, shiftUp: false, shiftDown: false, ...o });

// Drawn distance between wheel i and its ZERO-STROKE hub station P(px,py,r):
// by construction |SKEW|*|strokeZ|, so it must stay under the stop-bounded
// travel. 0.15 m of drawn offset = |SKEW|(0.45) * ~0.33 m of stroke, which no
// stop-limited suspension in the fleet reaches.
const HANG_MAX = 0.15;
function maxHang(v) {
  const g = carDrawGeometry(v);
  let m = 0;
  for (let i = 0; i < g.wheels.length; i++) {
    const lw = v.layout.wheels[i];
    const w = g.wheels[i];
    const hub0 = g.P(lw.pos[0], lw.pos[1], w.r);
    const d = Math.hypot(w.pos[0] - hub0[0], w.pos[1] - hub0[1]);
    if (!Number.isFinite(d)) return Infinity;
    m = Math.max(m, d);
  }
  return m;
}

// ---- 1: rest parity -- a parked, settled car draws with ~zero stroke on
// every chassis (the refactor is a no-op at ride height).
for (const name of ["quarter", "compliant", "rigid"]) {
  const v = new Vehicle(0, 0, 0);
  v.setChassis(name);
  for (let f = 0; f < 3 / PHYSICS_DT; f++) v.update(PHYSICS_DT, C());
  const hang = maxHang(v);
  check(`rest-parity-${name}`, hang < 0.01,
    `parked ${name}: wheels sit ${(hang * 1000).toFixed(1)} mm from their attach stations (< 10 mm)`);
}

// ---- 2: glued through the whole jump -- launch, lip straddle, flight,
// landing slam. The old per-wheel road datum tore the wheels ~0.15 m from the
// box while straddling the lip; the stroke bound holds everywhere now.
function jumpSweep(V, air, label) {
  const v = new Vehicle(0, 0, 0);
  v.setChassis("quarter");
  v.setTerrain("ramp");
  v.vx = V; v.localVx = V;
  for (const w of v.wheels) w.omega = V / w.radius;
  let worst = 0, at = "";
  for (let f = 0; f < 6 / PHYSICS_DT; f++) {
    const airborne = v.wheels.every((w) => w.load === 0);
    v.update(PHYSICS_DT, airborne ? air : C({ throttle: 0.4 }));
    const hang = maxHang(v);
    if (hang > worst) { worst = hang; at = `t=${(f * PHYSICS_DT).toFixed(2)}s x=${v.x.toFixed(1)}`; }
  }
  check(`travel-bound-${label}`, worst < HANG_MAX,
    `${label} jump @ ${V} m/s: max drawn wheel-to-attach offset ${(worst * 100).toFixed(1)} cm (< ${HANG_MAX * 100} cm) at ${at}`);
}
jumpSweep(20, C(), "coast");
jumpSweep(28, C({ throttle: 1 }), "throttle");

// ---- 3: the reported bug -- extreme mid-air attitude. Wind the body up the
// way sustained wheel-spin torque can (nothing bounds airborne pitch/roll)
// and hang the wheels at full droop: they must STAY on the box.
{
  const v = new Vehicle(0, 0, 0);
  v.setChassis("quarter");
  v.setTerrain("ramp");
  v.vx = 22; v.localVx = 22;
  for (const w of v.wheels) w.omega = 22 / w.radius;
  v.update(PHYSICS_DT, C({ throttle: 0.4 })); // seat the chassis (loads are 0 until the first step)
  let f = 0;
  while (!v.wheels.every((w) => w.load === 0) && f++ < 4 / PHYSICS_DT) v.update(PHYSICS_DT, C({ throttle: 0.4 }));
  const ch = v.chassis;
  ch.z = 2.0; ch.theta = 1.0; ch.phi = 0.35; ch.p = ch.q = 0; // wound-up flight attitude
  for (let i = 0; i < 4; i++) ch.zw[i] = ch.z + ch.phi * ch.pos[i][1] + ch.theta * ch._pxp[i] - 0.09; // full droop
  const hang = maxHang(v);
  check("extreme-attitude-glued", hang < HANG_MAX,
    `57 deg pitch + 20 deg roll at 2 m: wheels hang ${(hang * 100).toFixed(1)} cm off their attach stations (< ${HANG_MAX * 100} cm)`);
  // Contrast (informational): the removed per-wheel-road formula, wheel at
  // plan + SKEW*(r + zw - roadZ), would have drawn the fronts ~a car-height
  // away from the pitched box.
  const g = carDrawGeometry(v);
  const SKEW = -0.32; // renderer's oblique projection constant
  let legacyGap = 0;
  for (let i = 0; i < 4; i++) {
    const lw = v.layout.wheels[i];
    const road = ch._prevRoadZ ? ch._prevRoadZ[i] : 0;
    const wz = g.wheels[i].r + ch.zw[i] - road;
    const lx = v.x + lw.pos[0] + SKEW * wz, ly = v.y + lw.pos[1] + SKEW * wz;
    legacyGap = Math.max(legacyGap, Math.hypot(lx - g.wheels[i].pos[0], ly - g.wheels[i].pos[1]));
  }
  console.log(`  (legacy per-wheel-road formula would draw a wheel ${legacyGap.toFixed(2)} m away from its body-consistent spot here)`);
}

// ---- 4: per-wheel road spread on real terrain -- bumps at speed (axles see
// different road heights, wheels lift) must never unglue the drawn wheels.
{
  const v = new Vehicle(0, 0, 0);
  v.setChassis("quarter");
  v.setTerrain("bumps");
  v.vx = 11; v.localVx = 11;
  for (const w of v.wheels) w.omega = 11 / w.radius;
  let worst = 0;
  for (let f = 0; f < 6 / PHYSICS_DT; f++) {
    v.update(PHYSICS_DT, C({ throttle: 0.3 }));
    worst = Math.max(worst, maxHang(v));
  }
  check("travel-bound-bumps", worst < HANG_MAX,
    `speed bumps @ 11 m/s: max drawn wheel-to-attach offset ${(worst * 100).toFixed(1)} cm (< ${HANG_MAX * 100} cm)`);
}

process.exit(failed ? 1 : 0);
