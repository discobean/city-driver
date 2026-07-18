// Tyre.restore() save-schema migration matrix. Stage 12 reparameterized the vertical construction to
// two authored legs (belt, sidewall) with the zero-pressure intercept DERIVED. Older saves carry other
// schemas; each must migrate to a PHYSICAL construction (belt clears K0 by a real margin, so the derived
// sidewall is finite and sane) -- never the retired near-singular pair the reparameterization removed.

import { Tyre, TYRE_TYPES } from "../src/tyre.js";

let failed = false;
const ok = (cond, msg) => { console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`); if (!cond) failed = true; };
const near = (a, b, rel = 1e-6) => Math.abs(a - b) <= rel * Math.max(1, Math.abs(a), Math.abs(b));
const sidewallOf = (k0, belt) => (k0 * belt) / (belt - k0);
const compound = (name) => TYRE_TYPES.find((x) => x.name === name);
// A construction is "physical" if belt clears the zero-pressure pair by a real margin, so the sidewall
// is not a near-singular pole. Any real tyre has belt ~1.5-2x its pair; a pole needs belt ~= pair.
const physical = (t) => t.beltBendingRate > 0 && t.sidewallRate > 0 &&
  t.carcassRadialRate < t.beltBendingRate && t.carcassRadialRate < t.sidewallRate &&
  t.sidewallRate < 100 * t.carcassRadialRate; // no ~3e11 sidewall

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
  const cases = [
    { type: "sport", beltBendingRate: 400e3, carcassRadialRate: 180e3 },
    { type: "sport", beltBendingRate: 300e3 * (1 + 1e-6), carcassRadialRate: 300e3 },
    { type: "sport", beltBendingRate: 200e3, carcassRadialRate: 200e3 },       // belt == K0
    { type: "sport", beltBendingRate: 200e3 * (1 + 1e-5), carcassRadialRate: 200e3 }, // just inside margin
    { type: "sport", beltBendingRate: 500e3 },
    { type: "sport" },
  ];
  ok(cases.every((c) => physical(restored(c))), "every migrated save schema yields a physical construction (no near-singular sidewall)");
}

console.log(failed ? "\nFAIL" : "\nOK  save-schema migration matrix sane");
process.exit(failed ? 1 : 0);
