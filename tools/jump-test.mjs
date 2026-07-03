// The canonical jump: drive the quarter chassis off the launch ramp at design
// speed and gate the whole flight loop -- launch, ballistic arc, in-air attitude,
// wheel-first touchdown, no crash-reset. This is the panel's hard gate: at the
// shipped geometry and 20 m/s the car must land ON ITS WHEELS inside the model's
// small-angle validity band, with the crash boundary never firing. Plus the
// rally-control contrast: throttle held in the air lands nose-HIGHER than
// coasting, brake lands nose-LOWER (the wheel-spin reaction at work).
//
//   node tools/jump-test.mjs        exit 1 on any failed gate

import { Vehicle } from "../src/vehicle.js";
import { RampTerrain } from "../src/terrain.js";
import { PHYSICS_DT } from "../src/config.js";

const G = 9.81;
let failed = false;
function check(name, ok, detail) {
  console.log(`${ok ? "PASS" : "FAIL"} [${name}] ${detail}`);
  if (!ok) failed = true;
}
const C = (o = {}) => ({ throttle: 0, brake: 0, steer: 0, ebrake: false, clutch: false, shiftUp: false, shiftDown: false, ...o });

// Launch the car at the ramp at speed V with a given in-air pedal policy.
function jump(V, airControls, label) {
  const v = new Vehicle(0, 0, 0);
  v.setChassis("quarter");
  v.setTerrain("ramp"); // laid ahead of the origin pose, +x
  // Arrive at the ramp AT SPEED: inject the approach state (rolling wheels,
  // matched velocity) instead of simulating a kilometre of runway.
  v.vx = V; v.localVx = V;
  for (const w of v.wheels) w.omega = V / w.radius;
  let airT = 0, apex = 0, wasAir = false, touchdownPitch = null, crashed = false;
  let fourDown = null, tdAt = null;
  const T = 8 / PHYSICS_DT;
  for (let f = 0; f < T; f++) {
    const air = v.wheels.every((w) => w.load === 0);
    v.update(PHYSICS_DT, air ? airControls : C({ throttle: 0.4 })); // hold speed to the lip
    if (v.chassis.domainExceeded) crashed = true;
    const airNow = v.wheels.every((w) => w.load === 0);
    if (airNow) {
      airT += PHYSICS_DT;
      apex = Math.max(apex, v.chassis.heightAboveGround);
    }
    if (wasAir && !airNow && touchdownPitch === null) {
      touchdownPitch = v.pitchAngle;
      tdAt = f;
    }
    if (tdAt !== null && fourDown === null && v.wheels.every((w) => w.load > 0)) {
      fourDown = (f - tdAt) * PHYSICS_DT;
    }
    wasAir = airNow;
  }
  return { airT, apex, touchdownPitch, fourDown, crashed, label };
}

const coast = jump(20, C(), "coast");
const gasOn = jump(20, C({ throttle: 1 }), "throttle-held");
const brake = jump(20, C({ brake: 1 }), "brake-held");

console.log("\n=== Canonical jump @ 20 m/s off the 0.7 m / 8-deg ramp ===");
for (const r of [coast, gasOn, brake]) {
  console.log(`  ${r.label.padEnd(14)} air ${r.airT.toFixed(2)} s, apex ${(r.apex * 100).toFixed(0)} cm, ` +
    `touchdown pitch ${(r.touchdownPitch * 57.3).toFixed(1)} deg, 4 wheels in ${r.fourDown === null ? "never" : r.fourDown.toFixed(2) + " s"}, crashed=${r.crashed}`);
}
console.log("");

check("jump-happens", coast.airT > 0.4 && coast.apex > 0.3,
  `coast: airborne ${coast.airT.toFixed(2)} s (>0.4), apex ${(coast.apex * 100).toFixed(0)} cm (>30)`);
check("lands-on-wheels", Math.abs(coast.touchdownPitch) < 0.35 && coast.fourDown !== null && coast.fourDown < 0.6,
  `coast touchdown pitch ${(coast.touchdownPitch * 57.3).toFixed(1)} deg (|.|<20), all four wheels down ${coast.fourDown?.toFixed(2)} s after first contact`);
check("no-crash-canonical", !coast.crashed && !gasOn.crashed && !brake.crashed,
  `crash boundary silent through all three jumps (coast/throttle/brake)`);
check("throttle-nose-up", gasOn.touchdownPitch > coast.touchdownPitch + 0.01,
  `throttle in air lands ${((gasOn.touchdownPitch - coast.touchdownPitch) * 57.3).toFixed(1)} deg nose-higher than coasting (wheel-spin reaction)`);
