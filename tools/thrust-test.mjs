// Stage 3: derived brush-model camber thrust as a camber-equivalent lateral SLIP,
// tyre.camberSlip(load, camber). WIRED -- vehicle.js adds Vref*tan(camberSlip) to the lateral
// slip before the relaxation predictor, so camber thrust emerges from the live force curve
// (live capacity, saPeak, relaxation, circular envelope). This validates the geometry curve
// itself (the vehicle-level wiring behaviours are in camber-wire-test.mjs).

import { Tyre } from "../src/tyre.js";
import { Vehicle } from "../src/vehicle.js";
import { applyPreset } from "../src/presets.js";

const DEG = Math.PI / 180;
let failed = false;
const ok = (cond, msg) => { console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`); if (!cond) failed = true; };
const state = (t, load, rate = 250e3) => { const geometry = t.radiusGeometry(load, rate); return { geometry, patch: t.brushContactPatch(load, geometry) }; };
const slip = (t, load, camber, rate = 250e3) => { if (!(load > 1) || camber === 0) return 0; const s = state(t, load, rate); return t.camberSlip(load, camber, s.geometry.effectiveRollingRadius, s.patch); };

{
  const t = new Tyre("sport", 0.32);
  ok(slip(t, 4000, 0) === 0, `zero camber -> zero equivalent slip`);
  ok(slip(t, 0, 5 * DEG) === 0 && slip(t, -10, 5 * DEG) === 0, `zero/negative load -> zero`);
  ok(slip(t, 4000, 3 * DEG) === -slip(t, 4000, -3 * DEG), `+/-camber mirrors direction exactly`);

  // small-camber linearity: alpha_gamma / sin(camber) is constant (= (2/3)(a/R))
  const r1 = slip(t, 4000, 1 * DEG) / Math.sin(1 * DEG);
  const r4 = slip(t, 4000, 4 * DEG) / Math.sin(4 * DEG);
  ok(Math.abs(r1 - r4) / r1 < 1e-9, `alpha_gamma proportional to sin(camber) (ratio ${r1.toFixed(4)} == ${r4.toFixed(4)})`);

  // load scaling: more load -> longer patch -> larger equivalent slip
  ok(slip(t, 6000, 4 * DEG) > slip(t, 2000, 4 * DEG) && slip(t, 2000, 4 * DEG) > 0,
    `equivalent slip rises with load (2000 N ${(slip(t, 2000, 4 * DEG) / DEG).toFixed(3)}deg < 6000 N ${(slip(t, 6000, 4 * DEG) / DEG).toFixed(3)}deg)`);

  // patch-length scaling: lower pressure -> longer patch -> larger equivalent slip
  const t2 = new Tyre("sport", 0.32); t2.pressureColdPa = 350000;
  ok(slip(t, 4000, 4 * DEG) > slip(t2, 4000, 4 * DEG), `longer patch (lower pressure) gives more equivalent slip`);

  // ALGEBRAIC CONSISTENCY (labeled as such -- this is a code-matches-formula unit test, NOT a
  // physical-credibility claim): camberSlip == (2/3)(a/R)sin(camber).
  const s = state(t, 4000), a = s.patch.length / 2, expect = (2 / 3) * (a / s.geometry.effectiveRollingRadius) * Math.sin(4 * DEG);
  ok(Math.abs(slip(t, 4000, 4 * DEG) - expect) < 1e-15, `algebraic consistency: camberSlip == (2/3)(a/R_e)sin(camber)`);
}

// PHYSICAL CREDIBILITY (INDEPENDENT range): alpha_gamma/sin(gamma) = (2/3)(a/R) equals the
// camber-thrust/cornering-stiffness ratio C_Fγ/C_Fα (since thrust = C_Fα·alpha_gamma). SOURCE
// of the expected band: measured passenger-radial camber stiffness is ~1/10 of cornering
// stiffness (Pacejka, "Tyre and Vehicle Dynamics"; measured tyre data broadly 0.05-0.15,
// belt construction reducing the ~0.1 brush value). This is EXTERNAL to our formula -- if a
// tyre falls outside it, the patch length / radius (hence the model) is off, not just algebra.
{
  let allInBand = true;
  console.log("\n=== camber-thrust ratio C_Fγ/C_Fα = alpha_gamma/sin(gamma) vs real-radial 0.05-0.15 ===");
  console.log("  car          patch a(cm)  R(cm)   ratio     in band?");
  for (const [name, axle] of [["aventador", 0], ["golf_gti", 0], ["gtr_r35", 2], ["volvo_bus", 2], ["fiat126", 0]]) {
    const v = new Vehicle(0, 0, 0); applyPreset(name, v);
    const c = v.cfg, L = c.cgToFrontAxle + c.cgToRearAxle;
    const load = axle === 0 ? (c.mass * 9.81 * c.cgToRearAxle) / L / 2 : (c.mass * 9.81 * c.cgToFrontAxle) / L / 2;
    const t = v.tyres[axle], rate = t.verticalRate(), s = state(t, load, rate), a = s.patch.length / 2;
    const ratio = slip(t, load, 1 * DEG, rate) / Math.sin(1 * DEG);
    const inBand = ratio >= 0.05 && ratio <= 0.15;
    if (!inBand) allInBand = false;
    console.log(`  ${name.padEnd(11)} ${(a * 100).toFixed(2).padStart(9)}  ${(t.radius * 100).toFixed(1).padStart(5)}   ${ratio.toFixed(4).padStart(6)}   ${inBand ? "yes" : "NO"}`);
  }
  ok(allInBand, `every tyre's camber-thrust ratio lands in the externally-sourced real-radial band 0.05-0.15`);
}

console.log(failed ? "\nFAIL" : "\nOK  derived camber equivalent-slip curve credible (live)");
process.exit(failed ? 1 : 0);
