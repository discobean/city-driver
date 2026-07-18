// PROVENANCE for every authored vertical construction in src/tyre.js and src/presets.js.
//
// Stage 12 models the tyre vertical law as a physical series (belt flattening resisted by air + belt
// bending, in series with sidewall compression). The authored construction TARGET is a CONTACT
// FRACTION -- the fraction of the tread that touches at the reference (placard, rated load). From it
// and the zero-pressure intercept + reference secant, identifyStructure derives all three of
// (beltBendingRate, sidewallRate, treadCrownRatio). Crown scales as WIDTH^2 downstream, so the fraction
// holds across sizes (a fat tyre no longer lays a thin contact strip). Run `node tools/identify-belt.mjs`.
//
// Base compounds derive belt/sidewall/crown at load from the fraction (crownRatioForBaseCompound etc.),
// so there is no literal to copy for them. This tool prints the OVERRIDE literals (fiat/bus) and shows
// every construction's reference patch. Re-run whenever an intercept, contact fraction, placard size or
// pressure changes.

import { identifyStructure, sizeLoadIndex, loadIndexToKg, parseTyreSize } from "../src/tyre.js";

const GRAVITY = 9.81;
const BASE = { radius: 0.32, width: 0.225, aspectRatio: 0.45 };

// Authored CAP LOAD RATIO per construction: the fraction of RATED load at/above which the patch is
// width-capped at the FULL tread (a real tyre contacts its whole tread across the normal load range;
// it only narrows to the centre when lightly loaded / over-inflated). A slick fills soonest (flattest
// tread); off-road fills latest (most crowned).
const CAP_LOAD_RATIO = { sport: 0.35, touring: 0.35, slick: 0.20, drift: 0.30, offroad: 0.55 };

const CONSTRUCTIONS = [
  { name: "sport",   radialRate: 135e3, ...BASE, pressurePa: 230000, legacy: 250e3 },
  { name: "touring", radialRate: 95e3,  ...BASE, pressurePa: 230000, legacy: 250e3 },
  { name: "slick",   radialRate: 180e3, ...BASE, pressurePa: 230000, legacy: 250e3 },
  { name: "drift",   radialRate: 140e3, ...BASE, pressurePa: 230000, legacy: 250e3 },
  { name: "offroad", radialRate: 80e3,  ...BASE, pressurePa: 230000, legacy: 250e3 },
];

const legacyTotal = (radialRate, cp, pressurePa, radius, tyreCount = 1) =>
  tyreCount * (radialRate + cp * pressurePa * 2 * radius);

// Override constructions author both legs + crown as LITERALS (own placard, not the base reference).
const OVERRIDES = [
  { name: "fiat126 (touring carcass)", size: "135/70R12 62", radialRate: 30e3, cp: 0.79, capLoadRatio: 0.40, pressurePa: 230000, tyreCount: 1 },
  { name: "volvo_bus front",           size: "275/70R22.5 148", radialRate: 450e3, cp: 0.588, capLoadRatio: 0.45, pressurePa: 800000, tyreCount: 1 },
  { name: "volvo_bus rear (dual)",     size: "275/70R22.5 148", radialRate: 450e3, cp: 0.588, capLoadRatio: 0.45, pressurePa: 800000, tyreCount: 2 },
];

console.log("compound      K0(kN/m)  cap   legacy  ->  belt(kN/m)  sidewall(kN/m)  crownRatio  treadW(mm)");
for (const c of CONSTRUCTIONS) {
  const ratedLoad = loadIndexToKg(sizeLoadIndex(c)) * GRAVITY;
  const r = identifyStructure({
    zeroPressureRate: c.radialRate, totalRate: c.legacy, ratedLoad, capLoadRatio: CAP_LOAD_RATIO[c.name],
    radius: c.radius, width: c.width, aspectRatio: c.aspectRatio, pressurePa: c.pressurePa,
  });
  console.log(`${c.name.padEnd(12)}  ${(c.radialRate / 1e3).toFixed(0).padStart(6)}  ${CAP_LOAD_RATIO[c.name].toFixed(2)}  ${(c.legacy / 1e3).toFixed(0).padStart(5)}` +
    `   ->  ${(r.beltRate / 1e3).toFixed(1).padStart(8)}  ${(r.sidewallRate / 1e3).toFixed(1).padStart(12)}  ${r.treadCrownRatio.toFixed(3).padStart(9)}  ${(r.referenceWidth * 1000).toFixed(0)}x${(r.referenceLength * 1000).toFixed(0)}`);
}
console.log("(base compounds author capLoadRatio only -- belt/sidewall/crown derive at load via *ForBaseCompound.)");

console.log("\npreset overrides -- FULL-PRECISION literals for presets.js (belt, sidewall, crownRatio; K0 is");
console.log("derived from the legs, do NOT author it):");
for (const o of OVERRIDES) {
  const spec = parseTyreSize(o.size);
  const li = spec.loadIndexToken ?? sizeLoadIndex(spec);
  const ratedLoad = loadIndexToKg(li) * GRAVITY * o.tyreCount;
  const legacy = legacyTotal(o.radialRate, o.cp, o.pressurePa, spec.radius, o.tyreCount);
  const r = identifyStructure({
    zeroPressureRate: o.radialRate, totalRate: legacy, ratedLoad, tyreCount: o.tyreCount, capLoadRatio: o.capLoadRatio,
    radius: spec.radius, width: spec.width, aspectRatio: spec.aspectRatio, pressurePa: o.pressurePa,
  });
  console.log(`  ${o.name.padEnd(28)} (K0 ${(o.radialRate / 1e3).toFixed(0)} kN/m, cap ${o.capLoadRatio}, refPatch ${(r.referenceWidth * 1000).toFixed(0)}x${(r.referenceLength * 1000).toFixed(0)}mm)`);
  console.log(`    beltRate: ${r.beltRate}, sidewallRate: ${r.sidewallRate}, crownRatio: ${r.treadCrownRatio}`);
}
