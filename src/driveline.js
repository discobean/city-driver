// Pluggable drive layouts (where the engine's torque actually reaches the road).
//
// The gearbox hands the driveline one number -- the total drive torque at the
// wheels (`axleDriveTorque`) -- and one inertia -- the engine flywheel reflected
// onto the driveline (`Je`, 0 when the clutch is open). The driveline steps its
// driven wheels forward through its diffs, deciding how torque AND inertia are
// shared across the contact patches. It also tells the clutch which wheels the
// engine is coupled to (`axleOmega`), since that differs by layout.
//
// Contract the Vehicle relies on (see vehicle.js `_step`):
//   axleOmega(wheels)                              driven-axle speed the clutch locks the engine to
//   stepAxles(Te, wheels, Jw, Je, brakes, h, cfg)  -> per-wheel post-solve omega
//   driven                                         [bool x4] which wheels are driven
//   label                                          HUD text: "RWD" / "FWD" / "AWD"
//
// --- Why the driven wheels are stepped as ONE coupled set ---
// A differential's defining property is to couple its two outputs in TORQUE while
// decoupling their difference SPEED from the input inertia. So the engine flywheel
// resists only an axle's COMMON (carrier) speed, never the wheel-to-wheel
// difference -- which is what lets an open diff spin one wheel while the other
// grips, and a spool hold them together. Integrating each wheel on its own with
// the flywheel bolted onto it (the old model) welds the two through a phantom
// difference-mode inertia -- an open diff then behaves like a spool.
//
// TWO stages, both on the rotational-inertia metric:
//  1. `diffSolve` steps each diff for drive + the LSD lock. The lock is an implicit
//     viscous stiffness (Nm per rad/s of speed difference, saturating at lockCap)
//     plus a Coulomb PRELOAD resolved by a return map (it stops a tiny split at
//     zero and holds, never drives it through). AWD nests: centre diff (axles as
//     two lumped bodies sharing the flywheel), then each axle's L/R split.
//  2. The wheels' BRAKES are then resolved TOGETHER as a boxed LCP by projected
//     Gauss-Seidel on the PURE-INERTIA mobility (open diffs, flywheel on the
//     carriers). Because that mobility carries no damper, the projection dissipates
//     true kinetic energy -- no brake configuration injects energy, a one-wheel
//     brake hits the difference mode (not the welded common-mode inertia), and the
//     four wheels share ONE consistent set of stick states (no per-diff splitting).

import { clamp } from "./utils.js";

const DIFF_MAX_LOCK = 1400; // Nm max LSD locking torque at full lock
const LOCK_STIFF_PER = 400; // Nm per rad/s of wheel-speed difference at full lock
const PGS_ITERS = 96;       // projected Gauss-Seidel sweeps for the brake LCP (the systems are tiny)

// One 2-output diff stepped for drive + LSD lock (NO brakes -- those couple all the
// wheels and are resolved afterward). Bodies A,B (inertias JA,JB); flywheel Je on
// the carrier = f*omA+(1-f)*omB, resisting only the common mode; drive Te split
// f/(1-f); contact reactions RA/RB. The lock: an implicit viscous stiffness `k`
// (in the 2x2 matrix, so a spool on the small wheel inertia is unconditionally
// stable), saturating with the Coulomb `preload` at `lockCap`. Returns [omA',omB'].
function diffSolve(omA, omB, JA, JB, Je, Te, f, RA, RB, k, lockCap, preload, h) {
  const D0 = omA - omB;
  // Carrier speed = bᵀω. Its kinetic energy contributes Je b bᵀ to
  // the mass matrix. Use the same projection for torque and inertia.
  const g = 1 - f, off = Je * f * g;
  const solveWith = (kk, lockConst, preloadEff) => {
    const M11 = JA + Je * f * f + kk * h, M12 = off - kk * h;
    const M21 = M12, M22 = JB + Je * g * g + kk * h;
    const det = M11 * M22 - M12 * M21;
    const rP0 = h * (M22 + M12) / det, rP1 = -h * (M21 + M11) / det; // om' response to preload (+A/-B)
    const gP = rP0 - rP1;
    const b1 = f * Te - kk * D0 - RA + lockConst, b2 = (1 - f) * Te + kk * D0 - RB - lockConst;
    const fA = omA + h * (b1 * M22 - M12 * b2) / det, fB = omB + h * (M11 * b2 - b1 * M21) / det;
    // Preload return map: hold the difference at zero if the impulse to do so fits
    // the Coulomb budget, else slide at the limit -- never overshoot through zero.
    let tP = 0;
    if (preloadEff > 0) { const tHold = -(fA - fB) / gP; tP = Math.abs(tHold) <= preloadEff ? tHold : preloadEff * Math.sign(tHold); }
    return { omA: fA + rP0 * tP, omB: fB + rP1 * tP, tP };
  };
  let r = solveWith(k, 0, preload);
  const tLock = -k * (r.omA - r.omB) + r.tP; // total lock torque; if it exceeds the cap the LSD saturates
  if (lockCap > 0 && Math.abs(tLock) > lockCap) r = solveWith(0, clamp(tLock, -lockCap, lockCap), 0);
  return [r.omA, r.omB];
}

