// Speed-bump physics test + chassis A/B. Drives the vertical load model over the
// real BumpsTerrain height field (the same one the game renders) at a set speed
// and reports what a top-down view CANNOT show: the peak contact-load spike, when
// a wheel leaves the ground, the body heave/pitch, and left/right symmetry. Runs
// the quarter-car chassis against the compliant chassis over the identical bump so
// the difference the new model buys (tyre-spring cushioning + wheel hop) is a
// number, not a vibe.
//
//   node tools/bump-test.mjs        table + PASS/FAIL asserts; exit 1 on failure
//
// Method: a car of the given chassis crosses ONE bump at constant speed, straight
// ahead (ax=ay=0). Per substep we sample the terrain under each wheel's world
// position (front axle meets the crest before the rear -> a real pitch input) and
// step the chassis. This isolates the vertical dynamics: no drivetrain torque, no
// steering -- just the road pushing up through the tyres.

import { Vehicle } from "../src/vehicle.js";
import { makeTerrain } from "../src/terrain.js";
import { PHYSICS_DT } from "../src/config.js";

const H = PHYSICS_DT / 4;
const G = 9.81;

// Static corner weights (what the loads must return to between/after bumps).
function statics(cfg) {
  const L = cfg.cgToFrontAxle + cfg.cgToRearAxle;
  const f = (cfg.mass * G * cfg.cgToRearAxle) / L / 2;
  const r = (cfg.mass * G * cfg.cgToFrontAxle) / L / 2;
  return [f, f, r, r];
}

// Cross bump index `bi` at constant speed V (m/s) on the named chassis. Returns
// the response metrics. The car travels +x (heading 0); the terrain lays its
// bumps along +x from origin, so bump bi is centred at a known x.
function crossBump(chassisName, bi, V) {
  const v = new Vehicle(0, 0, 0);
  v.setChassis(chassisName);
  const terrain = makeTerrain("bumps", { x: 0, y: 0, heading: 0 });
  const bump = terrain.visualBumps[bi];
  const ch = v.chassis;
  const tyreRates = v.tyres.map((t) => t.verticalRate());
  const wpos = v.layout.wheels.map((w) => w.pos); // [px, py] body frame
  const W = statics(v.cfg);
  const staticTotal = W.reduce((a, b) => a + b, 0);

  // Start 4 m before the crest (flat -> the chassis seats level), roll to 4 m past.
  const x0 = bump.cx - 4;
  const xEnd = bump.cx + 4;
  const steps = Math.ceil((xEnd - x0) / (V * H));

  let peakLoad = 0, minLoad = Infinity, maxHeave = 0, maxPitch = 0, maxAsym = 0;
  let airborne = false;
  for (let i = 0; i < steps; i++) {
    const X = x0 + V * H * i; // front-of-car reference travels at V
    const roadZ = wpos.map(([px, py]) => terrain.sample(X + px, py).height);
    const loads = ch.computeLoads(0, 0, H, roadZ, 0, tyreRates);
    for (const l of loads) { peakLoad = Math.max(peakLoad, l); minLoad = Math.min(minLoad, l); }
    if (loads[0] === 0 || loads[1] === 0 || loads[2] === 0 || loads[3] === 0) airborne = true;
    maxAsym = Math.max(maxAsym, Math.abs(loads[0] - loads[1]), Math.abs(loads[2] - loads[3]));
    if (typeof ch.z === "number") maxHeave = Math.max(maxHeave, Math.abs(ch.z));
    maxPitch = Math.max(maxPitch, Math.abs(ch.pitchAngle));
  }
  // Settle check: hold flat road, loads must return to static. The tyre-hop mode
  // is only lightly damped (tyreZeta 0.05), so a tall/fast crossing rings for
  // several seconds -- give it 8 s to drain (the PRECISE static fixed point is
  // locked separately in quarter-oracle; here it's a "did it come back" sanity).
  let settleErr = 0, finalLoads;
  for (let i = 0; i < 480 * 8; i++) finalLoads = ch.computeLoads(0, 0, H, wpos.map(() => 0), 0, tyreRates);
  settleErr = Math.max(...finalLoads.map((l, k) => Math.abs(l - W[k])));

  return {
    H_cm: bump.H * 100,
    peakG: peakLoad / (staticTotal / 4), // peak corner load in "static corners"
    peakLoad, airborne, maxHeave, maxPitch, maxAsym, settleErr,
    finite: [peakLoad, minLoad, maxHeave, maxPitch].every(Number.isFinite),
  };
}

