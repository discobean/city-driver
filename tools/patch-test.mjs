// Contact-patch geometry test. The tyre carries its vertical load as a pressure
// vessel, so patch AREA = load / (carcassFactor * absolute inflation pressure), with
// a reduced effective WIDTH (fraction of section width) and LENGTH = area / width.
// This checks the two things that matter for that model: CONSERVATION (area times
// patch pressure returns the load exactly) and PLAUSIBILITY (a road tyre's patch is
// a few cm long and narrower than its section; area scales the right way with load
// and pressure; a wider tyre gives a shorter, wider patch).
//
//   node tools/patch-test.mjs        table + PASS/FAIL asserts; exit 1 on failure
//
// It reads NO force -- step 1 of the patch/camber work only adds geometry, so this
// is independent of the replay goldens (which are byte-identical, unchanged).

import { Tyre } from "../src/tyre.js";
import { Vehicle } from "../src/vehicle.js";
import { applyPreset } from "../src/presets.js";

let failed = false;
const ok = (cond, msg) => { console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`); if (!cond) failed = true; };

// 1) CONSERVATION: area * (carcassFactor * p_GAUGE) * count === load, exactly, for any
//    load / pressure / size / carcass factor. Load is carried by the GAUGE differential
//    (not absolute), and this is the definition, so it must hold to FP.
{
  const t = new Tyre("sport", 0.32);
  let worst = 0;
  for (const pa of [150000, 230000, 320000, 800000]) {
    for (const cf of [1.0, 1.25]) {
      t.pressureColdPa = pa; t.carcassFactor = cf;
      for (const load of [800, 2500, 4000, 9000, 30000]) {
        const p = t.contactPatch(load);
        const recovered = p.area * cf * pa * t.tyreCount; // per-tyre area * gauge pressure * count = corner load
        worst = Math.max(worst, Math.abs(recovered - load));
        // width/length must be self-consistent too: width * length === area
        if (Math.abs(p.width * p.length - p.area) > 1e-9) worst = Infinity;
      }
    }
  }
  ok(worst < 1e-6, `conservation: |area*p_patch - load| max ${worst.toExponential(2)} N (and width*length == area)`);
}

// 2) UNLOADED wheel has no patch (airborne / zero load).
{
  const t = new Tyre("sport", 0.32);
  const p = t.contactPatch(0), n = t.contactPatch(-500);
  ok(p.area === 0 && p.length === 0 && n.area === 0, `no load -> zero patch (area ${p.area}, ${n.area})`);
}

// 3) MONOTONICITY: area grows with load, shrinks with pressure.
{
  const t = new Tyre("sport", 0.32);
  const a1 = t.contactPatch(2000).area, a2 = t.contactPatch(4000).area;
  t.pressureColdPa = 300000; const a3 = t.contactPatch(4000).area;
  ok(a2 > a1 && a3 < a2, `area up with load (${(a1 * 1e4).toFixed(1)}->${(a2 * 1e4).toFixed(1)} cm^2), down with pressure (${(a3 * 1e4).toFixed(1)} cm^2)`);
}

// 4) WIDER tyre -> shorter, wider patch at the SAME load + pressure.
{
  const narrow = new Tyre("sport", 0.32); narrow.applySize("205/55R16 91", 7);
  const wide = new Tyre("sport", 0.32); wide.applySize("335/30R20 108", 12);
  const a = narrow.contactPatch(4000), b = wide.contactPatch(4000);
  ok(b.width > a.width && b.length < a.length, `wider tyre: width ${(a.width * 100).toFixed(1)}->${(b.width * 100).toFixed(1)} cm, length ${(a.length * 100).toFixed(1)}->${(b.length * 100).toFixed(1)} cm`);
}

// 5) PLAUSIBILITY on real presets at their static corner load: passenger patches are
//    ~4-9 cm long and narrower than the section; the bus (8 bar, heavy) stays sane.
console.log("\n  preset            axle  load(N)  press(bar)  patch  (WxL cm)   len ok");
for (const name of ["aventador", "golf_gti", "fiat126", "volvo_bus"]) {
  const v = new Vehicle(0, 0, 0);
  applyPreset(name, v);
  const c = v.cfg, L = c.cgToFrontAxle + c.cgToRearAxle;
  const loads = [(c.mass * 9.81 * c.cgToRearAxle) / L / 2, (c.mass * 9.81 * c.cgToFrontAxle) / L / 2];
  for (const [ai, axle] of [[0, "front"], [1, "rear"]]) {
    const t = v.tyres[axle === "front" ? 0 : 2];
    const p = t.contactPatch(loads[ai]);
    const lenCm = p.length * 100, wCm = p.width * 100;
    const lenOk = lenCm >= 3 && lenCm <= 16; // a road/commercial contact length
    const widthOk = p.width < t.width;        // effective width below the nominal section
    if (!lenOk || !widthOk) failed = true;
    console.log(`  ${name.padEnd(16)}  ${axle.padEnd(5)} ${loads[ai].toFixed(0).padStart(6)}   ${(t.pressureColdPa / 1e5).toFixed(1).padStart(6)}    ${wCm.toFixed(1)}x${lenCm.toFixed(1).padEnd(4)}   ${lenOk && widthOk ? "ok" : "BAD"}`);
  }
}

// 6) NO LEAK across a preset switch: the bus authors 8 bar + a dual rear; loading a car
//    that authors neither must reset to defaults (resetSize's clean-slate contract).
{
  const v = new Vehicle(0, 0, 0);
  applyPreset("volvo_bus", v); // authors 8 bar, dual rear, 450 kN/m truck carcass
  for (const t of v.tyres) t.carcassFactor = 1.3; // perturb the un-authored setup too
  applyPreset("golf_gti", v); // sport compound, authors no pressure/count/carcassRate
  const t = v.tyres[2];
  // pressure/count/carcassFactor reset via resetSize; carcassVerticalRate re-applied by
  // applyType to the golf's SPORT-compound default (135 kN/m) -- NOT the bus's 450, NOT a
  // universal placeholder. Either way, no leak of the bus's setup.
  ok(t.pressureColdPa === 230000 && t.tyreCount === 1 && t.carcassFactor === 1 && t.carcassVerticalRate === 135e3 && t.carcassRadialRate === 135e3,
    `bus -> golf resets tyre setup (pressure ${t.pressureColdPa}, count ${t.tyreCount}, carcass ${t.carcassFactor}, tilt/radial rates ${t.carcassVerticalRate}/${t.carcassRadialRate})`);
}

console.log(failed ? "\nFAIL" : "\nOK  contact-patch geometry sane");
process.exit(failed ? 1 : 0);