// Pure-inertia step of one 2-output diff (open, no lock, no brake): the mobility
// the brake LCP runs on. Same carrier projection as the drive solve.
function linPair(omA, omB, JA, JB, Je, Te, f, RA, RB, h) {
  const g = 1 - f;
  const M11 = JA + Je * f * f, off = Je * f * g, M22 = JB + Je * g * g;
  const det = M11 * M22 - off * off;
  const b1 = f * Te - RA, b2 = (1 - f) * Te - RB;
  return [omA + h * (b1 * M22 - off * b2) / det, omB + h * (M11 * b2 - b1 * off) / det];
}

const lockParams = (lock, preload) => ({ stiff: lock * LOCK_STIFF_PER, cap: preload + lock * DIFF_MAX_LOCK });
const brakeEl = (i, b) => ({ dir: [{ i, w: 1 }], limit: b }); // Coulomb, opposes omega_i, box [-b,b]

// Resolve the driven wheels' brakes together, starting from `omFree` (drive + LSD
// already applied). `probe(R)` is the pure-inertia pre-solve as a function of the
// contact-torque vector -- probed once per element for the coupled mobility, then
// projected Gauss-Seidel to the boxed-LCP solution. Dissipative on the inertia
// metric, so brake stick and cross-wheel coupling hold without ever adding energy.
function coupledBrakes(omFree, R0, probe, elements, h) {
  if (!elements.length) return omFree;
  const n = omFree.length;
  const base = probe(R0);
  const cols = elements.map((el) => {
    const R = R0.slice();
    for (const { i, w } of el.dir) R[i] -= w; // a torque on wheel i enters as -contact
    const resp = probe(R);
    return resp.map((v, i) => v - base[i]);
  });
  const aee = elements.map((el, e) => el.dir.reduce((s, { i, w }) => s + w * cols[e][i], 0));
  const out = omFree.slice();
  const tau = elements.map(() => 0);
  for (let it = 0; it < PGS_ITERS; it++) {
    for (let e = 0; e < elements.length; e++) {
      if (aee[e] <= 1e-12) continue;
      const el = elements[e], col = cols[e];
      let v = 0; for (const { i, w } of el.dir) v += w * out[i];
      const nt = clamp(tau[e] - v / aee[e], -el.limit, el.limit);
      const d = nt - tau[e];
      if (d !== 0) { for (let i = 0; i < n; i++) out[i] += col[i] * d; tau[e] = nt; }
    }
  }
  return out;
}

// Convenience: step a single 2-output axle (RWD/FWD, and the unit oracle).
export function solveAxle(omL, omR, JL, JR, Je, Te, RL, RR, lock, preload, BL, BR, h) {
  const { stiff, cap } = lockParams(lock, preload);
  const omFree = diffSolve(omL, omR, JL, JR, Je, Te, 0.5, RL, RR, stiff, cap, preload, h);
  const probe = (R) => linPair(omL, omR, JL, JR, Je, Te, 0.5, R[0], R[1], h);
  const elements = [brakeEl(0, BL), brakeEl(1, BR)].filter((e) => e.limit > 0);
  return coupledBrakes(omFree, [RL, RR], probe, elements, h);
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
  axleOmega(wheels) { return this.carrierSpeed(wheels.map(w => w.omega)); }
  carrierSpeed() { return 0; }
  stepAxles(_Te, wheels) { return wheels.map((w) => w.omega); }
  get driven() { return [false, false, false, false]; }
  get label() { return "?"; }
}

