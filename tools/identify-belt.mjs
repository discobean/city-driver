// PROVENANCE for every authored beltBendingRate in src/tyre.js and src/presets.js.
//
// Stage 12 replaced the ring law Kz = n*(K_radial + c_p*p*D) with a physical series law (belt
// flattening resisted by air + belt bending, in series with sidewall compression). Two structural
// constants are needed; treadCrownRatio is an AUTHORED geometry property (a tread crown radius, not a
// fitted closure variable), leaving k_belt and k_sidewall to be identified from two physical anchors:
//   - the zero-pressure series pair : an INPUT to this offline solve (the construction's intercept). In
//        the sim it is the DERIVED read-only carcassRadialRate getter = pair(belt, sidewall); here it is
//        the target the two legs must reproduce at p = 0.
//   - reference secant : the legacy total corner rate at the construction's own placard/rated load.
// identifyStructure returns BOTH legs (beltBendingRate, sidewallRate -- both authored downstream) and
// reports the reference patch that EMERGES from the authored crown (length is not preserved). Run
// `node tools/identify-belt.mjs`.
//
// Re-run whenever a construction's intercept, treadCrownRatio, placard size or pressure change.

import { identifyStructure, sizeLoadIndex, loadIndexToKg, parseTyreSize } from "../src/tyre.js";

const GRAVITY = 9.81;
const BASE = { radius: 0.32, width: 0.225, aspectRatio: 0.45 };
const REF_PATCH_WIDTH = 0.8 * 0.225; // 0.18 m -- the dimensionless-crown reference width

// Authored crown radii (m) -> treadCrownRatio = R_c / (0.8*width). Geometric estimates, refinable
// with real tread-profile measurements; a flatter (larger R_c) tread gives a wider contact patch.
const CROWN_M = { sport: 0.22, touring: 0.20, slick: 0.30, drift: 0.24, offroad: 0.22 };

const CONSTRUCTIONS = [
  { name: "sport",   radialRate: 135e3, ...BASE, pressurePa: 230000, legacy: 250e3 },
  { name: "touring", radialRate: 95e3,  ...BASE, pressurePa: 230000, legacy: 250e3 },
  { name: "slick",   radialRate: 180e3, ...BASE, pressurePa: 230000, legacy: 250e3 },
  { name: "drift",   radialRate: 140e3, ...BASE, pressurePa: 230000, legacy: 250e3 },
  { name: "offroad", radialRate: 80e3,  ...BASE, pressurePa: 230000, legacy: 250e3 },
];

const legacyTotal = (radialRate, cp, pressurePa, radius, tyreCount = 1) =>
  tyreCount * (radialRate + cp * pressurePa * 2 * radius);

const OVERRIDES = [
  { name: "fiat126 (touring carcass)", size: "135/70R12 62", radialRate: 30e3, cp: 0.79, crownM: 0.20, pressurePa: 230000, tyreCount: 1 },
  { name: "volvo_bus front",           size: "275/70R22.5 148", radialRate: 450e3, cp: 0.588, crownM: 0.30, pressurePa: 800000, tyreCount: 1 },
  { name: "volvo_bus rear (dual)",     size: "275/70R22.5 148", radialRate: 450e3, cp: 0.588, crownM: 0.30, pressurePa: 800000, tyreCount: 2 },
];

console.log("compound      K0(kN/m)  crownRatio  legacy  ->  beltBendingRate  refPatch(mm)  structuralShare");
for (const c of CONSTRUCTIONS) {
  const ratedLoad = loadIndexToKg(sizeLoadIndex(c)) * GRAVITY;
  const treadCrownRatio = CROWN_M[c.name] / REF_PATCH_WIDTH;
  const r = identifyStructure({
    zeroPressureRate: c.radialRate, totalRate: c.legacy, ratedLoad,
    radius: c.radius, width: c.width, aspectRatio: c.aspectRatio, treadCrownRatio, pressurePa: c.pressurePa,
  });
  console.log(`${c.name.padEnd(12)}  ${(c.radialRate / 1e3).toFixed(0).padStart(6)}  ${treadCrownRatio.toFixed(4).padStart(9)}  ${(c.legacy / 1e3).toFixed(0).padStart(5)}` +
    `   ->  ${(r.beltRate / 1e3).toFixed(2).padStart(9)} kN/m  ${(r.referenceWidth * 1000).toFixed(0)}x${(r.referenceLength * 1000).toFixed(0)}   ${(r.structuralShare * 100).toFixed(1)}%`);
}
console.log("(base compounds author belt+sidewall via beltRateForBaseCompound/sidewallRateForBaseCompound,");
console.log(" which re-run this identification at load -- no literal to copy, exact by construction.)");

console.log("\npreset overrides (own placard; legacy total from authored c_p). FULL-PRECISION literals for");
console.log("presets.js (both legs; carcassRadialRate is derived from them, do NOT author it):");
for (const o of OVERRIDES) {
  const spec = parseTyreSize(o.size);
  const li = spec.loadIndexToken ?? sizeLoadIndex(spec);
  const ratedLoad = loadIndexToKg(li) * GRAVITY * o.tyreCount;
  const legacy = legacyTotal(o.radialRate, o.cp, o.pressurePa, spec.radius, o.tyreCount);
  const treadCrownRatio = o.crownM / (0.8 * spec.width);
  const r = identifyStructure({
    zeroPressureRate: o.radialRate, totalRate: legacy, ratedLoad, tyreCount: o.tyreCount,
    radius: spec.radius, width: spec.width, aspectRatio: spec.aspectRatio, treadCrownRatio, pressurePa: o.pressurePa,
  });
  console.log(`  ${o.name.padEnd(28)} (K0 ${(o.radialRate / 1e3).toFixed(0)} kN/m, share ${(r.structuralShare * 100).toFixed(1)}%, refPatch ${(r.referenceWidth * 1000).toFixed(0)}x${(r.referenceLength * 1000).toFixed(0)}mm)`);
  console.log(`    beltRate: ${r.beltRate}, sidewallRate: ${r.sidewallRate}, crownRatio: ${treadCrownRatio}`);
}
