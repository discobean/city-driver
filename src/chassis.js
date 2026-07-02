// Pluggable chassis: the thing that owns the four per-wheel VERTICAL loads. Same
// modular pattern as powerplant / transmission / driveline / tyre.
//
// The car's weight sits on four contact patches; how much is on each (the load)
// is what every tyre force scales with. That distribution is static geometry
// (CG position) plus dynamic weight transfer (the body pitching under accel/brake
// and rolling under cornering). This module computes it.
//
//   RigidChassis     -- the load redistributes INSTANTLY (quasi-static). The
//                       legacy algebra, byte-for-byte.
//   SprungChassis    -- the body has real ROLL (phi) and PITCH (theta) degrees of
//                       freedom: 2nd-order spring/damper dynamics, so the transfer
//                       LAGS (the body takes time to lean/dive) and overshoots a
//                       touch, exactly like a car on its suspension. At steady state
//                       it reduces to the rigid loads; only the transient differs.
//                       THIS IS THE DEFAULT (see Vehicle constructor).
//   SuspendedChassis -- a full 6-DOF body (heave z + roll + pitch) on four corner
//                       springs to the ground. Transfer and wheel-lift EMERGE from
//                       the spring forces (load floors at 0 = a lifted wheel); the
//                       steady-state transfer is still exactly m*a*h/t.
//
// Contract the Vehicle relies on (see vehicle.js `_step`):
//   computeLoads(ax, ay, h) -> [FL, FR, RL, RR] PRE-clamp vertical loads (N).
//                              ax,ay = prior-substep body accel; h = substep dt.
//   reset()                  zero any dynamic state.
//   rollAngle / pitchAngle   telemetry (rad); 0 for rigid. The real roll-angle
//                            state is the hook a future tip-over model keys off.
//   controls                 [] of {key,label,...} the tuning panel renders.
//
// SIGN CONVENTION: +ay is LEFTWARD acceleration (centripetal in a left turn), so
// the body leans RIGHT (centrifugal at CG height) and load shifts to the RIGHT
// (-y) wheels: RIGHT wheels (FR,RR) GAIN load, LEFT wheels (FL,RL) lose it. +ax
// loads the REAR (front lightens). This matches the SuspendedChassis roll
// dynamics; the prior code loaded the inner side (a sign bug, fixed below).

import { boxInertia } from "./utils.js";

const GRAVITY = 9.81;

// Static axle loads + the transfer TOTALS, in the exact form vehicle.js used, so
// the rigid path stays byte-identical and the sprung path shares one source.
function transferScalars(c, ax, ay, L) {
  const staticF = (c.mass * GRAVITY * c.cgToRearAxle) / L; // front axle carries the rear lever arm
  const staticR = (c.mass * GRAVITY * c.cgToFrontAxle) / L;
  const longXfer = (c.mass * ax * c.cgHeight) / L; // m*ax*h/L, +accel loads rear
  // Lateral: the roll couple m*ay*h is reacted across each axle's OWN track. We
  // carry it as ONE scalar referenced to the MEAN track (so the sprung chassis lags
  // a single quantity, and at equal tracks this is exactly the legacy m*ay*h/t),
  // then rescale to each axle at assembly by scaleF/scaleR = mean/(axle track). At
  // equal tracks both scales are exactly 1.0 -> byte-identical with the old single
  // total; when the tracks differ, each axle's transfer becomes (its couple
  // share)/(its own track), which is the real per-axle physics.
  const meanTrack = (c.frontTrack + c.rearTrack) / 2;
  const latTotal = (c.mass * ay * c.cgHeight) / meanTrack; // m*ay*h / mean track
  const scaleF = meanTrack / c.frontTrack;
  const scaleR = meanTrack / c.rearTrack;
  return { staticF, staticR, longXfer, latTotal, meanTrack, scaleF, scaleR };
}

// Assemble the 4 loads from the static base + a longitudinal couple (split
// 0.5/0.5 over the wheelbase) + a lateral couple (split kappaF / 1-kappaF
// front/rear, then each axle's share rescaled across its own track by scaleF/scaleR).
// The lateral shift is ONE scalar split once, so it can never inflate the fixed
// total; the +/- pairs cancel so each axle's pair sums to its static+long share and
// the grand total stays m*g for any input.
function buildLoads(staticF, staticR, longShift, latShift, kappaF, scaleF, scaleR) {
  const latF = latShift * kappaF * scaleF;       // front couple share, across the FRONT track
  const latR = latShift * (1 - kappaF) * scaleR; // rear couple share, across the REAR track
  const longF = -0.5 * longShift; // front lightens under accel
  const longR = +0.5 * longShift; // rear squats
  return [
    staticF * 0.5 + longF - latF, // FL (left)  -- +ay loads the RIGHT (outer in a left turn)
    staticF * 0.5 + longF + latF, // FR (right)
    staticR * 0.5 + longR - latR, // RL
    staticR * 0.5 + longR + latR, // RR
  ];
}

