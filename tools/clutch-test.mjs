// Clutch pedal-map oracle. The manual clutch is modelled from the real release
// geometry: pressed past the bite point the pressure plate is held CLEAR of the
// disc (an air gap -- the top of the travel transmits nothing), at the bite
// point the plate touches, and clamp force builds progressively over the cushion
// takeup band to the diaphragm spring's full load. This test gates that geometry
// end-to-end on the Ferrari F40 (manual, 1000 Nm clutch -- the car the old map
// stalled at 99% pedal, because capacity started at the very first mm of
// release and a few % already out-muscled the 55 Nm idle governor).
//
//   node tools/clutch-test.mjs      table + PASS/FAIL asserts; exit 1 on failure
//
// Gates:
//   A  capacity curve: zero through the free travel (air gap), monotone rise
//      across the takeup band, full clamp before the pedal is fully released
//   B  the reported bug: held at 95% pressed, in 1st at idle, the engine must
//      keep idling (the old map stalled it here)
//   C  a normal slipped launch (throttle + gradual release) pulls away cleanly
//   D  a clutch dump at idle still STALLS -- the manual's stallable seam is real
//   E  reverse launch mirrors forward (full drive cycle, not just throttle-held)

import { Vehicle } from "../src/vehicle.js";
import { PHYSICS_DT } from "../src/config.js";
import { applyPreset } from "../src/presets.js";

const C = (o = {}) => ({ throttle: 0, brake: 0, steer: 0, steerDeg: 0, ebrake: false, clutch: 0, shiftUp: false, shiftDown: false, ...o });

let fail = 0;
const gate = (name, ok, detail) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
  if (!ok) fail = 1;
};

// F40 at a standstill, engine idling, clutch held down, 1st slotted via the H-gate.
function f40InGear(g = 1) {
  const v = new Vehicle(0, 0, 0);
  applyPreset("f40", v);
  for (let f = 0; f < 80; f++) v.update(PHYSICS_DT, C({ clutch: 1, gear: g }));
  return v;
}

const run = (v, frames, controlsAt) => {
  for (let f = 0; f < frames; f++) v.update(PHYSICS_DT, C(controlsAt(f)));
};
const secs = (s) => Math.round(s / PHYSICS_DT);

// ---- Gate A: the pedal -> capacity curve --------------------------------------
// Hold the pedal at each position (in 1st, at rest) and read the settled
// engagement. Free travel above the bite point, monotone takeup, full clamp
// below the band. (The engine may legitimately droop or die at part-engagement
// with no throttle -- the mapping itself is what's under test.)
console.log("pedal  engagement   regime");
const curve = [];
for (const p of [1.0, 0.9, 0.7, 0.55, 0.45, 0.35, 0.25, 0.1, 0.0]) {
  const v = f40InGear();
  run(v, secs(2), () => ({ clutch: p, gear: 1 }));
  curve.push({ p, e: v.clutchEngagement });
  const r = 1 - p;
  const regime = r < v.cfg.clutchBite ? "free travel" : r < v.cfg.clutchBite + v.cfg.clutchTakeup ? "takeup band" : "full clamp";
  console.log(`${p.toFixed(2).padStart(5)}  ${v.clutchEngagement.toFixed(3).padStart(10)}   ${regime}`);
}
const at = (p) => curve.find((c) => c.p === p).e;
gate("A1 air gap: fully pressed transmits nothing", at(1.0) === 0);
gate("A2 free travel: whole top half of travel transmits nothing", at(0.9) === 0 && at(0.7) === 0 && at(0.55) === 0);
gate("A3 takeup: partial clamp inside the cushion band", at(0.45) > 0.02 && at(0.45) < 0.5 && at(0.35) > at(0.45) && at(0.35) < 1);
gate("A4 full clamp before the pedal is fully released", at(0.25) === 1 && at(0.0) === 1);
gate("A5 monotone: capacity never falls as the pedal comes up",
  curve.every((c, i) => i === 0 || c.e >= curve[i - 1].e - 1e-12));

// ---- Gate B: the reported bug -- 95% pressed must NOT stall the engine --------
{
  const v = f40InGear();
  run(v, secs(5), () => ({ clutch: 0.95, gear: 1 }));
  const rpm = v.powerplant.rpm;
  gate("B  95% pressed, in 1st at idle: engine keeps idling, car stays put",
    v.powerplant.running && rpm > 0.85 * v.cfg.idleRpm && Math.abs(v.localVx) < 0.05,
    `rpm=${rpm.toFixed(0)} v=${v.localVx.toFixed(3)} m/s running=${v.powerplant.running}`);
}

// ---- Gate C: slipped launch -- throttle + gradual release pulls away ----------
{
  const v = f40InGear();
  const T = secs(6);
  run(v, T, (f) => ({ throttle: 0.5, gear: 1, clutch: Math.max(0, 1 - (f * PHYSICS_DT) / 2.5) }));
  gate("C  slipped launch (50% throttle, 2.5 s release): pulls away, no stall",
    v.powerplant.running && v.localVx > 5 && Number.isFinite(v.localVx) && Number.isFinite(v.powerplant.rpm),
    `v=${v.localVx.toFixed(1)} m/s rpm=${v.powerplant.rpm.toFixed(0)}`);
}

// ---- Gate D: clutch dump at idle still stalls (the manual stays stallable) ----
{
  const v = f40InGear();
  run(v, secs(3), () => ({ clutch: 0, gear: 1 }));
  gate("D  clutch dumped at idle, no throttle: the engine stalls",
    !v.powerplant.running && Math.abs(v.localVx) < 1.5,
    `running=${v.powerplant.running} v=${v.localVx.toFixed(2)} m/s`);
}

// ---- Gate E: reverse launch mirrors forward -----------------------------------
{
  const v = f40InGear(-1);
  run(v, secs(6), (f) => ({ throttle: 0.5, gear: -1, clutch: Math.max(0, 1 - (f * PHYSICS_DT) / 2.5) }));
  gate("E  reverse launch: backs up cleanly under the same clutch work",
    v.powerplant.running && v.localVx < -2,
    `v=${v.localVx.toFixed(1)} m/s rpm=${v.powerplant.rpm.toFixed(0)}`);
}

process.exit(fail);
