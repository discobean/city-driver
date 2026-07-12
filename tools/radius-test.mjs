// Stage 4 geometry: free radius, static loaded radius, and coefficient-free effective rolling
// radius from the inextensible-belt chord model. The live wiring is tested separately in
// radius-wire-test.mjs. Each tyre derives its TOTAL corner rate from construction,
// pressure and diameter; matched duals aggregate in parallel.

import { Tyre } from "../src/tyre.js";
import { Vehicle } from "../src/vehicle.js";
import { applyPreset } from "../src/presets.js";

let failed = false;
const ok = (cond, msg) => { console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`); if (!cond) failed = true; };
const near = (a, b, tol = 1e-12) => Math.abs(a - b) <= tol;

// Core identities and physical sidewall bound.
{
  const t = new Tyre("sport", 0.32);
  const z = t.radiusGeometry(0, 250e3);
  ok(z.deflection === 0 && z.staticLoadedRadius === z.freeRadius, "zero load -> loaded radius equals free radius");

  const loads = [0, 1000, 3000, 6000];
  const radii = loads.map((N) => t.staticLoadedRadius(N, 250e3));
  ok(radii.every((r, i) => i === 0 || r <= radii[i - 1]), "loaded radius decreases monotonically with load");

  const soft = t.radiusGeometry(4000, 160e3), stiff = t.radiusGeometry(4000, 320e3);
  ok(stiff.deflection < soft.deflection, "greater corner vertical stiffness -> less tyre deflection");

  const exactBottom = t.radiusGeometry((t.radius - t.rimRadius) * 100e3, 100e3);
  const crushed = t.radiusGeometry(1e9, 100e3);
  ok(exactBottom.bottomed && near(exactBottom.staticLoadedRadius, t.rimRadius), "exact rim contact is reported as bottomed");
  ok(crushed.bottomed && near(crushed.staticLoadedRadius, t.rimRadius) && crushed.staticLoadedRadius >= t.rimRadius,
    "overload cannot compress the loaded radius through the physical rim radius");

  let badRateThrows = false, badLoadThrows = false, zeroBadRateThrows = false;
  try { t.radiusGeometry(4000, 0); } catch (e) { badRateThrows = e instanceof RangeError; }
  try { t.radiusGeometry(NaN, 250e3); } catch (e) { badLoadThrows = e instanceof RangeError; }
  try { t.radiusGeometry(0, 0); } catch (e) { zeroBadRateThrows = e instanceof RangeError; }
  ok(badRateThrows && badLoadThrows && zeroBadRateThrows, "invalid inputs, including zero-load invalid rate, fail loudly");

  ok(z.effectiveRollingRadius === z.freeRadius, "zero deflection -> effective rolling radius equals free radius");

  const g = t.radiusGeometry(4000, 250e3);
  const aExpected = Math.sqrt(2 * g.freeRadius * g.deflection - g.deflection ** 2);
  const thetaExpected = Math.asin(aExpected / g.freeRadius);
  ok(near(g.rollingContactHalfChord, aExpected) && near(g.rollingContactArcHalfAngle, thetaExpected)
      && near(g.effectiveRollingRadius, aExpected / thetaExpected),
    "effective radius matches the inextensible-belt chord derivation exactly");
  ok(g.effectiveRollingRadiusModel === "ideal-inextensible-belt-chord", "effective radius exposes its reduced-model provenance");
  ok(g.effectiveRollingRadius >= g.staticLoadedRadius && g.effectiveRollingRadius <= g.freeRadius,
    "effective rolling radius stays within static-loaded/free bounds");
  ok((g.freeRadius - g.effectiveRollingRadius) < (g.freeRadius - g.staticLoadedRadius),
    "effective rolling radius is less load-sensitive than static loaded radius");
  ok(Math.abs(g.effectiveRollingRadius - (g.freeRadius - g.deflection / 3)) < 2e-4,
    "effective rolling radius agrees with the small-deflection R-delta/3 limit");
}

// Dual equivalence: two tyres, each at N/2 with rate k/2, deflect exactly as the total corner.
{
  const single = new Tyre("touring", 0.32);
  const dual = new Tyre("touring", 0.32); dual.tyreCount = 2;
  const N = 20000, kCorner = 900e3;
  const cornerDefl = dual.verticalDeflection(N, kCorner);
  const physicalTyreDefl = single.verticalDeflection(N / 2, kCorner / 2);
  ok(near(cornerDefl, physicalTyreDefl), "dual: corner load/rate equals each physical tyre's shared load/rate deflection");
}

const rig = (name, axle = 0) => {
  const v = new Vehicle(0, 0, 0); applyPreset(name, v);
  const c = v.cfg, L = c.cgToFrontAxle + c.cgToRearAxle;
  const load = axle === 0 ? (c.mass * 9.81 * c.cgToRearAxle) / L / 2 : (c.mass * 9.81 * c.cgToFrontAxle) / L / 2;
  const tyre = v.tyres[axle];
  return { v, tyre, load, rate: tyre.verticalRate() };
};

// Representative deliverable table and exact agreement with the QuarterCar spring law N/k.
console.log("\n=== loaded-radius geometry (static corner load) ===");
console.log("  preset       axle  count  load(N)  rate(kN/m)  free(mm)  loaded(mm)  effective(mm)  defl(mm)  sidewall%");
for (const [name, axle, label] of [["fiat126", 0, "Fiat F"], ["golf_gti", 0, "Golf F"], ["aventador", 2, "Aventador R"], ["volvo_bus", 2, "Bus R"]]) {
  const { tyre, load, rate } = rig(name, axle);
  const g = tyre.radiusGeometry(load, rate);
  const expected = Math.min(load / rate, g.sidewallHeight);
  ok(near(g.deflection, expected), `${label}: loaded-radius deflection agrees with QuarterCar N/k spring law`);
  ok(g.effectiveRollingRadius >= g.effectiveRollingRadiusBounds.min && g.effectiveRollingRadius <= g.effectiveRollingRadiusBounds.max,
    `${label}: effective radius is inside its loaded/free bounds`);
  console.log(`  ${label.padEnd(12)} ${axle === 0 ? "F" : "R"}      ${tyre.tyreCount}  ${load.toFixed(0).padStart(7)}  ${(rate / 1000).toFixed(0).padStart(10)}  ${(g.freeRadius * 1000).toFixed(1).padStart(8)}  ${(g.staticLoadedRadius * 1000).toFixed(1).padStart(10)}  ${(g.effectiveRollingRadius * 1000).toFixed(1).padStart(13)}  ${(g.deflection * 1000).toFixed(1).padStart(8)}  ${(100 * g.deflection / g.sidewallHeight).toFixed(1).padStart(9)}%`);
}

// Pressure raises the membrane share linearly while the structural intercept stays fixed.
{
  const { tyre, load } = rig("golf_gti", 0);
  const k0 = tyre.verticalRate(), d0 = tyre.verticalDeflection(load, k0);
  tyre.pressureColdPa *= 1.5;
  const k1 = tyre.verticalRate(), d1 = tyre.verticalDeflection(load, k1);
  ok(k1 > k0 && d1 < d0, `pressure increase raises derived rate ${(k0 / 1e3).toFixed(0)}→${(k1 / 1e3).toFixed(0)} kN/m and reduces deflection`);
}

// Preset switching restores both construction terms; no previous fitting leaks.
{
  const switched = new Vehicle(0, 0, 0); applyPreset("volvo_bus", switched); switched.tyres[0].inflationVerticalFactor = 9; applyPreset("golf_gti", switched);
  const fresh = new Vehicle(0, 0, 0); applyPreset("golf_gti", fresh);
  ok(switched.tyres[0].verticalRate() === fresh.tyres[0].verticalRate(),
    `preset switch restores derived corner rate (${(switched.tyres[0].verticalRate() / 1e3).toFixed(0)} kN/m), matching a fresh target`);
}

console.log(failed ? "\nFAIL" : "\nOK  Stage 4 radius geometry sane (effective rolling radius derived)");
process.exit(failed ? 1 : 0);
