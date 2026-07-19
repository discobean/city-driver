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
  // The world's road height jumped discontinuously under the car (terrain swap,
  // teleport). A chassis that differentiates road height (quarter) must drop its
  // stored sample or the finite difference turns the jump into a one-substep
  // force bomb. No-op for chassis that don't carry road state.
  invalidateRoad() {}
  get rollAngle() { return 0; }
  get pitchAngle() { return 0; }
  // Body CG height above its rest ride height (m, + up) -- read by the 3D-box
  // renderer (shadow gap, box lift). 0 for chassis that don't carry vertical
  // state; the quarter chassis breathes cm and returns real jump height.
  get heightAboveGround() { return 0; }
  // Suspension stroke deviation at corner i (m, + = extension, 0 at rest):
  // how far the hub hangs below its body attach point. The renderer hangs the
  // drawn wheel off the body by exactly this, so wheel-to-body separation on
  // screen is bounded by real travel. 0 for chassis without stroke state.
  strokeZ() { return 0; }
  // Actual tyre-spring compression at corner i when this chassis owns one. Null means
  // the Vehicle must use its quasi-static N/k fallback. A dynamic chassis must never
  // reconstruct compression from its spring+damper contact-force output.
  tyreDeflection() { return null; }
  // TRUE when the driving model's domain has been exceeded (body into the
  // ground / tipped past the static rollover angle) -- the GAME decides what
  // to do (crash-reset); no physics reads this. Only chassis with vertical
  // state can tell; the default never trips.
  get domainExceeded() { return false; }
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
// How long a body-box corner may sit below the local ground before it stops
// being a scrape and becomes a wreck. A clean hard landing legitimately dips
// the floor pan under for one bump-stop stroke (~0.15 s at 1.5 m drops); a car
// digging a corner in while rolled, or resting on its sill, stays under.
const CRASH_DWELL = 0.35; // s
// A corner must be sinking at least this fast (m/s, down) for its time-below to
// count toward a wreck -- a parked or rebounding corner that is merely low is a
// scrape, not a crash (see the domainExceeded block).
const CRASH_SINK = -0.4; // m/s

// Viscous-equivalent damping ratio of an ENGAGED bump/droop stop, on the stop's
// own tangent stiffness. Modern stops are microcellular urethane (MCU) -- VERY
// lossy rubber, loss factor ~0.5-0.7 => zeta ~ 0.3. This matters because a deep
// landing stroke is stop-stiffened ~16x while the ride dampers stay sized for
// the soft main spring: their effective ratio collapses ~4x during exactly the
// impact stroke, so without the stop's own hysteresis a landing TRAMPOLINES
// (restitution e^2 ~ 0.32 measured at zeta 0.15; realistic cars thud and stay).
const STOP_ZETA = 0.3;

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
    this._stroke = new Array(layout.wheelCount).fill(0); // per-corner stroke (renderer readout)
    this._sig = null; // signature of the cached step-invariant constants
    this.reset();
  }
  reset() {
    this.z = 0; this.vz = 0;    // heave (m, m/s), + up
    this.phi = 0; this.p = 0;   // roll angle + rate; +phi raises the left side
    this.theta = 0; this.q = 0; // pitch angle + rate; +theta raises the nose
    if (this._stroke) this._stroke.fill(0);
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
    const bodyLen = c.cgToFront + c.cgToRear; // the BODY, not the wheelbase (see quarter note)
    const sig = `${m},${c.rideFreq},${c.rideZeta},${c.cgHeight},${W},${c.cgToRearAxle},${c.cgToFrontAxle},${L},${bodyLen}`;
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
    // Body-length box: the wheelbase box under-read Iyy ~2.4x (body overhangs the
    // axles); pitch/roll get the same calibration care Izz always had.
    const box = boxInertia(m, bodyLen, W, H);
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
      // Massless road-follower wheel: the hub tracks the road while the spring
      // can reach it, so the visual stroke is the spring deviation clamped at
      // free length (u = staticDefl is exactly where contact force reaches 0).
      this._stroke[i] = Math.min(u, staticDefl);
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
  strokeZ(i) { return this._stroke[i]; }
  get name() { return "compliant"; }
  get label() { return "Compliant (springs)"; }
  get controls() { return SUSPENDED_CONTROLS; }
}

