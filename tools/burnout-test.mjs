// Burnout / open-diff oracle. A rear-wheel-drive car floored from a standstill
// while cornering (a steering seed -- any real burnout has an asymmetry: road
// crown, steering, weight bias). What a differential model must show:
//
//   OPEN diff (0% lock): both rears light up together at launch, then as the
//     corner's weight transfer unloads the inner wheel it SPINS AWAY while the
//     loaded outer wheel hangs back -- the split grows. "Both spin, then one
//     takes over" -- the real transient of an open diff.
//   SPOOL  (100% lock): the two rears stay locked together whatever the load
//     asymmetry -- the split never opens up.
//
// This is the physics the reflected-inertia fix restores. With the flywheel
// welded onto each wheel (the old bug) the difference mode was ~14x too heavy, so
// an open diff behaved like a spool and both rears turned in lockstep whatever the
// LSD setting -- the control was effectively inert.
//
//   node tools/burnout-test.mjs
import { Vehicle } from "../src/vehicle.js";
import { PHYSICS_DT } from "../src/config.js";
import { applyPreset } from "../src/presets.js";

const C = (o = {}) => ({ throttle: 0, brake: 0, steerDeg: 0, ebrake: false, clutch: false, shiftUp: false, shiftDown: false, ...o });
let pass = 0, fail = 0;
const ok = (name, cond, extra = "") => { (cond ? pass++ : fail++); console.log(`${cond ? "PASS" : "FAIL"}  ${name}${extra ? "  " + extra : ""}`); };

// WOT launch with a steady cornering seed. Rear wheels are indices 2 (L), 3 (R).
function burnout(lock, preload, frames = 400) {
  const v = new Vehicle(0, 0, 0);
  applyPreset("mustang_gt", v); // RWD (the active car)
  v.cfg.rearDiffLock = lock;
  v.cfg.rearDiffPreload = preload;
  const steerDeg = 0.6 * ((v.cfg.maxSteer * 180) / Math.PI) * v.cfg.steeringRatio;
  const h = [];
  for (let f = 0; f < frames; f++) {
    v.update(PHYSICS_DT, C({ throttle: 1, steerDeg }));
    h.push([v.wheels[2].omega, v.wheels[3].omega]);
  }
  return h;
}
const split = (row) => Math.abs(row[0] - row[1]);
const lit = (row, thr = 4) => row[0] > thr && row[1] > thr; // both rears clearly spinning

const open = burnout(0, 0);
const spool = burnout(1, 0);
const earlyOpen = split(open[40]);  // ~launch: both up, barely split
const lateOpen = split(open[380]);  // corner loaded up: one has taken over
const lateSpool = split(spool[380]);

// 1. Open diff: both rears light up at launch (a symmetric surface genuinely
//    lights up both -- the peel is not instant).
ok("open: both rears light up at launch", lit(open[40]) && lit(open[60]),
  `f40 L,R = ${open[40].map((x) => x.toFixed(1))}`);

// 2. Open diff: the split GROWS as the corner unloads the inner wheel (one takes over).
ok("open: wheels diverge as load transfers (one takes over)", lateOpen > 4 * earlyOpen + 3,
  `split ${earlyOpen.toFixed(1)} -> ${lateOpen.toFixed(1)} rad/s`);

// 3. Spool: the rears stay locked together despite the same load asymmetry.
ok("spool: rears stay locked together", lateSpool < 2, `end split ${lateSpool.toFixed(2)} rad/s`);

// 4. The LSD control is LIVE: open splits many times wider than a spool (under the
//    old bug these were indistinguishable -- both welded by the phantom inertia).
ok("LSD lock actually governs the split", lateOpen > 5 * lateSpool + 3,
  `open ${lateOpen.toFixed(1)} vs spool ${lateSpool.toFixed(1)}`);

// 5. No NaN anywhere.
ok("all wheel speeds finite", [...open, ...spool].every(([l, r]) => Number.isFinite(l) && Number.isFinite(r)));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
