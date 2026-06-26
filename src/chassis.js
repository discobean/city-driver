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

const SUSPENDED_CONTROLS = [
  { key: "rideFreq", label: "Ride freq", min: 0.8, max: 3.0, step: 0.1, fmt: (v) => `${v.toFixed(1)} Hz` },
  { key: "rideZeta", label: "Ride damping", min: 0.1, max: 1.0, step: 0.05, fmt: (v) => v.toFixed(2) },
];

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
    this.reset();
  }
  reset() {
    this.z = 0; this.vz = 0;    // heave (m, m/s), + up
    this.phi = 0; this.p = 0;   // roll angle + rate; +phi raises the left side
    this.theta = 0; this.q = 0; // pitch angle + rate; +theta raises the nose
  }
  computeLoads(ax, ay, h, roadZ) {
    const c = this.cfg, N = this.layout.wheelCount, m = c.mass, hcg = c.cgHeight;
    // Corner spring + damper from ride frequency & damping ratio.
    const w = 2 * Math.PI * c.rideFreq;
    const k = (m * w * w) / N;
    const cd = (2 * c.rideZeta * m * w) / N;
    // Static corner loads (preloads) so at rest each spring carries its share and
    // the body sits level (sum = mg, moments balanced). 2-axle car: front/rear.
    const sF = (m * GRAVITY * c.cgToRearAxle) / this.layout.wheelBase;
    const sR = (m * GRAVITY * c.cgToFrontAxle) / this.layout.wheelBase;
    // Roll/pitch inertia (box model, matches Vehicle.inertiaT).
    const L = this.layout.wheelBase, W = c.trackWidth, H = 2 * hcg;
    const Ixx = (m * (W * W + H * H)) / 12;
    const Iyy = (m * (L * L + H * H)) / 12;

    const Fz = new Array(N);
    let sumF = 0, mRoll = 0, mPitch = 0;
    for (let i = 0; i < N; i++) {
      const px = this.pos[i][0], py = this.pos[i][1];
      const preload = (this.layout.wheels[i].axle === 0 ? sF : sR) * 0.5;
      const zr = roadZ ? roadZ[i] : 0; // road height under this corner (0 = flat)
      const u = this.z + this.phi * py + this.theta * px - zr; // spring compression deviation
      const ud = this.vz + this.p * py + this.q * px;       // its rate
      let f = preload - k * u - cd * ud;
      if (f < 0) f = 0; // a tyre can push, never pull -> wheel-lift
      Fz[i] = f;
      sumF += f; mRoll += f * py; mPitch += f * px;
    }
    // Body deviation dynamics (the static load is balanced by the preloads, so
    // only the deviations + the inertial roll/pitch moments drive the body).
    const zdd = (sumF - m * GRAVITY) / m;
    const phidd = (mRoll + m * ay * hcg) / Ixx;    // +ay leans the body -> loads the right wheels
    const thetadd = (mPitch + m * ax * hcg) / Iyy; // +ax pitches nose-up -> loads the rear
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

// Available chassis for the UI. SPRUNG FIRST = default (real roll/pitch lag; it
// reduces to the rigid quasi-static loads at steady state). Compliant is the full
// 6-DOF body on springs (emergent transfer + wheel-lift). Rigid stays available.
export const CHASSIS = [
  { name: "sprung", label: "Sprung (roll/pitch)", make: (cfg) => new SprungChassis(cfg) },
  { name: "compliant", label: "Compliant (springs)", make: (cfg, layout) => new SuspendedChassis(cfg, layout) },
  { name: "rigid", label: "Rigid (quasi-static)", make: (cfg) => new RigidChassis(cfg) },
];

export function makeChassis(name, cfg, layout) {
  const entry = CHASSIS.find((ch) => ch.name === name) || CHASSIS[0];
  return entry.make(cfg, layout);
}
