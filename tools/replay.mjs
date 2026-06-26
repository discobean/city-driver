// Replay-trace golden oracle. Drives a fresh Vehicle through a FIXED input
// sequence that exercises every physics seam (launch + wheelspin, hard brake to
// stop, left corner, right corner, handbrake flick) and dumps the full state
// trace. The integrator is deterministic (fixed 1/120 step, 4 substeps, no
// Math.random / Date), so the trace reproduces itself bit-for-bit -- that is what
// makes it a byte-identity oracle for refactors.
//
//   node tools/replay.mjs           write golden.json if absent, else compare (=== )
//   node tools/replay.mjs --write   force re-baseline (after an INTENTIONAL change)
//
// Comparison is strict string equality on round-trip-exact JSON (JSON number
// serialisation is the shortest string that round-trips, so identical doubles ->
// identical bytes; a single-ULP drift shows up). On mismatch it prints the first
// differing frame/field. Exit code 1 on FAIL so it can gate a build.

import { Vehicle } from "../src/vehicle.js";
import { PHYSICS_DT } from "../src/config.js";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const GOLDEN = join(dirname(fileURLToPath(import.meta.url)), "golden.json");
const FRAMES = 600;

const C = (o = {}) => ({ throttle: 0, brake: 0, steer: 0, ebrake: false, clutch: false, shiftUp: false, shiftDown: false, ...o });

// Fixed control script -- a pure function of the frame index. Each phase drives a
// distinct regime so the trace covers longitudinal slip, lockup, lateral slip,
// weight transfer / chassis roll, and rear grip loss.
function controlsAt(f) {
  if (f < 200) return C({ throttle: 1 });                  // launch + wheelspin, auto-upshifts
  if (f < 280) return C({ brake: 1 });                     // hard brake to a stop
  if (f < 400) return C({ throttle: 0.55, steer: 0.6 });   // left corner
  if (f < 520) return C({ throttle: 0.55, steer: -0.6 });  // right corner (transition)
  return C({ throttle: 0.4, steer: 0.5, ebrake: true });   // handbrake flick / drift
}

function runTrace() {
  const v = new Vehicle(0, 0, 0);
  const trace = [];
  for (let f = 0; f < FRAMES; f++) {
    v.update(PHYSICS_DT, controlsAt(f));
    // body state + every wheel's [load, omega, slipAngle, slipRatio]
    const wheels = v.wheels.map((w) => [w.load, w.omega, w.slipAngle, w.slipRatio]);
    trace.push([v.x, v.y, v.heading, v.yawRate, wheels]);
  }
  return trace;
}

// Refuse to bake a non-finite value into a golden -- that would mean HEAD is broken.
function firstNonFinite(trace) {
  for (let f = 0; f < trace.length; f++) {
    for (let k = 0; k < 4; k++) if (!Number.isFinite(trace[f][k])) return `frame ${f} body[${k}]`;
    const ws = trace[f][4];
    for (let i = 0; i < ws.length; i++) for (let k = 0; k < 4; k++)
      if (!Number.isFinite(ws[i][k])) return `frame ${f} wheel ${i}[${k}]`;
  }
  return null;
}

const trace = runTrace();
const json = JSON.stringify(trace);
const forceWrite = process.argv.includes("--write");

if (!existsSync(GOLDEN) || forceWrite) {
  const bad = firstNonFinite(trace);
  if (bad) {
    console.error(`REFUSING to write golden: non-finite value at ${bad}`);
    process.exit(1);
  }
  writeFileSync(GOLDEN, json);
  console.log(`WROTE golden (${FRAMES} frames, ${json.length} bytes)`);
  process.exit(0);
}

const golden = readFileSync(GOLDEN, "utf8");
if (golden === json) {
  console.log(`PASS — bit-identical (${FRAMES} frames)`);
  process.exit(0);
}

// Locate the first divergence for a useful message.
const g = JSON.parse(golden);
const bodyLabel = ["x", "y", "heading", "yawRate"];
const wheelLabel = ["load", "omega", "slipAngle", "slipRatio"];
if (g.length !== trace.length) {
  console.error(`FAIL — frame count ${trace.length} vs golden ${g.length}`);
  process.exit(1);
}
for (let f = 0; f < FRAMES; f++) {
  for (let k = 0; k < 4; k++) {
    if (g[f][k] !== trace[f][k]) {
      console.error(`FAIL frame ${f} body.${bodyLabel[k]}: golden=${g[f][k]} actual=${trace[f][k]}`);
      process.exit(1);
    }
  }
  const gw = g[f][4], tw = trace[f][4];
  if (gw.length !== tw.length) {
    console.error(`FAIL frame ${f} — wheel count ${tw.length} vs golden ${gw.length}`);
    process.exit(1);
  }
  for (let i = 0; i < gw.length; i++) for (let k = 0; k < 4; k++) {
    if (gw[i][k] !== tw[i][k]) {
      console.error(`FAIL frame ${f} wheel ${i} ${wheelLabel[k]}: golden=${gw[i][k]} actual=${tw[i][k]}`);
      process.exit(1);
    }
  }
}
console.error("FAIL — traces differ but no scalar diff found (structure?)");
process.exit(1);
