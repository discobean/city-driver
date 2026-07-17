// Stage 12 geometry: free radius, static loaded radius, and coefficient-free effective rolling
// radius. The chord is now driven by the BELT flattening (delta_belt), not the total wheel-centre
// drop -- the sidewall compression carries the belt toward the hub without making contact length.
// Deflection and rate are EMERGENT from the series law (radiusGeometry takes only the load now); the
// live wiring is tested in radius-wire-test.mjs.

import { Tyre } from "../src/tyre.js";
import { Vehicle } from "../src/vehicle.js";
import { applyPreset } from "../src/presets.js";

let failed = false;
const ok = (cond, msg) => { console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`); if (!cond) failed = true; };
const near = (a, b, tol = 1e-9) => Math.abs(a - b) <= tol;

// Core identities and physical sidewall bound.
{
  const t = new Tyre("sport", 0.32);
  const z = t.radiusGeometry(0);
  ok(z.deflection === 0 && z.staticLoadedRadius === z.freeRadius, "zero load -> loaded radius equals free radius");

  const loads = [0, 1000, 3000, 6000];
  const radii = loads.map((N) => t.staticLoadedRadius(N));
  ok(radii.every((r, i) => i === 0 || r <= radii[i - 1]), "loaded radius decreases monotonically with load");

  // Rate is emergent: a higher-pressure tyre deflects LESS at the same load (no rate argument to set).
  const soft = new Tyre("sport", 0.32); soft.pressureColdPa = 160e3;
  const stiff = new Tyre("sport", 0.32); stiff.pressureColdPa = 320e3;
  ok(stiff.radiusGeometry(4000).deflection < soft.radiusGeometry(4000).deflection,
    "higher inflation pressure -> less tyre deflection at the same load");

  // Rim contact: past the sidewall clearance the loaded radius floors at the rim, however deep.
  const H = t.radius - t.rimRadius;
  const atRim = t.radiusGeometryFromDeflection(H);
  const crushed = t.radiusGeometryFromDeflection(3 * H);
  ok(atRim.bottomed && near(atRim.staticLoadedRadius, t.rimRadius), "exact rim contact is reported as bottomed");
  ok(crushed.bottomed && near(crushed.staticLoadedRadius, t.rimRadius) && crushed.staticLoadedRadius >= t.rimRadius,
    "overload cannot compress the loaded radius through the physical rim radius");

  let badLoadThrows = false, badDeflThrows = false;
  try { t.radiusGeometry(NaN); } catch (e) { badLoadThrows = e instanceof RangeError; }
  try { t.radiusGeometryFromDeflection(-1); } catch (e) { badDeflThrows = e instanceof RangeError; }
  ok(badLoadThrows && badDeflThrows, "invalid load / negative deflection fail loudly");

  ok(z.effectiveRollingRadius === z.freeRadius, "zero deflection -> effective rolling radius equals free radius");

  // Effective radius is the chord on the BELT flattening: a = patch.length/2, R_e = a / asin(a/R).
  const g = t.radiusGeometry(4000);
  const a = g.patch.length / 2;
  const theta = Math.asin(a / g.freeRadius);
  ok(near(g.rollingContactHalfChord, a) && near(g.rollingContactArcHalfAngle, theta)
      && near(g.effectiveRollingRadius, a / theta),
    "effective radius matches the belt-flattening chord derivation exactly");
  ok(g.effectiveRollingRadiusModel === "belt-flattening-chord", "effective radius exposes its reduced-model provenance");
  ok(g.effectiveRollingRadius >= g.staticLoadedRadius && g.effectiveRollingRadius <= g.freeRadius,
    "effective rolling radius stays within static-loaded/free bounds");
  ok((g.freeRadius - g.effectiveRollingRadius) < (g.freeRadius - g.staticLoadedRadius),
    "effective rolling radius is less load-sensitive than static loaded radius");
  ok(Math.abs(g.effectiveRollingRadius - (g.freeRadius - g.deltaBelt / 3)) < 2e-4,
    "effective rolling radius agrees with the small-deflection R - delta_belt/3 limit");
}

// Dual equivalence: a dual corner at 2F deflects exactly like one of its tyres at F.
{
  const single = new Tyre("touring", 0.32);
  const dual = new Tyre("touring", 0.32); dual.tyreCount = 2;
  const F = single.ratedLoad;
  ok(near(dual.verticalDeflection(2 * F), single.verticalDeflection(F)),
    "dual: corner load 2F deflects as each physical tyre at F");
}

const rig = (name, axle = 0) => {
  const v = new Vehicle(0, 0, 0); applyPreset(name, v);
  const c = v.cfg, L = c.cgToFrontAxle + c.cgToRearAxle;
  const load = axle === 0 ? (c.mass * 9.81 * c.cgToRearAxle) / L / 2 : (c.mass * 9.81 * c.cgToFrontAxle) / L / 2;
  const tyre = v.tyres[axle];
  return { v, tyre, load };
};

// Representative deliverable table: loaded/effective radius at the static corner load.
console.log("\n=== loaded-radius geometry (static corner load) ===");
console.log("  preset         load(N)  free(mm)  loaded(mm)  effective(mm)  defl(mm)  belt(mm)  sidewall%");
for (const [name, axle, label] of [["fiat126", 0, "Fiat F"], ["golf_gti", 0, "Golf F"], ["aventador", 2, "Aventador R"], ["volvo_bus", 2, "Bus R"]]) {
  const { tyre, load } = rig(name, axle);
  const g = tyre.radiusGeometry(load);
  ok(g.effectiveRollingRadius >= g.effectiveRollingRadiusBounds.min && g.effectiveRollingRadius <= g.effectiveRollingRadiusBounds.max,
    `${label}: effective radius is inside its loaded/free bounds`);
  console.log(`  ${label.padEnd(12)} ${load.toFixed(0).padStart(8)}  ${(g.freeRadius * 1000).toFixed(1).padStart(8)}  ${(g.staticLoadedRadius * 1000).toFixed(1).padStart(10)}  ${(g.effectiveRollingRadius * 1000).toFixed(1).padStart(13)}  ${(g.deflection * 1000).toFixed(1).padStart(8)}  ${(g.deltaBelt * 1000).toFixed(1).padStart(8)}  ${(100 * g.deflection / g.sidewallHeight).toFixed(1).padStart(9)}%`);
}

// Pressure raises the emergent rate and reduces deflection at the same load.
{
  const { tyre, load } = rig("golf_gti", 0);
  const k0 = tyre.verticalRate(load), d0 = tyre.verticalDeflection(load);
  tyre.pressureColdPa *= 1.5;
  const k1 = tyre.verticalRate(load), d1 = tyre.verticalDeflection(load);
  ok(k1 > k0 && d1 < d0, `pressure increase raises emergent rate ${(k0 / 1e3).toFixed(0)}->${(k1 / 1e3).toFixed(0)} kN/m and reduces deflection`);
}

// Preset switching restores the construction; no previous fitting leaks.
{
  const switched = new Vehicle(0, 0, 0); applyPreset("volvo_bus", switched); switched.tyres[0].beltBendingRate = 9e6; applyPreset("golf_gti", switched);
  const fresh = new Vehicle(0, 0, 0); applyPreset("golf_gti", fresh);
  ok(switched.tyres[0].verticalRate(4000) === fresh.tyres[0].verticalRate(4000),
    `preset switch restores derived corner rate (${(switched.tyres[0].verticalRate(4000) / 1e3).toFixed(0)} kN/m), matching a fresh target`);
}

console.log(failed ? "\nFAIL" : "\nOK  Stage 12 radius geometry sane (belt-flattening effective rolling radius)");
process.exit(failed ? 1 : 0);
