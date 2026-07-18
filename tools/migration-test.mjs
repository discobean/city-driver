// Tyre.restore() save-migration matrix. The vertical construction (crown + belt leg + sidewall leg) is
// CALIBRATION-VERSIONED (TYRE_CONSTRUCTION_VERSION). A save carrying the CURRENT version restores its
// crown/legs (customisation persists); ANY older or absent version -- the ring law, the Stage-12 series
// schemas, the contact-fraction crown, or a corrupt save -- refreshes the vertical construction from the
// compound default, so it lands on ONE coherent current-calibration construction (never a stale, mixed,
// or near-singular one). This pins that rule and the physical range gate for current-version saves.

import { Tyre, TYRE_TYPES, TYRE_CONSTRUCTION_VERSION, verticalLegsSupported, BELT_RATE_RANGE, SIDEWALL_RATE_RANGE } from "../src/tyre.js";

let failed = false;
const ok = (cond, msg) => { console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`); if (!cond) failed = true; };
const near = (a, b, rel = 1e-6) => Math.abs(a - b) <= rel * Math.max(1, Math.abs(a), Math.abs(b));
const sidewallOf = (k0, belt) => (k0 * belt) / (belt - k0);
const compound = (name) => TYRE_TYPES.find((x) => x.name === name);
const CV = TYRE_CONSTRUCTION_VERSION;
// A construction the model supports: both legs in the authored range (the same bound restore() gates on).
const physical = (t) => verticalLegsSupported(t.beltBendingRate, t.sidewallRate) &&
  t.carcassRadialRate < t.beltBendingRate && t.carcassRadialRate < t.sidewallRate;
const restored = (save) => { const t = new Tyre("sport", 0.32); t.restore(save); return t; };
const isDefault = (t) => near(t.beltBendingRate, compound("sport").beltBendingRate) &&
  near(t.sidewallRate, compound("sport").sidewallRate) && near(t.treadCrownRatio, compound("sport").treadCrownRatio);

// 1) OLD / ABSENT version: every prior save shape refreshes the whole vertical construction (crown + both
//    legs) from the compound default -- no stale crown, no reconstruction, no reachable near-singular pair.
{
  const oldShapes = {
    "pre-Stage-12 (ring law, no legs)": { type: "sport", carcassRadialRate: 800e3, treadCrownRatio: 1.222, inflationVerticalFactor: 0.5 },
    "Stage-12 series (both legs, no cv)": { type: "sport", beltBendingRate: 205.5e3, sidewallRate: 393.5e3, treadCrownRatio: 1.222 },
    "mid-Stage-12 (belt + K0, no sidewall)": { type: "sport", beltBendingRate: 400e3, carcassRadialRate: 180e3 },
    "reserialized epsilon pole (belt~K0, huge sidewall)": { type: "sport", beltBendingRate: 300e3 * (1 + 1e-6), sidewallRate: sidewallOf(300e3, 300e3 * (1 + 1e-6)) },
    "contact-fraction crown (both legs, no cv)": { type: "sport", beltBendingRate: 224.4e3, sidewallRate: 338.8e3, treadCrownRatio: 2.772 },
    "wrong-version stamp": { type: "sport", cv: CV - 1, beltBendingRate: 224.4e3, sidewallRate: 338.8e3, treadCrownRatio: 2.772 },
  };
  for (const [name, save] of Object.entries(oldShapes)) {
    const t = restored(save);
    ok(isDefault(t) && physical(t), `old save [${name}] -> refreshes to current compound construction (crown ${t.treadCrownRatio.toFixed(1)})`);
  }
}

// 2) CURRENT version: a save with cv + both legs in range restores VERBATIM (customisation persists).
{
  const t = restored({ type: "sport", cv: CV, beltBendingRate: 300e3, sidewallRate: 500e3, treadCrownRatio: 12.5 });
  ok(near(t.beltBendingRate, 300e3) && near(t.sidewallRate, 500e3) && near(t.treadCrownRatio, 12.5) && physical(t),
    `current-version save (cv=${CV}, both legs + crown) -> restored verbatim (derived K0 ${(t.carcassRadialRate / 1e3).toFixed(1)} kN/m)`);
}

// 3) CURRENT version, OUT-OF-RANGE legs (hand-edited / corrupt): the physical gate resets both legs.
{
  const t = restored({ type: "sport", cv: CV, beltBendingRate: 300e3 * (1 + 1e-6), sidewallRate: sidewallOf(300e3, 300e3 * (1 + 1e-6)) });
  ok(isDefault(t) && physical(t), `current-version save with a near-singular sidewall -> gate resets to compound default`);
}

// 4) RANGE ENDPOINTS (current version): every inclusive corner is KEPT; one unit outside ANY bound resets.
{
  const bMin = BELT_RATE_RANGE.min, bMax = BELT_RATE_RANGE.max, sMin = SIDEWALL_RATE_RANGE.min, sMax = SIDEWALL_RATE_RANGE.max;
  const kept = (b, s) => { const t = restored({ type: "sport", cv: CV, beltBendingRate: b, sidewallRate: s }); return near(t.beltBendingRate, b) && near(t.sidewallRate, s); };
  const corners = [[bMin, sMin], [bMin, sMax], [bMax, sMin], [bMax, sMax]];
  ok(corners.every(([b, s]) => kept(b, s)), `all four inclusive range corners KEPT (belt {${bMin / 1e3},${bMax / 1e3}} x sidewall {${sMin / 1e3},${sMax / 1e3}} kN/m)`);
  const outside = [[bMin - 1, sMin], [bMax + 1, sMin], [bMin, sMin - 1], [bMin, sMax + 1]];
  ok(outside.every(([b, s]) => !kept(b, s) && isDefault(restored({ type: "sport", cv: CV, beltBendingRate: b, sidewallRate: s }))),
    `a value just outside ANY bound resets to compound default`);
}

// 5) EVERY reachable save (old shapes + current + corrupt) yields a physical construction.
{
  const cases = [
    { type: "sport", carcassRadialRate: 800e3, treadCrownRatio: 1.222 },              // pre-Stage-12
    { type: "sport", beltBendingRate: 205.5e3, sidewallRate: 393.5e3 },               // series, no cv
    { type: "sport", beltBendingRate: 300e3 * (1 + 1e-6), sidewallRate: sidewallOf(300e3, 300e3 * (1 + 1e-6)) }, // reserialized pole, no cv
    { type: "sport", cv: CV, beltBendingRate: 300e3, sidewallRate: 500e3 },           // current
    { type: "sport", cv: CV, beltBendingRate: 40e3, sidewallRate: 5e6 },              // current, sidewall out of range
    { type: "sport" },                                                                // bare
  ];
  ok(cases.every((c) => physical(restored(c))), "every reachable save (old + current + corrupt) yields a physical construction");
}

console.log(failed ? "\nFAIL" : "\nOK  save-migration matrix sane (calibration-versioned vertical construction)");
process.exit(failed ? 1 : 0);
