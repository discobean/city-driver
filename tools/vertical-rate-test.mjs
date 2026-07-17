// Stage 9: pressure-sweep vertical stiffness. The live corner rate is the
// structural intercept plus the pressure-tension term, aggregated in parallel.

import { Tyre } from "../src/tyre.js";
import { Vehicle } from "../src/vehicle.js";
import { applyPreset } from "../src/presets.js";

let failed = false;
const ok = (cond, msg) => { console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`); if (!cond) failed = true; };
const near = (a, b, rel = 1e-12) => Math.abs(a - b) <= rel * Math.max(1, Math.abs(a), Math.abs(b));

// Exact reduced ring law and pressure-sweep slope.
{
  const t = new Tyre("touring", 0.32), p0 = t.pressureColdPa, k0 = t.verticalRate();
  t.pressureColdPa = p0 + 40000;
  const k1 = t.verticalRate(), expectedSlope = t.tyreCount * t.inflationVerticalFactor * 2 * t.radius;
  ok(near((k1 - k0) / 40000, expectedSlope),
    `dK/dp = count·c_p·D exactly (${expectedSlope.toFixed(3)} m)`);
  t.pressureColdPa = p0;
  ok(near(k0, t.tyreCount * (t.carcassRadialRate + t.inflationVerticalFactor * p0 * 2 * t.radius)),
    "total rate is structural intercept + pressure×diameter membrane term");
}

// Published passenger-radial pressure sweep: 216->264 kPa raises dynamic K by 12-14%.
{
  const t = new Tyre("touring", 0.32);
  t.pressureColdPa = 216e3; const lo = t.verticalRate();
  t.pressureColdPa = 264e3; const hi = t.verticalRate();
  const gain = hi / lo - 1;
  ok(gain >= 0.12 && gain <= 0.14,
    `touring reference 216→264 kPa raises K ${(100 * gain).toFixed(1)}% (measured passenger-radial band 12–14%)`);
}

// Size and parallel aggregation are dimensional consequences, not lookup cases.
{
  const a = new Tyre("sport", 0.28), b = new Tyre("sport", 0.36);
  ok(b.verticalRate() > a.verticalRate(), "larger diameter gives a larger pressure-tension contribution");
  const single = new Tyre("touring", 0.48), dual = new Tyre("touring", 0.48); dual.tyreCount = 2;
  ok(dual.verticalRate() === 2 * single.verticalRate(), "matched duals are exactly twice as stiff in parallel");
}

// Live construction: front single and rear dual can no longer share one scalar rate.
{
  const v = new Vehicle(0, 0, 0); applyPreset("volvo_bus", v);
  const front = v.tyres[0].verticalRate(), rear = v.tyres[2].verticalRate();
  ok(near(rear, 2 * front) && front > 0.85e6 && front < 0.95e6,
    `bus rear dual rate ${(rear / 1e6).toFixed(2)} MN/m = 2× front ${(front / 1e6).toFixed(2)} MN/m; equal per-tyre load gives equal deflection`);
  ok(!("tyreRate" in v.cfg) && !v.chassis.controls.some((x) => x.key === "tyreRate"),
    "shared authored tyreRate is retired from config and chassis controls");
}

// Every CONSTRUCTION input fails loudly, even before a loaded call. Pressure is deliberately not in
// this list: it is a STATE, not a construction property (see below).
for (const key of ["carcassRadialRate", "inflationVerticalFactor"]) {
  const t = new Tyre("sport"); t[key] = 0; let threw = false;
  try { t.verticalRate(); } catch (e) { threw = e instanceof RangeError; }
  ok(threw, `invalid ${key} fails loudly`);
}

// ZERO gauge pressure is a legitimate STATE -- a flat tyre. The ring law is written for it: the
// pressure term vanishes and the structural intercept carries the rate, so it must NOT throw and must
// land exactly on tyreCount * carcassRadialRate. A NEGATIVE gauge is still outside the membrane model.
{
  const t = new Tyre("sport");
  t.pressureColdPa = 0;
  let threw = false, rate = NaN;
  try { rate = t.verticalRate(); } catch { threw = true; }
  ok(!threw, "zero gauge pressure (a flat tyre) does NOT throw -- it is a state, not an invalid construction");
  ok(near(rate, t.tyreCount * t.carcassRadialRate),
    `flat tyre rate ${(rate / 1000).toFixed(1)} kN/m == the structural intercept (air term vanishes)`);
  ok(rate > 0, "flat tyre keeps a finite, positive vertical rate (it rides on the carcass)");

  for (const bad of [-1, -100000, NaN]) {
    const n = new Tyre("sport"); n.pressureColdPa = bad; let t2 = false;
    try { n.verticalRate(); } catch (e) { t2 = e instanceof RangeError; }
    ok(t2, `pressure ${bad} still fails loudly (below-atmosphere gauge is not modelled)`);
  }
}

console.log(failed ? "\nFAIL" : "\nOK  Stage 9 pressure-derived vertical rate sane");
process.exit(failed ? 1 : 0);
