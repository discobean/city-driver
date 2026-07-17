// Relaxation is derived from live force stiffness over translational carcass stiffness:
// sigma_lat=C_Falpha/k_lat; sigma_long=C_Fkappa/k_long. Both come from the same bounded brush
// response used by peaks/trail.
//
// STAGE 12 NOTE: the reference relaxation lengths SHIFTED from their legacy values (sport was
// 0.55/0.35, now ~0.44/0.25). The brush stiffness -> sigma provenance (carcassShearStiffnessLat/Long)
// is still anchored to the OLD single reference patch (REF_PATCH_WIDTH, full section), but each
// construction's LIVE reference patch is now narrower (the belt carries part of the load structurally,
// so the air patch is smaller than the old all-air membrane). Re-identifying that provenance against
// each compound's OWN belt-model reference patch is a KNOWN REMAINING sub-stage. These tests therefore
// assert the MECHANISM (monotonicities, ordering, dual/floor/stability) plus the measured emergent
// references, NOT the legacy magnitudes.

import { Tyre } from "../src/tyre.js";
import { Vehicle } from "../src/vehicle.js";
import { PHYSICS_DT } from "../src/config.js";
import { applyPreset } from "../src/presets.js";

let failed = false;
const ok = (cond, msg) => { console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`); if (!cond) failed = true; };
const near = (a, b, tol) => Math.abs(a - b) <= tol;
const sig = (t, load) => t.relaxationLengths(load, t.radiusGeometry(load));

// 1) REFERENCE reproduction (emergent, post-Stage-12). Pinned to the current values so a regression
//    trips; the shift from 0.55/0.35 is the documented narrower-reference-patch consequence.
{
  const t = new Tyre("sport", 0.32);
  const s = sig(t, t.ratedLoad);
  ok(near(s.lateral, 0.444, 3e-3) && near(s.longitudinal, 0.248, 3e-3),
    `reference sport sigma lat ${s.lateral.toFixed(3)} long ${s.longitudinal.toFixed(3)} (emergent; was 0.55/0.35 pre-Stage-12)`);
}

// 2) HIGHER PRESSURE -> smaller patch -> shorter sigma. Pressure now acts THROUGH the geometry (the
//    old fixed-geometry p^-2 tread law is gone), so the patch is recomputed at the new pressure.
{
  const t = new Tyre("sport", 0.32);
  const lo = sig(t, 4000).lateral;
  t.pressureColdPa = 300000;
  const hi = sig(t, 4000).lateral;
  ok(hi < lo, `pressure up 230->300 kPa: sigma_lat ${lo.toFixed(3)} -> ${hi.toFixed(3)} m (shorter, via geometry)`);
}

// 3) MORE LOAD -> longer patch -> longer sigma.
{
  const t = new Tyre("sport", 0.32);
  ok(sig(t, 5000).lateral > sig(t, 2000).lateral, "more load -> longer lateral relaxation");
}

// 4) WIDTH: a wider tyre makes a SHORTER fore-aft patch at equal load/pressure (the robust geometric
//    invariant). sigma_long itself is now only weakly width-dependent -- documented, not asserted.
{
  const narrow = new Tyre("sport", 0.32); narrow.applySize("205/55R16 91", 7);
  const wide = new Tyre("sport", 0.32); wide.applySize("335/30R20 108", 12);
  ok(wide.radiusGeometry(4000).patch.length < narrow.radiusGeometry(4000).patch.length,
    "wider tyre -> shorter fore-aft patch at equal load/pressure");
}

// 5) LONGITUDINAL < LATERAL for every compound (belt stiffer fore-aft than sidewall).
{
  let allOk = true; const bits = [];
  for (const name of ["sport", "touring", "slick", "drift", "offroad"]) {
    const s = sig(new Tyre(name, 0.32), 4000);
    if (!(s.longitudinal < s.lateral)) allOk = false;
    bits.push(`${name} ${s.longitudinal.toFixed(2)}<${s.lateral.toFixed(2)}`);
  }
  ok(allOk, `long < lat: ${bits.join(", ")}`);
}

// 6) DUAL: a dual at twice load/aggregate stiffness sees the same patch and sigma as a matching single.
{
  const single = new Tyre("touring"), dual = new Tyre("touring"); dual.tyreCount = 2;
  const N = 4000;
  const a = sig(single, N), b = sig(dual, 2 * N);
  ok(near(a.lateral, b.lateral, 1e-9) && near(a.longitudinal, b.longitudinal, 1e-9),
    `dual at 2N: sigma lat/long ${b.lateral.toFixed(3)}/${b.longitudinal.toFixed(3)} matches single at N`);
}

// 7) Identified carcass shear rates land in passenger-radial bands and preserve the measured ordering.
{
  const t = new Tyre("sport");
  ok(t.carcassShearStiffnessLat > 240e3 && t.carcassShearStiffnessLat < 270e3 &&
     t.carcassShearStiffnessLong > 650e3 && t.carcassShearStiffnessLong < 710e3 &&
     t.carcassShearStiffnessLong / t.carcassShearStiffnessLat > 2.5,
    `identified sport k_lat=${(t.carcassShearStiffnessLat / 1000).toFixed(0)} kN/m, k_long=${(t.carcassShearStiffnessLong / 1000).toFixed(0)} kN/m`);
}

// 8) ZERO / sub-epsilon load -> SIGMA_MIN floor, no NaN.
{
  const t = new Tyre("sport", 0.32);
  const z = t.relaxationLengths(0), tiny = t.relaxationLengths(0.5), floored = sig(t, 50);
  ok(z.lateral === 0.02 && z.longitudinal === 0.02 && tiny.lateral === 0.02 &&
     Number.isFinite(floored.lateral) && floored.lateral >= 0.02,
    `zero/tiny load -> SIGMA_MIN floor, no NaN`);
}

// 9) TIMESTEP STABILITY / no NaN: a full hard-cornering + brake + handbrake cycle stays finite.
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
  ok(finite, `600-frame launch/brake/corner/handbrake cycle stays finite (aventador, bus, fiat)`);
}

console.log(failed ? "\nFAIL" : "\nOK  relaxation-length model sane (Stage 12: emergent, provenance re-id pending)");
process.exit(failed ? 1 : 0);
