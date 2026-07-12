// Stage 5 ACTIVE: live peak slips use the exact Stage-4 wheel geometry; no-patch states
// release shear before every peak division; retired empirical stiffness inputs stay gone.

import { Vehicle } from "../src/vehicle.js";
import { PHYSICS_DT } from "../src/config.js";
import { applyPreset } from "../src/presets.js";

let failed = false;
const ok = (cond, msg) => { console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`); if (!cond) failed = true; };
const near = (a, b, rel = 1e-10) => Math.abs(a - b) <= rel * Math.max(1, Math.abs(a), Math.abs(b));
const C = (o = {}) => ({ throttle: 0, brake: 0, steer: 0, ebrake: false, clutch: false, shiftUp: false, shiftDown: false, ...o });

// Quarter chassis: telemetry peaks must equal a fresh evaluation using the chassis's exact
// live spring compression, proving the force path did not reconstruct a second geometry.
{
  const v = new Vehicle(0, 0, 0); applyPreset("gtr_r35", v); v.setChassis("quarter");
  for (let f = 0; f < 30; f++) v.update(PHYSICS_DT, C({ throttle: 0.4 }));
  let same = true;
  for (let i = 0; i < 4; i++) {
    const g = v.tyres[i].radiusGeometryFromDeflection(v.chassis.tyreDeflection(i));
    const p = v.tyres[i].brushPeakSlips(v.wheels[i].load, g);
    same &&= near(v.wheels[i].srPeak, p.longitudinalRatio) && near(v.wheels[i].saPeak, p.lateralTan);
  }
  ok(same, "live peaks use the exact quarter-car spring geometry already owned by Stage 4");
}

// The dangerous damper-carried instant: positive N but zero spring compression. Seed stored
// shear, force the chassis seam to report zero geometric compression, and ensure the entire
// state/force path releases cleanly without a 0/0 or a Kelvin-Voigt release impulse.
{
  const v = new Vehicle(0, 0, 0); v.setChassis("quarter"); v.update(PHYSICS_DT, C());
  for (const w of v.wheels) { w.ux = 0.02; w.uy = -0.015; }
  v.chassis.tyreDeflection = () => 0;
  v.update(PHYSICS_DT, C());
  const released = v.wheels.every((w) => w.load > 1 && !w.hasShearPatch && w.srPeak === 0 && w.saPeak === 0 &&
    w.ux === 0 && w.uy === 0 && w.slipRatio === 0 && w.slipAngle === 0 && w.fLong === 0 && w.fLat === 0 &&
    Number.isFinite(w.omega));
  ok(released, "N>epsilon with zero compression releases stored shear before all peak consumers, finite and impulse-free");
}

// Retirement pin: these empirical inputs cannot leak back through a stale slider or save file.
{
  const v = new Vehicle(0, 0, 0), t = v.tyres[0], keys = t.controls.map((x) => x.key), saved = t.serialize();
  const retired = ["cornering", "longitudinal", "peakSlipLoadGain", "trail", "relaxLatFactor", "relaxLongFactor", "muLongScale", "muLatScale"];
  ok(retired.every((k) => !(k in t) && !keys.includes(k) && !(k in saved)),
    "authored stiffness, peak-load gain, trail, relaxation factors and friction-axis scales are absent from physics, controls and persistence");
}

// Four wheels × four substeps: exactly one coupled response evaluation per wheel/substep.
{
  const v = new Vehicle(0, 0, 0); let calls = 0;
  for (const t of v.tyres) { const original = t.brushResponse.bind(t); t.brushResponse = (...args) => { calls++; return original(...args); }; }
  v.update(PHYSICS_DT, C({ throttle: 0.3 }));
  ok(calls === 16, `force hot loop evaluates brushResponse exactly once per wheel/substep (${calls} calls)`);
}

// Rated longitudinal stiffness sits at the independently-declared measured-radial ceiling,
// reported rather than tuned. This is the activation acceptance number.
{
  const v = new Vehicle(0, 0, 0); applyPreset("golf_gti", v);
  const t = v.tyres[0], N = t.ratedLoad, g = t.referenceBrushGeometry(N);
  const normalized = t.brushStiffnesses(N, g).longitudinal / N;
  ok(normalized >= 20 && normalized <= 42, `rated C_Fκ/Fz = ${normalized.toFixed(1)} (measured radial band ~20–40; top-edge tolerance 42)`);
}

// Full near-zero/launch/reverse cycle across the sensitive driveline cases. These are finite
// mechanism checks; replay/oracles separately lock exact behaviour and performance.
for (const name of ["gtr_r35", "volvo_bus", "carrera_s_997"]) {
  const v = new Vehicle(0, 0, 0); applyPreset(name, v); v.setChassis("quarter");
  let finite = true;
  for (let f = 0; f < 720; f++) {
    const phase = Math.floor(f / 120);
    const ctl = phase === 1 || phase === 2 ? C({ throttle: 1 })
      : phase === 3 ? C({ brake: 1 })
      : phase >= 4 ? C({ throttle: 0.5, brake: phase === 4 ? 1 : 0 }) : C();
    v.update(PHYSICS_DT, ctl);
    finite &&= Number.isFinite(v.x) && Number.isFinite(v.speed) && Number.isFinite(v.rpm) &&
      v.wheels.every((w) => Number.isFinite(w.omega) && Number.isFinite(w.fLong) && Number.isFinite(w.fLat));
  }
  ok(finite, `${name}: idle/launch/brake/near-zero cycle remains finite`);
}

{
  const v = new Vehicle(0, 0, 0); applyPreset("volvo_bus", v); v.setChassis("quarter");
  let finite = true;
  for (let f = 0; f < 360; f++) {
    const ctl = f === 0 || f === 4 ? C({ shiftDown: true }) : f < 8 ? C() : C({ throttle: 1 });
    v.update(PHYSICS_DT, ctl);
    finite &&= Number.isFinite(v.localVx) && Number.isFinite(v.rpm) && v.wheels.every((w) => Number.isFinite(w.omega));
  }
  ok(finite && v.localVx < 0 && v.reverse, "volvo_bus converter reverse remains finite and moves backward");
}

// Dual rear: one per-tyre patch trail multiplies the aggregate corner lateral force once.
// The same response trail feeds stiffness and mAlign; tyreCount must not multiply it again.
{
  const v = new Vehicle(0, 0, 0); applyPreset("volvo_bus", v); v.setChassis("quarter");
  v.vx = 15; v.localVx = 15; v.vy = 1; v.localVy = 1;
  for (const w of v.wheels) w.omega = 15 / w.radius;
  v.update(PHYSICS_DT, C());
  let pinned = true;
  for (const i of [2, 3]) {
    const w = v.wheels[i], t = v.tyres[i];
    const g = t.radiusGeometryFromDeflection(v.chassis.tyreDeflection(i));
    const response = t.brushResponse(w.load, g);
    pinned &&= near(w.pneumaticTrail, response.pneumaticTrail) &&
      near(w.mAlign, -w.alignRollDir * w.alignTrail * w.fLat) && w.alignTrail <= w.pneumaticTrail;
  }
  ok(pinned, "dual mAlign uses one shared per-tyre trail × aggregate corner fLat, with no tyreCount multiplier");
}

console.log(failed ? "\nFAIL" : "\nOK  Stage 5 live brush peaks sane");
process.exit(failed ? 1 : 0);