check("brake-nose-down", brake.touchdownPitch < coast.touchdownPitch - 0.01,
  `brake in air lands ${((coast.touchdownPitch - brake.touchdownPitch) * 57.3).toFixed(1)} deg nose-lower than coasting`);

// Ballistic arc check on the SYSTEM CG (the body alone is NOT ballistic during
// the droop transient): during coast flight the CG must fall at exactly g.
{
  const v = new Vehicle(0, 0, 0);
  v.setChassis("quarter");
  v.setTerrain("ramp");
  v.vx = 20; v.localVx = 20;
  for (const w of v.wheels) w.omega = 20 / w.radius;
  const ch = v.chassis;
  const mus = v.cfg.unsprungMass, m = v.cfg.mass, ms = m - 4 * mus;
  const zCG = () => (ms * ch.z + mus * ch.zw.reduce((a, b) => a + b, 0)) / (ms + 4 * mus);
  let samples = [];
  for (let f = 0; f < 8 / PHYSICS_DT; f++) {
    const air = v.wheels.every((w) => w.load === 0);
    v.update(PHYSICS_DT, C());
    if (air && v.wheels.every((w) => w.load === 0)) samples.push(zCG());
    else if (samples.length > 10) break;
    else samples = [];
  }
  // fit accel from the CG trajectory: z'' via second differences
  let worst = 0;
  for (let i = 1; i < samples.length - 1; i++) {
    const a = (samples[i + 1] - 2 * samples[i] + samples[i - 1]) / (PHYSICS_DT * PHYSICS_DT);
    worst = Math.max(worst, Math.abs(a + G));
  }
  check("cg-ballistic", samples.length > 30 && worst < 0.05,
    `system CG falls at g during flight: worst |accel+g| = ${worst.toExponential(1)} m/s^2 over ${samples.length} frames`);
}

// The ramp profile must be C1 everywhere EXCEPT the launch lip -- the base of the
// back face was a concave slope KINK that bombed the tyre with a V-scaling load
// spike (a math discontinuity, not real physics) when crossed. Assert the only
// slope discontinuity is the convex lip (where tyres unload = the launch, which
// never bombs), and that a low-speed reverse crossing of the back-face base is
// bounded (no artifact spike).
{
  const t = new RampTerrain({ x: 0, y: 0, heading: 0 });
  let maxJump = 0, jumpAt = 0, prev = null, prevH = null, maxStep = 0;
  for (let s = t.sBase - 1; s < t.sBottom + 1; s += 0.01) {
    const [hgt, g] = t._profile(s);
    if (prev !== null) {
      const j = Math.abs(g - prev); if (j > maxJump) { maxJump = j; jumpAt = s; }
      // A height STEP hides from the reported-slope sweep (both sides can report
      // matching slopes across a discontinuity) -- finite-difference the height
      // and bound it by the steepest reported slope over the sample distance.
      maxStep = Math.max(maxStep, Math.abs(hgt - prevH) - Math.max(Math.abs(g), Math.abs(prev)) * 0.011);
    }
    prev = g; prevH = hgt;
  }
  const onlyLip = Math.abs(jumpAt - t.sLip) < 0.05;
  check("ramp-c1-except-lip", onlyLip && maxStep <= 0,
    `only slope discontinuity is the launch lip at s=${t.sLip.toFixed(2)} (max slope jump ${maxJump.toFixed(2)} at s=${jumpAt.toFixed(2)}); no height step anywhere (worst excess ${maxStep.toExponential(1)} m)`);

  // Low-speed reverse into the back-face base: bounded, no artifact spike.
  const stat = 1300 * G / 4;
  const revPeak = (V) => {
    const v = new Vehicle(0, 0, 0); v.setChassis("quarter"); v.terrain = t;
    v.x = t.sBottom + 3; v.heading = Math.PI; v.vx = -V; v.localVx = V;
    for (const w of v.wheels) w.omega = V / w.radius;
    let peak = 0;
    for (let f = 0; f < 480; f++) { v.update(PHYSICS_DT, C({ throttle: 0.2 })); for (const w of v.wheels) peak = Math.max(peak, w.load); if (v.x < t.sBottom - 1) break; }
    return peak / stat;
  };
  const p5 = revPeak(5);
  check("ramp-backface-base-sane", p5 < 6,
    `reverse into the back-face base at 5 m/s peaks ${p5.toFixed(1)}x static (< 6x -- the concave-kink artifact is gone; a fast reverse into the steep face is real physics the crash boundary catches)`);
}

process.exit(failed ? 1 : 0);