function drivenMask(n, ...indices) {
  const d = new Array(n).fill(false);
  for (const list of indices) for (const i of list) d[i] = true;
  return d;
}

// Step one driven axle (RWD/FWD): drive+LSD on its two wheels, then their brakes
// resolved on the pure-inertia mobility.
function stepOneAxle(wheels, Jw, [l, r], Te, Je, brakes, lock, preload, h) {
  const om = wheels.map((w) => w.omega);
  const R = wheels.map((w) => w.contactTorque);
  const { stiff, cap } = lockParams(lock, preload);
  const omFree = om.slice();
  const [a, b] = diffSolve(om[l], om[r], Jw[l], Jw[r], Je, Te, 0.5, R[l], R[r], stiff, cap, preload, h);
  omFree[l] = a; omFree[r] = b;
  const probe = (Rv) => { const o = om.slice(); const [pa, pb] = linPair(om[l], om[r], Jw[l], Jw[r], Je, Te, 0.5, Rv[l], Rv[r], h); o[l] = pa; o[r] = pb; return o; };
  const elements = [brakeEl(l, brakes[l]), brakeEl(r, brakes[r])].filter((e) => e.limit > 0);
  return coupledBrakes(omFree, R, probe, elements, h);
}

// Rear-wheel drive: the engine couples to the REAR axle; a rear diff splits to its
// wheels; the others free-wheel.
export class RwdDriveline extends Driveline {
  constructor(layout) { super(); this.n = layout.wheelCount; this.rear = layout.rear.wheelIndices; }
  carrierSpeed(omega) { const [l, r] = this.rear; return (omega[l] + omega[r]) / 2; }
  stepAxles(Te, wheels, Jw, Je, brakes, h, cfg) {
    return stepOneAxle(wheels, Jw, this.rear, Te, Je, brakes, cfg.rearDiffLock, cfg.rearDiffPreload, h);
  }
  get driven() { return drivenMask(this.n, this.rear); }
  get label() { return "RWD"; }
  get controls() { return REAR_DIFF_CONTROLS; }
}

// Front-wheel drive: the mirror of RWD, bound to the FRONT axle.
export class FwdDriveline extends Driveline {
  constructor(layout) { super(); this.n = layout.wheelCount; this.front = layout.front.wheelIndices; }
  carrierSpeed(omega) { const [l, r] = this.front; return (omega[l] + omega[r]) / 2; }
  stepAxles(Te, wheels, Jw, Je, brakes, h, cfg) {
    return stepOneAxle(wheels, Jw, this.front, Te, Je, brakes, cfg.frontDiffLock, cfg.frontDiffPreload, h);
  }
  get driven() { return drivenMask(this.n, this.front); }
  get label() { return "FWD"; }
  get controls() { return FRONT_DIFF_CONTROLS; }
}

// All-wheel drive: a centre diff (transfer case) biases torque front/rear and, as
// an LSD, shoves it toward the gripping axle; then a diff on each axle splits to
// its wheels. The drive+LSD pre-solve NESTS (centre carrier from the two axle
// averages, then each axle's L/R split); the four wheels' brakes are then resolved
// TOGETHER at the wheel level, so a one-wheel brake never splits into inconsistent
// per-diff stick states.
export class AwdDriveline extends Driveline {
  constructor(layout, cfg) {
    super();
    this.cfg = cfg;
    this.n = layout.wheelCount;
    this.front = layout.front.wheelIndices;
    this.rear = layout.rear.wheelIndices;
  }
  carrierSpeed(omega, cfg = this.cfg) {
    const [fl, fr] = this.front, [rl, rr] = this.rear;
    const f = clamp(cfg?.centerBias ?? 0.5, 0, 1);
    return (f * (omega[fl] + omega[fr]) + (1 - f) * (omega[rl] + omega[rr])) / 2;
  }

