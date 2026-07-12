// Stage 2 (ACTIVATED): the camber capacity ratio scales the common force capacity. Both
// the ordinary tyre force and the width-strip integration use the ONE globally-concave
// power-law kernel `_capAt` (via capacityAt), so uniform loading is provably the maximum
// with no domain caveat and no coefficient clamps. Verifies the no-ops (single/dual zero
// camber, loadSens 0), mirror symmetry, uniform-load maximum over the COMPLETE domain,
// runtime normalized-ellipse containment (post-camber capacity, after all forces), and the
// pure-braking / pure-cornering / combined-slip grip deltas.

import { Tyre } from "../src/tyre.js";
import { Vehicle } from "../src/vehicle.js";
import { PHYSICS_DT } from "../src/config.js";
import { applyPreset } from "../src/presets.js";

const DEG = Math.PI / 180;
let failed = false;
const ok = (cond, msg) => { console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`); if (!cond) failed = true; };
const C = (o = {}) => ({ throttle: 0, brake: 0, steer: 0, steerDeg: 0, ebrake: false, clutch: false, shiftUp: false, shiftDown: false, ...o });
const capRatio = (t, load, camber) => {
  if (camber === 0) return 1;
  const geometry = t.referenceBrushGeometry(load), patch = t.brushContactPatch(load, geometry);
  return t.camberCapacityRatio(load, camber, patch);
};

// ---- No-ops + mirror -------------------------------------------------------------
{
  const t = new Tyre("sport", 0.32); // count 1
  ok(capRatio(t, 4000, 0) === 1, `single zero-camber ratio === 1 (bit-exact)`);
  const mErr = Math.abs(capRatio(t, 4000, 3 * DEG) - capRatio(t, 4000, -3 * DEG));
  ok(mErr < 1e-12, `+/-camber mirror to ${mErr.toExponential(1)}`);
  const t0 = new Tyre("sport", 0.32); t0.loadSens = 0;
  let neutral = true; for (let g = 0; g <= 30; g++) if (Math.abs(capRatio(t0, 4000, g * DEG) - 1) > 1e-12) neutral = false;
  ok(neutral, `loadSens 0 -> ratio === 1 for every camber (Coulomb: redistribution grip-neutral)`);
  const v = new Vehicle(0, 0, 0); applyPreset("volvo_bus", v); const r = v.tyres[2];
  ok(r.tyreCount === 2 && capRatio(r, 43708, 0) === 1, `dual (bus rear) zero-camber ratio === 1`);
}

// ---- Uniform-load MAXIMUM over the complete domain -------------------------------
{
  let maxRatio = -Infinity, maxAt = "", excursions = 0, samples = 0;
  for (const [name, axle] of [["golf_gti", 0], ["volvo_bus", 2]]) {
    const v = new Vehicle(0, 0, 0); applyPreset(name, v); const t = v.tyres[axle];
    for (const load of [1, 1.0001, 2, 10, 100, 500, 2000, 4000, 8000, 20000, t.ratedLoad * t.tyreCount * 5, 80000]) {
      for (let cg = 0; cg <= 400; cg++) { // 0..40 deg in 0.1 deg -> crosses every strip's regime
        const ratio = capRatio(t, load, cg * 0.1 * DEG);
        samples++;
        if (!Number.isFinite(ratio)) { excursions++; continue; }
        if (ratio > maxRatio) { maxRatio = ratio; maxAt = `${name} load ${load.toFixed(0)}N ${(cg * 0.1).toFixed(1)}deg`; }
        if (ratio > 1 + 1e-9) excursions++;
      }
    }
  }
  ok(maxRatio <= 1 + 1e-9 && excursions === 0, `uniform-load is the MAXIMUM over ${samples} samples: max ratio ${maxRatio.toFixed(8)} (${maxAt}); ${excursions} excursions above 1`);
}

// ---- Integrated: ellipse containment + phase deltas ------------------------------
// Run ONE regime in isolation on a FRESH vehicle: launch straight to speed, then apply the
// regime's controls for a settling window. Returns the min camber capacity ratio reached and
// the worst normalized ellipse (each wheel against ITS OWN tyre's anisotropy).
function runRegime(name, controls, measureFrom = 240) {
  const v = new Vehicle(0, 0, 0); applyPreset(name, v);
  let minCap = 1, maxEllipse = 0;
  for (let f = 0; f < 360; f++) {
    v.update(PHYSICS_DT, f < 200 ? C({ throttle: 1 }) : controls); // 200 frames straight launch, then the regime
    if (f < measureFrom) continue;                                  // let the regime settle before measuring
    for (let i = 0; i < v.wheels.length; i++) {
      const w = v.wheels[i], t = v.tyres[i]; // the wheel's OWN tyre anisotropy
      if (typeof w.camberCap === "number") minCap = Math.min(minCap, w.camberCap);
      if (w.load > 1 && typeof w.capEff === "number" && w.capEff > 0) {
        const aLong = w.capEff * t.muLongScale, aLat = w.capEff * t.muLatScale;
        maxEllipse = Math.max(maxEllipse, (w.fLong / aLong) ** 2 + (w.fLat / aLat) ** 2);
      }
    }
  }
  return { minCap, maxEllipse };
}
const regimes = (name) => {
  const full = (v0) => (v0.cfg.maxSteer * 180 / Math.PI) * v0.cfg.steeringRatio;
  const v0 = new Vehicle(0, 0, 0); applyPreset(name, v0); const fd = full(v0);
  return {
    braking: () => runRegime(name, C({ brake: 0.8 })),                    // straight, no steer -> no roll
    cornering: () => runRegime(name, C({ throttle: 0.5, steerDeg: 0.6 * fd })),
    combined: () => runRegime(name, C({ brake: 0.6, steerDeg: 0.5 * fd })),
  };
};
{
  let worstEllipse = 0;
  for (const name of ["aventador", "gtr_r35", "volvo_bus"]) {
    const r = regimes(name);
    for (const k of ["braking", "cornering", "combined"]) worstEllipse = Math.max(worstEllipse, r[k]().maxEllipse);
  }
  ok(worstEllipse <= 1 + 1e-9, `normalized friction ellipse contained (each wheel vs its own tyre anisotropy, post-camber capacity after damping/clamp): worst = ${worstEllipse.toFixed(6)} <= 1`);
}

console.log("\n=== grip delta by regime (min camber capacity ratio; 1.0 = no camber effect; isolated fresh runs) ===");
for (const name of ["aventador", "gtr_r35", "golf_gti"]) {
  const r = regimes(name);
  console.log(`${name.padEnd(11)} pure-braking ${r.braking().minCap.toFixed(4)}   pure-cornering ${r.cornering().minCap.toFixed(4)}   combined ${r.combined().minCap.toFixed(4)}`);
}

console.log(failed ? "\nFAIL" : "\nOK  camber capacity (Stage 2, activated) sane");
process.exit(failed ? 1 : 0);
