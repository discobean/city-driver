// Tyre.restore() save-schema migration matrix. Stage 12 reparameterized the vertical construction to
// two authored legs (belt, sidewall) with the zero-pressure intercept DERIVED. Older saves carry other
// schemas; each must migrate to a SUPPORTED construction (both legs inside the authored range, so the
// derived pair is finite and sane) -- never the retired near-singular pair the reparameterization
// removed. The range gate (verticalLegsSupported) is the single bound both restore() and this pin use.

import { Tyre, TYRE_TYPES, verticalLegsSupported, BELT_RATE_RANGE, SIDEWALL_RATE_RANGE } from "../src/tyre.js";

let failed = false;
const ok = (cond, msg) => { console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`); if (!cond) failed = true; };
const near = (a, b, rel = 1e-6) => Math.abs(a - b) <= rel * Math.max(1, Math.abs(a), Math.abs(b));
const sidewallOf = (k0, belt) => (k0 * belt) / (belt - k0);
const compound = (name) => TYRE_TYPES.find((x) => x.name === name);
// "Physical" == the model's own support predicate (both legs in the authored construction range), the
// SAME bound restore() gates on and the sliders declare. A near-singular pole (belt ~= K0 -> huge
// sidewall) fails it because the sidewall lands far outside its range.
const physical = (t) => verticalLegsSupported(t.beltBendingRate, t.sidewallRate) &&
  t.carcassRadialRate < t.beltBendingRate && t.carcassRadialRate < t.sidewallRate;

const restored = (save) => { const t = new Tyre("sport", 0.32); t.restore(save); return t; };
const isDefault = (t) => near(t.beltBendingRate, compound("sport").beltBendingRate) && near(t.sidewallRate, compound("sport").sidewallRate);

// 1) VALID mid-Stage-12 pair (belt, K0, no sidewall): reconstruct the exact old construction.
{
  const t = restored({ type: "sport", beltBendingRate: 400e3, carcassRadialRate: 180e3, treadCrownRatio: 1.222 });
  ok(near(t.beltBendingRate, 400e3) && near(t.sidewallRate, sidewallOf(180e3, 400e3)) && near(t.carcassRadialRate, 180e3) && physical(t),
    `valid mid-Stage-12 (belt 400, K0 180) -> sidewall ${(t.sidewallRate / 1e3).toFixed(3)} kN/m, derived K0 ${(t.carcassRadialRate / 1e3).toFixed(3)} (physical)`);
}

// 2) RETIRED epsilon-normalized pair (belt = K0*(1+1e-6)): the 499a951 clamp signature. Must RESET to
//    the compound default, NOT reconstruct the ~3e11 N/m near-singular sidewall.
{
  const k0 = 300e3, t = restored({ type: "sport", beltBendingRate: k0 * (1 + 1e-6), carcassRadialRate: k0 });
  ok(isDefault(t) && physical(t),
    `epsilon-normalized (belt=K0*(1+1e-6), K0 300) -> resets to compound default (sidewall ${(t.sidewallRate / 1e3).toFixed(1)} kN/m, NOT ~3e11)`);
}

// 2a) NEAR-POLE just above the retired 1e-4 margin (belt = K0*(1+1e-3)): reconstructs a sidewall far
//     outside its range, so the physical gate must reset it (the old margin let this through).
{
  const k0 = 300e3, t = restored({ type: "sport", beltBendingRate: k0 * (1 + 1e-3), carcassRadialRate: k0 });
  ok(isDefault(t) && physical(t),
    `near-pole (belt=K0*(1+1e-3)) -> sidewall would be ${(sidewallOf(k0, k0 * (1 + 1e-3)) / 1e6).toFixed(0)} MN/m, out of range -> resets`);
}

// 2b) RESERIALIZED epsilon pair (BOTH legs baked in): a 499a951 epsilon save loaded under bb7364a
//     reconstructed sidewall ~3e11 and reserialized both legs. That "current schema" save skips the
//     no-sidewall branch, so the physical gate must catch the out-of-range sidewall and reset.
{
  const k0 = 300e3, belt = k0 * (1 + 1e-6);
  const t = restored({ type: "sport", beltBendingRate: belt, sidewallRate: sidewallOf(k0, belt), carcassRadialRate: k0 });
  ok(isDefault(t) && physical(t),
    `reserialized epsilon (both legs, sidewall ${(sidewallOf(k0, belt) / 1e9).toFixed(0)}e9 N/m) -> gate resets to compound default`);
}

// 3) RAW invalid pair (belt <= K0): reset.
{
  const t = restored({ type: "sport", beltBendingRate: 100e3, carcassRadialRate: 180e3 });
  ok(isDefault(t) && physical(t), `invalid pair (belt 100 <= K0 180) -> resets to compound default`);
}

// 4) BELT-ONLY partial schema (belt, no sidewall, no K0): nothing to reconstruct from -> reset.
{
  const t = restored({ type: "sport", beltBendingRate: 500e3 });
  ok(isDefault(t) && physical(t), `belt-only (no sidewall, no K0) -> resets to compound default (no mixed construction)`);
}

// 5) TRULY pre-Stage-12 save (no belt at all): both legs from the compound default.
{
  const t = restored({ type: "sport", carcassRadialRate: 800e3, carcassVerticalRate: 900e3, treadCrownRatio: 1.222, inflationVerticalFactor: 0.5 });
  ok(isDefault(t) && physical(t), `pre-Stage-12 (no belt) -> both legs from compound default`);
}

// 6) CURRENT schema (both legs present): restored verbatim, derived K0 ignored on input.
{
  const t = restored({ type: "sport", beltBendingRate: 300e3, sidewallRate: 500e3, carcassRadialRate: 999e3 });
  ok(near(t.beltBendingRate, 300e3) && near(t.sidewallRate, 500e3) && near(t.carcassRadialRate, (300e3 * 500e3) / (300e3 + 500e3)) && physical(t),
    `current schema (both legs) -> restored verbatim, derived K0 ${(t.carcassRadialRate / 1e3).toFixed(1)} kN/m (serialized K0 ignored)`);
}

// 7) EVERY migrated construction is physical -- no reachable near-singular sidewall from any schema.
{
  const swp = (k0, eps) => ({ beltBendingRate: k0 * (1 + eps), sidewallRate: sidewallOf(k0, k0 * (1 + eps)), carcassRadialRate: k0 });
  const cases = [
    { type: "sport", beltBendingRate: 400e3, carcassRadialRate: 180e3 },        // valid no-sidewall
    { type: "sport", beltBendingRate: 300e3 * (1 + 1e-6), carcassRadialRate: 300e3 }, // epsilon no-sidewall
    { type: "sport", beltBendingRate: 200e3, carcassRadialRate: 200e3 },        // belt == K0
    ...[1e-6, 1e-5, 1e-4, 1e-3, 1e-2].map((e) => ({ type: "sport", beltBendingRate: 300e3 * (1 + e), carcassRadialRate: 300e3 })), // margin sweep, no-sidewall
    ...[1e-6, 1e-4, 1e-2].map((e) => ({ type: "sport", ...swp(300e3, e) })),     // reserialized both-legs poles
    { type: "sport", beltBendingRate: 500e3 },                                  // belt-only
    { type: "sport" },                                                          // pre-Stage-12
  ];
  ok(cases.every((c) => physical(restored(c))), "every migrated save schema (margin sweep + reserialized poles) yields a physical construction");
}

// 8) RANGE ENDPOINTS pinned: every inclusive corner of the authored range is KEPT, and a value just
//    outside ANY bound resets. Guards the gate's >= / <= against silently tightening to strict.
{
  const bMin = BELT_RATE_RANGE.min, bMax = BELT_RATE_RANGE.max, sMin = SIDEWALL_RATE_RANGE.min, sMax = SIDEWALL_RATE_RANGE.max;
  const kept = (belt, sidewall) => { const t = restored({ type: "sport", beltBendingRate: belt, sidewallRate: sidewall }); return near(t.beltBendingRate, belt) && near(t.sidewallRate, sidewall); };
  const corners = [[bMin, sMin], [bMin, sMax], [bMax, sMin], [bMax, sMax]];
  ok(corners.every(([b, s]) => kept(b, s)), `all four inclusive range corners are KEPT (belt {${bMin / 1e3},${bMax / 1e3}} x sidewall {${sMin / 1e3},${sMax / 1e3}} kN/m)`);
  const outside = [[bMin - 1, sMin], [bMax + 1, sMin], [bMin, sMin - 1], [bMin, sMax + 1]];
  ok(outside.every(([b, s]) => !kept(b, s) && isDefault(restored({ type: "sport", beltBendingRate: b, sidewallRate: s }))),
    `a value just outside ANY bound resets to compound default (belt +/-1, sidewall +/-1 of each endpoint)`);
}

console.log(failed ? "\nFAIL" : "\nOK  save-schema migration matrix sane");
process.exit(failed ? 1 : 0);