  stepAxles(Te, wheels, Jw, Je, brakes, h, cfg) {
    const [fl, fr] = this.front, [rl, rr] = this.rear;
    const om = wheels.map((w) => w.omega);
    const R = wheels.map((w) => w.contactTorque);
    const bias = clamp(cfg.centerBias, 0, 1);
    // ---- drive + LSD (nested) ----
    const c = lockParams(cfg.centerLock, cfg.centerPreload);
    const fr_ = lockParams(cfg.frontDiffLock, cfg.frontDiffPreload);
    const rr_ = lockParams(cfg.rearDiffLock, cfg.rearDiffPreload);
    const [fA, rA] = diffSolve((om[fl] + om[fr]) / 2, (om[rl] + om[rr]) / 2,
      Jw[fl] + Jw[fr], Jw[rl] + Jw[rr], Je, Te, bias, R[fl] + R[fr], R[rl] + R[rr], c.stiff, c.cap, cfg.centerPreload, h);
    const [ffa, ffb] = diffSolve(om[fl], om[fr], Jw[fl], Jw[fr], 0, 0, 0.5, R[fl], R[fr], fr_.stiff, fr_.cap, cfg.frontDiffPreload, h);
    const [rra, rrb] = diffSolve(om[rl], om[rr], Jw[rl], Jw[rr], 0, 0, 0.5, R[rl], R[rr], rr_.stiff, rr_.cap, cfg.rearDiffPreload, h);
    const omFree = om.slice();
    omFree[fl] = fA + (ffa - ffb) / 2; omFree[fr] = fA - (ffa - ffb) / 2;
    omFree[rl] = rA + (rra - rrb) / 2; omFree[rr] = rA - (rra - rrb) / 2;
    // ---- brakes (coupled, pure-inertia mobility) ----
    const probe = (Rv) => {
      const o = om.slice();
      const [pfA, prA] = linPair((om[fl] + om[fr]) / 2, (om[rl] + om[rr]) / 2, Jw[fl] + Jw[fr], Jw[rl] + Jw[rr], Je, Te, bias, Rv[fl] + Rv[fr], Rv[rl] + Rv[rr], h);
      const [pfa, pfb] = linPair(om[fl], om[fr], Jw[fl], Jw[fr], 0, 0, 0.5, Rv[fl], Rv[fr], h);
      const [pra, prb] = linPair(om[rl], om[rr], Jw[rl], Jw[rr], 0, 0, 0.5, Rv[rl], Rv[rr], h);
      o[fl] = pfA + (pfa - pfb) / 2; o[fr] = pfA - (pfa - pfb) / 2;
      o[rl] = prA + (pra - prb) / 2; o[rr] = prA - (pra - prb) / 2;
      return o;
    };
    const elements = [brakeEl(fl, brakes[fl]), brakeEl(fr, brakes[fr]), brakeEl(rl, brakes[rl]), brakeEl(rr, brakes[rr])].filter((e) => e.limit > 0);
    return coupledBrakes(omFree, R, probe, elements, h);
  }
  get driven() { return drivenMask(this.n, this.front, this.rear); }
  get label() { return "AWD"; }
  get controls() { return [...FRONT_DIFF_CONTROLS, ...REAR_DIFF_CONTROLS, ...CENTER_DIFF_CONTROLS]; }
}

// Available drive layouts for the UI (`name` matches each driveline's `label`).
export const DRIVELINES = [
  { name: "RWD", label: "RWD (rear)", make: (layout) => new RwdDriveline(layout) },
  { name: "FWD", label: "FWD (front)", make: (layout) => new FwdDriveline(layout) },
  { name: "AWD", label: "AWD", make: (layout, cfg) => new AwdDriveline(layout, cfg) },
];

export function makeDriveline(name, layout, cfg) {
  const entry = DRIVELINES.find((d) => d.name === name) || DRIVELINES[0];
  return entry.make(layout, cfg);
}