const QUARTER_CONTROLS = [
  ...SUSPENDED_CONTROLS,
  { key: "unsprungMass", label: "Unsprung mass", min: 20, max: 350, step: 5, fmt: (v) => `${Math.round(v)} kg` },
  { key: "tyreZeta", label: "Tyre damping", min: 0, max: 0.2, step: 0.01, fmt: (v) => v.toFixed(2) },
  { key: "reboundRatio", label: "Rebound ratio", min: 1, max: 3, step: 0.1, fmt: (v) => `${v.toFixed(1)}x` },
];

// QUARTER-CAR: the compliant body PLUS a real unsprung mass and vertical tyre
// spring at each corner -- the classic quarter-car stack, four of them coupled
// through the rigid body (a "7-DOF full-car ride model": z, phi, theta + 4 wheel
// heaves). Two springs in series with a mass between them is what makes a BUMP a
// real event: the tyre (stiff, ~250 kN/m) swallows the first edge of a step in
// road height, the wheel (light, ~45 kg) hops on it at ~12 Hz, and the body
// (soft springs, ~1.5 Hz) leans/dives after it -- three separated time scales,
// all emergent. Wheel-lift and touchdown come from the tyre force flooring at 0
// (a patch pushes, never pulls); grip fluctuation over rough road falls out of
// the contact load feeding the tyre model.
//
// The load the grip model receives is the TYRE spring/damper force -- the actual
// contact patch force -- not the suspension force (they differ by the wheel's
// own dynamics, which is the entire point of carrying the unsprung mass).
//
// DOMAIN LIMIT (rollover onset): the quasi-static lean is valid through wheel
// lift, and TRANSIENT lift (bumps, kerbs, flicks) is bounded and recovers
// exactly. But under SUSTAINED lateral acceleration past both-inner-wheel lift
// (~1.45 g default car; needs slick-grade grip), a small-angle spring model has
// no roll equilibrium left -- the outer corner's roll authority is capped by the
// heave balance, so phi runs away: that IS rollover beginning (~5% below the
// geometric tip threshold g*t/2h). Holding the steady two-wheel lean a real car
// exhibits between lift and tip needs the roll pivot to MIGRATE to the outer
// contact line -- large-angle geometry, the tip-over stage, not patched here.
export class QuarterCarChassis extends Chassis {
  constructor(cfg, layout) {
    super();
    this.cfg = cfg;
    this.layout = layout;
    this.pos = layout.wheels.map((w) => w.pos);
    this._Fz = new Array(layout.wheelCount); // persistent output buffer
    this._sig = null;
    this.reset();
  }
  reset() {
    const n = this.layout.wheelCount;
    this.z = 0; this.vz = 0;    // sprung-body heave deviation (m, m/s), + up
    this.phi = 0; this.p = 0;   // roll angle + rate; +phi raises the left side
    this.theta = 0; this.q = 0; // pitch angle + rate; +theta raises the nose
    this.zw = new Array(n).fill(0);  // wheel-hub heave deviation from ride height (m)
    this.vzw = new Array(n).fill(0); // wheel-hub vertical velocity (m/s)
    this._prevRoadZ = null; // last substep's road heights (for the road-rate term)
    this._reseat = true; // seat the wheels on the road at the next step (spawn placement)
    this._cornerBelowT = 0; // how long a body corner has been under the local ground (s)
    this._crashed = false; // the driving model's domain has been exceeded (game resets)
  }
  invalidateRoad() { this._prevRoadZ = null; this._reseat = true; }
  // Seat the car ON the road: wheels at their contact height, body on the plane
  // through the contact points (least-squares; exact for any planar road), wheel
  // velocities carried by the body so no stroke-rate transient. This is spawn /
  // placement semantics -- a car SELECTED onto a slope is parked on it, not
  // materialised at flat-earth height and dropped through a 20 cm tyre
  // compression (with the stiff tyre spring that "arrival" is a 7x-mg load
  // spike). Runs after reset() and invalidateRoad() -- exactly the events where
  // the road height under the car is allowed to be discontinuous.
  _seat(roadZ) {
    const N = this.layout.wheelCount;
    let sz = 0, szy = 0, szx = 0, sy2 = 0, sx2 = 0, sx = 0;
    for (let i = 0; i < N; i++) {
      const zr = roadZ ? roadZ[i] : 0;
      const py = this.pos[i][1], pxp = this._pxp[i];
      sz += zr; szy += zr * py; szx += zr * pxp;
      sy2 += py * py; sx2 += pxp * pxp; sx += pxp;
    }
    // Roll decouples (left/right symmetric layout); heave and pitch share a 2x2
    // normal system because the sprung-CG lever arms need not sum to zero.
    const det = N * sx2 - sx * sx;
    this.z = (sz * sx2 - sx * szx) / det;
    this.theta = (N * szx - sx * sz) / det;
    this.phi = szy / sy2;
    for (let i = 0; i < N; i++) {
      this.zw[i] = roadZ ? roadZ[i] : 0;
      this.vzw[i] = this.vz + this.p * this.pos[i][1] + this.q * this._pxp[i];
    }
  }
  // Step-invariant constants, re-derived only when cfg/layout actually change
  // (same signature-guard pattern as the compliant chassis).
  _ensureConstants(tyreRates, tyreClearance, tyreRimRate) {
    const c = this.cfg, N = this.layout.wheelCount, m = c.mass;
    if (!Array.isArray(tyreRates) || tyreRates.length !== N || tyreRates.some((k) => !Number.isFinite(k) || !(k > 0))) {
      throw new RangeError("one finite positive derived tyre rate is required per corner");
    }
    // Rim-stop geometry/stiffness per corner (optional; absent -> no rim contact, e.g. simpler tests).
    // A tyre bottoms onto its rim at `clearance`; past that `rimRate` carries the excess (see below).
    this._tyreH = Array.isArray(tyreClearance) ? tyreClearance.slice() : new Array(N).fill(Infinity);
    this._rimRate = Array.isArray(tyreRimRate) ? tyreRimRate.slice() : new Array(N).fill(0);
    const L = this.layout.wheelBase, W = (c.frontTrack + c.rearTrack) / 2;
    const sig = `${m},${c.rideFreq},${c.rideZeta},${c.reboundRatio},${c.unsprungMass},${tyreRates.join(",")},${this._tyreH.join(",")},${this._rimRate.join(",")},${c.tyreZeta},${c.cgHeight},${W},${c.cgToRearAxle},${c.cgToFrontAxle},${L},${c.cgToFront + c.cgToRear}`;
    if (sig === this._sig) return;
    this._sig = sig;
    // Mass split. The unsprung mass (hub + brake + wheel + tyre) leaves the springs;
    // what rides on them is the sprung mass. The guard CONSERVES total mass: the
    // effective per-corner unsprung mass is capped so the corners can never claim
    // more than 80% of the car -- flooring the sprung remainder instead would
    // FABRICATE weight (preloads summing past m*g = free grip, and a negative
    // sprung-CG height leaning the body INTO turns). Presets are lint-gated far
    // from this envelope; only silly slider combos reach the cap.
    const mus = Math.min(c.unsprungMass, (0.8 * m) / N);
    const ms = m - N * mus;
    this._mus = mus;
    this._ms = ms;
    // Sprung CG plan position. The unsprung masses sit AT the axles, so unless the
    // car is 50/50 their removal shifts the sprung CG off the total CG by x_s. All
    // body lever arms use px' = px - x_s (moments about the SPRUNG CG) -- with the
    // preloads below, the parked car is then an EXACT fixed point: no residual
    // pitch moment, frame-0 loads are the static weights to machine precision.
    let sumPx = 0, sumRw = 0;
    for (const w of this.layout.wheels) { sumPx += w.pos[0]; sumRw += w.radius; }
    const xs = (-mus * sumPx) / ms;
    this._pxp = this.layout.wheels.map((w) => w.pos[0] - xs);
    // Sprung CG height from the static moment split m*h_cg = ms*hs + sum(mus*r_w):
    // the unsprung CG sits at wheel-centre height, so the sprung CG is slightly
    // ABOVE the total CG. This is what makes the steady-state transfer exact.
    // Floored at 0: the sprung CG cannot sit below the road (only reachable with
    // an extreme unsprung fraction on a very low-CG cfg).
    const hs = Math.max((m * c.cgHeight - mus * sumRw) / ms, 0);
    this._hs = hs;
    // Suspension spring/damper per corner, from the SPRUNG mass (so rideFreq is the
    // suspension's own natural frequency; the body-on-series-stack rides slightly
    // lower, ~x0.95 at defaults -- the honest two-spring physics, not corrected away).
    const w0 = 2 * Math.PI * c.rideFreq;
    this._ks = (ms * w0 * w0) / N;
    this._cs = (2 * c.rideZeta * ms * w0) / N;
    // Per-corner tyre springs come from each fitted construction's structural +
    // pressure membrane law. Light damping is quoted on each wheel-hop mode.
    this._kt = tyreRates.slice();
    this._ct = tyreRates.map((k) => 2 * c.tyreZeta * Math.sqrt(k * mus));
    // Preloads. The SPRUNG static corner loads solve the sprung body's own statics
    // (force + pitch moment about x_s); the tyre then carries that plus the wheel's
    // weight. Summed they reproduce the whole-car static corner weights exactly
    // (both distributions have the same total and the same moment about the origin).
    const a = c.cgToFrontAxle, b = c.cgToRearAxle;
    const sF = (ms * GRAVITY * (b + xs)) / L / 2; // per front wheel
    const sR = (ms * GRAVITY * (a - xs)) / L / 2; // per rear wheel
    this._preS = this.layout.wheels.map((w) => (w.axle === 0 ? sF : sR));
    this._preT = this._preS.map((p) => p + mus * GRAVITY);
    this._sdefl = this._preS.map((p) => p / this._ks); // static suspension deflection
    // Unsprung load transfer: each axle's unsprung inertial couple (m_us pair at
    // hub height r_w) is reacted through the rigid links as a vertical force pair
    // on the WHEEL HUBS -- the couple pushes the outer hub DOWN into its tyre and
    // lifts the inner, instant and zero-sum per axle. Routing it into the wheel
    // EOM (not the output) keeps sum(N) = sum(F_tyre) identically, lets
    // wheel-lift emerge from the tyre floor, and preserves the exact whole-car
    // m*a*h/t steady transfer (ms*hs + unsprung couples = m*h_cg by construction).
    // Signs: at the wheel's static balance F_t = F_s + mus*g - fu, so the hub
    // force fu must be NEGATIVE (downward) on the side that gains contact load.
    // Lateral: fu = coefLat*ay with coefLat = mus*r_w/py -- negative on the right
    // (py < 0), which is the gaining side under +ay (leftward accel, left turn,
    // centrifugal load rightward). The axle couple 2*mus*ay*r_w is reacted across
    // its own track t = 2|py|. Longitudinal: fu = coefLong*ax, front hubs pushed
    // up under +ax (front unloads), couple N*mus*ax*r_w over the wheelbase.
    this._coefLat = this.layout.wheels.map((w) => (mus * w.radius) / w.pos[1]);
    this._coefLong = this.layout.wheels.map((w) => ((w.axle === 0 ? 1 : -1) * (N / 2) * mus * w.radius) / L);
    // Sprung-body inertia from the BODY box, not the wheelbase: the body extends
    // past the axles (4.4 m vs 2.74 m on the reference car), and boxInertia's
    // length term dominates Iyy. The old wheelbase box sat ~2.4x below measured
    // car values -- invisible in ground driving (it hid inside ride tuning), but
    // airborne every free rotation rate scales as 1/Iyy: this constant is the
    // difference between a rally-plausible nose-down and a front flip. (Izz was
    // always calibrated separately via dynamicIndex; pitch/roll now get the same
    // care. Sanity: Iyy/(m*a*b) should land in the real-car ~0.7-1.1 band.)
    const bodyLen = c.cgToFront + c.cgToRear;
    const box = boxInertia(ms, bodyLen, W, 2 * hs);
    this._Ixx = box.Ixx;
    this._Iyy = box.Iyy;
    // Mean driven radius for the wheel-spin bookkeeping (renderer-independent).
    this._meanRw = sumRw / N;
    // Crash-domain geometry (see the domainExceeded block in computeLoads):
    // body-box bottom corners in the sprung-CG frame, the floor-pan height, and
    // the per-axis quasi-static tip angles -- roll tips over the half-TRACK,
    // pitch over the shorter CG->axle distance, both from the WHOLE-car CG
    // height (the tip criterion is about the whole car, not the sprung body).
    this._zClear = 0.35 * c.cgHeight; // floor-pan ground clearance (renderer's box floor)
    this._crashCorners = [
      [c.cgToFront - xs, c.halfWidth], [c.cgToFront - xs, -c.halfWidth],
      [-c.cgToRear - xs, c.halfWidth], [-c.cgToRear - xs, -c.halfWidth],
    ];
    this._tipRoll = Math.atan(W / 2 / c.cgHeight) * 1.05; // +5% margin past the derived angle
    this._tipPitch = Math.atan(Math.min(c.cgToFrontAxle, c.cgToRearAxle) / c.cgHeight) * 1.05;
  }
  // ax/ay: the CONTACT-force specific acceleration (per-wheel planar tyre forces
  // summed / m) -- NOT total coordinate accel. Contact forces act at ground level,
  // so they (and only they) generate the lean/dive couples; aero drag acts ~at the
  // CG (no couple) and gravity is not a contact force. This is also what makes a
  // car PARKED on a slope carry the real downhill axle shift (the holding forces
  // at the patches ARE contact forces), and an airborne car carry none (no patch,
  // no couple -- spin is conserved without any flag). wheelPitchTorque: the
  // equal-and-opposite of the spin-up torque the chassis applies to the wheels
  // (drive/brake through mounts and calipers), + nose-up -- the real mechanism
  // behind throttle-wheelies and in-air pitch authority.
  computeLoads(ax, ay, h, roadZ, wheelPitchTorque = 0, tyreRates, tyreClearance, tyreRimRate) {
    this._ensureConstants(tyreRates, tyreClearance, tyreRimRate);
    if (this._reseat) { this._seat(roadZ); this._reseat = false; }
    const N = this.layout.wheelCount;
    const mus = this._mus, ms = this._ms;
    const ks = this._ks, kt = this._kt, ct = this._ct, Fz = this._Fz;
    const prev = this._prevRoadZ;
    let sumF = 0, mRoll = 0, mPitch = 0;
    for (let i = 0; i < N; i++) {
      const py = this.pos[i][1], pxp = this._pxp[i];
      const zr = roadZ ? roadZ[i] : 0;
      // Road height rate under this corner -- the sampled material derivative as
      // the car moves over the field (matters: 4.5 m/s on a 15% grade at 120 km/h;
      // the tyre damper must see it or slopes get a phantom damping force).
      const zrDot = prev ? (zr - prev[i]) / h : 0;
      // Body corner and wheel kinematics (deviation form; u > 0 = extension).
      const zb = this.z + this.phi * py + this.theta * pxp;
      const vzb = this.vz + this.p * py + this.q * pxp;
      const us = zb - this.zw[i]; // suspension stroke deviation
      // Suspension spring + progressive bump-stop. Quadratic rising rate through
      // the rubber's working range; past pen = staticDefl the rubber is at its
      // solid rate and the curve continues LINEAR (C1) -- same peak tangent
      // stiffness (16*ks), so deep crash penetration cannot stack unbounded
      // stiffness onto the integrator (that was a real NaN at panel extremes).
      const sd = this._sdefl[i];
      const q8 = (8 * this._preS[i]) / (sd * sd);
      const pen = -us - BUMP_GAP_FRAC * sd;
      let fStop = 0, kStopTan = 0;
      if (pen > 0) {
        fStop = pen <= sd ? q8 * pen * pen : q8 * sd * (2 * pen - sd);
        kStopTan = 2 * q8 * Math.min(pen, sd);
      }
      // Droop stop: the bump-stop's mirror on the EXTENSION side. The strut tops
      // out past the droop gap and loads at its solid rate, so a hanging wheel
      // stops ~9 cm below ride height (not the spring-only 13+ cm) and a lifted
      // corner can't stretch the model apart. Same normalised quadratic->linear
      // (C1) shape and the same 16*ks tangent cap => same stability bound.
      const dpen = us - BUMP_GAP_FRAC * sd;
      if (dpen > 0) {
        fStop -= dpen <= sd ? q8 * dpen * dpen : q8 * sd * (2 * dpen - sd);
        kStopTan = 2 * q8 * Math.min(dpen, sd);
      }
      // Stop HYSTERESIS: rubber stops are strongly lossy (MCU, loss factor
      // ~0.5-0.7), not elastic. Without it a hard landing stores the stroke in a
      // lossless quadratic spring and TRAMPOLINES the car back off the ground
      // (restitution e^2 ~ 0.36 measured) -- energy the ride dampers can't reach
      // (they're sized for the soft main spring; the stop stiffens the stroke
      // ~16x). Viscous-equivalent on the engaged stop's tangent stiffness and
      // the mass the stroke actually moves -- the SPRUNG corner riding down
      // through the stop, not the light wheel (sizing on m_us under-damps the
      // landing 2.7x). Folded into the same IMPLICIT solve: stable at any value.
      const cStop = kStopTan > 0 ? 2 * STOP_ZETA * Math.sqrt(kStopTan * (ms / N + mus)) : 0;
      const fSpringS = this._preS[i] - ks * us + fStop; // non-damper suspension force
      // Tyre spring: in contact only while compressed past its preload deflection
      // (fSpring > 0); an airborne tyre makes no force and damps nothing.
      let fSpringT = this._preT[i] - kt[i] * (this.zw[i] - zr);
      // RIM STOP (Stage 12): the linear tyre spring above under-reads a hard bottoming badly (the real
      // tyre stiffens ~10x onto its rim). When the tyre compression preT/kt - (zw - zr) exceeds the
      // sidewall clearance H, the wheel flange is on the road and the near-rigid rim carries the
      // excess in PARALLEL. Modelled exactly like the suspension bump-stop: an added force plus an
      // implicit viscous-equivalent damper sized on its tangent, so the stiff (2.5+ MN/m) rim rate
      // can't break the explicit-spring bound. Engages only on extreme overload; never in normal ride.
      const tyreDef = this._preT[i] / kt[i] - (this.zw[i] - zr);
      const rimPen = tyreDef - this._tyreH[i];
      let cRim = 0;
      if (rimPen > 0 && this._rimRate[i] > 0) {
        fSpringT += this._rimRate[i] * rimPen;
        // Viscous-equivalent damper on the engaged rim tangent, sized on the corner mass it decelerates
        // (like cStop). ESTIMATE, not measured: it borrows the bump-stop STOP_ZETA and the whole-corner
        // effective mass as a stand-in for real rim/road (steel-on-asphalt) contact loss, pending data.
        // It is NOT load-bearing for STABILITY (the ride + bump-stop damping already bound the stiff rim
        // in every reachable config), but it is a physical lossy-contact term -- it reduces the bottoming
        // rebound (pinned by rim-damps in quarter-oracle). _rimDampScale is that test's zeroing hook.
        cRim = (this._rimDampScale ?? 1) * 2 * STOP_ZETA * Math.sqrt(this._rimRate[i] * (ms / N + mus));
      }
      const contact = fSpringT > 0;
      // Damper coefficients this substep. Rebound -- the suspension EXTENDING,
      // u_dot = vzb - vzw > 0, the wheel dropping away from the body -- can run
      // stiffer than bump via reboundRatio (real dampers are, 2-3x); the default
      // 1.0 is symmetric. Selection is by current stroke direction; the MAGNITUDE
      // is integrated implicitly below, so any setting is stable.
      const csi = (vzb - this.vzw[i] > 0 ? this._cs * this.cfg.reboundRatio : this._cs) + cStop;
      const cti = (contact ? ct[i] : 0) + cRim; // rim contact damps the wheel implicitly (see cRim above)
      // Unsprung inertial transfer force (state-independent; see _ensureConstants).
      const fu = this._coefLat[i] * ay + this._coefLong[i] * ax;
      // Wheel velocity update, dampers IMPLICIT in the wheel's own velocity:
      //   m*v' = m*v + h*(F_explicit + cs*(vzb - v') + ct*(zrDot - v'))
      // -> v' = (v + (h/m)*(F_explicit + cs*vzb + ct*zrDot)) / (1 + h*(cs+ct)/m).
      // Unconditionally stable in the damper coefficients -- an explicit damper
      // here diverges on heavy presets (cs scales with vehicle mass, m_us doesn't;
      // the bus breaks the explicit bound at its stock settings). The SPRING side
      // stays symplectic-explicit: the worst in-range stack (2 MN/m tyre + the
      // 16*ks stop tangent + a 20 kg wheel) sits at omega*h ~ 2.2, past the
      // undamped bound of 2 -- it is the implicit damper at the panel's rideZeta
      // floor (0.1) that holds it (bound ~ sqrt(4 + 2*h*c/m)). Do not lower the
      // rideZeta panel floor without re-deriving that margin.
      const fExpl = (contact ? fSpringT : 0) - fSpringS - mus * GRAVITY + fu;
      let vzwNew =
        (this.vzw[i] + (h / mus) * (fExpl + csi * vzb + cti * zrDot)) /
        (1 + (h * (csi + cti)) / mus);
      // Forces consistent with the solved wheel velocity. The suspension damper
      // reaction on the body uses the SAME force (Newton's third law); the tyre
      // force is the OUTPUT load, floored at 0 (a patch never pulls -- if a hard
      // rebound out-runs the spring the tyre simply leaves the road).
      let fT = 0;
      if (contact) {
        fT = fSpringT - cti * (vzwNew - zrDot);
        if (fT < 0) {
          // The damper out-ran the spring: contact broke WITHIN the substep. The
          // patch cannot pull, so re-solve the wheel with the tyre force absent
          // entirely -- the dynamics see the same zero the output reports (no
          // phantom adhesion impulse decelerating a separating wheel).
          fT = 0;
          vzwNew =
            (this.vzw[i] + (h / mus) * (-fSpringS - mus * GRAVITY + fu + csi * vzb)) /
            (1 + (h * csi) / mus);
        }
      }
      const fS = fSpringS - csi * (vzb - vzwNew);
      Fz[i] = fT;
      this.vzw[i] = vzwNew;
      sumF += fS; mRoll += fS * py; mPitch += fS * pxp;
    }
    // Sprung-body dynamics: suspension forces + the sprung contact-force couples
    // (about the sprung CG, at the sprung CG height) + the wheel-spin reaction
    // torque (pitch only -- wheels spin about the pitch axis). Steady ground
    // transfer totals m*a*h_cg/L + I_wheels*a/(r*L) -- the honest wheel-spin
    // inertia share (~0.7%); airborne the couples vanish with the contact forces
    // and the reaction alone remains: angular momentum bookkeeping is exact.
    const zdd = (sumF - ms * GRAVITY) / ms;
    const phidd = (mRoll + ms * ay * this._hs) / this._Ixx;
    const thetadd = (mPitch + ms * ax * this._hs + wheelPitchTorque) / this._Iyy;
    // Semi-implicit (symplectic) update: rates, then positions -- wheels included.
    this.vz += h * zdd; this.z += h * this.vz;
    this.p += h * phidd; this.phi += h * this.p;
    this.q += h * thetadd; this.theta += h * this.q;
    for (let i = 0; i < N; i++) this.zw[i] += h * this.vzw[i];
    // Remember this substep's road heights for the next road-rate estimate.
    if (roadZ) {
      if (!this._prevRoadZ) this._prevRoadZ = new Array(N);
      for (let i = 0; i < N; i++) this._prevRoadZ[i] = roadZ[i];
    } else if (prev) {
      this._prevRoadZ = null; // terrain went flat: drop the stale samples
    }
    // ---- Crash-domain detection (a read-only report; NO physics consumes it).
    // The driving model's domain ends when the BODY meets the ground -- that
    // contact regime (scraping steel, no suspension behind it) is a crash, not
    // a fifth tyre. Two clauses:
    //  * CORNER: any body-box bottom corner below its LOCAL ground (nearest
    //    wheel's road sample -- never the z=0 datum, which false-fires downhill
    //    on a slope) for longer than a clean bottoming stroke (CRASH_DWELL).
    //    A flat hard landing dips under briefly = a scrape; a corner dug in
    //    while rolled stays under = a wreck.
    //  * TIP: attitude past the per-axis static tip angle WHILE any tyre still
    //    touches -- it is a contact-line moment criterion; an airborne car at
    //    60 deg is just rotated, nothing irreversible until contact.
    // sin/cos (not small-angle): a boundary detector must stay honest at the
    // angles where the linearised dynamics are already fiction.
    {
      const sph = Math.sin(this.phi), cph = Math.cos(this.phi);
      const sth = Math.sin(this.theta), cth = Math.cos(this.theta);
      const floorDrop = (this._hs - this._zClear) * cph * cth;
      // Ground under each CORNER, not under its nearest wheel: the bumpers
      // overhang the axles (2.7 m on the bus), so on a grade the wheel's sample
      // is off by grade*overhang -- enough to hold a long body "below ground"
      // through a whole downhill drive (probed: the bus false-crashed on every
      // descent). Fit the local road PLANE through the four wheel samples
      // (least squares; the first-order Taylor of the height field -- exact on
      // any planar grade, the case that was failing) and evaluate it at the
      // corner's own plan position.
      let g0 = 0, gx = 0, gy = 0;
      if (roadZ) {
        let sz = 0, szx = 0, szy = 0, sx = 0, sx2 = 0, sy2 = 0;
        for (let i = 0; i < N; i++) {
          const px = this.pos[i][0], py = this.pos[i][1];
          sz += roadZ[i]; szx += roadZ[i] * px; szy += roadZ[i] * py;
          sx += px; sx2 += px * px; sy2 += py * py;
        }
        const det = N * sx2 - sx * sx; // py's are L/R symmetric: gy decouples
        g0 = (sz * sx2 - sx * szx) / det;
        gx = (N * szx - sx * sz) / det;
        gy = szy / sy2;
      }
      let cornerMin = Infinity, cornerVel = 0;
      for (const [px, py] of this._crashCorners) {
        const zr = g0 + gx * px + gy * py; // road plane at the corner itself
        const hc = this._hs + this.z + sph * py + sth * px - floorDrop - zr;
        if (hc < cornerMin) { cornerMin = hc; cornerVel = this.vz + this.p * py + this.q * px; }
      }
      // A corner being DRIVEN into the ground is a wreck; a corner that is merely
      // LOW is a scrape. Two non-wreck ways to sit low that must NOT count (both
      // probed as false-fires): a long body PARKED on a slope (its overhang dips
      // below the wheel's road sample though the ground under the corner is
      // higher -- but it isn't moving), and a soft/heavy car momentarily bottoming
      // a hard-but-clean landing (deep, but rebounding). Both are distinguished
      // from a dig by the corner's DOWNWARD velocity: only accumulate the dwell
      // while the lowest corner is genuinely sinking. This is R5's specified
      // qualifier (dwell + downward velocity); the first cut shipped dwell only.
      this._cornerBelowT = (cornerMin < 0 && cornerVel < CRASH_SINK) ? this._cornerBelowT + h : 0;
      let anyContact = false;
      for (let i = 0; i < N; i++) if (Fz[i] > 0) { anyContact = true; break; }
      const tipped = anyContact &&
        (Math.abs(this.phi) > this._tipRoll || Math.abs(this.theta) > this._tipPitch);
      if (tipped || this._cornerBelowT > CRASH_DWELL) this._crashed = true;
    }
    return Fz;
  }
  // Latched until reset(): the wreck happened even if the state wanders on.
  get domainExceeded() { return this._crashed; }
  get rollAngle() { return this.phi; }
  get pitchAngle() { return this.theta; }
  // Heights for the renderer, measured against the LOCAL ground (last road
  // sample), not the flat datum -- flying off a drop must read as height even
  // though the body z barely moved; driving up a ramp must NOT read as flight.
  get heightAboveGround() {
    if (!this._prevRoadZ) return this.z;
    let m = 0;
    for (const zr of this._prevRoadZ) m += zr;
    return this.z - m / this._prevRoadZ.length;
  }
  // Stroke deviation (+ = extension): body corner attach minus hub, both in
  // the shared heave datum -- bounded by the bump/droop stops, never metres.
  // (_pxp exists after the first computeLoads; before that everything is 0.)
  strokeZ(i) {
    if (!this._pxp) return 0;
    return this.z + this.phi * this.pos[i][1] + this.theta * this._pxp[i] - this.zw[i];
  }
  tyreDeflection(i) {
    if (!this._preT || !this._kt || !this.zw) return null;
    const zr = this._prevRoadZ ? this._prevRoadZ[i] : 0;
    return Math.max(0, this._preT[i] / this._kt[i] - (this.zw[i] - zr));
  }
  get label() { return "Quarter-car (ride)"; }
  get controls() { return QUARTER_CONTROLS; }
}

