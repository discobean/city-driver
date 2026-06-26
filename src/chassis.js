// Pluggable chassis: the thing that owns the four per-wheel VERTICAL loads. Same
// modular pattern as powerplant / transmission / driveline / tyre.
//
// The car's weight sits on four contact patches; how much is on each (the load)
// is what every tyre force scales with. That distribution is static geometry
// (CG position) plus dynamic weight transfer (the body pitching under accel/brake
// and rolling under cornering). This module computes it.
//
//   RigidChassis  -- the load redistributes INSTANTLY (quasi-static). This is the
//                    legacy algebra, byte-for-byte, and the default.
//   SprungChassis -- the body has real ROLL (phi) and PITCH (theta) degrees of
//                    freedom: 2nd-order spring/damper dynamics, so the transfer
//                    LAGS (the body takes time to lean/dive) and overshoots a
//                    touch, exactly like a car on its suspension. At steady state
//                    it reduces to the rigid loads; only the transient differs.
//
// Contract the Vehicle relies on (see vehicle.js `_step`):
//   computeLoads(ax, ay, h) -> [FL, FR, RL, RR] PRE-clamp vertical loads (N).
//                              ax,ay = prior-substep body accel; h = substep dt.
//   reset()                  zero any dynamic state.
//   rollAngle / pitchAngle   telemetry (rad); 0 for rigid. The real roll-angle
//                            state is the hook a future tip-over model keys off.
//   controls                 [] of {key,label,...} the tuning panel renders.
//
// SIGN CONVENTION (must match vehicle.js exactly): +ay is LEFTWARD and shifts
// load to the RIGHT (-y) wheels, so LEFT wheels (FL,RL) gain load and RIGHT
// wheels (FR,RR) lose it. +ax loads the REAR (front lightens).

const GRAVITY = 9.81;

// Static axle loads + the transfer TOTALS, in the exact form vehicle.js used, so
// the rigid path stays byte-identical and the sprung path shares one source.
function transferScalars(c, ax, ay, L) {
  const staticF = (c.mass * GRAVITY * c.cgToRearAxle) / L; // front axle carries the rear lever arm
  const staticR = (c.mass * GRAVITY * c.cgToFrontAxle) / L;
  const longXfer = (c.mass * ax * c.cgHeight) / L; // m*ax*h/L, +accel loads rear
  const latTotal = (c.mass * ay * c.cgHeight) / c.trackWidth; // m*ay*h/t, the FIXED lateral total
  return { staticF, staticR, longXfer, latTotal };
}

// Assemble the 4 loads from the static base + a longitudinal couple (split
// 0.5/0.5 over the wheelbase) + a lateral couple (split kappaF / 1-kappaF
// front/rear). The lateral shift is ONE scalar split once, so it can never
// inflate the fixed total; the +/- pairs cancel so sum == m*g for any input.
function buildLoads(staticF, staticR, longShift, latShift, kappaF) {
  const latF = latShift * kappaF;
  const latR = latShift * (1 - kappaF);
  const longF = -0.5 * longShift; // front lightens under accel
  const longR = +0.5 * longShift; // rear squats
  return [
    staticF * 0.5 + longF + latF, // FL (left)
    staticF * 0.5 + longF - latF, // FR (right)
    staticR * 0.5 + longR + latR, // RL
    staticR * 0.5 + longR - latR, // RR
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
    const { staticF, staticR, longXfer, latTotal } = transferScalars(c, ax, ay, L);
    return buildLoads(staticF, staticR, longXfer, latTotal, c.latXferDistF);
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
    const { staticF, staticR, longXfer, latTotal } = transferScalars(c, ax, ay, L);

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
    this._phi = k * this.gLat * c.trackWidth;
    this._theta = k * this.gLong * L;

    return buildLoads(staticF, staticR, this.gLong, this.gLat, c.rollStiffFrac);
  }
  get rollAngle() { return this._phi; }
  get pitchAngle() { return this._theta; }
  get name() { return "sprung"; }
  get label() { return "Sprung (roll/pitch)"; }
  get controls() { return SPRUNG_CONTROLS; }
}

// Available chassis for the UI. SPRUNG FIRST = default (real roll/pitch lag; it
// reduces to the rigid quasi-static loads at steady state). Rigid stays available.
export const CHASSIS = [
  { name: "sprung", label: "Sprung (roll/pitch)", make: (cfg) => new SprungChassis(cfg) },
  { name: "rigid", label: "Rigid (quasi-static)", make: (cfg) => new RigidChassis(cfg) },
];

export function makeChassis(name, cfg) {
  const entry = CHASSIS.find((ch) => ch.name === name) || CHASSIS[0];
  return entry.make(cfg);
}
