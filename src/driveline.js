// Pluggable drive layouts (where the engine's torque actually reaches the road).
//
// The gearbox hands the driveline one number -- the total drive torque at the
// wheels (`axleDriveTorque`) -- and the driveline decides how it's split across
// the four contact patches, through its diffs. It also tells the clutch which
// wheels the engine is coupled to (`axleOmega`), since that differs by layout.
//
// Contract the Vehicle relies on (see vehicle.js `_step`):
//   axleOmega(wheels)              driven-axle speed the clutch locks the engine to
//   distribute(axleTorque, w, cfg) -> [FL, FR, RL, RR] drive torque per wheel
//   driven                         [bool x4] which wheels are driven (renderer / speedo)
//   label                          HUD text: "RWD" / "FWD" / "AWD"
//
// A real *transfer case* is the AWD-only part that splits drive front/rear; it
// lives inside AwdDriveline. RWD/FWD have no transfer case -- just one driven
// axle and its diff.

import { clamp, sign } from "./utils.js";

const DIFF_MAX_LOCK = 1400; // Nm max LSD locking torque at full lock

// Open/LSD diff: split one axle's torque between its two wheels, shoving torque
// toward the slower (gripping) one. `omegaA` = left, `omegaB` = right.
function diffSplit(axleTorque, omegaA, omegaB, lockCap, lockStiff, preload) {
  let tLock = clamp(lockStiff * (omegaB - omegaA), -lockCap, lockCap);
  if (preload > 0) {
    // A minimum locking torque opposing any speed difference.
    tLock += clamp(-preload * sign(omegaA - omegaB), -preload, preload);
    tLock = clamp(tLock, -lockCap, lockCap);
  }
  return [axleTorque / 2 + tLock, axleTorque / 2 - tLock];
}

// An axle diff tuned from the (rear) LSD config -- reused on each driven axle.
function axleDiff(axleTorque, omegaL, omegaR, cfg) {
  const lockCap = cfg.diffPreload + cfg.diffLock * DIFF_MAX_LOCK;
  const lockStiff = cfg.diffLock * 400; // Nm per rad/s of wheel-speed difference
  return diffSplit(axleTorque, omegaL, omegaR, lockCap, lockStiff, cfg.diffPreload);
}

class Driveline {
  axleOmega() { return 0; }
  distribute() { return [0, 0, 0, 0]; }
  get driven() { return [false, false, false, false]; }
  get label() { return "?"; }
}

// Rear-wheel drive: the engine couples to the rear axle, a rear LSD splits to
// the rear wheels, the fronts free-wheel. (The original, default behaviour.)
export class RwdDriveline extends Driveline {
  axleOmega(w) { return (w[2].omega + w[3].omega) / 2; }
  distribute(t, w, cfg) {
    const [rl, rr] = axleDiff(t, w[2].omega, w[3].omega, cfg);
    return [0, 0, rl, rr];
  }
  get driven() { return [false, false, true, true]; }
  get label() { return "RWD"; }
}

// Front-wheel drive: the mirror of RWD.
export class FwdDriveline extends Driveline {
  axleOmega(w) { return (w[0].omega + w[1].omega) / 2; }
  distribute(t, w, cfg) {
    const [fl, fr] = axleDiff(t, w[0].omega, w[1].omega, cfg);
    return [fl, fr, 0, 0];
  }
  get driven() { return [true, true, false, false]; }
  get label() { return "FWD"; }
}

// All-wheel drive: a centre diff (the transfer case) biases torque front/rear
// and, as an LSD, shoves it toward the gripping axle; then a diff on each axle
// splits to its wheels. Same LSD maths, applied three times.
export class AwdDriveline extends Driveline {
  // The engine is tied to all four driven wheels.
  axleOmega(w) { return (w[0].omega + w[1].omega + w[2].omega + w[3].omega) / 4; }

  distribute(t, w, cfg) {
    const frontAxle = (w[0].omega + w[1].omega) / 2;
    const rearAxle = (w[2].omega + w[3].omega) / 2;

    // ---- Centre diff (transfer case) ----
    const bias = clamp(cfg.centerBias, 0, 1); // static FRONT torque fraction
    const lockCap = cfg.centerPreload + cfg.centerLock * DIFF_MAX_LOCK;
    const lockStiff = cfg.centerLock * 400;
    let tCenter = clamp(lockStiff * (rearAxle - frontAxle), -lockCap, lockCap);
    if (cfg.centerPreload > 0) {
      tCenter += clamp(-cfg.centerPreload * sign(frontAxle - rearAxle), -cfg.centerPreload, cfg.centerPreload);
      tCenter = clamp(tCenter, -lockCap, lockCap);
    }
    const frontT = t * bias + tCenter;
    const rearT = t * (1 - bias) - tCenter;

    // ---- Axle diffs ----
    const [fl, fr] = axleDiff(frontT, w[0].omega, w[1].omega, cfg);
    const [rl, rr] = axleDiff(rearT, w[2].omega, w[3].omega, cfg);
    return [fl, fr, rl, rr];
  }
  get driven() { return [true, true, true, true]; }
  get label() { return "AWD"; }
}

// Build a driveline by name (for cycling layouts at runtime).
export const DRIVELINES = ["RWD", "FWD", "AWD"];
export function makeDriveline(name) {
  if (name === "FWD") return new FwdDriveline();
  if (name === "AWD") return new AwdDriveline();
  return new RwdDriveline();
}