// The full chassis registry. We standardised on the QUARTER-CAR (the 7-DOF latest: the full 6-DOF sprung
// body PLUS per-corner unsprung mass + vertical tyre spring, so it alone models real bumps, wheel hop, kerb
// loads, and going airborne/jumps/crash). It's now first (= makeChassis fallback) and the vehicle default.
// The older load models stay in the code -- makeChassis still resolves them (goldens, any persisted pick),
// and they carry `deprecated: true` so CHASSIS_MENU hides them from the garage dropdown: Compliant is the
// previous 6-DOF default (no airborne); Sprung is the lighter roll/pitch-lag model (reduces to Rigid at
// steady state); Rigid is the instant quasi-static algebra.
export const CHASSIS = [
  { name: "quarter", label: "Quarter-car (ride)", make: (cfg, layout) => new QuarterCarChassis(cfg, layout) },
  { name: "compliant", label: "Compliant (springs)", deprecated: true, make: (cfg, layout) => new SuspendedChassis(cfg, layout) },
  { name: "sprung", label: "Sprung (roll/pitch)", deprecated: true, make: (cfg) => new SprungChassis(cfg) },
  { name: "rigid", label: "Rigid (quasi-static)", deprecated: true, make: (cfg) => new RigidChassis(cfg) },
];
// What the garage dropdown offers: the active (non-deprecated) chassis only. The registry above stays full
// so nothing that references a deprecated model by name (garage, goldens, restore) breaks.
export const CHASSIS_MENU = CHASSIS.filter((ch) => !ch.deprecated);

export function makeChassis(name, cfg, layout) {
  const entry = CHASSIS.find((ch) => ch.name === name) || CHASSIS[0];
  return entry.make(cfg, layout);
}