class Chassis {
  computeLoads() { return [0, 0, 0, 0]; }
  reset() {}
  get rollAngle() { return 0; }
  get pitchAngle() { return 0; }
  get controls() { return []; }
  get name() { return ""; }
  get label() { return ""; }
}

// RIGID: today's quasi-static algebra, byte-for-byte. The default. Weight
// transfer appears the instant the accel does (no body roll/pitch dynamics).
export class RigidChassis extends Chassis {
  constructor(cfg) { super(); this.cfg = cfg; }
  computeLoads(ax, ay) {
    const c = this.cfg;
    const L = c.cgToFrontAxle + c.cgToRearAxle;
    const { staticF, staticR, longXfer, latTotal, scaleF, scaleR } = transferScalars(c, ax, ay, L);
    return buildLoads(staticF, staticR, longXfer, latTotal, c.latXferDistF, scaleF, scaleR);
  }
  get name() { return "rigid"; }
  get label() { return "Rigid (quasi-static)"; }
  // The rigid chassis keeps the legacy roll-couple knob.
  get controls() {
    return [{ key: "latXferDistF", label: "Lat transfer front", min: 0.3, max: 0.7, step: 0.01,
      fmt: (v) => `${(v * 100).toFixed(0)}% F` }];
  }
}

const SPRUNG_CONTROLS = [
  { key: "rollFreq", label: "Roll freq", min: 1.0, max: 6.0, step: 0.1, fmt: (v) => `${v.toFixed(1)} Hz` },
  { key: "rollZeta", label: "Roll damping", min: 0.2, max: 1.0, step: 0.05, fmt: (v) => v.toFixed(2) },
  { key: "pitchFreq", label: "Pitch freq", min: 1.2, max: 6.0, step: 0.1, fmt: (v) => `${v.toFixed(1)} Hz` },
  { key: "pitchZeta", label: "Pitch damping", min: 0.3, max: 0.9, step: 0.05, fmt: (v) => v.toFixed(2) },
  { key: "rollStiffFrac", label: "Roll stiff front", min: 0.3, max: 0.7, step: 0.01, fmt: (v) => `${(v * 100).toFixed(0)}% F` },
  { key: "rollGradient", label: "Roll gradient", min: 0, max: 0.12, step: 0.005, fmt: (v) => `${(v * 57.3).toFixed(1)}°/g` },
];

// SPRUNG: the transfer TOTALS (gLat, gLong) are integrator states that chase the
// quasi-static targets through a damped 2nd-order spring -- the body leaning and
// diving on its suspension. Parameterized by natural frequency + damping ratio.
// We integrate the transfer coordinate directly (not an angle * stiffness gain),
// so there is no large K to carry and the steady state is provably the target.
export class SprungChassis extends Chassis {
  constructor(cfg) { super(); this.cfg = cfg; this.reset(); }
  reset() {
    this.gLat = 0; this.gLatDot = 0;   // lateral transfer total (N), lags latTotal
    this.gLong = 0; this.gLongDot = 0; // longitudinal transfer total (N), lags longXfer
    this._phi = 0; this._theta = 0;    // body lean / dive angles (rad), telemetry
  }
  computeLoads(ax, ay, h) {
    const c = this.cfg;
    const L = c.cgToFrontAxle + c.cgToRearAxle;
    const { staticF, staticR, longXfer, latTotal, meanTrack, scaleF, scaleR } = transferScalars(c, ax, ay, L);

    // Semi-implicit update with implicit damping (denominator always > 1 ->
    // unconditionally stable): gdot = (gdot + h*w^2*(target-g)) / (1 + h*2*zeta*w).
    const wR = 2 * Math.PI * c.rollFreq;
    this.gLatDot = (this.gLatDot + h * wR * wR * (latTotal - this.gLat)) / (1 + h * 2 * c.rollZeta * wR);
    this.gLat += h * this.gLatDot;

    const wP = 2 * Math.PI * c.pitchFreq;
    this.gLongDot = (this.gLongDot + h * wP * wP * (longXfer - this.gLong)) / (1 + h * 2 * c.pitchZeta * wP);
    this.gLong += h * this.gLongDot;

    // Cosmetic lean/dive angles, derived from the LAGGED transfer (so the body
    // visibly leans into a corner over the same time the load shifts), scaled to
    // the roll gradient. At steady state gLat = m*ay*h_cg/t, so this is exactly
    // rollGradient * (ay/g); during the transient it lags with the load.
    const k = c.rollGradient / (c.mass * c.cgHeight * GRAVITY);
    this._phi = k * this.gLat * meanTrack;
    this._theta = k * this.gLong * L;

    return buildLoads(staticF, staticR, this.gLong, this.gLat, c.rollStiffFrac, scaleF, scaleR);
  }
  get rollAngle() { return this._phi; }
  get pitchAngle() { return this._theta; }
  get name() { return "sprung"; }
  get label() { return "Sprung (roll/pitch)"; }
  get controls() { return SPRUNG_CONTROLS; }
}

