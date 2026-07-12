// Stage 4 WIRED: effective rolling radius drives slip/speedo/gearing/camber and the Fx torque
// transformer; loaded radius drives wheel-centre height; free radius remains inertia/mesh geometry.

import { Vehicle } from "../src/vehicle.js";
import { PHYSICS_DT } from "../src/config.js";
import { applyPreset } from "../src/presets.js";

let failed = false;
const ok = (cond, msg) => { console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`); if (!cond) failed = true; };
const C = (o = {}) => ({ throttle: 0, brake: 0, steer: 0, steerDeg: 0, ebrake: false, clutch: false, shiftUp: false, shiftDown: false, ...o });
const near = (a, b, tol = 1e-9) => Math.abs(a - b) <= tol;

// A preset rebuild seeds the cache before frame one, so the transmission can never read the
// previous car's effective radius while the new tyre size is already installed.
{
  const v = new Vehicle(0, 0, 0); applyPreset("volvo_bus", v); v.update(PHYSICS_DT, C());
  applyPreset("fiat126", v);
  ok(v.wheels.every((w, i) => w.radius === v.tyres[i].radius && w.loadedRadius === v.tyres[i].radius && w.effectiveRadius === v.tyres[i].radius),
    "preset rebuild immediately clears the previous fitting's cached live radii");
}

// Quasi-static chassis: live radii use each fitted tyre's derived corner rate.
{
  const v = new Vehicle(0, 0, 0); applyPreset("golf_gti", v);
  v.update(PHYSICS_DT, C());
  let match = true;
  for (let i = 0; i < v.wheels.length; i++) {
    const w = v.wheels[i], g = v.tyres[i].radiusGeometry(w.load, v.tyres[i].verticalRate());
    if (!near(w.loadedRadius, g.staticLoadedRadius) || !near(w.effectiveRadius, g.effectiveRollingRadius) || w.radius !== v.tyres[i].radius) match = false;
  }
  ok(match, "quasi-static chassis wires loaded/effective/free radii to their declared roles");
}

// Quarter chassis: read its LIVE spring compression, not dynamic contact load divided by rate.
{
  const v = new Vehicle(0, 0, 0); applyPreset("golf_gti", v); v.setChassis("quarter");
  v.update(PHYSICS_DT, C()); // seat the fresh quarter chassis first
  v.chassis.vzw[0] = -1.5; // provoke tyre damping so force/rate differs from spring compression
  v.update(PHYSICS_DT, C());
  const dLive = v.chassis.tyreDeflection(0);
  const dFromForce = v.wheels[0].load / v.tyres[0].verticalRate();
  const expected = v.tyres[0].radiusGeometryFromDeflection(dLive);
  ok(Math.abs(dLive - dFromForce) > 1e-5 && near(v.wheels[0].effectiveRadius, expected.effectiveRollingRadius),
    "quarter chassis radius reads live tyre-spring compression, not spring+damper force/rate");
}

// No patch -> no compression geometry: airborne wheel returns to free radius.
{
  const v = new Vehicle(0, 0, 0); v.setChassis("quarter");
  v.update(PHYSICS_DT, C()); // consume the spawn-seat operation
  v.chassis.zw.fill(0.5); // hubs well above their tyre spring free-contact point
  v.update(PHYSICS_DT, C());
  ok(v.wheels.every((w, i) => w.load === 0 && w.loadedRadius === v.tyres[i].radius && w.effectiveRadius === v.tyres[i].radius),
    "airborne/unloaded wheel uses free radius for loaded and effective geometry");
}

// Speedometer/gearing path reads the driven wheels' effective radius, not free radius.
{
  const v = new Vehicle(0, 0, 0); applyPreset("gtr_r35", v);
  v.update(PHYSICS_DT, C());
  for (const w of v.wheels) w.omega = 20;
  const driven = v.driveline.driven;
  let sum = 0, n = 0; for (let i = 0; i < driven.length; i++) if (driven[i]) { sum += v.wheels[i].effectiveRadius; n++; }
  const expected = Math.abs(v.driveline.axleOmega(v.wheels)) * (sum / n);
  ok(near(v.wheelSpeed, expected) && Math.abs(v.wheelSpeed - Math.abs(v.driveline.axleOmega(v.wheels)) * v.tyres[0].radius) > 1e-3,
    "wheel speed uses driven-axle effective rolling radius rather than free radius");
}

// Pin the ACTUAL wheel-integrator transformer, not an algebraic identity outside the sim.
// A loaded accelerating wheel must publish the reaction torque it consumed as Fx*R_e, and
// it must differ measurably from the obsolete Fx*R_free mapping.
{
  const v = new Vehicle(0, 0, 0); applyPreset("gtr_r35", v);
  for (let f = 0; f < 30; f++) v.update(PHYSICS_DT, C({ throttle: 1 }));
  const live = v.wheels.filter((w) => Math.abs(w.fLong) > 1);
  const paired = live.length > 0 && live.every((w) => near(w.contactTorque, w.fLong * w.effectiveRadius, 1e-10));
  const rejectsFree = live.some((w) => Math.abs(w.contactTorque - w.fLong * w.radius) > 0.1);
  ok(paired && rejectsFree, "wheel integrator reaction torque is pinned to live Fx*R_e (not Fx*R_free)");
}

// Published-performance check, REPORT not retune: the radius change must leave the Veyron's
// emergent top speed near 393 km/h without touching gearing/aero/power parameters.
{
  const v = new Vehicle(0, 0, 0); applyPreset("veyron", v);
  for (let f = 0; f < 24000; f++) v.update(PHYSICS_DT, C({ throttle: 1 })); // 200 s to asymptote
  const kmh = v.speed * 3.6;
  ok(kmh > 385 && kmh < 405, `Veyron emergent top speed ${kmh.toFixed(1)} km/h remains near published 393 without retuning`);
}

console.log(failed ? "\nFAIL" : "\nOK  Stage 4 live radius wiring sane");
process.exit(failed ? 1 : 0);
