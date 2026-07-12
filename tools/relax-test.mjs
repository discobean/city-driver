// Relaxation is derived from live force stiffness over translational carcass stiffness:
// sigma_lat=C_Falpha/k_lat; sigma_long=C_Fkappa/k_long. Both stiffness directions come
// from the same bounded brush response used by peaks/trail. The N/m carcass rates are
// identified once so the reference sigmas reproduce their legacy values exactly.

import { Tyre } from "../src/tyre.js";
import { Vehicle } from "../src/vehicle.js";
import { PHYSICS_DT } from "../src/config.js";
import { applyPreset } from "../src/presets.js";

let failed = false;
const ok = (cond, msg) => { console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`); if (!cond) failed = true; };
const near = (a, b, tol) => Math.abs(a - b) <= tol;
const RATE = 250e3;
const geom = (t, load, rate = RATE) => t.radiusGeometry(load, rate);

// 1) REFERENCE reproduction: at the calibration point the derived sigma equals the
//    legacy fixed values (sport 0.55 lat / 0.35 long) to rounding.
{
  const t = new Tyre("sport", 0.32); // baseline 225/45R17-ish, 230 kPa, cf 1
  const s = t.relaxationLengths(t.ratedLoad, geom(t, t.ratedLoad));
  ok(near(s.lateral, 0.55, 2e-3) && near(s.longitudinal, 0.35, 2e-3),
    `reference (rated load, 230 kPa): sigma lat ${s.lateral.toFixed(3)} (~0.55), long ${s.longitudinal.toFixed(3)} (~0.35)`);
}

// 2) HIGHER PRESSURE -> shorter patch -> shorter sigma.
{
  const t = new Tyre("sport", 0.32);
  const g = geom(t, 4000), lo = t.relaxationLengths(4000, g).lateral;
  t.pressureColdPa = 300000;
  const hi = t.relaxationLengths(4000, g).lateral;
  ok(hi < lo, `pressure up 230->300 kPa: sigma_lat ${lo.toFixed(3)} -> ${hi.toFixed(3)} m (shorter)`);
}

// 3) MORE LOAD -> longer patch -> longer sigma.
{
  const t = new Tyre("sport", 0.32);
  const a = t.relaxationLengths(2000, geom(t, 2000)).lateral, b = t.relaxationLengths(5000, geom(t, 5000)).lateral;
  ok(b > a, `load up 2000->5000 N: sigma_lat ${a.toFixed(3)} -> ${b.toFixed(3)} m (longer)`);
}

// 4) WIDER tyre at equal load + pressure -> shorter patch -> shorter longitudinal reach.
{
  const narrow = new Tyre("sport", 0.32); narrow.applySize("205/55R16 91", 7);
  const wide = new Tyre("sport", 0.32); wide.applySize("335/30R20 108", 12);
  const a = narrow.relaxationLengths(4000, geom(narrow, 4000)).longitudinal, b = wide.relaxationLengths(4000, geom(wide, 4000)).longitudinal;
  ok(b < a, `wider tyre: sigma_long ${a.toFixed(3)} -> ${b.toFixed(3)} m (shorter)`);
}

// 5) LONGITUDINAL < LATERAL for every compound (belt stiffer fore-aft than sidewall).
{
  let allOk = true; const bits = [];
  for (const name of ["sport", "touring", "slick", "drift", "offroad"]) {
    const t = new Tyre(name, 0.32);
    const s = t.relaxationLengths(4000, geom(t, 4000));
    if (!(s.longitudinal < s.lateral)) allOk = false;
    bits.push(`${name} ${s.longitudinal.toFixed(2)}<${s.lateral.toFixed(2)}`);
  }
  ok(allOk, `long < lat: ${bits.join(", ")}`);
}

// 6) DUAL: at twice load and twice aggregate vertical/shear stiffness, each tyre sees
//    the same patch and sigma as a matching single. Missing count*k would double sigma.
{
  const single = new Tyre("touring"), dual = new Tyre("touring"); dual.tyreCount = 2;
  const N = 4000;
  const a = single.relaxationLengths(N, geom(single, N, RATE));
  const b = dual.relaxationLengths(2 * N, geom(dual, 2 * N, 2 * RATE));
  ok(near(a.lateral, b.lateral, 1e-12) && near(a.longitudinal, b.longitudinal, 1e-12),
    `dual at 2N: sigma lat/long ${b.lateral.toFixed(3)}/${b.longitudinal.toFixed(3)} exactly matches single at N`);
}

// 7) Identified rates land in passenger-radial bands and preserve the measured ordering.
{
  const t = new Tyre("sport");
  ok(t.carcassShearStiffnessLat > 240e3 && t.carcassShearStiffnessLat < 270e3 &&
     t.carcassShearStiffnessLong > 650e3 && t.carcassShearStiffnessLong < 710e3 &&
     t.carcassShearStiffnessLong / t.carcassShearStiffnessLat > 2.5,
    `identified sport k_lat=${(t.carcassShearStiffnessLat / 1000).toFixed(0)} kN/m, k_long=${(t.carcassShearStiffnessLong / 1000).toFixed(0)} kN/m (${(t.carcassShearStiffnessLong / t.carcassShearStiffnessLat).toFixed(2)}×)`);
}

// 8) At fixed load/geometry, longitudinal C and sigma carry the tread brush p^-2 law.
{
  const t = new Tyre("sport"), N = t.ratedLoad, g = geom(t, N);
  const a = t.relaxationLengths(N, g).longitudinal;
  t.pressureColdPa *= 2;
  const b = t.relaxationLengths(N, g).longitudinal;
  ok(near(b / a, 0.25, 1e-12), `doubling pressure: sigma_long ratio ${(b / a).toFixed(3)} = p^-2`);
}

// 9) ZERO / sub-epsilon load -> floor, no NaN; and the floor holds for tiny loads.
{
  const t = new Tyre("sport", 0.32);
  const z = t.relaxationLengths(0), tiny = t.relaxationLengths(0.5), floored = t.relaxationLengths(50, geom(t, 50));
  ok(z.lateral === 0.02 && z.longitudinal === 0.02 && tiny.lateral === 0.02 &&
     Number.isFinite(floored.lateral) && floored.lateral >= 0.02,
    `zero/tiny load -> SIGMA_MIN floor (0=${z.lateral}, 0.5N=${tiny.lateral}, 50N=${floored.lateral.toFixed(3)}), no NaN`);
}

// 10) TIMESTEP STABILITY / no NaN: drive a full hard-cornering + brake + handbrake
//    cycle (the replay script) and assert every wheel's slip state stays finite,
//    including the short-sigma high-pressure / light-load regimes.
{
  const C = (o = {}) => ({ throttle: 0, brake: 0, steer: 0, ebrake: false, clutch: false, shiftUp: false, shiftDown: false, ...o });
  const script = (f) => f < 200 ? C({ throttle: 1 }) : f < 280 ? C({ brake: 1 }) : f < 400 ? C({ throttle: 0.55, steerDeg: 30 })
    : f < 520 ? C({ throttle: 0.55, steerDeg: -30 }) : C({ throttle: 0.4, steerDeg: 25, ebrake: true });
  let finite = true;
  for (const name of ["aventador", "volvo_bus", "fiat126"]) {
    const v = new Vehicle(0, 0, 0); applyPreset(name, v);
    for (let f = 0; f < 600; f++) {
      v.update(PHYSICS_DT, script(f));
      for (const w of v.wheels) if (!Number.isFinite(w.uy) || !Number.isFinite(w.ux) || !Number.isFinite(w.slipAngle)) finite = false;
    }
  }
  ok(finite, `600-frame launch/brake/corner/handbrake cycle stays finite (aventador, bus, fiat) -- no NaN, timestep-stable`);
}

console.log(failed ? "\nFAIL" : "\nOK  relaxation-length model sane");
process.exit(failed ? 1 : 0);
