// Stage 12: EMERGENT vertical stiffness from the belt/sidewall series law. The corner rate is no
// longer an authored ring law (K_struct + c_p*p*D) -- it is dF/ddelta of the series constitutive
// law, so these are MECHANISM invariants (monotonicity, the two identification anchors, parallel
// aggregation), not coefficients of a formula.

import { Tyre } from "../src/tyre.js";
import { Vehicle } from "../src/vehicle.js";
import { applyPreset } from "../src/presets.js";

let failed = false;
const ok = (cond, msg) => { console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`); if (!cond) failed = true; };
const near = (a, b, rel = 1e-6) => Math.abs(a - b) <= rel * Math.max(1, Math.abs(a), Math.abs(b));

// ANCHOR 1 -- the reference secant reproduces the legacy total. Base size, placard, rated load.
{
  const t = new Tyre("sport", 0.32);
  const s = t.verticalRate(t.ratedLoad, { secant: true });
  ok(near(s, 250e3, 1e-3), `reference secant ${(s / 1e3).toFixed(2)} kN/m == legacy total 250.00`);
}

// ANCHOR 2 -- at ZERO gauge the air term vanishes and the belt/sidewall springs are a pure series
// pair, whose rate IS carcassRadialRate by construction. Must not throw (a flat tyre is a valid state)
// and must land exactly on the authored intercept, tangent and secant alike (both legs are linear).
{
  const t = new Tyre("sport");
  t.pressureColdPa = 0;
  let threw = false, sec = NaN, tan = NaN;
  try { sec = t.verticalRate(t.cornerRatedLoad, { secant: true }); tan = t.verticalRate(t.cornerRatedLoad); } catch { threw = true; }
  ok(!threw, "zero gauge pressure (a flat tyre) does NOT throw -- it is a state, not an invalid construction");
  ok(near(sec, t.carcassRadialRate) && near(tan, t.carcassRadialRate),
    `flat tyre rate ${(sec / 1e3).toFixed(1)} kN/m == the zero-pressure series pair (air term gone)`);
  ok(sec > 0, "flat tyre keeps a finite, positive vertical rate (it rides on the carcass + belt)");
}

// PRESSURE MONOTONICITY -- inflating stiffens the tyre, and the gain is a physical, emergent amount
// (the old ring law hard-coded a 12-14% band; here it is a prediction). Measure the passenger sweep.
{
  const t = new Tyre("touring", 0.32);
  t.pressureColdPa = 216e3; const lo = t.verticalRate();
  t.pressureColdPa = 264e3; const hi = t.verticalRate();
  const gain = hi / lo - 1;
  ok(hi > lo && gain > 0.02 && gain < 0.30,
    `touring 216->264 kPa raises K by ${(100 * gain).toFixed(1)}% (emergent; monotone and in a physical band)`);
}

// SIZE -- a larger diameter makes a longer belt chord at the same flattening, so more area and a
// stiffer corner at fixed pressure/load.
{
  const a = new Tyre("sport", 0.28), b = new Tyre("sport", 0.36);
  ok(b.verticalRate(4000) > a.verticalRate(4000), "larger diameter gives a stiffer corner at fixed load");
}

// PARALLEL DUALS -- at the SAME per-tyre load a matched dual is exactly twice as stiff. cornerRatedLoad
// scales with tyreCount, so the default rate compares like-for-like.
{
  const single = new Tyre("touring", 0.48);
  const dual = new Tyre("touring", 0.48); dual.tyreCount = 2;
  ok(near(dual.verticalRate(), 2 * single.verticalRate()),
    "matched duals are exactly twice as stiff in parallel (equal per-tyre load)");
}

// Live construction: the bus rear is a dual. Its corner (at 2F) must deflect exactly like ONE of its
// tyres at F, and be exactly twice as stiff -- the defining property of a matched parallel pair.
{
  const v = new Vehicle(0, 0, 0); applyPreset("volvo_bus", v);
  const dual = v.tyres[2];
  const single = new Tyre(dual.type); Object.assign(single, { ...dual, tyreCount: 1 });
  const F = single.ratedLoad;
  ok(near(dual.verticalDeflection(2 * F), single.verticalDeflection(F)),
    "bus dual at 2F deflects like one of its tyres at F");
  ok(near(dual.verticalRate(2 * F), 2 * single.verticalRate(F)),
    "bus dual corner rate is exactly twice its single-tyre rate");
  ok(!("tyreRate" in v.cfg) && !v.chassis.controls.some((x) => x.key === "tyreRate"),
    "shared authored tyreRate is retired from config and chassis controls");
}

// The vertical construction is the two authored LEGS (belt, sidewall). A zero (or negative) leg is not
// a tyre and must fail loudly. The zero-pressure intercept is DERIVED (their series pair) and is always
// valid for any positive legs -- there is no invalid pair to guard, no clamp, no epsilon (Codex P1).
{
  for (const leg of ["beltBendingRate", "sidewallRate"]) {
    const t = new Tyre("sport"); t[leg] = 0; let threw = false;
    try { t.verticalRate(); } catch (e) { threw = e instanceof RangeError; }
    ok(threw, `zero ${leg} (a vertical leg) fails loudly`);
  }
  // Any two POSITIVE legs, however lopsided, give a valid derived pair strictly below both -- no
  // near-singular sidewall, no reachable invalid state (the reparameterization that removed the clamp).
  const t = new Tyre("sport"); t.beltBendingRate = 40e3; t.sidewallRate = 5e6;
  ok(t.carcassRadialRate < t.beltBendingRate && Number.isFinite(t.verticalRate(4000, { secant: true })),
    `lopsided legs (belt 40, sidewall 5000 kN/m) give a valid pair ${(t.carcassRadialRate / 1e3).toFixed(1)} kN/m and a finite rate`);

  for (const bad of [-1, -100000, NaN]) {
    const n = new Tyre("sport"); n.pressureColdPa = bad; let t2 = false;
    try { n.verticalRate(); } catch (e) { t2 = e instanceof RangeError; }
    ok(t2, `pressure ${bad} still fails loudly (below-atmosphere gauge is not modelled)`);
  }
}

console.log(failed ? "\nFAIL" : "\nOK  Stage 12 emergent vertical rate sane");
process.exit(failed ? 1 : 0);