let failed = false;
function assert(name, ok, detail) {
  console.log(`${ok ? "PASS" : "FAIL"} [${name}] ${detail}`);
  if (!ok) failed = true;
}

const V = 11; // ~40 km/h -- a realistic speed-bump crossing
console.log(`\n=== Speed-bump response @ ${V} m/s (${(V * 3.6).toFixed(0)} km/h), per bump height ===`);
console.log("chassis    height   peak(x static)  wheel-lift   heave    pitch    L/R asym");

const rows = {};
for (const chassis of ["compliant", "quarter"]) {
  rows[chassis] = [];
  for (let bi = 0; bi < 4; bi++) {
    const r = crossBump(chassis, bi, V);
    rows[chassis].push(r);
    console.log(
      `${chassis.padEnd(10)} ${String(r.H_cm.toFixed(0) + " cm").padEnd(7)}  ` +
      `${r.peakG.toFixed(2).padStart(6)}          ${(r.airborne ? "YES" : "no").padEnd(5)}      ` +
      `${(r.maxHeave * 1000).toFixed(0).padStart(3)} mm  ${(r.maxPitch * 57.3).toFixed(2).padStart(5)}°  ` +
      `${r.maxAsym.toExponential(1)}`
    );
  }
}

// ---- A/B contrast: what does modelling the tyre + unsprung mass actually add? --
// The tyre spring softens what reaches the BODY, but the CONTACT load becomes more
// DYNAMIC: a stiff tyre (250 kN/m) has to accelerate a real 45 kg wheel up over the
// crest, so the tyre force spikes, then the wheel is flung up and leaves the ground
// on the far side. The compliant model's massless wheel is glued to the road, so it
// can do NEITHER -- it just softly compresses the body spring. That gap IS the point
// of the new chassis: realistic road-load transients and wheel-lift over bumps.
console.log("\n=== A/B: quarter vs compliant contact load over the same bump ===");
for (let bi = 0; bi < 4; bi++) {
  const c = rows.compliant[bi], q = rows.quarter[bi];
  const amp = (q.peakG / c.peakG - 1) * 100;
  console.log(`  ${c.H_cm.toFixed(0)} cm: peak load compliant ${c.peakG.toFixed(2)}x vs quarter ${q.peakG.toFixed(2)}x (+${amp.toFixed(0)}% dynamic), wheel-lift ${c.airborne ? "Y" : "n"}/${q.airborne ? "Y" : "n"}`);
}

// ---- Physics assertions (true for ANY correct run) -----------------------------
console.log("");
const allQ = rows.quarter, allC = rows.compliant;
assert("finite", [...allQ, ...allC].every((r) => r.finite), "every crossing stays finite (no NaN/Inf)");
assert("settle", [...allQ, ...allC].every((r) => r.settleErr < 1e-2),
  `all return to static within ${Math.max(...[...allQ, ...allC].map((r) => r.settleErr)).toExponential(1)} N after the bump (8 s drain)`);
assert("symmetry", [...allQ, ...allC].every((r) => r.maxAsym < 1e-6),
  `straight over a full-width bump is L/R symmetric (max ${Math.max(...[...allQ, ...allC].map((r) => r.maxAsym)).toExponential(1)} N)`);
assert("load-grows-with-height", allQ.every((r, i) => i === 0 || r.peakG >= allQ[i - 1].peakG),
  "peak contact load rises monotonically with bump height (quarter)");
// The unsprung mass + stiff tyre AMPLIFY the dynamic contact load vs a massless
// wheel glued to the road -- the physically correct direction (real dynamic load
// factors over bumps are 2-4x). The compliant model structurally cannot do this.
assert("dynamic-tyre-load", allQ.every((r, i) => r.peakG >= allC[i].peakG - 1e-6),
  "quarter's contact-load spike >= compliant on every height (tyre+unsprung mass make the load dynamic, as real tyres do)");
// Wheel-lift over a bump is reachable on the quarter model and at least as readily
// as on the glued-wheel compliant model -- the door to airtime / grip loss on
// crests that the single-spring chassis can't open.
const qLifts = allQ.filter((r) => r.airborne).length, cLifts = allC.filter((r) => r.airborne).length;
assert("wheel-lift-capability", qLifts >= cLifts && qLifts >= 1,
  `quarter lifts a wheel on ${qLifts}/4 heights vs compliant ${cLifts}/4 @ ${V} m/s (crests throw the real wheel off the ground)`);

process.exit(failed ? 1 : 0);
