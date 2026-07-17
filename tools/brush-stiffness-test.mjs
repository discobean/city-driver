// Stage 5 derivation: first-principles tread-brush stiffness and emergent peak slip, now over the
// STAGE 12 belt-flattening patch. The bounded-membrane fields (geometryLimited, transverseBound,
// longitudinalBound, pressureRequestedArea) and the fixed-geometry p^-2 tread law are GONE -- the
// footprint is the belt's flattened geometry, so load conservation and continuity are automatic and
// pressure acts through the geometry. These assert the brush MECHANISM (exact integral, yaw-series
// law, monotonicity, dual, continuity) plus the measured emergent peaks. Live wiring: brush-wire-test.

import { Tyre, TYRE_TYPES } from "../src/tyre.js";

let failed = false;
const ok = (cond, msg) => { console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`); if (!cond) failed = true; };
const near = (a, b, rel = 1e-9) => Math.abs(a - b) <= rel * Math.max(1, Math.abs(a), Math.abs(b));
const geom = (t, load) => t.radiusGeometry(load);
// Emergent reference peaks (post-Stage-12). Legacy tan(alpha) was 2.2/cornering; these shifted with
// the narrower belt-model reference patch and are pinned so a regression trips.
const REF_PEAK = { sport: 0.1416, touring: 0.1572, slick: 0.1345, drift: 0.2025, offroad: 0.2136 };

// Exact brush integral and dimensions: C = tyreCount * 2*k_t*w*a^2.
{
  const t = new Tyre("sport");
  const N = t.ratedLoad;
  const p = t.brushContactPatch(N, geom(t, N)), a = p.length / 2;
  const expect = 2 * t.treadShearStiffness * p.width * a * a;
  const Ct = t.treadBrushStiffness(N, geom(t, N)), C = t.brushStiffnesses(N, geom(t, N));
  ok(near(Ct, expect) && C.tread === Ct && C.longitudinal === Ct && C.lateral < Ct,
    `brush integral exact; isotropic tread ${(Ct / 1000).toFixed(1)} kN/rad, yaw compliance softens lateral only`);
}

// One bounded patch calculation owns both series stiffness and base aligning trail.
{
  const t = new Tyre("sport"), N = t.ratedLoad, g = geom(t, N);
  const patch = t.brushContactPatch(N, g), response = t.brushResponse(N, g), peaks = t.brushPeakSlips(N, g);
  const low = t.brushResponse(0.5 * N, geom(t, 0.5 * N)).pneumaticTrail;
  const high = t.brushResponse(1.5 * N, geom(t, 1.5 * N)).pneumaticTrail;
  const p0 = t.pressureColdPa; t.pressureColdPa = 2 * p0;
  const pressurised = t.brushResponse(N, geom(t, N)).pneumaticTrail;
  ok(near(response.pneumaticTrail, patch.length / 6) && peaks.pneumaticTrail === response.pneumaticTrail &&
      low < response.pneumaticTrail && high > response.pneumaticTrail && pressurised < response.pneumaticTrail,
    `trail=a/3=${(response.pneumaticTrail * 1000).toFixed(1)} mm from the shared patch; rises with load and falls with pressure`);
}

// Emergent peak slips: pinned per compound, and each reconstructs the requested initial stiffness
// through the actual curve slope (the invariant that survives the geometry change).
for (const type of TYRE_TYPES) {
  const t = new Tyre(type.name);
  const g = geom(t, t.ratedLoad);
  const peak = t.brushPeakSlips(t.ratedLoad, g), C = t.brushStiffnesses(t.ratedLoad, g);
  const expectedPeak = t.capacityAt(t.ratedLoad) * t.curve.slope / C.lateral;
  ok(near(peak.lateralTan, expectedPeak) && near(peak.lateralTan, REF_PEAK[type.name], 3e-3),
    `${type.name}: peak tan(alpha) ${peak.lateralTan.toFixed(4)} reconstructs initial stiffness (emergent ref ${REF_PEAK[type.name]})`);
}

// Yaw-series law exact; the physical k_t exceeds the old whole-tyre identification; k_t is G/d.
{
  let all = true;
  for (const type of TYRE_TYPES) {
    const t = new Tyre(type.name), N = t.ratedLoad, g = geom(t, N);
    const C = t.brushStiffnesses(N, g);
    all &&= C.longitudinal > C.lateral &&
      near(C.lateral, C.tread / (1 + C.tread * C.pneumaticTrail / t.beltYawStiffness));
  }
  ok(all, "yaw-series law exact for every compound; C_Fκ > C_Fα");
  const sport = new Tyre("sport");
  ok(sport.treadShearStiffness === 125e6,
    `sport k_t ${(sport.treadShearStiffness / 1e6).toFixed(1)} MN/m³ is anchored directly at G/d≈125 MN/m³ (a material, unchanged)`);
}

// WIDTH response: a wider tyre at equal load/pressure has a WIDER, SHORTER patch. (Area is NOT
// preserved now -- the belt carries part of the load, so the air patch is load/p minus that share.)
{
  const narrow = new Tyre("sport"); narrow.applySize("205/55R16 91", 7);
  const wide = new Tyre("sport"); wide.applySize("335/30R20 108", 12);
  const pn = narrow.brushContactPatch(4000, geom(narrow, 4000));
  const pw = wide.brushContactPatch(4000, geom(wide, 4000));
  ok(pw.width > pn.width && pw.length < pn.length,
    `equal-load footprint responds to width: 205 ${Math.round(pn.width * 1000)}x${Math.round(pn.length * 1000)} mm -> 335 ${Math.round(pw.width * 1000)}x${Math.round(pw.length * 1000)} mm`);
}

// The derived peak reproduces the requested initial stiffness through the actual curve slope.
{
  const t = new Tyre("slick"), N = 0.8 * t.ratedLoad;
  const C = t.brushStiffnesses(N, geom(t, N)), peak = t.brushPeakSlips(N, geom(t, N));
  const reconstructed = t.capacityAt(N) * t.curve.slope / peak.lateralTan;
  ok(near(reconstructed, C.lateral), "capacity × curveSlope / derived peak reconstructs brush initial stiffness exactly");
}

// Load conservation, monotone dimensions, finite peaks across 0.01-8x rated. No independent bounds to
// reconcile -- the footprint IS the belt geometry, so p.area*p.pressure*count == N holds identically.
{
  const t = new Tyre("sport");
  let conserved = true, monotone = true, finite = true, prevW = 0, prevL = 0;
  for (let j = 1; j <= 800; j++) {
    const N = t.ratedLoad * j / 100;
    const p = t.brushContactPatch(N, geom(t, N));
    const peaks = t.brushPeakSlips(N, geom(t, N));
    conserved &&= near(p.area * p.pressure * t.tyreCount, N, 2e-9);
    monotone &&= p.width + 1e-9 >= prevW && p.length + 1e-9 >= prevL;
    finite &&= Number.isFinite(peaks.lateralTan) && Number.isFinite(peaks.longitudinalRatio);
    prevW = p.width; prevL = p.length;
  }
  ok(conserved && monotone && finite,
    "0.01-8x rated sweep conserves load exactly, dimensions monotone, peaks finite");
}

// Stiffness is continuous across the load range (the belt patch has no clamp discontinuity, and the
// crown-width cap is a continuous min()). Probe densely and assert no relative jump.
{
  const t = new Tyre("sport");
  let maxJump = 0;
  for (let j = 20; j <= 700; j += 7) {
    const N = t.ratedLoad * j / 100, eps = N * 1e-7;
    const a = t.brushStiffnesses(N - eps, geom(t, N - eps)).lateral;
    const b = t.brushStiffnesses(N + eps, geom(t, N + eps)).lateral;
    maxJump = Math.max(maxJump, Math.abs(b - a) / ((a + b) / 2));
  }
  ok(maxJump < 1e-5, `lateral stiffness continuous across the load range (max relative jump ${maxJump.toExponential(1)})`);
}

// Dual semantics: two tyres at a total 2N have twice the corner stiffness and the same peak.
{
  const single = new Tyre("sport"), dual = new Tyre("sport"); dual.tyreCount = 2;
  const N = single.ratedLoad;
  const Cs = single.brushStiffnesses(N, geom(single, N)).lateral, Cd = dual.brushStiffnesses(2 * N, geom(dual, 2 * N)).lateral;
  const ps = single.brushPeakSlips(N, geom(single, N)), pd = dual.brushPeakSlips(2 * N, geom(dual, 2 * N));
  ok(near(Cd, 2 * Cs) && near(pd.lateralTan, ps.lateralTan) && near(pd.longitudinalRatio, ps.longitudinalRatio),
    "dual: 2× stiffness at 2× corner load, with unchanged peak slips");
}

// No patch means no tread stiffness or peak coordinate; invalid material/yaw data fails loudly.
{
  const t = new Tyre("sport");
  const z = t.brushStiffnesses(0), p = t.brushPeakSlips(0);
  let badLoad = false, badKt = false, badYaw = false;
  try { t.brushStiffnesses(NaN); } catch { badLoad = true; }
  t.treadShearStiffness = 0;
  try { t.brushStiffnesses(1000, geom(t, 1000)); } catch { badKt = true; }
  t.treadShearStiffness = 1e8; t.beltYawStiffness = 0;
  try { t.brushStiffnesses(1000, geom(t, 1000)); } catch { badYaw = true; }
  ok(z.lateral === 0 && z.longitudinal === 0 && p.lateralTan === 0 && p.longitudinalRatio === 0 && badLoad && badKt && badYaw,
    "zero load returns zero; invalid material/yaw inputs fail loudly");
}

console.log("\n=== live brush compound inputs and reference peaks ===");
console.log("compound     k_t (MN/m³)  k_yaw(kNm/rad)  lateral peak  long ratio  ref width(mm)");
for (const type of TYRE_TYPES) {
  const t = new Tyre(type.name), g = geom(t, t.ratedLoad);
  const p = t.brushPeakSlips(t.ratedLoad, g), patch = t.brushContactPatch(t.ratedLoad, g);
  console.log(`${type.name.padEnd(12)} ${(t.treadShearStiffness / 1e6).toFixed(1).padStart(9)} ${(t.beltYawStiffness / 1000).toFixed(1).padStart(16)} ${p.lateralTan.toFixed(4).padStart(13)} ${p.longitudinalRatio.toFixed(4).padStart(11)} ${(patch.width * 1000).toFixed(0).padStart(13)}`);
}

console.log(failed ? "\nFAIL" : "\nOK  Stage 5 brush stiffness derivation sane (over Stage 12 belt patch)");
process.exit(failed ? 1 : 0);
