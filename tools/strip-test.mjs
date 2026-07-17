// Width-strip normal-load solver test + deliverables. The solver is now ACTIVE (it drives
// the camber capacity ratio via camberCapacityRatio). Verifies the Winkler
// active-set solve (conservation, zero-camber uniformity, +/-camber mirror, shoulder
// lift, load-dependent lift, dual conservation, no NaN) and prints the tables Codex
// asked for before the air/structure decomposition decision: strip loads for a car /
// wide-supercar / bus tyre, shoulder-lift angles vs load, conservation + mirror error,
// and a sensitivity sweep over 25/50/75/100% of structural carcass stiffness.

import { Tyre } from "../src/tyre.js";
import { Vehicle } from "../src/vehicle.js";
import { applyPreset } from "../src/presets.js";

const DEG = Math.PI / 180;
const STRIP_COUNT_LOCAL = 7; // matches tyre.js STRIP_COUNT
let failed = false;
const ok = (cond, msg) => { console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`); if (!cond) failed = true; };

// A tyre + its derived total vertical rate for a preset axle (front=0, rear=2).
function rig(name, axle = 0) {
  const v = new Vehicle(0, 0, 0); applyPreset(name, v);
  const c = v.cfg, L = c.cgToFrontAxle + c.cgToRearAxle;
  const load = axle === 0 ? (c.mass * 9.81 * c.cgToRearAxle) / L / 2 : (c.mass * 9.81 * c.cgToFrontAxle) / L / 2;
  const tyre = v.tyres[axle], rate = tyre.verticalRate();
  tyre._stripTestRate = rate;
  return { tyre, rate, load };
}
const strips = (tyre, args, rate = tyre._stripTestRate ?? 250e3) => {
  const geometry = tyre.radiusGeometry(args.load, rate);
  const patch = tyre.brushContactPatch(args.load, geometry);
  return tyre.normalStrips({ ...args, patch });
};

// ---- Tests ----------------------------------------------------------------------
{
  const { tyre, rate, load } = rig("golf_gti");
  // 1) conservation, 5) no negative, 2) uniform at zero camber
  const s0 = strips(tyre, { load, camber: 0 }, rate);
  const consErr = Math.abs(s0.totalLoad - load);
  const uniform = s0.strips.every((s) => Math.abs(s.load - s0.strips[0].load) < 1e-6);
  ok(consErr < 1e-6 && uniform && s0.strips.every((s) => s.load >= 0),
    `zero camber: ΣFz=${s0.totalLoad.toFixed(2)} N (err ${consErr.toExponential(1)}), all strips equal, none negative`);

  // 3) +/-camber mirror exactly
  const sp = strips(tyre, { load, camber: 4 * DEG });
  const sm = strips(tyre, { load, camber: -4 * DEG });
  let mErr = 0; for (let k = 0; k < sp.strips.length; k++) mErr = Math.max(mErr, Math.abs(sp.strips[k].load - sm.strips[sp.strips.length - 1 - k].load));
  ok(mErr < 1e-9, `+/-4deg camber mirror to ${mErr.toExponential(1)} N`);

  // 4) increasing camber unloads a shoulder; 6) continuously (monotone loadedWidth)
  let prevW = Infinity, monotone = true, everLifted = false;
  for (let g = 0; g <= 40; g++) {
    const s = strips(tyre, { load, camber: g * DEG });
    if (s.loadedWidth > prevW + 1e-9) monotone = false;
    if (s.strips.some((x) => x.load === 0)) everLifted = true;
    if (Math.abs(s.totalLoad - load) > 1e-6) failed = true; // conservation across the sweep
    prevW = s.loadedWidth;
  }
  ok(monotone && everLifted, `camber 0->40deg: loaded width monotonically shrinks and a shoulder lifts (softer carcass rate lifts later), load conserved throughout`);
}

// 6b) a LIFTED strip reports zero contact area + zero pressure (nominalArea kept separate),
//     so downstream pressure/capacity code can't treat a lifted cell as real contact. (Stage 12: the
//     belt-model reference patch is narrower, so a shoulder lifts at a larger camber than before --
//     the tilt moment arm is smaller. 45deg here where 30deg sufficed with the old full-width patch.)
{
  const { tyre, rate, load } = rig("golf_gti");
  const s = strips(tyre, { load, camber: 45 * DEG });
  const lifted = s.strips.filter((x) => x.load === 0);
  const contradictory = lifted.some((x) => x.area !== 0 || x.pressure !== 0);
  const nominalKept = s.strips.every((x) => x.nominalArea > 0);
  ok(lifted.length > 0 && !contradictory && nominalKept,
    `lifted strips (${lifted.length}) report area 0 + pressure 0, nominalArea retained (no contradictory geometry)`);
}

// 7) load-dependent shoulder lift: lighter load lifts a shoulder at a smaller camber
{
  const { tyre, rate } = rig("golf_gti");
  const liftAngle = (load) => { for (let g = 1; g <= 60; g++) { const s = strips(tyre, { load, camber: g * DEG }); if (s.strips.some((x) => x.load === 0)) return g; } return 99; };
  const light = liftAngle(1500), heavy = liftAngle(6000);
  ok(light < heavy, `shoulder lift is load-dependent: light 1500 N lifts at ${light}deg < heavy 6000 N at ${heavy}deg`);
}

// 8) dual tyres conserve the FULL corner load (count 2: per-tyre total * count = corner)
{
  const { tyre, rate, load } = rig("volvo_bus", 2); // bus rear = dual
  const s = strips(tyre, { load, camber: 3 * DEG });
  ok(tyre.tyreCount === 2 && Math.abs(s.totalLoad * tyre.tyreCount - load) < 1e-6,
    `bus rear dual: per-tyre ΣFz ${s.totalLoad.toFixed(0)} N x2 = ${(s.totalLoad * 2).toFixed(0)} = corner ${load.toFixed(0)} N`);
}

// 8b) DUAL zero-camber equivalence: the per-strip integral (x tyreCount) reproduces the
//     corrected dual-aware gripAt aggregate at zero camber -- the Stage-2 no-op, now true
//     for duals too (gripAt divides the corner load by tyreCount).
{
  const { tyre, rate, load } = rig("volvo_bus", 2);
  const s = strips(tyre, { load, camber: 0 });
  const K = s.strips.length;
  const stripCorner = tyre.tyreCount * s.strips.reduce((a, x) => a + tyre._capAt(x.load, tyre.ratedLoad / K), 0);
  const aggregate = tyre.capacityAt(load); // dual-aware force capacity
  ok(tyre.tyreCount === 2 && Math.abs(stripCorner - aggregate) < 1e-6,
    `bus dual γ=0: strip capacity ${stripCorner.toFixed(0)} == gripAt aggregate ${aggregate.toFixed(0)} N (Stage-2 no-op holds for duals)`);
}

// 9) zero / near-zero load -> no NaN
{
  const t = new Tyre("sport", 0.32);
  const z = strips(t, { load: 0, camber: 5 * DEG });
  const tiny = strips(t, { load: 0.5, camber: 5 * DEG });
  const finite = z.strips.every((s) => Number.isFinite(s.load)) && Number.isFinite(z.centreOfPressure) && tiny.strips.every((s) => Number.isFinite(s.load));
  ok(finite && z.totalLoad === 0, `zero/tiny load -> zeros, all finite (no NaN)`);
}

// ---- Deliverables ---------------------------------------------------------------
console.log("\n=== strip loads (N) at 3deg camber, static corner load ===");
for (const [name, axle, tag] of [["golf_gti", 0, "car front"], ["aventador", 2, "supercar rear 335"], ["volvo_bus", 2, "bus rear (dual, per-tyre)"]]) {
  const { tyre, rate, load } = rig(name, axle);
  const s = strips(tyre, { load, camber: 3 * DEG });
  console.log(`${tag.padEnd(26)} load ${(load / tyre.tyreCount).toFixed(0).padStart(6)} N  strips [${s.strips.map((x) => x.load.toFixed(0).padStart(5)).join(" ")}]  CoP ${(s.centreOfPressure * 1000).toFixed(1)} mm`);
}

console.log("\n=== shoulder-lift camber angle vs load (golf_gti front tyre) ===");
{
  const { tyre, rate } = rig("golf_gti");
  for (const [tag, load] of [["light", 1500], ["nominal", 4000], ["heavy", 7000]]) {
    let ang = 99; for (let g = 1; g <= 400; g++) { const s = strips(tyre, { load, camber: g * 0.1 * DEG }); if (s.strips.some((x) => x.load === 0)) { ang = g * 0.1; break; } }
    console.log(`${tag.padEnd(8)} ${load.toString().padStart(5)} N -> first shoulder lifts at ${ang.toFixed(1)} deg`);
  }
}

console.log("\n=== conservation + mirror error (worst over 0-20deg, three tyres) ===");
{
  let cons = 0, mir = 0;
  for (const [name, axle] of [["golf_gti", 0], ["aventador", 2], ["volvo_bus", 2]]) {
    const { tyre, rate, load } = rig(name, axle);
    for (let g = 0; g <= 20; g++) {
      const sp = strips(tyre, { load, camber: g * DEG });
      const sm = strips(tyre, { load, camber: -g * DEG });
      cons = Math.max(cons, Math.abs(sp.totalLoad - load / tyre.tyreCount));
      for (let k = 0; k < sp.strips.length; k++) mir = Math.max(mir, Math.abs(sp.strips[k].load - sm.strips[sp.strips.length - 1 - k].load));
    }
  }
  console.log(`worst conservation error ${cons.toExponential(2)} N ; worst mirror error ${mir.toExponential(2)} N`);
}

console.log("\n=== SENSITIVITY: camber-grip capacityRatio vs (camber x carcass stiffness fraction) ===");
console.log("  golf_gti front; ratio uses the shipped concave power-law kernel; f scales carcassVerticalRate");
console.log("  1.0000 = no camber grip loss.  f-spread = how much the carcass structural rate matters THERE.");
{
  const { tyre, load } = rig("golf_gti");
  const K = STRIP_COUNT_LOCAL, ratedStrip = tyre.ratedLoad / K;
  const denom = K * tyre._capAt(load / tyre.tyreCount / K, ratedStrip); // uniform-load capacity (per tyre)
  const fset = [0.25, 0.5, 0.75, 1.0];
  console.log(`  camber |  ${fset.map((f) => `f=${(f * 100).toFixed(0)}%`.padStart(9)).join("  ")}   | f-spread`);
  for (const gdeg of [2, 4, 6, 8, 10, 12]) {
    const ratios = fset.map((f) => {
      const s = strips(tyre, { load, camber: gdeg * DEG, stiffnessScale: f }); // re-solve per fraction
      return s.strips.reduce((a, x) => a + tyre._capAt(x.load, ratedStrip), 0) / denom;
    });
    const spread = Math.max(...ratios) - Math.min(...ratios);
    console.log(`  ${gdeg.toString().padStart(4)}deg |  ${ratios.map((r) => r.toFixed(4).padStart(9)).join("  ")}   | ${(spread * 100).toFixed(2)}%`);
  }
}

console.log(failed ? "\nFAIL" : "\nOK  width-strip normal-load solver sane");
process.exit(failed ? 1 : 0);
