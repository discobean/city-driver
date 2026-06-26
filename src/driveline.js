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

// An axle diff with an explicit lock/preload (each driven axle has its own).
function axleDiff(axleTorque, omegaL, omegaR, lock, preload) {
  const lockCap = preload + lock * DIFF_MAX_LOCK;
  const lockStiff = lock * 400; // Nm per rad/s of wheel-speed difference
  return diffSplit(axleTorque, omegaL, omegaR, lockCap, lockStiff, preload);
}

// --- UI control descriptors: each driveline "presents" what it can tune. ---
const FRONT_DIFF_CONTROLS = [
  { key: "frontDiffLock", label: "Front LSD lock", min: 0, max: 1, step: 0.05, fmt: (v) => `${(v * 100).toFixed(0)}%` },
  { key: "frontDiffPreload", label: "Front preload", min: 0, max: 400, step: 10, fmt: (v) => `${v} Nm` },
];
const REAR_DIFF_CONTROLS = [
  { key: "rearDiffLock", label: "Rear LSD lock", min: 0, max: 1, step: 0.05, fmt: (v) => `${(v * 100).toFixed(0)}%` },
  { key: "rearDiffPreload", label: "Rear preload", min: 0, max: 400, step: 10, fmt: (v) => `${v} Nm` },
];
const CENTER_DIFF_CONTROLS = [
  { key: "centerBias", label: "Centre front bias", min: 0, max: 1, step: 0.05, fmt: (v) => `${(v * 100).toFixed(0)}% F` },
  { key: "centerLock", label: "Centre LSD lock", min: 0, max: 1, step: 0.05, fmt: (v) => `${(v * 100).toFixed(0)}%` },
  { key: "centerPreload", label: "Centre preload", min: 0, max: 400, step: 10, fmt: (v) => `${v} Nm` },
];

class Driveline {
  axleOmega() { return 0; }
  distribute() { return [0, 0, 0, 0]; }
  get driven() { return [false, false, false, false]; }
  get label() { return "?"; }
}

// Helpers shared by the drivelines: an all-zero per-wheel torque vector (length =
// wheel count) and the driven-wheel boolean mask, both derived from the bound
// axle indices -- so a driveline works for any wheel count, not just 4.
function zeros(n) { return new Array(n).fill(0); }
function drivenMask(n, ...indices) {
  const d = new Array(n).fill(false);
  for (const list of indices) for (const i of list) d[i] = true;
  return d;
}

// Rear-wheel drive: the engine couples to the REAR axle (bound by role from the
// layout), a rear LSD splits to its wheels, the others free-wheel.
export class RwdDriveline extends Driveline {
  constructor(layout) { super(); this.n = layout.wheelCount; this.rear = layout.rear.wheelIndices; }
  axleOmega(w) { const [l, r] = this.rear; return (w[l].omega + w[r].omega) / 2; }
  distribute(t, w, cfg) {
    const [l, r] = this.rear;
    const [tl, tr] = axleDiff(t, w[l].omega, w[r].omega, cfg.rearDiffLock, cfg.rearDiffPreload);
    const out = zeros(this.n);
    out[l] = tl; out[r] = tr;
    return out;
  }
  get driven() { return drivenMask(this.n, this.rear); }
  get label() { return "RWD"; }
  get controls() { return REAR_DIFF_CONTROLS; }
}

// Front-wheel drive: the mirror of RWD, bound to the FRONT axle.
export class FwdDriveline extends Driveline {
  constructor(layout) { super(); this.n = layout.wheelCount; this.front = layout.front.wheelIndices; }
  axleOmega(w) { const [l, r] = this.front; return (w[l].omega + w[r].omega) / 2; }
  distribute(t, w, cfg) {
    const [l, r] = this.front;
    const [tl, tr] = axleDiff(t, w[l].omega, w[r].omega, cfg.frontDiffLock, cfg.frontDiffPreload);
    const out = zeros(this.n);
    out[l] = tl; out[r] = tr;
    return out;
  }
  get driven() { return drivenMask(this.n, this.front); }
  get label() { return "FWD"; }
  get controls() { return FRONT_DIFF_CONTROLS; }
}

// All-wheel drive: a centre diff (the transfer case) biases torque front/rear
// and, as an LSD, shoves it toward the gripping axle; then a diff on each axle
// splits to its wheels. Bound to the front + rear axles by role.
export class AwdDriveline extends Driveline {
  constructor(layout) {
    super();
    this.n = layout.wheelCount;
    this.front = layout.front.wheelIndices;
    this.rear = layout.rear.wheelIndices;
  }
  // The engine is tied to all driven wheels.
  axleOmega(w) {
    const [fl, fr] = this.front, [rl, rr] = this.rear;
    return (w[fl].omega + w[fr].omega + w[rl].omega + w[rr].omega) / 4;
  }

  distribute(t, w, cfg) {
    const [fl, fr] = this.front, [rl, rr] = this.rear;
    const frontAxle = (w[fl].omega + w[fr].omega) / 2;
    const rearAxle = (w[rl].omega + w[rr].omega) / 2;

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

    // ---- Axle diffs (front and rear tuned independently) ----
    const [tfl, tfr] = axleDiff(frontT, w[fl].omega, w[fr].omega, cfg.frontDiffLock, cfg.frontDiffPreload);
    const [trl, trr] = axleDiff(rearT, w[rl].omega, w[rr].omega, cfg.rearDiffLock, cfg.rearDiffPreload);
    const out = zeros(this.n);
    out[fl] = tfl; out[fr] = tfr; out[rl] = trl; out[rr] = trr;
    return out;
  }
  get driven() { return drivenMask(this.n, this.front, this.rear); }
  get label() { return "AWD"; }
  // Front + rear axle diffs, plus the centre diff (transfer case) it owns.
  get controls() { return [...FRONT_DIFF_CONTROLS, ...REAR_DIFF_CONTROLS, ...CENTER_DIFF_CONTROLS]; }
}

// Available drive layouts for the UI (`name` matches each driveline's `label`).
export const DRIVELINES = [
  { name: "RWD", label: "RWD (rear)", make: (layout) => new RwdDriveline(layout) },
  { name: "FWD", label: "FWD (front)", make: (layout) => new FwdDriveline(layout) },
  { name: "AWD", label: "AWD", make: (layout) => new AwdDriveline(layout) },
];

export function makeDriveline(name, layout) {
  const entry = DRIVELINES.find((d) => d.name === name) || DRIVELINES[0];
  return entry.make(layout);
}
