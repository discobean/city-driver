// PROVENANCE for every authored (beltBendingRate, treadCrownRatio) pair in src/tyre.js and
// src/presets.js. Run `node tools/identify-belt.mjs` and paste the printed values.
//
// Stage 12 replaced the ring law Kz = n*(K_radial + c_p*p*D) with a physical series law (belt
// flattening resisted by air + belt bending, in series with sidewall compression). identifyStructure
// solves the two structural constants from FOUR physical anchors that are EXACTLY determined:
//   - carcassRadialRate  : the zero-pressure series pair (authored, unchanged).
//   - reference secant   : the legacy total corner rate at the construction's own placard/rated load.
//   - reference length   : the contact LENGTH the force provenance is anchored to (REF_PATCH_LENGTH
//                          for the base size; F/(p*contactWidth) at each override's own placard).
// It returns beltBendingRate AND treadCrownRatio -- both are DERIVED here, both authored downstream.
// The reference patch AREA it reports is BELOW the legacy membrane F/p by the belt's structural load
// share; that share is the physical correction the old 100%-air membrane got wrong.
//
// Re-run whenever a construction's carcassRadialRate, placard size or pressure changes.

import { identifyStructure, sizeLoadIndex, loadIndexToKg, parseTyreSize } from "../src/tyre.js";

const GRAVITY = 9.81;
const BASE = { radius: 0.32, width: 0.225, aspectRatio: 0.45 };
const PATCH_WIDTH_FRAC = 0.8;
const DEFAULT_PRESSURE_PA = 230000;

// Reference contact length = the legacy full-width membrane length at the SAME per-tyre rated load the
// identification consumes: L = F_perTyre / (p * contactWidth). Passing the actual rated load (not a
// re-derived one) keeps refLength * contactWidth == F/p exactly, so the emergent reference width is
// contactWidth * (1 - structuralShare) and stays inside the section.
const refLengthFor = (ratedLoadPerTyre, width, pressurePa) =>
  ratedLoadPerTyre / pressurePa / (PATCH_WIDTH_FRAC * width);

// TYRE_TYPES compounds: BASE size at placard, legacy total 250 kN/m.
const CONSTRUCTIONS = [
  { name: "sport",   radialRate: 135e3, ...BASE, pressurePa: 230000, legacy: 250e3 },
  { name: "touring", radialRate: 95e3,  ...BASE, pressurePa: 230000, legacy: 250e3 },
  { name: "slick",   radialRate: 180e3, ...BASE, pressurePa: 230000, legacy: 250e3 },
  { name: "drift",   radialRate: 140e3, ...BASE, pressurePa: 230000, legacy: 250e3 },
  { name: "offroad", radialRate: 80e3,  ...BASE, pressurePa: 230000, legacy: 250e3 },
];

// The old ring law, verbatim, so each override's target total is the number its authored c_p produced.
const legacyTotal = (radialRate, cp, pressurePa, radius, tyreCount = 1) =>
  tyreCount * (radialRate + cp * pressurePa * 2 * radius);

const OVERRIDES = [
  { name: "fiat126 (touring carcass)", size: "135/70R12 62", radialRate: 30e3, cp: 0.79, pressurePa: 230000, tyreCount: 1 },
  { name: "volvo_bus front",           size: "275/70R22.5 148", radialRate: 450e3, cp: 0.588, pressurePa: 800000, tyreCount: 1 },
  { name: "volvo_bus rear (dual)",     size: "275/70R22.5 148", radialRate: 450e3, cp: 0.588, pressurePa: 800000, tyreCount: 2 },
];

console.log("compound      K0(kN/m)  legacy   ->  beltBendingRate  treadCrownRatio  refW(mm)  structuralShare");
for (const c of CONSTRUCTIONS) {
  const ratedLoad = loadIndexToKg(sizeLoadIndex(c)) * GRAVITY;
  const refLength = refLengthFor(ratedLoad, c.width, c.pressurePa);
  const r = identifyStructure({
    zeroPressureRate: c.radialRate, totalRate: c.legacy, ratedLoad,
    radius: c.radius, width: c.width, aspectRatio: c.aspectRatio, refLength, pressurePa: c.pressurePa,
  });
  console.log(`${c.name.padEnd(12)}  ${(c.radialRate / 1e3).toFixed(0).padStart(6)}  ${(c.legacy / 1e3).toFixed(0).padStart(6)}` +
    `   ->  ${(r.beltRate / 1e3).toFixed(2).padStart(9)} kN/m  ${r.treadCrownRatio.toFixed(4).padStart(12)}  ` +
    `${(r.referenceWidth * 1000).toFixed(1).padStart(6)}   ${(r.structuralShare * 100).toFixed(1)}%`);
}

console.log("\npreset overrides (own placard; legacy total from authored c_p)");
for (const o of OVERRIDES) {
  const spec = parseTyreSize(o.size);
  const li = spec.loadIndexToken ?? sizeLoadIndex(spec);
  const ratedLoad = loadIndexToKg(li) * GRAVITY * o.tyreCount;
  const legacy = legacyTotal(o.radialRate, o.cp, o.pressurePa, spec.radius, o.tyreCount);
  const refLength = refLengthFor(ratedLoad / o.tyreCount, spec.width, o.pressurePa);
  const r = identifyStructure({
    zeroPressureRate: o.radialRate, totalRate: legacy, ratedLoad, tyreCount: o.tyreCount,
    radius: spec.radius, width: spec.width, aspectRatio: spec.aspectRatio, refLength, pressurePa: o.pressurePa,
  });
  console.log(`${o.name.padEnd(28)} R=${spec.radius.toFixed(3)} legacy ${(legacy / 1e3).toFixed(1)} kN/m  ->  ` +
    `belt ${(r.beltRate / 1e3).toFixed(2)} kN/m, crownRatio ${r.treadCrownRatio.toFixed(4)}, refW ${(r.referenceWidth * 1000).toFixed(1)}mm, share ${(r.structuralShare * 100).toFixed(1)}%`);
}
