// Oracle for the honest skid-mark signal (w.slidePower = |F|*Vs while sliding).
// Gates:
//  1. air-no-marks: full-throttle ramp jump -- while ALL wheels are airborne the
//     old trigger (slipSpeed > 2 m/s) fires, but slidePower stays exactly 0.
//  2. lockup-marks: e-brake at 20 m/s -- locked rears dissipate hard (marks).
//  3. grip-no-marks: steady straight cruise -- zero deposition while gripping.
//  4. burnout-marks: standing full-throttle launch -- spinning driven wheels mark.
//  5. landing-chirp: touchdown after the jump deposits briefly (real chirp).
import { Vehicle } from "../src/vehicle.js";
import { PHYSICS_DT } from "../src/config.js";
import { applyPreset } from "../src/presets.js";

let failed = false;
const check = (name, ok, detail) => {
  console.log(`${ok ? "PASS" : "FAIL"} [${name}] ${detail}`);
  if (!ok) failed = true;
};
const C = (o = {}) => ({ throttle: 0, brake: 0, steer: 0, ebrake: false, clutch: false, shiftUp: false, shiftDown: false, ...o });
const N0 = (v) => (v.cfg.mass * 9.81) / 4;
const ss = (v, i) => v.wheels[i].slidePower / N0(v); // load-weighted slide speed (m/s), the renderer's signal
const MIN = 2.0; // SKID_MIN_SLIP in main.js

// ---- 1 & 5: the user's bug -- 100+ km/h style jump with throttle held -------
{
  const v = new Vehicle(0, 0, 0);
  v.setChassis("quarter");
  v.setTerrain("ramp");
  v.vx = 20; v.localVx = 20;
  for (const w of v.wheels) w.omega = 20 / w.radius;
  let airFrames = 0, maxAirSlipSpeed = 0, maxAirDeposit = 0, oldTriggerAirFrames = 0;
  let sawAir = false, chirp = 0;
  for (let f = 0; f < 6 / PHYSICS_DT; f++) {
    const air = v.wheels.every((w) => w.load === 0);
    v.update(PHYSICS_DT, C({ throttle: air ? 1 : 0.4 }));
    if (v.wheels.every((w) => w.load === 0)) {
      sawAir = true;
      airFrames++;
      for (let i = 0; i < 4; i++) {
        maxAirSlipSpeed = Math.max(maxAirSlipSpeed, v.wheels[i].slipSpeed);
        maxAirDeposit = Math.max(maxAirDeposit, ss(v, i));
        if (v.wheels[i].slipSpeed > MIN) oldTriggerAirFrames++;
      }
    } else if (sawAir && f * PHYSICS_DT < 6) {
      for (let i = 0; i < 4; i++) chirp = Math.max(chirp, ss(v, i));
    }
  }
  check("air-old-trigger-fired", airFrames > 30 && oldTriggerAirFrames > 0,
    `airborne ${airFrames} frames; old slipSpeed>2 trigger would have marked on ${oldTriggerAirFrames} wheel-frames (peak slip ${maxAirSlipSpeed.toFixed(1)} m/s)`);
  check("air-no-marks", maxAirDeposit === 0,
    `airborne deposition signal peaks at ${maxAirDeposit} (must be exactly 0)`);
  check("landing-chirp", chirp > MIN,
    `touchdown deposits: peak load-weighted slide ${chirp.toFixed(1)} m/s (> ${MIN} -> visible chirp)`);
}

// ---- 2: e-brake lockup at speed --------------------------------------------
{
  const v = new Vehicle(0, 0, 0);
  v.setChassis("quarter");
  v.vx = 20; v.localVx = 20;
  for (const w of v.wheels) w.omega = 20 / w.radius;
  let rearPeak = 0;
  for (let f = 0; f < 2 / PHYSICS_DT; f++) {
    v.update(PHYSICS_DT, C({ ebrake: true }));
    rearPeak = Math.max(rearPeak, ss(v, 2), ss(v, 3));
  }
  check("lockup-marks", rearPeak > MIN,
    `e-brake at 20 m/s: rear deposition peaks ${rearPeak.toFixed(1)} m/s-equivalent (> ${MIN} -> dark marks)`);
}

// ---- 3: steady straight cruise never deposits -------------------------------
{
  const v = new Vehicle(0, 0, 0);
  v.setChassis("quarter");
  v.vx = 25; v.localVx = 25;
  for (const w of v.wheels) w.omega = 25 / w.radius;
  // The injected state (wheels at speed, drivetrain cold in 1st at idle) drags
  // the driven wheels for the first moments -- a real slide, not the cruise.
  // Measure once the driveline transient has settled.
  let peak = 0, peakAt = 0;
  for (let f = 0; f < 8 / PHYSICS_DT; f++) {
    v.update(PHYSICS_DT, C({ throttle: 0.25 })); // hold speed, no slide
    const t = f * PHYSICS_DT;
    if (t > 3) {
      const p = Math.max(ss(v, 0), ss(v, 1), ss(v, 2), ss(v, 3));
      if (p > peak) { peak = p; peakAt = t; }
    }
  }
  check("grip-no-marks", peak < MIN * 0.1,
    `steady 90 km/h cruise (after 3 s driveline settle): peak deposition ${peak.toFixed(3)} at t=${peakAt.toFixed(2)} s (stick patch lays no rubber)`);
}

// ---- 4: standing burnout marks ----------------------------------------------
{
  const v = new Vehicle(0, 0, 0);
  // Use a car that genuinely exceeds rear-tyre adhesion at launch. The generic default can
  // legitimately hook up as tyre/radius physics evolves; that is not a burnout and must not be
  // forced to mark merely to satisfy this rendering-signal oracle.
  applyPreset("carrera_s_997", v);
  v.setChassis("quarter");
  let peak = 0;
  for (let f = 0; f < 3 / PHYSICS_DT; f++) {
    v.update(PHYSICS_DT, C({ throttle: 1 }));
    peak = Math.max(peak, ss(v, 0), ss(v, 1), ss(v, 2), ss(v, 3));
  }
  check("burnout-marks", peak > MIN,
    `standing full-throttle launch: peak deposition ${peak.toFixed(1)} m/s-equivalent (> ${MIN})`);
}

process.exit(failed ? 1 : 0);
