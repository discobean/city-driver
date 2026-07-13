// Stage 5 derivation: first-principles tread-brush stiffness and emergent peak slip.
// Live force-path wiring is pinned separately by brush-wire-test.mjs.

import { Tyre, TYRE_TYPES } from "../src/tyre.js";

let failed = false;
const ok = (cond, msg) => { console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`); if (!cond) failed = true; };
const near = (a, b, rel = 1e-10) => Math.abs(a - b) <= rel * Math.max(1, Math.abs(a), Math.abs(b));
const RATE = 250e3;
const geom = (t, load, rate = RATE) => t.radiusGeometry(load, rate);
const LEGACY = {
  sport: { cornering: 17, longitudinal: 18 }, touring: { cornering: 14, longitudinal: 15 },
  slick: { cornering: 22, longitudinal: 23 }, drift: { cornering: 12, longitudinal: 14 },
  offroad: { cornering: 10, longitudinal: 11 },
}; // provenance only: these values are not Tyre properties or live controls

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

// Physical k_t plus identified k_yaw preserve each old lateral reference DERIVATIVE;
// Stage 12 deliberately lets peak slip move with the brush integral's derived slope.
for (const type of TYRE_TYPES) {
  const t = new Tyre(type.name);
  const legacy = LEGACY[type.name];
  const g = geom(t, t.ratedLoad), patch = t.brushContactPatch(t.ratedLoad, g), old = t.contactPatch(t.ratedLoad);
  const peak = t.brushPeakSlips(t.ratedLoad, g), C = t.brushStiffnesses(t.ratedLoad, g);
  const expectedPeak = t.capacityAt(t.ratedLoad) * t.curve.slope / C.lateral;
  ok(patch.width === old.width && near(patch.length, old.length) && patch.widthCapped && !patch.geometryLimited && near(peak.lateralTan, expectedPeak),
    `${type.name}: rated footprint and physical derivative preserved; brush-derived peak tan(alpha) ${peak.lateralTan.toFixed(4)} (legacy ${(2.2 / legacy.cornering).toFixed(4)})`);
}

// Stage 5B reference identification: finite yaw compliance preserves lateral stiffness while
// forcing the inferred tread k_t upward. Longitudinal remains tread-only and is therefore stiffer.
{
  let all = true;
  for (const type of TYRE_TYPES) {
    const t = new Tyre(type.name), N = t.ratedLoad, g = geom(t, N);
    const C = t.brushStiffnesses(N, g);
    const oldKt = C.lateral / (2 * t.contactPatch(N).width * (t.contactPatch(N).length / 2) ** 2);
    all &&= C.longitudinal > C.lateral && t.treadShearStiffness > oldKt &&
      near(C.lateral, C.tread / (1 + C.tread * C.pneumaticTrail / t.beltYawStiffness));
  }
  ok(all, "yaw-series law exact for every compound; C_Fκ>C_Fα and physical k_t exceeds the old whole-tyre identification");
  const sport = new Tyre("sport");
  ok(sport.treadShearStiffness === 125e6,
    `sport k_t ${(sport.treadShearStiffness / 1e6).toFixed(1)} MN/m³ is anchored directly at G/d≈125 MN/m³`);
}

// Yaw saturation must materially reduce sensitivity to the uncertain crown-radius estimate.
// Evaluate a load-transfer pair (inner λN, outer (2-λ)N): individual light-tyre sensitivity is
// reported too, but axle aggregate is the handling-relevant acceptance quantity.
{
  const t = new Tyre("sport"), N0 = t.ratedLoad;
  let worstAxle = 0, worstSingle = 0;
  const refWidth = t.contactPatch(N0).width;
  const stiffness = (load, Rc) => { t.treadCrownRatio = Rc / refWidth; return t.brushStiffnesses(load, geom(t, load)).lateral; };
  for (let j = 0; j <= 50; j++) {
    const lambda = 0.5 + j / 100; // 0.5..1.0; mate carries 1.5..1.0
    const low = lambda * N0, high = (2 - lambda) * N0;
    const aLo = stiffness(low, 0.22), bLo = stiffness(low, 1.0);
    const aPair = aLo + stiffness(high, 0.22), bPair = bLo + stiffness(high, 1.0);
    worstSingle = Math.max(worstSingle, Math.abs(aLo - bLo) / ((aLo + bLo) / 2));
    worstAxle = Math.max(worstAxle, Math.abs(aPair - bPair) / ((aPair + bPair) / 2));
  }
  ok(worstAxle < 0.05,
    `R_c 0.22→1.0 m sensitivity after yaw: axle ≤${(100 * worstAxle).toFixed(1)}% over 0.5/1.5× transfer (single light tyre ≤${(100 * worstSingle).toFixed(1)}%)`);
}

// Crown PROFILE scales with the fitted tread. The 225 reference remains exactly
// 0.22 m, while wider/narrower geometrically-similar tyres no longer share that
// absolute radius. At equal load and pressure this must make the wide footprint
// wider and shorter, with exactly the same pressure-requested area.
{
  const ref = new Tyre("sport"), N = 4000;
  const narrow = new Tyre("sport"); narrow.applySize("205/55R16 91", 7);
  const wide = new Tyre("sport"); wide.applySize("335/30R20 108", 12);
  const pr = ref.brushContactPatch(N, geom(ref, N));
  const pn = narrow.brushContactPatch(N, geom(narrow, N));
  const pw = wide.brushContactPatch(N, geom(wide, N));
  ok(near(pr.treadCrownRadius, 0.22) && pw.treadCrownRadius > pr.treadCrownRadius && pr.treadCrownRadius > pn.treadCrownRadius,
    `size-aware crown: 205/225/335 radii ${(pn.treadCrownRadius * 1000).toFixed(0)}/${(pr.treadCrownRadius * 1000).toFixed(0)}/${(pw.treadCrownRadius * 1000).toFixed(0)} mm`);
  ok(pw.width > pn.width && pw.length < pn.length && near(pw.area, pn.area),
    `equal-load footprint responds to width: 205 ${Math.round(pn.width * 1000)}x${Math.round(pn.length * 1000)} mm → 335 ${Math.round(pw.width * 1000)}x${Math.round(pw.length * 1000)} mm`);
}

// Persistence retires the absolute parameter but migrates an old save without
// changing its effective crown at the saved fitted width.
{
  const t = new Tyre("sport"); t.applySize("335/30R20 108", 12);
  t.restore({ width: t.width, treadCrownRadius: 0.22 });
  const saved = t.serialize();
  ok(near(t.treadCrownRatio * t.contactPatch(4000).width, 0.22) &&
      "treadCrownRatio" in saved && !("treadCrownRadius" in saved),
    "legacy absolute crown save migrates once; persistence stores only the scale-aware profile");
}

// The derived peak must reproduce the requested initial stiffness through the actual curve
// slope; this catches the tempting but incorrect capacity/C formula.
{
  const t = new Tyre("slick"), N = 0.8 * t.ratedLoad;
  const C = t.brushStiffnesses(N, geom(t, N)), peak = t.brushPeakSlips(N, geom(t, N));
  const reconstructed = t.capacityAt(N) * t.curve.slope / peak.lateralTan;
  ok(near(reconstructed, C.lateral), "capacity × curveSlope / derived peak reconstructs brush initial stiffness exactly");
}

// Below crown-width saturation, width~sqrt(N), length=area/width~sqrt(N), hence C~N^1.5.
// Pressure does not change geometric width at a fixed load, so C retains the tread-only p^-2 law.
{
  const t = new Tyre("touring");
  const C1 = t.treadBrushStiffness(2000, geom(t, 2000)), C2 = t.treadBrushStiffness(4000, geom(t, 4000));
  const E1 = t.brushStiffnesses(2000, geom(t, 2000)).lateral, E2 = t.brushStiffnesses(4000, geom(t, 4000)).lateral;
  t.pressureColdPa *= 2;
  const Cp = t.treadBrushStiffness(4000, geom(t, 4000));
  const loadExponent = Math.log(C2 / C1) / Math.log(2);
  const effectiveExponent = Math.log(E2 / E1) / Math.log(2);
  ok(loadExponent > 1.4 && loadExponent < 1.6, `sub-cap load exponent ${loadExponent.toFixed(3)} is near tread-brush N^1.5 (not N^2)`);
  ok(effectiveExponent < loadExponent, `yaw compliance concavifies load response: exponent ${loadExponent.toFixed(3)}→${effectiveExponent.toFixed(3)}`);
  ok(near(Cp / C2, 0.25), `doubling pressure gives 0.25× stiffness (${(Cp / C2).toFixed(3)}×), correct direction`);
}

// Exact pressure/load conservation, geometric bounds, monotonic dimensions and finite peaks
// across the supported load range (including both crown-width and chord-limit transitions).
{
  const t = new Tyre("sport");
  let conserved = true, bounded = true, monotone = true, finite = true, prevW = 0, prevL = 0;
  for (let j = 1; j <= 800; j++) {
    const N = t.ratedLoad * j / 100; // 0.01x .. 8x rated
    const p = t.brushContactPatch(N, geom(t, N));
    const peaks = t.brushPeakSlips(N, geom(t, N));
    conserved &&= near(p.area * p.pressure * t.tyreCount, N, 2e-12);
    bounded &&= p.width <= p.transverseBound + 1e-12 && p.length <= p.longitudinalBound + 1e-12;
    monotone &&= p.width + 1e-12 >= prevW && p.length + 1e-12 >= prevL;
    finite &&= Number.isFinite(peaks.lateralTan) && Number.isFinite(peaks.longitudinalRatio);
    prevW = p.width; prevL = p.length;
  }
  ok(conserved && bounded && monotone && finite,
    "0.01–8× rated sweep conserves load exactly, respects both bounds, stays monotone and finite");
}

// Both min() engagements are continuous in force-relevant stiffness: probe immediately around
// the analytically-known crown cap and the numerically-found longitudinal chord crossing.
{
  const t = new Tyre("sport"), w = t.contactPatch(t.ratedLoad).width, Rc = t.treadCrownRatio * w;
  const dCap = Rc - Math.sqrt(Rc * Rc - (w / 2) ** 2);
  const nCap = dCap * RATE;
  let lo = t.ratedLoad, hi = 8 * t.ratedLoad;
  for (let it = 0; it < 80; it++) { const mid = (lo + hi) / 2; if (t.brushContactPatch(mid, geom(t, mid)).geometryLimited) hi = mid; else lo = mid; }
  const nChord = hi;
  const jump = (N) => {
    const eps = N * 1e-7;
    const a = t.brushStiffnesses(N - eps, geom(t, N - eps)).lateral;
    const b = t.brushStiffnesses(N + eps, geom(t, N + eps)).lateral;
    return Math.abs(b - a) / ((a + b) / 2);
  };
  const jw = jump(nCap), jl = jump(nChord);
  ok(jw < 1e-6 && jl < 1e-6,
    `stiffness continuous at crown cap (${(nCap / t.ratedLoad).toFixed(2)}× rated, jump ${jw.toExponential(1)}) and chord bound (${(nChord / t.ratedLoad).toFixed(2)}×, jump ${jl.toExponential(1)})`);
}

// Dual semantics: two tyres at a total 2N have twice the corner stiffness/capacity and the
// same peak coordinate as one tyre at N. No extra divide or hidden dual multiplier.
{
  const single = new Tyre("sport"), dual = new Tyre("sport"); dual.tyreCount = 2;
  const N = single.ratedLoad;
  const Cs = single.brushStiffnesses(N, geom(single, N)).lateral, Cd = dual.brushStiffnesses(2 * N, geom(dual, 2 * N)).lateral;
  const ps = single.brushPeakSlips(N, geom(single, N)), pd = dual.brushPeakSlips(2 * N, geom(dual, 2 * N));
  ok(near(Cd, 2 * Cs) && near(pd.lateralTan, ps.lateralTan) && near(pd.longitudinalRatio, ps.longitudinalRatio),
    "dual: 2× stiffness at 2× corner load, with unchanged peak slips");
}

// No patch means no tread stiffness or peak coordinate; invalid material data fails loudly.
{
  const t = new Tyre("sport");
  const z = t.brushStiffnesses(0), p = t.brushPeakSlips(0);
  let badLoad = false, badKt = false, badCrown = false, missingGeometry = false, badYaw = false;
  try { t.brushStiffnesses(NaN); } catch { badLoad = true; }
  t.treadShearStiffness = 0;
  try { t.brushStiffnesses(1000); } catch { badKt = true; }
  t.treadShearStiffness = 1e8; t.treadCrownRatio = 0;
  try { t.brushContactPatch(1000, geom(t, 1000)); } catch { badCrown = true; }
  t.treadCrownRatio = 0.22 / t.contactPatch(t.ratedLoad).width;
  try { t.brushContactPatch(1000); } catch { missingGeometry = true; }
  t.beltYawStiffness = 0;
  try { t.brushStiffnesses(0, geom(t, 0)); } catch { badYaw = true; }
  ok(z.lateral === 0 && z.longitudinal === 0 && p.lateralTan === 0 && p.longitudinalRatio === 0 && badLoad && badKt && badCrown && missingGeometry && badYaw,
    "zero load returns zero; missing geometry and invalid material/yaw inputs fail loudly");
}

console.log("\n=== live brush compound inputs and reference peaks ===");
console.log("compound     k_t (MN/m³)  k_yaw(kNm/rad)  lateral peak  derived long peak  old long peak");
for (const type of TYRE_TYPES) {
  const t = new Tyre(type.name), p = t.brushPeakSlips(t.ratedLoad, geom(t, t.ratedLoad));
  console.log(`${type.name.padEnd(12)} ${(t.treadShearStiffness / 1e6).toFixed(1).padStart(9)} ${(t.beltYawStiffness / 1000).toFixed(1).padStart(16)} ${p.lateralTan.toFixed(4).padStart(13)} ${p.longitudinalRatio.toFixed(4).padStart(18)} ${(2.0 / LEGACY[type.name].longitudinal).toFixed(4).padStart(14)}`);
}

console.log(failed ? "\nFAIL" : "\nOK  Stage 5 brush stiffness derivation sane");
process.exit(failed ? 1 : 0);
