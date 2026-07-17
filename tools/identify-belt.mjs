// PROVENANCE for every authored `beltBendingRate` in src/tyre.js and src/presets.js.
//
// Stage 12 replaced the ring law Kz = n*(K_radial + c_p*p*D) with a physical series law (belt
// flattening resisted by air + belt bending, in series with sidewall compression). That swapped one
// authored constant for another, one-for-one: the dimensionless pressure slope c_p became a belt
// bending stiffness in N/m. This script derives the replacement from the SAME legacy reference the
// old c_p was identified at, so no number was invented and nothing was hand-tuned:
//
//   legacy total corner rate at the construction's own placard = n*(K_radial + c_p*p*2R)
//
// For each construction we hold its authored zero-pressure intercept (carcassRadialRate), its
// placard size/pressure and its rated load, and solve for the belt rate whose emergent SECANT rate
// reproduces that legacy total. Run `node tools/identify-belt.mjs` and paste the printed values.
//
// Re-run this whenever a construction's carcassRadialRate, crown ratio, placard size or pressure
// changes -- those are the inputs the identification consumes.

import { identifyBeltRate, sizeLoadIndex, loadIndexToKg, parseTyreSize } from "../src/tyre.js";

const GRAVITY = 9.81;
const BASE = { radius: 0.32, width: 0.225, aspectRatio: 0.45 };
const REF_PATCH_WIDTH = 0.8 * BASE.width;

// The legacy law, verbatim, so the target is the number the old code actually produced.
const legacyTotal = (radialRate, cp, pressurePa, radius, tyreCount = 1) =>
  tyreCount * (radialRate + cp * pressurePa * 2 * radius);

// Every construction that authored a c_p, with the inputs the old law consumed.
const CONSTRUCTIONS = [
  // TYRE_TYPES compounds: BASE size at placard, c_p was back-solved from a 250 kN/m total.
  { name: "sport",   radialRate: 135e3, crown: 0.22 / REF_PATCH_WIDTH, ...BASE, pressurePa: 230000, legacy: 250e3 },
  { name: "touring", radialRate: 95e3,  crown: 0.20 / REF_PATCH_WIDTH, ...BASE, pressurePa: 230000, legacy: 250e3 },
  { name: "slick",   radialRate: 180e3, crown: 0.30 / REF_PATCH_WIDTH, ...BASE, pressurePa: 230000, legacy: 250e3 },
  { name: "drift",   radialRate: 140e3, crown: 0.24 / REF_PATCH_WIDTH, ...BASE, pressurePa: 230000, legacy: 250e3 },
  { name: "offroad", radialRate: 80e3,  crown: 0.22 / REF_PATCH_WIDTH, ...BASE, pressurePa: 230000, legacy: 250e3 },
];

// Presets that OVERRODE c_p with their own construction (these are why a single shared reference
// total is not enough: the bus's zero-pressure intercept alone exceeds the passenger-car total).
const OVERRIDES = [
  { name: "fiat126 (touring carcass)", size: "135/70R12 62", radialRate: 30e3, cp: 0.79, crown: 0.20 / REF_PATCH_WIDTH, pressurePa: 230000, tyreCount: 1 },
  { name: "volvo_bus front",           size: "275/70R22.5 148", radialRate: 450e3, cp: 0.588, crown: 0.20 / REF_PATCH_WIDTH, pressurePa: 800000, tyreCount: 1 },
  { name: "volvo_bus rear (dual)",     size: "275/70R22.5 148", radialRate: 450e3, cp: 0.588, crown: 0.20 / REF_PATCH_WIDTH, pressurePa: 800000, tyreCount: 2 },
];

console.log("compound      K0(kN/m)  legacy total  ->  beltBendingRate   sidewall   delta_belt@ref");
for (const c of CONSTRUCTIONS) {
  const ratedLoad = loadIndexToKg(sizeLoadIndex(c)) * GRAVITY;
  const r = identifyBeltRate({
    zeroPressureRate: c.radialRate, totalRate: c.legacy, ratedLoad,
    radius: c.radius, width: c.width, aspectRatio: c.aspectRatio,
    treadCrownRatio: c.crown, pressurePa: c.pressurePa,
  });
  console.log(`${c.name.padEnd(12)}  ${(c.radialRate / 1e3).toFixed(0).padStart(6)}  ${(c.legacy / 1e3).toFixed(0).padStart(10)}` +
    `  ->  ${(r.beltRate / 1e3).toFixed(2).padStart(10)} kN/m  ${(r.sidewallRate / 1e3).toFixed(1).padStart(8)}  ${(r.deltaBelt * 1000).toFixed(2)} mm`);
}

console.log("\npreset overrides (own placard size/pressure; legacy total from their authored c_p)");
for (const o of OVERRIDES) {
  const spec = parseTyreSize(o.size);
  // The placard's own load index when it carries one, else the size-derived proxy -- exactly the
  // precedence the Tyre uses, so the identification sees the load the sim will see.
  const li = spec.loadIndexToken ?? sizeLoadIndex(spec);
  const ratedLoad = loadIndexToKg(li) * GRAVITY * o.tyreCount;
  const legacy = legacyTotal(o.radialRate, o.cp, o.pressurePa, spec.radius, o.tyreCount);
  const r = identifyBeltRate({
    zeroPressureRate: o.radialRate, totalRate: legacy, ratedLoad, tyreCount: o.tyreCount,
    radius: spec.radius, width: spec.width, aspectRatio: spec.aspectRatio,
    treadCrownRatio: o.crown, pressurePa: o.pressurePa,
  });
  console.log(`${o.name.padEnd(28)} R=${spec.radius.toFixed(3)} legacy ${(legacy / 1e3).toFixed(1)} kN/m` +
    `  ->  beltBendingRate ${(r.beltRate / 1e3).toFixed(2)} kN/m  (sidewall ${(r.sidewallRate / 1e3).toFixed(1)}, delta_belt ${(r.deltaBelt * 1000).toFixed(2)} mm)`);
}