const SUSPENDED_CONTROLS = [
  { key: "rideFreq", label: "Ride freq", min: 0.8, max: 3.0, step: 0.1, fmt: (v) => `${v.toFixed(1)} Hz` },
  { key: "rideZeta", label: "Ride damping", min: 0.1, max: 1.0, step: 0.05, fmt: (v) => v.toFixed(2) },
];

// Bump-stop (the rising-rate rubber that stops the suspension bottoming). It touches once compression
// passes BUMP_GAP_FRAC of the static spring deflection (so it is inert through normal travel, ~70% in),
// then adds a quadratic load reaching BUMP_RATE*preload per full static-deflection of penetration. These
// are normalised to the spring, so they scale with any vehicle without per-car tuning.
const BUMP_GAP_FRAC = 0.7;
const BUMP_RATE = 8;

// SUSPENDED: a real 6-DOF body on four corner springs to the ground. Heave (z),
// roll (phi) and pitch (theta) are INTEGRATED degrees of freedom, driven by the
// per-corner spring/damper forces plus the inertial roll/pitch moments. Three
// things now EMERGE instead of being imposed: weight transfer (the body leans on
// the springs, loading the outer/rear corners), the load FLOORS at 0 = real
// WHEEL-LIFT (the door to rollover), and the body leans/dives. Steady-state
// transfer is still exactly m*a*h/t (spring-rate-independent), so the balance
// matches the simpler chassis -- only the transient and wheel-lift are new. The
// spring is integrated explicitly (roll/pitch modes ~2-3 Hz, w*h ~ 0.03 at 480 Hz
// -- deep in the stable band); the damper doubles as the contact-approach damping.
export class SuspendedChassis extends Chassis {
  constructor(cfg, layout) {
    super();
    this.cfg = cfg;
    this.layout = layout;
    this.pos = layout.wheels.map((w) => w.pos); // [px forward, py left] per corner
    this._Fz = new Array(layout.wheelCount); // persistent output buffer (no per-substep alloc)
    this._sig = null; // signature of the cached step-invariant constants
    this.reset();
  }
  reset() {
    this.z = 0; this.vz = 0;    // heave (m, m/s), + up
    this.phi = 0; this.p = 0;   // roll angle + rate; +phi raises the left side
    this.theta = 0; this.q = 0; // pitch angle + rate; +theta raises the nose
  }
  // (Re)compute the spring/inertia/preload constants only when an input actually
  // changes. computeLoads runs at ~480 Hz; these depend solely on cfg + layout, so
  // a cheap signature guard keeps live panel tuning correct without redoing the
  // algebra (and an Array alloc) every substep.
  _ensureConstants() {
    const c = this.cfg, N = this.layout.wheelCount, m = c.mass;
    // Per-corner roll moments come from the real wheel positions (this.pos, which
    // carry each axle's own track); only the body inertia box needs a single width,
    // so it uses the MEAN track. The sig keys on W so it recomputes when mean changes.
    const L = this.layout.wheelBase, W = (c.frontTrack + c.rearTrack) / 2, H = 2 * c.cgHeight;
    const sig = `${m},${c.rideFreq},${c.rideZeta},${c.cgHeight},${W},${c.cgToRearAxle},${c.cgToFrontAxle},${L}`;
    if (sig === this._sig) return;
    this._sig = sig;
    const w = 2 * Math.PI * c.rideFreq;
    this._k = (m * w * w) / N;               // corner spring rate
    this._cd = (2 * c.rideZeta * m * w) / N;  // corner damper
    // Static corner loads (preloads) so at rest each spring carries its share and
    // the body sits level (sum = mg, moments balanced). 2-axle car: front/rear.
    const sF = (m * GRAVITY * c.cgToRearAxle) / L;
    const sR = (m * GRAVITY * c.cgToFrontAxle) / L;
    this._preload = this.layout.wheels.map((wh) => (wh.axle === 0 ? sF : sR) * 0.5);
    const box = boxInertia(m, L, W, H); // roll/pitch inertia, shared with Vehicle.inertiaT
    this._Ixx = box.Ixx;
    this._Iyy = box.Iyy;
    this._mg = m * GRAVITY;
  }
  computeLoads(ax, ay, h, roadZ) {
    this._ensureConstants();
    const N = this.layout.wheelCount, m = this.cfg.mass, hcg = this.cfg.cgHeight;
    const k = this._k, cd = this._cd, Fz = this._Fz;
    let sumF = 0, mRoll = 0, mPitch = 0;
    for (let i = 0; i < N; i++) {
      const px = this.pos[i][0], py = this.pos[i][1];
      const preload = this._preload[i];
      const zr = roadZ ? roadZ[i] : 0; // road height under this corner (0 = flat)
      const u = this.z + this.phi * py + this.theta * px - zr; // spring compression deviation
      const ud = this.vz + this.p * py + this.q * px;       // its rate
      // Contact force = main spring + progressive BUMP-STOP + damper. The damper only acts while in
      // contact (a lifted wheel has no patch to damp) and the total is floored at 0 (a tyre pushes,
      // never pulls). The bump-stop is the real rising-rate rubber that stops the suspension bottoming:
      // inert through normal travel, it stiffens quadratically once compression passes the gap, so a hard
      // landing meets a steep but SMOOTH load that rises with travel -- no discontinuous clamp, no
      // grid-dependent spike. (It replaced an arbitrary "4*preload" cap that sat ~34 cm deep and only
      // ever masked a number; the real stop lives at a physical ~70% of the static deflection.)
      const staticDefl = preload / k;                            // ride-height spring deflection (m)
      const pen = Math.max(0, -u - BUMP_GAP_FRAC * staticDefl);  // penetration into the bump-stop (m, 0 until it touches)
      const fBump = (BUMP_RATE * preload * pen * pen) / (staticDefl * staticDefl); // quadratic rising rate
      const fSpring = preload - k * u + fBump;
      let f = 0;
      if (fSpring > 0) {
        f = fSpring - cd * ud;
        if (f < 0) f = 0;
      }
      Fz[i] = f;
      sumF += f; mRoll += f * py; mPitch += f * px;
    }
    // Body deviation dynamics (the static load is balanced by the preloads, so
    // only the deviations + the inertial roll/pitch moments drive the body).
    const zdd = (sumF - this._mg) / m;
    const phidd = (mRoll + m * ay * hcg) / this._Ixx;    // +ay leans the body -> loads the right wheels
    const thetadd = (mPitch + m * ax * hcg) / this._Iyy; // +ax pitches nose-up -> loads the rear
    // Semi-implicit (symplectic) update: rate, then position.
    this.vz += h * zdd; this.z += h * this.vz;
    this.p += h * phidd; this.phi += h * this.p;
    this.q += h * thetadd; this.theta += h * this.q;
    return Fz;
  }
  get rollAngle() { return this.phi; }
  get pitchAngle() { return this.theta; }
  get name() { return "compliant"; }
  get label() { return "Compliant (springs)"; }
  get controls() { return SUSPENDED_CONTROLS; }
}

// Available chassis for the UI. COMPLIANT FIRST = default: the full 6-DOF body on
// four corner springs (emergent load transfer + wheel-lift). Sprung is the lighter
// roll/pitch-lag model (reduces to the rigid quasi-static loads at steady state);
// Rigid is the instant quasi-static algebra. Both stay available.
export const CHASSIS = [
  { name: "compliant", label: "Compliant (springs)", make: (cfg, layout) => new SuspendedChassis(cfg, layout) },
  { name: "sprung", label: "Sprung (roll/pitch)", make: (cfg) => new SprungChassis(cfg) },
  { name: "rigid", label: "Rigid (quasi-static)", make: (cfg) => new RigidChassis(cfg) },
];

export function makeChassis(name, cfg, layout) {
  const entry = CHASSIS.find((ch) => ch.name === name) || CHASSIS[0];
  return entry.make(cfg, layout);
}
