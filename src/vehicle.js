// Twin-track (per-wheel) car physics.
//
// Each of the 4 wheels has its own vertical load, slip angle, longitudinal slip
// ratio and rotational speed. Tire forces use a linear-with-friction-circle
// model so longitudinal and lateral grip compete (spin the wheels and you lose
// cornering force -> power oversteer). Engine torque comes from a torque curve
// through an automatic gearbox and a rear differential whose lock can be tuned
// from open to fully locked (the "LSD"). Front wheels steer with Ackermann
// geometry. SI units throughout: m, kg, N, Nm, rad, s.

import { clamp, approach, boxInertia } from "./utils.js";
import { makeGearbox } from "./transmission.js";
import { makeDriveline } from "./driveline.js";
import { makePowerplant } from "./powerplant.js";
import { makeAids } from "./aids.js";
import { makeTyre, LOAD_EPSILON } from "./tyre.js";
import { makeChassis } from "./chassis.js";
import { compileLayout, makeSpec } from "./layout.js";
import { makeTerrain } from "./terrain.js";

const GRAVITY = 9.81;
const FLAT_NORMAL = Object.freeze([0, 0, 1]); // the road normal on flat ground (shared, not per-wheel allocated)

// Contact-relative camber (rad): the wheel's inclination measured against the LOCAL road
// normal, not the chassis vertical -- so banking / uneven terrain is handled correctly. A
// wheel standing chassis-vertical (chassisCamber 0) on a bank IS cambered w.r.t. the road by
// the bank angle. `chassisCamber` (static + body roll) tilts the wheel about its rolling axis;
// `wheelHeading` (body heading + steer) orients it in world; `roadNormal` is the world contact
// normal (== [0,0,1] on flat). Build the wheel's spin axis S (horizontal lateral S0 tilted by
// chassisCamber about the rolling axis); the signed inclination of S out of the road plane --
// i.e. contact camber -- is asin(n.S) for unit vectors (the component of S along the normal is
// sin of its angle to the plane). This holds for ANY normal, including combined longitudinal
// grade + bank + steer; atan2(n.S, n.U) was only equivalent when the normal had no rolling-axis
// component. Flat (n=Z): asin(sinγ)=chassisCamber; a bank adds its lateral component; a
// longitudinal grade slightly reduces it by cos(grade) (the vertical camber-lean projected onto
// a tilted normal). DORMANT: not read by the force path yet -- for Stage 3 activation; sign
// convention confirmed at the rolling-test wiring.
export function contactRelativeCamber(chassisCamber, wheelHeading, roadNormal) {
  const cs = Math.cos(wheelHeading), sn = Math.sin(wheelHeading);
  const s0x = -sn, s0y = cs; // horizontal lateral (spin axis, un-cambered) = left of the rolling dir
  const cg = Math.cos(chassisCamber), sg = Math.sin(chassisCamber);
  const Sx = s0x * cg, Sy = s0y * cg, Sz = sg; // wheel spin axis  S = S0*cosγ + Z*sinγ (unit)
  const [nx, ny, nz] = roadNormal;
  return Math.asin(clamp(nx * Sx + ny * Sy + nz * Sz, -1, 1));
}

// (Engine torque curve, cranking/idle/limiter constants -> powerplant.js)

// Pristine defaults (never mutated) so the tuning panel can reset.
export const DEFAULTS = {
  // Body / geometry
  mass: 1300, // kg
  dynamicIndex: 0.85, // yaw inertia Izz = mass * cgToFrontAxle * cgToRearAxle * this
                      // (the "dynamic index" Izz/(m*a*b); ~1 = mass at the axles, cars ~0.8-1.0)
  cgToFrontAxle: 1.32, // CG -> front axle (m)
  cgToRearAxle: 1.42, // CG -> rear axle (m)
  cgToFront: 2.2, // CG -> front bumper (visual)
  cgToRear: 2.2, // CG -> rear bumper (visual)
  halfWidth: 0.9, // half body width (visual)
  frontTrack: 1.62, // front axle L/R wheel spacing (m)
  rearTrack: 1.62, // rear axle L/R wheel spacing (m)
  // Wheel OFFSET (ET, mm): the real spec value, and the reference the track above
  // is quoted at. The hub mounting-flange spacing is the physical invariant
  // (= track + 2*ET); given fixed hubs, a higher ET tucks the wheel IN (narrower
  // track), a lower/negative ET pokes it OUT. The offset slider (tweaks.js) holds
  // the flange fixed and moves track by dTrack = -2*dET, so changing offset is
  // real geometry. At the authored default nothing moves (track already reflects
  // this ET) -- these defaults are inert until the slider is touched.
  frontOffset: 40,
  rearOffset: 40,
  cgHeight: 0.55, // CG height -> weight transfer (m)
  bodyModelUrl: null, // optional GLB mesh for the body (renderer.js); null = the procedural box.
  bodyModelStrip: null, // optional regex SOURCE (string): GLB node names matching it are removed before
  // fitting -- used to drop imported wheel/brake meshes so only our procedural cylinders show.
  bodyBrakeLights: null, // optional GLB pre-load mod (src/gl/modelMods.js): "rear" -> synthesize red brake
  // lights from the rear faces of the model's Lights/Emission mesh, lit by the brake pedal. null = none.
  // Purely cosmetic: the renderer FITS the model to the dims above -- it never feeds them back, so
  // the physics (weight transfer, track, wheelbase) stays driven by the numbers here, not the mesh.
  // Fit-tuning (also cosmetic -- the mesh is fitted to the envelope, then nudged by these to line its
  // wheel arches up with the physics wheels, since imported models aren't centred on their axles):
  bodyModelDX: 0, // fore/aft shift of the mesh (m, + = forward)
  bodyModelDZ: 0, // vertical shift of the mesh (m, + = up)
  bodyModelScale: 1, // uniform scale trim on the fitted mesh
  bodyModelWidth: 1, // lateral-only scale of the mesh (multiplies the width-axis fit ONLY): widen a mesh
  //                    whose mirrors/bodywork push its bounding box past the physics body -- so the body
  //                    lines up with the wheels while the mirrors spill over -- WITHOUT touching halfWidth (physics).
  bodyModelLength: 1, // fore/aft-only scale of the mesh (multiplies the length-axis fit ONLY): stretch or
  //                     squash the mesh along its length to line its wheel arches up with the physics
  //                     wheelbase, WITHOUT touching the physics Length. Stays centred at cx (+ bodyModelDX).
  // Cockpit (driver's-eye camera) point: where the driver's head sits, in the CAR's own frame --
  // a derivative of the car's centre, like every other dim here. Cosmetic only: the cockpit view
  // reads these (src/gl/renderer.js _syncCockpitCamera); the physics never does. Per-car presets
  // author real values; these defaults are a plausible generic sedan.
  cockpitFwd: -0.3, // head fore/aft of the CG (m, + = toward the nose)
  cockpitUp: 1.05, // eye height above the ground at rest (m)
  cockpitSide: 0.37, // seat centreline distance from the car's centreline (m, applies to L and R)
  cockpitSeats: "LR", // which seats EXIST, as letters: "L" left, "C" centre, "R" right. A car
  // without a "C" never offers the centre seat in the UI (the McLaren F1 is "LRC").
  // Cosmetic deposition scale: renderer maps 50% here to 5% alpha per stamp,
  // allowing overlapping contact patches to build darkness progressively.
  skidOpacity: 0.5,
  latXferDistF: 0.5, // front share of lateral (side-to-side) load transfer -- the roll-couple
  // distribution. 0.5 = even (legacy); >0.5 loads the front more -> understeer; <0.5 -> oversteer.
  // (Used by the RigidChassis; SprungChassis uses rollStiffFrac below.)

  // Chassis / suspension (vertical-load model -- see chassis.js). RigidChassis
  // (default) transfers load instantly. SprungChassis gives the body real
  // roll/pitch DOF so the transfer LAGS through a 2nd-order spring:
  rollFreq: 1.8, // body-roll natural frequency (Hz) -- sets the lag, not the total
  rollZeta: 0.45, // roll damping ratio (underdamped: a small lean overshoot then settle)
  pitchFreq: 2.0, // dive/squat natural frequency (Hz)
  pitchZeta: 0.55, // pitch damping ratio
  rollStiffFrac: 0.5, // SprungChassis front share of the lateral couple (= latXferDistF's role)
  rollGradient: 0.0524, // body lean, rad per g (~3 deg/g) -- telemetry + future tip-over hook
  // Compliant chassis (real heave/roll/pitch DOFs on four corner springs):
  rideFreq: 1.5, // suspension ride (heave) natural frequency (Hz); roll/pitch follow from geometry
  rideZeta: 0.4, // suspension damping ratio
  // Quarter-car chassis (adds a real unsprung mass + vertical tyre spring per corner).
  // Heavy vehicles MUST rescale these (see lintPreset): the tyre spring carries the
  // corner weight, so a bus on car values squats 13 cm into its tyres.
  unsprungMass: 45, // kg per corner: hub + brake + wheel + tyre (car ~35-55; truck ~300)
  tyreZeta: 0.05, // tyre vertical damping ratio on the wheel-hop mode (rubber is lightly damped)
  reboundRatio: 1.0, // rebound damping vs bump (real dampers run 2-3x; 1 = symmetric)

  // Tyres (grip, stiffness, relaxation, damping, diameter) are fitted PER AXLE
  // and live on the Tyre modules (tyre.js), not here.

  // Engine. The torque curve is fitted from the spec (peak torque @ rpm + peak
  // power @ rpm); these defaults DESCRIBE the legacy curve, so the stock engine
  // uses it verbatim (byte-identical) until you tune the shape.
  // peakTorque / peakPowerKw are the NET crank figures at WOT. They were recalibrated
  // (420->332, 254->170) when engine braking became throttle-gated: the old always-on
  // braking secretly ate ~88 Nm / ~84 kW off the headline numbers, so the car only ever
  // delivered ~332 Nm / ~167 kW. The new values are what it actually makes -- honest, and
  // they keep the default car's WOT acceleration unchanged.
  peakTorque: 332, // Nm (net at WOT)
  peakTorqueRpm: 4600, // rpm of peak torque
  peakPowerKw: 170, // kW at the power peak (net at WOT)
  peakPowerRpm: 6200, // rpm of peak power
  redlineRpm: 7400,
  revBounce: 250, // rpm the limiter lets the revs fall before re-firing (the "bounce"); 0 = sits on the limiter
  idleRpm: 900,
  engineBraking: 22, // Nm of engine braking per 1000 rpm, off-throttle
  evRegen: 30, // EV only: regen braking torque per 1000 rpm off-throttle (ICE ignores this)
  flywheelMass: 11, // kg -- heavier = lazy, momentum-rich revs; lighter = snappy & stall-prone

  // Clutch (sits between engine and gearbox)
  clutchMaxTorque: 650, // Nm the clutch holds when fully engaged
  clutchBite: 0.5, // bite point: pedal-release fraction where the plate first touches (torque begins)
  clutchTakeup: 0.25, // cushion band: release travel past the bite over which clamp builds to full
  clutchSlip: 0.0, // grabbiness loss: 0 normal .. 1 fully slipping (never grips)
  clutchless: false, // direct drive: rigid powerplant<->box coupling, no clutch at all

  // Gearbox: per-vehicle forward ratios (any length) + reverse + final drive. The
  // manual/AMT boxes read these live, so a preset can fit a 4-speed or a 9-speed.
  gearRatios: [3.6, 2.1, 1.48, 1.15, 0.95, 0.82], // legacy 6-speed (the reference car)
  reverseRatio: 3.4,
  finalDrive: 3.7,
  driveEfficiency: 0.9,
  upshiftRpm: 6500,
  downshiftRpm: 2700,
  reductionRatio: 9.0, // single-speed (EV) box: the one fixed motor->wheel reduction
  // Torque-converter automatic (slush box) -- the fluid coupling's character:
  stallSpeedRpm: 2200, // engine revs to ~here at WOT against a held turbine (launch / creep strength)
  stallTorqueRatio: 2.0, // torque multiplication at stall (SR=0), tapering to 1:1 at the coupling point
  couplingSR: 0.86, // speed ratio where the stator freewheels and TR reaches 1:1
  lockupSpeed: 5, // m/s above which the lock-up clutch may engage (with a high gear + matched speeds)
  lockupMinGear: 2, // never lock up below this gear (1st stays fluid)
  overrunBraking: 0.6, // lift-off engine braking through the converter (0 = free-wheel coast, 1 = ~rigid). Fluid slip makes it < a manual
  // Dual-clutch (DCT): the crossover-shift character.
  dctShiftTime: 0.12, // s for the clutch handoff (shorter = snappier; the rev-match still finishes on the locked clutch if it overruns)
  dctCreep: 20, // idle-creep clutch TORQUE (Nm) in gear (0 = no creep). The ECU backs it off as the engine droops, so it never stalls -- eases the car against the brakes like a road DCT

  // Differential / LSD (per driven axle; RWD uses the rear, FWD the front, AWD both)
  frontDiffLock: 0.3, // 0 = open, 1 = fully locked
  frontDiffPreload: 60, // Nm always-on locking torque
  rearDiffLock: 0.3,
  rearDiffPreload: 60,

  // Centre diff / transfer case (only used by the AWD driveline)
  centerBias: 0.4, // static FRONT torque fraction (0.4 = 40/60 front/rear)
  centerLock: 0.3, // 0 = open centre, 1 = locked front-to-rear
  centerPreload: 60, // Nm always-on centre locking torque

  // Brakes
  brakeTorque: 5500, // Nm total at full brake (strong enough to reach tire grip)
  ebrakeTorque: 1700, // Nm rear handbrake
  brakeBias: 0.62, // fraction of service braking to the front

  // Driver aids (0 = off, 1 = most aggressive). All default OFF so the sim is
  // byte-identical with no electronics (see aids.js).
  tcAmount: 0, // traction control: cuts engine torque to limit wheelspin
  absAmount: 0, // ABS: eases brake pressure to limit lockup
  escAmount: 0, // stability control: brakes one wheel + cuts torque to stop a spin
  escUndersteer: 0.0015, // ESC reference-yaw understeer gradient (positive = understeer)
  gyroAmount: 0, // RC-style steering gyro: counter-steers toward the yaw the driver
  //               actually asked for, cancelling a spin without fighting the turn (0..1)

  // Resistance (realistic aero so the engine can pull the taller gears)
  rollResist: 9.0, // speed-proportional drag (N per m/s) -- dominates mid-range
  rollStatic: 250, // rolling resistance at the reference mass (N); scales with weight
  airResist: 0.5,

  // Steering
  maxSteer: 0.62, // rad (~35.5 deg) -- the ROAD-wheel angle at full lock, low speed
  steerSpeed: 3.4, // rack rate limit (rad/s of road-wheel)
  steeringRatio: 15, // steering-WHEEL degrees per road-wheel degree (~12-18:1 real). HUD/feel only -- the
  //                     road-wheel (and thus the handling) is ratio-independent. Lower = quicker rack.
};

// Gear ratios + shift logic live in transmission.js; the diffs/torque-split in
// driveline.js; the engine (torque curve, idle, limiter, crank, stall) in
// powerplant.js. The clutch torque-link is the one bit that stays here.
const CLUTCH_STIFF = 600; // clutch lock stiffness (Nm per rad/s of slip)
const SUBSTEPS = 4; // internal integration sub-steps for stability

// Speed-sensitive steering: the road-wheel angle for a given input shrinks as speed rises -- a kinematic
// RATIO change (a real variable-gear-ratio rack + the driver self-limiting), NOT a grip clamp. At rest the
// input commands full lock; the road-wheel target fades to STEER_FLOOR of that by ~STEER_VREF so a stab of
// steer at speed lands near the tyre's grip peak instead of plowing past it. The steering WHEEL still shows
// the full input rotation (see steerWheelAngle) -- only the road wheels turn less.
const STEER_VREF = 33; // m/s (~120 km/h): speed scale of the reduction
const STEER_FLOOR = 0.4; // road-wheel never drops below 40% of the commanded lock

// Steering gyro (the RC-car stability aid). It reads the yaw-rate ERROR -- the gap
// between the yaw the car is actually doing and the yaw the driver's steering is
// asking for -- and adds a road-wheel correction to close it. Going straight the
// target yaw is zero, so it cancels any spin; mid-corner it only trims the excess,
// so it never fights the turn you asked for. GYRO_GAIN is rad of road-wheel per
// rad/s of yaw error at 100% effectiveness; the effect is capped so it can never
// command more than full lock.
const GYRO_GAIN = 0.35;
const GYRO_VMIN = 1.0; // m/s -- below this there's no meaningful yaw to stabilise

// Combined-slip tyre curve: analytic parabolic-pressure brush integration
// (see tyre.js `get curve`). Force rises to a peak at normalized slip = 1, then
// falls to the tyre's own sliding plateau as the adhesion region vanishes. Its
// slope, full-slide point and trail collapse are integral outputs rather than
// fitted Magic-Formula shape factors.

// Wheel layout indices.
const FL = 0, FR = 1, RL = 2, RR = 3;

export class Vehicle {
  constructor(x, y, heading = 0) {
    // Each vehicle gets its OWN config copy. (A shared singleton would let one
    // vehicle's tuning -- or a preset's apply() -- leak into the next: harmless with
    // the one live vehicle, but it cross-contaminated the replay scenarios.) The spread
    // is SHALLOW, so the one array-valued default (gearRatios) is deep-copied too -- else
    // every vehicle (and the pristine DEFAULTS master) would alias the same array.
    this.cfg = { ...DEFAULTS, gearRatios: [...DEFAULTS.gearRatios] };

    // World state
    this.x = x;
    this.y = y;
    this.heading = heading;
    this.vx = 0;
    this.vy = 0;
    this.yawRate = 0;

    // Body-frame velocity (forward, left)
    this.localVx = 0;
    this.localVy = 0;

    // Steering
    this.steer = 0;
    this._steerSpeedFac = 1; // speed-sensitive road-wheel reduction (1 at rest -> STEER_FLOOR at speed)
    this.steerAngle = 0; // reference (CG) steer angle
    this.steerAngleL = 0;
    this.steerAngleR = 0;

    // Drivetrain: three pluggable modules. The powerplant (powerplant.js) makes
    // torque + owns its crank speed; the transmission (transmission.js) picks the
    // gear/ratio + clutch policy; the driveline (driveline.js) splits the drive
    // torque to the wheels through its diffs. The Vehicle owns the clutch
    // torque-link and the wheels in between.
    this.powerplant = makePowerplant("engine", this.cfg); // petrol engine by default
    this.transmission = makeGearbox("amt", this.cfg); // automated-manual by default
    // Driver aids (aids.js): a fixed pipeline [TC, ABS, ESC] that reads sensors and
    // commands the engine/brake actuators, which stay unaware of it. All no-op at 0%.
    this.aids = makeAids(this.cfg);
    // Data-driven wheel/axle layout (layout.js) -- built before the driveline so it
    // can bind diffs to axles by role. The 2-axle car compiles to 0=FL,1=FR,2=RL,3=RR.
    // The driveline + chassis (which snapshot the layout) and the inertia / rated-load
    // derivations are (re)built by relayout() at the end of the constructor, so a later
    // dimension or preset change rebuilds them the exact same way.
    this.layout = compileLayout(makeSpec("car", this.cfg));
    this._drivelineName = "RWD"; // current drive layout (re-made by relayout)
    this._chassisName = "quarter"; // current vertical-load model (re-made by relayout); quarter-car = the default
    this.terrain = makeTerrain("flat"); // flat ground by default (a no-op the sim short-circuits)
    this.tyres = this.layout.wheels.map((w) => makeTyre(w.tyre, w.radius)); // one tyre per corner (tyre.js)
    this.shiftEvent = null; // 'engaged' one-frame HUD/audio feedback (from the transmission)

    // Clutch / pedal state (the clutch link stays in the Vehicle)
    this.clutchPedal = 0; // 0 = released/engaged, 1 = fully depressed
    this.clutchEngagement = 1; // actual clutch lock (set each step; the AMT manages it)
    this.ebrakePedal = 0; // handbrake, ramped 0..1 so it's progressive (analogue)
    this.clutchSlipping = false;
    this._manualClutchTimer = 0; // suppresses auto launch-slip while you work the clutch
    this._throttleAmt = 0;
    this._brakeAmt = 0;

    // Per-wheel dynamic state (one per layout wheel). Each: angular speed, slip
    // ratio, slip angle, load, forces. Parallel to this.layout.wheels by index.
    this.wheels = this.layout.wheels.map((lw) => ({
      omega: 0, // rad/s
      slipRatio: 0,
      slipAngle: 0,
      load: 0,
      steer: 0,
      spin: 0, // |slip| magnitude, for the renderer
      driven: false,
      radius: lw.radius, // tyre radius (m); set per axle each step, used by the renderer
      loadedRadius: lw.radius, // live wheel-centre height radius (m)
      effectiveRadius: lw.radius, // live rolling/torque transformer radius (m)
      ux: 0, // longitudinal contact-patch deflection (m); transient slip ratio = ux/sigmaX
      uy: 0, // lateral contact-patch deflection (m); transient slip = uy/sigmaY
      mAlign: 0, // self-aligning torque this step (Nm), for telemetry / steering feel
      contactTorque: 0, // Fx*R_e reaction applied by the wheel integrator this step (Nm)
      srPeak: 0, saPeak: 0, hasShearPatch: false, // Stage-5 derived peak telemetry
      sigX: 0, sigY: 0, // Stage-11 C/k relaxation telemetry (m)
      pneumaticTrail: 0, // live base trail from the same bounded brush patch (m)
      alignTrail: 0, // trail after the existing saturation-collapse factor (m)
      alignRollDir: 0, // signed rolling-direction blend used by aligning torque
      skidStrips: null, // active transverse contact strips while this patch slides
    }));

    // Telemetry
    this.slipFront = 0;
    this.slipRear = 0;
    this.rearSlipRatio = 0;
    this.alignTorque = 0; // front-axle self-aligning torque (Nm), steering-feel telemetry
    this.accelMag = 0;
    this.tcActive = false; // traction control currently cutting torque
    this.absActive = false; // ABS currently modulating a brake
    this.escActive = false; // stability control currently braking a wheel
    this.gyroActive = false; // steering gyro currently trimming the wheels
    this.gyroCorr = 0; // last gyro road-wheel correction (rad), for telemetry

    // Body-frame accel from previous step (for weight transfer): total (telemetry)
    // and contact-force-only + wheel-spin reaction (what the chassis consumes).
    this._ax = 0;
    this._ay = 0;
    this._axT = 0;
    this._ayT = 0;
    this._wheelPitchTq = 0;

    // Build the driveline + chassis, bind the driven wheels, compute the inertia
    // tensor, and seed each tyre's rated load -- all from the compiled layout.
    this.relayout();
  }

  // Rebuild everything geometry-derived after a dimension or preset change:
  // recompile the layout, then re-make the two modules that SNAPSHOT it (the
  // driveline binds its diffs to axle wheel-indices; the chassis caches wheel
  // positions + inertia constants at construction -- a stale layout would leave
  // them pointing at the old geometry), re-bind which wheels are driven, recompute
  // the inertia tensor, and re-seed each tyre's rated load to its new static corner
  // load. compileLayout is PURE, so calling this on an UNCHANGED cfg reproduces the
  // current geometry bit-for-bit -- the goldens (which never change geometry) stay
  // byte-identical. The dynamic wheel state (omega / slip) and the per-corner tyre
  // choices are deliberately NOT rebuilt, so a live dimension edit keeps the car's
  // motion and your tyre selection.
  relayout() {
    this.layout = compileLayout(makeSpec("car", this.cfg));
    // Carry the fitted tyre radii into the freshly-compiled layout. The spec hardcodes
    // 0.32 m, but the tyres (built once, sized per preset -- NOT rebuilt here) are the
    // source of truth for radius. The driveline + chassis SNAPSHOT layout.wheels, so
    // they must read the real size here, else a 0.478 m bus tyre would ride on 0.32 m
    // suspension geometry. At the default car (tyres 0.32) this is a no-op -> goldens
    // for un-sized scenarios stay byte-identical.
    if (this.tyres) for (let i = 0; i < this.layout.wheelCount; i++) this.layout.wheels[i].radius = this.tyres[i].radius;
    this.driveline = makeDriveline(this._drivelineName, this.layout);
    this.chassis = makeChassis(this._chassisName, this.cfg, this.layout);
    this._applyDriven();
    // The transmission reads the driven radius before the first force pass. A preset/geometry
    // rebuild must therefore discard the previous fitting's cached live radii immediately;
    // otherwise frame one uses the old car's gearing. The force loop replaces these free-radius
    // seeds with live loaded/effective values in the same update.
    if (this.wheels) for (let i = 0; i < this.layout.wheelCount; i++) {
      const r = this.tyres[i].radius;
      this.wheels[i].radius = r;
      this.wheels[i].loadedRadius = r;
      this.wheels[i].effectiveRadius = r;
    }
    this.recompute();
    // Nothing tyre-side to seed here: rated load and rotating inertia are DERIVED
    // getters on the Tyre (from its authored load index / component masses / size),
    // deliberately decoupled from the car's mass/CG (which this rebuild does move).
    // cfg.unsprungMass feeds only the vertical (quarter-car) chassis, not the tyre.
  }

  recompute() {
    const c = this.cfg;
    // Geometry comes from the compiled layout (wheel positions, wheelbase), updated
    // live by relayout() when a dimension changes. mass / dynamicIndex are read live.
    this.wheelBase = this.layout.wheelBase;
    this._wpos = this.layout.wheels.map((w) => w.pos); // [px forward, py left]
    // Inertia tensor (diagonal, principal axes). Ixx (roll) and Iyy (pitch) come
    // from a box model of the BODY -- body length (cgToFront + cgToRear), not the
    // wheelbase: the body overhangs the axles, and the wheelbase box under-read
    // Iyy ~2.4x (the R4 defect; this site was a missed copy of the old formula).
    // These are the WHOLE-CAR reference values; the sprung-mass chassis variants
    // (compliant/quarter) derive their own boxes from the sprung share -- there
    // is deliberately no shared instance, just the shared boxInertia() formula.
    const W = (c.frontTrack + c.rearTrack) / 2, H = 2 * c.cgHeight;
    const box = boxInertia(c.mass, c.cgToFront + c.cgToRear, W, H);
    this.inertiaT = {
      Ixx: box.Ixx, // roll
      Iyy: box.Iyy, // pitch
      // Yaw inertia from the DYNAMIC INDEX: Izz = m * a * b * DI, where a = cgToFrontAxle,
      // b = cgToRearAxle and DI = Izz/(m*a*b) is the standard vehicle-dynamics ratio
      // (~1 means mass clustered at the axles; real cars ~0.8-1.0). This scales with the
      // wheelbase AND the CG split -- a long bus has a huge Izz, a tiny Fiat a small one
      // -- where the old fixed m*1.6 (a car-sized gyradius^2 baked in) was absurd across
      // that range. At the default (a*b=1.8744, DI=0.85) Izz=2071, ~the old 2080.
      Izz: c.mass * c.cgToFrontAxle * c.cgToRearAxle * c.dynamicIndex,
    };
  }
  // Yaw inertia (compat shim for readers of the old scalar).
  get inertia() { return this.inertiaT.Izz; }

  // Swap the gearbox by name (see GEARBOXES). The new box inherits the current
  // gear so a mid-drive switch doesn't lurch.
  setGearbox(name) {
    const prev = this.transmission;
    this.transmission = makeGearbox(name, this.cfg);
    this.transmission.adopt(prev, this.speed);
    // No revive on switch: the engine is fully self-contained. If it was stalled it
    // stays stalled (the AMT can stall too now) -- restart it with the starter, or
    // bump-start it by rolling in gear. Switching gearboxes is not an ignition event.
  }
  // Convenience boolean wrapper (full manual on/off).
  setManualMode(on) { this.setGearbox(on ? "manual" : "amt"); }
  get gearboxName() { return this.transmission.name; }
  get manualMode() { return this.transmission.stallable; } // full manual = stallable

  // Powerplant proxies, so the HUD / audio / transmission read engine state as before.
  get rpm() { return this.powerplant.rpm; }
  get engineOmega() { return this.powerplant.engineOmega; }
  get engineRunning() { return this.powerplant.running; }
  get cranking() { return this.powerplant.cranking; }
  get ignitionOn() { return this.powerplant.ignition; }

  // Ignition key (RUN/OFF). Turning it off kills a running engine and blocks any
  // start (starter or bump) until it's back on.
  setIgnition(on) { this.powerplant.setIgnition(on); }
  toggleIgnition() { this.powerplant.setIgnition(!this.powerplant.ignition); }

  // Turn the car fully OFF: cut the ignition AND bring the crank to REST. Ignition-off alone only stops
  // fuel+spark -- the flywheel keeps spinning (a real engine coasts down over time), and a torque-converter
  // auto transmits that coasting spin to the driven wheels, so the car creeps away in D. A parked car has a
  // stationary crank: zeroing engineOmega leaves nothing for the converter to pass on. Used to park the car
  // (garage / after a setup-panel car swap) so a freshly-applied auto doesn't idle-creep off on its own.
  shutOff() { this.powerplant.setIgnition(false); this.powerplant.engineOmega = 0; }

  // Swap the powerplant: "engine" (petrol ICE) / "motor" (EV). The new unit inherits
  // the current crank speed so a mid-drive swap doesn't jolt. The clutch/driveline
  // and the gearbox are untouched -- an EV just makes torque differently.
  setPowerplant(name) {
    const prev = this.powerplant;
    this.powerplant = makePowerplant(name, this.cfg);
    this.powerplant.engineOmega = prev.engineOmega;
  }
  get powerplantName() { return this.powerplant.name; }

  // Swap the drive layout: "RWD" (default) / "FWD" / "AWD". The wheels keep
  // their motion -- only where the drive torque goes changes.
  setLayout(name) {
    this._drivelineName = name;
    this.driveline = makeDriveline(name, this.layout);
    this._applyDriven();
  }
  _applyDriven() {
    const d = this.driveline.driven;
    for (let i = 0; i < this.layout.wheelCount; i++) this.wheels[i].driven = d[i];
  }
  get driveLayout() { return this.driveline.label; }

  // Swap the chassis (vertical-load model). "quarter" (the default, 7-DOF ride) is the only one still
  // offered in the UI; the deprecated models (compliant/sprung/rigid) stay resolvable here. A fresh one
  // starts settled.
  setChassis(name) {
    this._chassisName = name;
    this.chassis = makeChassis(name, this.cfg, this.layout);
  }

  // (setLayout swaps the driveline; it re-binds diffs to axles via the layout.)
  get chassisName() { return this._chassisName; }
  get rollAngle() { return this.chassis.rollAngle; }
  get pitchAngle() { return this.chassis.pitchAngle; }

  // Swap the terrain (world surface): "flat" (default) / "slope" / "ice" / "bumps".
  // Flat is a no-op the physics short-circuits, so it stays byte-identical.
  setTerrain(name) {
    // Pose-relative terrain (the speed bumps) is laid ahead of the car's CURRENT
    // position + heading, so selecting it drops the bumps right in front of you.
    this.terrain = makeTerrain(name, { x: this.x, y: this.y, heading: this.heading });
    // The road height under the car just changed discontinuously; a chassis that
    // differentiates road height must not difference across the swap.
    this.chassis.invalidateRoad();
  }
  get terrainName() { return this.terrain.name; }

  // Tyres are one PER CORNER (this.tyres[FL,FR,RL,RR]) -- so per-corner state
  // (heat, wear, damage) can diverge L/R even though a matched pair is fitted
  // per axle. The gearing/speedo see the average radius of the DRIVEN wheels.
  _wheelTyre(i) { return this.tyres[i]; }
  _drivenRadius() {
    const d = this.driveline.driven;
    let sum = 0, n = 0;
    for (let i = 0; i < this.tyres.length; i++) if (d[i]) { sum += this.wheels[i].effectiveRadius; n++; }
    return n ? sum / n : this.wheels[0].effectiveRadius; // one corner always exists (1-axle safe)
  }
  // A per-axle "fitting" view: reads come from the left tyre, but WRITES go to
  // both sides (applyType / sliders / restore) so an axle stays a matched pair
  // until driving makes the corners' state diverge. The panel fits via this.
  axleTyre(axle) {
    const [l, r] = axle === "front" ? [this.tyres[FL], this.tyres[FR]] : [this.tyres[RL], this.tyres[RR]];
    return new Proxy(l, { set: (t, k, v) => { t[k] = v; r[k] = v; return true; } });
  }
  get tyreFront() { return this.axleTyre("front"); }
  get tyreRear() { return this.axleTyre("rear"); }
  setTyre(axle, typeName) { this.axleTyre(axle).applyType(typeName); }
  // Fit a real-world tyre SIZE on an axle ("245/35R19"), both sides. Invoked ON
  // the axle proxy so `this` inside applySize is the proxy -> its set-trap mirrors
  // radius/width/aspectRatio to both corners (same trick setTyre uses). Radius
  // feeds gearing + inertia, so this is a genuine per-car physics input, not just
  // render geometry. Front/rear are independent -> staggered setups fall out.
  setTyreSize(axle, spec, rimWidth) { this.axleTyre(axle).applySize(spec, rimWidth); }
  // Author the rotating-component masses (kg) on an axle, both sides -- a preset's
  // heavy truck tyre / steel rim / drum, overriding the size-derived defaults.
  setTyreComponentMasses(axle, masses) { this.axleTyre(axle).setComponentMasses(masses); }
  // Author the cold inflation pressure (Pa gauge) on an axle, both sides.
  setTyrePressure(axle, pa) { if (typeof pa === "number") this.axleTyre(axle).pressureColdPa = pa; }
  // Author how many tyres share the load at each corner of an axle (a truck's dual rear = 2).
  setTyreCount(axle, n) { if (typeof n === "number") this.axleTyre(axle).tyreCount = n; }
  // Author the carcass structural vertical rate (N/m) on an axle -- where a preset's
  // construction differs from its compound default (a high-ply truck carcass on the bus).
  setTyreCarcassRate(axle, rate) { if (typeof rate === "number") this.axleTyre(axle).carcassVerticalRate = rate; }
  // Author the two independent vertical series legs. The zero-pressure radial intercept is their
  // DERIVED series pair (carcassRadialRate getter), not set here.
  setTyreSidewallRate(axle, rate) { if (typeof rate === "number") this.axleTyre(axle).sidewallRate = rate; }
  setTyreBeltRate(axle, rate) { if (typeof rate === "number") this.axleTyre(axle).beltBendingRate = rate; }
  setTyreCrownRatio(axle, ratio) { if (typeof ratio === "number") this.axleTyre(axle).treadCrownRatio = ratio; }
  // Restore an axle (both sides) to the baseline tyre size. Preset load calls this
  // before applying any per-axle override, so a car with no `modes.wheels` fits
  // the default size instead of keeping the previous car's fitted one.
  resetTyreSize(axle) { this.axleTyre(axle).resetSize(); }
  get tyreFrontName() { return this.tyres[FL].type; }
  get tyreRearName() { return this.tyres[RL].type; }

  // Delegated drivetrain state (lives in the transmission module).
  get neutral() { return this.transmission.neutral; }
  get reverse() { return this.transmission.reverse; }
  get gearIndex() { return this.transmission.gearIndex; }
  get shifting() { return this.transmission.shifting; }

  // Read-only snapshot of engine/wheel state the transmission needs to decide.
  _txSnapshot(controls) {
    const axleOmega = this.driveline.axleOmega(this.wheels);
    return {
      rpm: this.rpm,
      engineOmega: this.engineOmega,
      axleOmega,
      speed: this.speed,
      vLong: this.localVx,
      wheelRadius: this._drivenRadius(), // driven-axle tyre radius -> diameter sets the gearing
      throttle: controls.throttle, // raw pedal (manual torque-lock + auto direction)
      clutchPedal: this.clutchPedal,
      manualClutchTimer: this._manualClutchTimer,
    };
  }

  // Fire the engine up. Models a key/push-to-START: it first ensures the ignition is ON (you can't crank a
  // car whose key is OFF), THEN engages the starter -- so a single Start press works even from a fully OFF
  // car (one just parked in the garage or freshly picked in the setup panel), no separate ignition step.
  // start() is a no-op unless the engine is actually stopped, so it's safe to call in any gearbox / state.
  startEngine() {
    this.powerplant.setIgnition(true);
    this.powerplant.start();
  }

  get speed() {
    return Math.hypot(this.vx, this.vy);
  }
  // Steering-WHEEL rotation (rad) for the HUD: the road-wheel angle geared UP by the steering ratio, with
  // the speed-sensitive reduction divided back out -- so the wheel always reflects the driver's full input
  // (full lock = ±maxSteer·steeringRatio) even when, at speed, the road wheels are turning much less.
  get steerWheelAngle() {
    return (this.steerAngle * this.cfg.steeringRatio) / Math.max(0.05, this._steerSpeedFac);
  }
  // Speed implied by the driven-wheel rotation -- what a transmission
  // speedometer reads. Drops to ~0 when the wheels lock, jumps up on wheelspin.
  get wheelSpeed() {
    return Math.abs(this.driveline.axleOmega(this.wheels)) * this._drivenRadius();
  }
  get dirX() {
    return Math.cos(this.heading);
  }
  get dirY() {
    return Math.sin(this.heading);
  }

  reset(x, y, heading = 0) {
    this.x = x;
    this.y = y;
    this.heading = heading;
    this.vx = this.vy = this.yawRate = 0;
    this.localVx = this.localVy = 0;
    this.steer = this.steerAngle = this.steerAngleL = this.steerAngleR = 0;
    this._steerSpeedFac = 1;
    this.transmission.reset();
    this.powerplant.reset();
    for (const a of this.aids) a.reset();
    this.shiftEvent = null;
    this._throttleAmt = this._brakeAmt = 0;
    this.clutchPedal = 0;
    this.ebrakePedal = 0;
    this.clutchSlipping = false;
    this._manualClutchTimer = 0;
    this._ax = this._ay = 0;
    this._axT = this._ayT = this._wheelPitchTq = 0;
    this.chassis.reset();
    for (const w of this.wheels) {
      w.omega = w.slipRatio = w.slipAngle = w.spin = 0;
      w.slipSpeed = w.slidePower = w.fLong = w.fLat = 0;
      w.contactTorque = 0;
      w.ux = w.uy = 0;
      w.mAlign = 0;
      w.srPeak = w.saPeak = 0;
      w.sigX = w.sigY = 0;
      w.hasShearPatch = false;
      w.pneumaticTrail = 0;
      w.alignTrail = 0;
      w.alignRollDir = 0;
      w.skidStrips = null;
    }
  }

  // Map raw pedals into throttle/brake intent. The transmission owns the mapping -- it has already picked
  // the drive direction from its shift gate (reverse is a SELECTED position), so the pedals stay normal.
  _resolveIntent(controls) {
    const p = this.transmission.pedals(controls);
    this._throttleAmt = p.throttle;
    this._brakeAmt = p.brake;
  }

  // World-space position of wheel i (for skid marks).
  wheelWorldPos(i) {
    const [px, py] = this._wpos[i];
    const sn = Math.sin(this.heading);
    const cs = Math.cos(this.heading);
    return { x: this.x + cs * px - sn * py, y: this.y + sn * px + cs * py };
  }

  // controls: { throttle, brake, steer, ebrake, clutch, shiftUp, shiftDown }
  update(dt, controls) {
    // Let the transmission pick the gear / drive direction first, then resolve
    // the pedals (which depend on that direction).
    this.transmission.update(controls, this._txSnapshot(controls), dt);
    const ev = this.transmission.takeEvent();
    if (ev) this.shiftEvent = ev; // latched until the HUD reads it
    this._resolveIntent(controls);
    this.tcActive = false;
    this.absActive = false;
    this.escActive = false;
    const h = dt / SUBSTEPS;
    for (let i = 0; i < SUBSTEPS; i++) this._step(h, controls);

    // Telemetry roll-up
    this.slipFront = (this.wheels[FL].slipAngle + this.wheels[FR].slipAngle) / 2;
    this.slipRear = (this.wheels[RL].slipAngle + this.wheels[RR].slipAngle) / 2;
    this.rearSlipRatio = Math.max(
      Math.abs(this.wheels[RL].slipRatio),
      Math.abs(this.wheels[RR].slipRatio)
    );
    // Front-axle self-aligning torque -- what a steering wheel would feed back
    // (rises off-centre, then goes light as the fronts approach their grip limit).
    this.alignTorque = this.wheels[FL].mAlign + this.wheels[FR].mAlign;
  }

  _step(h, controls) {
    const c = this.cfg;

    // ---- Steering (rate-limited, speed-sensitive ratio, with Ackermann) ----
    // The driver commands a STEERING-WHEEL angle, in DEGREES (controls.steerDeg) -- device-neutral: a real
    // wheel reports its physical angle (car-independent), a stick/keyboard report a fraction of THIS car's
    // lock. The CAR owns the limit here: steeringRatio converts wheel-degrees to a road-wheel angle, then
    // it's CLAMPED to the car's mechanical lock (maxSteer). Ask for 1000deg on a car that only turns 300
    // and it just stops at 300 -- no scaling tricks, no wrap. (steeringRatio = wheel-deg / road-wheel-deg.)
    const reqRoadRad = ((controls.steerDeg ?? 0) * (Math.PI / 180)) / c.steeringRatio;
    const roadTarget = clamp(reqRoadRad, -c.maxSteer, c.maxSteer);
    this.steer = c.maxSteer > 0 ? roadTarget / c.maxSteer : 0; // normalized road-wheel command (telemetry/HUD)
    // The ROAD wheels then reach less lock as speed rises -- a speed-sensitive RATIO (real VGR steering +
    // the driver self-limiting), NOT a grip clamp: full command is full lock when parking, ~0.4x by
    // motorway speed. (steerSpeed still caps how FAST the rack moves.) The STEERING WHEEL the driver holds
    // still shows the full commanded rotation (steerWheelAngle below).
    this._steerSpeedFac = clamp(1 - this.speed / STEER_VREF, STEER_FLOOR, 1);
    const target = roadTarget * this._steerSpeedFac;
    this.steerAngle = approach(this.steerAngle, target, c.steerSpeed * h); // the DRIVER's road-wheel angle

    // ---- Steering gyro (RC-style stability aid) ----------------------------
    // Trim the road wheels toward the yaw the DRIVER asked for. The reference yaw
    // comes from the driver's own steerAngle (NOT the trimmed one) so the loop
    // can't chase its own tail into an opposite-lock spin, and the trim is applied
    // to the wheels for THIS step only -- never written back into steerAngle, so it
    // can't accumulate. GATED on gyroAmount: off (default) leaves steering untouched.
    this.gyroActive = false;
    this.gyroCorr = 0;
    let appliedSteer = this.steerAngle;
    if (c.gyroAmount > 0 && this.speed > GYRO_VMIN) {
      // Forward (body-x) speed -- signed, so the aid stays correct in reverse.
      const gvLong = Math.cos(this.heading) * this.vx + Math.sin(this.heading) * this.vy;
      const wheelbase = c.cgToFrontAxle + c.cgToRearAxle;
      // Kinematic target yaw for the DRIVER's road-wheel angle at this speed.
      const refYaw = (gvLong * Math.tan(this.steerAngle)) / wheelbase;
      const err = refYaw - this.yawRate; // -ve => car over-rotating (a spin) => counter-steer
      const corr = clamp(c.gyroAmount * GYRO_GAIN * err, -c.maxSteer, c.maxSteer);
      appliedSteer = clamp(this.steerAngle + corr, -c.maxSteer, c.maxSteer);
      this.gyroCorr = corr;
      this.gyroActive = Math.abs(corr) > 0.01;
    }
    this._applyAckermann(appliedSteer);

    // ---- Body-frame velocity ----
    const sn = Math.sin(this.heading);
    const cs = Math.cos(this.heading);
    const vLong = cs * this.vx + sn * this.vy;
    const vLat = -sn * this.vx + cs * this.vy;
    this.localVx = vLong;
    this.localVy = vLat;

    // ---- Drive intent (resolved once per frame in _resolveIntent) ----
    const throttleAmt = this._throttleAmt;
    const brakeAmt = this._brakeAmt;

    // ---- Clutch + handbrake (an actuator RATE limit -- a real pedal / lever can't
    // teleport, so it ramps toward the driver's desired position). The controller
    // layer supplies that position as an ANALOG desire (0..1): a keyboard button reads
    // 1 while held (so this ramp is what makes it progressive), while a wheel's real
    // pedal moves below this rate and passes through ~1:1. The clutch pedal is a DRIVER
    // input -- only a box with a driver-operated clutch (the full manual, clutch fitted)
    // listens to it; the AMT works its own clutch and a clutchless box has none. ----
    const clutchTarget = this.transmission.hasClutch ? clamp(controls.clutch ?? 0, 0, 1) : 0;
    this.clutchPedal = approach(this.clutchPedal, clutchTarget, 3 * h);
    this.ebrakePedal = approach(this.ebrakePedal, clamp(controls.ebrake ?? 0, 0, 1), 5 * h);
    // Working the clutch hands you full manual control for a moment (so a
    // rev-and-dump actually dumps), suppressing the automatic launch-slip.
    if (this.clutchPedal > 0.15) this._manualClutchTimer = 1.2;
    else this._manualClutchTimer = Math.max(0, this._manualClutchTimer - h);

    // ---- Gearbox ratio + driven-axle speed (both from the pluggable modules) ----
    const totalRatio = this.transmission.ratio;
    const axleOmega = this.driveline.axleOmega(this.wheels);
    const idleOmega = this.powerplant.idleOmega;

    // ---- Driver aids: read sensors -> command the actuators (aids.js). The brakes
    // and engine consume the command bus blind. The whole pipeline is GATED so that
    // with every aid off (the default) not one new float is computed and the actuators
    // see the exact legacy inputs -> byte-identical. TC runs HERE (before the engine
    // consumes tcCut); ESC + ABS run at the brake assembly below (loud comment there).
    const anyAid = c.tcAmount > 0 || c.absAmount > 0 || c.escAmount > 0;
    let aidCmd = null;
    if (anyAid) {
      const aidSense = {
        wheels: this.wheels, wpos: this._wpos, yawRate: this.yawRate,
        vLong, vLat, speed: this.speed, steerAngle: this.steerAngle,
        beta: Math.atan2(vLat, vLong), throttle: throttleAmt, brake: brakeAmt,
        ebrake: this.ebrakePedal, cfg: c, Izz: this.inertiaT.Izz,
        wheelBase: this.wheelBase, // lives on the layout, not cfg
      };
      aidCmd = { tcCut: 1, brakeScale: [1, 1, 1, 1], brakeAdd: [0, 0, 0, 0] };
      // The WHOLE pipeline runs HERE, before the engine consumes tcCut -- so both
      // TC's and ESC's torque cut land THIS step (the per-substep aidCmd is rebuilt
      // each step, so an aid that wrote tcCut after the engine ran would be lost).
      // ESC + ABS only STAGE their per-wheel brake commands; the brake assembly below
      // reads them. The wheel slips / yaw they read are this-substep-stable (written
      // in the force loop further down), so running early reads the same data.
      this.aids[0].update(aidSense, aidCmd, h); // traction control -> tcCut
      this.aids[2].update(aidSense, aidCmd, h); // stability control -> brakeAdd + tcCut
      this.aids[1].update(aidSense, aidCmd, h); // ABS -> brakeScale (service brake)
      if (this.aids[0].active) this.tcActive = true;
      if (this.aids[2].active) this.escActive = true;
      if (this.aids[1].active) this.absActive = true;
    }

    // ---- Powerplant: produce this step's crank torque (TC may have cut it) ----
    const tcCut = anyAid ? aidCmd.tcCut : 1;
    this.powerplant.update({ throttle: throttleAmt, tcCut }, h);
    const engineTorque = this.powerplant.torque();

    // ---- Clutch: torque link between the powerplant and the transmission ----
    const omegaTI = axleOmega * totalRatio; // engine-side speed of the wheels (signed)
    const slip = this.engineOmega - omegaTI; // >0: engine drives wheels; <0: engine braking
    const release = 1 - this.clutchPedal; // 0 depressed .. 1 fully released
    // CLUTCHLESS (direct drive -- e.g. an EV bolted straight to the box): the
    // powerplant is RIGIDLY coupled to the transmission whenever it's in gear -- no
    // pedal, no bite point, no slip, no torque cap. Neutral still disconnects (via
    // the gearbox itself, not a clutch). Otherwise the normal clutch: pedal + bite +
    // the transmission's own policy.
    const inGear = !this.transmission.neutral && totalRatio !== 0;
    const coupling = this.transmission.coupling; // "clutch" | "rigid" | "converter" | "dct"
    const clutchless = coupling === "rigid"; // the EV reduction (its clutchless getter agrees)
    let engagement;
    if (clutchless) {
      engagement = inGear ? 1 : 0;
    } else if (coupling === "converter") {
      engagement = inGear ? this.transmission.lockup : 0; // HUD readout: lock-up fraction (0 = open converter)
    } else {
      // Pedal map from the real release geometry. Pressed past the bite point, the
      // pressure plate is held CLEAR of the disc -- an air gap, so the top of the
      // travel transmits NOTHING (and a slightly short pedal calibration still fully
      // disengages). At the bite point (clutchBite, a release fraction -- matching
      // the driver's term: where torque BEGINS) the plate touches the disc, and over
      // the takeup band (clutchTakeup) the cushion segment between the friction
      // facings compresses, building clamp force progressively (smoothstep, the
      // cushion's rising rate) up to the diaphragm spring's full load. Past the
      // band, further release changes nothing -- capacity is clutchMaxTorque.
      const bite = Math.min(c.clutchBite, 0.9);
      const takeup = Math.max(0.02, Math.min(c.clutchTakeup ?? 0.25, 1 - bite));
      const tu = clamp((release - bite) / takeup, 0, 1);
      engagement = tu * tu * (3 - 2 * tu) * (1 - c.clutchSlip);
      // The transmission OWNS its clutch policy: auto-clutch from a stop, the dip
      // during an auto-shift, the neutral disconnect, AND (for the AMT) the
      // off-throttle force-open that keeps it from lugging to a stall. We hand it a
      // read-only snapshot of engine status (revs / slip / cranking / running) so it
      // can decide -- the engine never reaches across the seam. The full-manual box
      // ignores all of this (dumb: neutral?0:base), which is what makes it stall.
      engagement = this.transmission.engagement(engagement, {
        speed: this.speed,
        throttle: throttleAmt,
        brake: brakeAmt,
        manualClutchTimer: this._manualClutchTimer,
        slip, // engineOmega - omegaTI (signed): >0 engine would drive the car
        omegaTI, // engine-side wheel speed; < idle means the car is near a stop
        cranking: this.powerplant.cranking,
        engineOmega: this.engineOmega,
        idleOmega,
        running: this.powerplant.running,
        engineTorque, // this step's crank torque (after TC) -- the auto-clutch caps its bite at this so it can't out-muscle / stall the engine
      });
    }
    const cap = c.clutchMaxTorque * engagement;
    this.clutchEngagement = engagement; // 1 = fully locked .. 0 = open (for the HUD's auto-clutch readout)

    const running = this.powerplant.running && !this.powerplant.cranking;
    // A dead (stalled) engine with the clutch fully home is NOT slipping -- it is rigid driveline
    // inertia the wheels turn. Lock it to the wheels (the stable rigid path, carrying the flywheel's
    // reflected inertia) rather than the slipping-clutch integrator: fully engaged, that integrator
    // saturates at the clutch cap and flip-flops sign every substep, motoring the stopped wheels
    // BACKWARDS (a stalled, stopped car crept in reverse at ~110 rpm). A pressed clutch legitimately
    // decouples the dead engine, so only lock when it is essentially home; a rolling lock still
    // bump-starts it via lockTo's run-state check once the wheels spin it past the firing speed.
    const stalledEngaged = !running && inGear && engagement >= 0.95;
    const flywheelInertia = this.powerplant.flywheelInertia;
    let nDriven = 0;
    for (const w of this.wheels) if (w.driven) nDriven++;
    // Flywheel inertia reflected onto the driven wheels while the clutch is LOCKED
    // (0 otherwise). Set in the locked branch; read in the wheel-dynamics loop.
    let lockedReflectedInertia = 0;
    let axleDriveTorque;
    if (this.powerplant.cranking) {
      // Cranking: the clutch passes only the starter's (limited) torque to the
      // wheels -- enough to lurch the car in gear, not enough to spin the tyres.
      const effCap = Math.min(cap, this.powerplant.starterTorqueCap);
      const tClutch = clamp(CLUTCH_STIFF * slip, -effCap, effCap);
      axleDriveTorque = tClutch * totalRatio * c.driveEfficiency;
      this.clutchSlipping = false;
    } else if (coupling === "converter") {
      // Torque-converter (slush box). OPEN: the engine free-revs on its own flywheel, fluid-coupled
      // to the gearbox, so NOTHING reflects rigidly onto the wheels (lockedReflectedInertia stays 0)
      // -- that is what removes the stiffness blow-up the rigid clutch lock caused on the heavy bus.
      // The converter multiplies torque at high slip and freewheels on a coast. LOCKED (cruise, the
      // converter already AT the coupling point so engine ~ turbine): the lock-up clutch closes and we
      // take the SAME rigid path as a held manual clutch -- lockTo + reflected inertia carried
      // implicitly into the wheel loop -- which is unconditionally stable and recovers the slip loss.
      const tx = this.transmission;
      if (tx.locked) {
        this.powerplant.lockTo(omegaTI);
        axleDriveTorque = engineTorque * totalRatio * c.driveEfficiency;
        lockedReflectedInertia = (flywheelInertia * totalRatio * totalRatio) / Math.max(1, nDriven);
      } else {
        const { pump, turbine } = tx.converterTorques(this.engineOmega, omegaTI, throttleAmt);
        this.powerplant.revFreeFluid(engineTorque - pump, h); // fluid coupling: loads but never STALLS the engine
        axleDriveTorque = turbine * totalRatio * c.driveEfficiency;
      }
      this.clutchSlipping = false;
    } else if (coupling === "dct" && this.transmission.crossover) {
      // Dual-clutch SHIFT (the crossover). The two clutches hand off: the off-going clutch holds the
      // OLD ratio, the on-coming the NEW. Each is a capacity-limited friction clutch (CLUTCH_STIFF *
      // slip, clamped to clutchMaxTorque * its engagement). The engine free-revs on its flywheel,
      // pulled toward the new gear's speed by the engaging clutch -> the rev-match EMERGES; the wheels
      // get torque through BOTH ratios (old fading, new rising) -> no gap. The shafts slip, so nothing
      // reflects rigidly (lockedReflectedInertia stays 0). When SETTLED (no crossover) the DCT falls
      // through to the shared locked/slip path below: one clutch rigid at cruise (full engine braking),
      // slipping at launch / creep -- exactly the AMT's clutch, minus the AMT's shift dip.
      const x = this.transmission.crossover;
      const capA = c.clutchMaxTorque * x.fromEng;
      const capB = c.clutchMaxTorque * x.toEng;
      const tA = clamp(CLUTCH_STIFF * (this.engineOmega - axleOmega * x.fromRatio), -capA, capA);
      const tB = clamp(CLUTCH_STIFF * (this.engineOmega - axleOmega * x.toRatio), -capB, capB);
      this.powerplant.revFree(engineTorque - (tA + tB), h); // both clutches load the engine; rev-match falls out
      axleDriveTorque = (tA * x.fromRatio + tB * x.toRatio) * c.driveEfficiency;
      this.clutchEngagement = x.toEng; // HUD: the on-coming clutch taking up
      this.clutchSlipping = true;
    } else if (clutchless ? (inGear && running) : ((Math.abs(CLUTCH_STIFF * slip) <= cap && omegaTI >= idleOmega && running) || stalledEngaged)) {
      // Clutch holds (or is a rigid clutchless coupling): engine and wheels turn
      // together. The flywheel's reflected
      // inertia resists axle acceleration -> a heavier flywheel picks up lazily
      // AND coasts longer off-throttle (less engine braking on the car).
      this.powerplant.lockTo(omegaTI);
      this.clutchSlipping = false;
      // Locked: engine + driveline + driven wheels are one rigid rotating assembly.
      // Pass the raw reflected engine torque to the axle, and carry the flywheel's
      // reflected inertia (I_fw * ratio^2, shared across the driven wheels) into
      // those wheels' rotational inertia in the force loop below. That makes the
      // flywheel drag EXACT at any slip -- a wheelspinning launch or a clutch dump
      // no longer mis-credits inertia. (The old body-accel proxy, engineAngAccel =
      // a/r * ratio, was exact only at zero slip, where a/r == wheel ang. accel.)
      axleDriveTorque = engineTorque * totalRatio * c.driveEfficiency;
      lockedReflectedInertia = (flywheelInertia * totalRatio * totalRatio) / Math.max(1, nDriven);
    } else {
      // Clutch slips: capacity-limited torque, the powerplant spins on its own
      // flywheel and dies on its OWN terms if dragged below idle (self-contained
      // stall -- no gearbox gate; the AMT just avoids the condition via its policy).
      const tClutch = clamp(CLUTCH_STIFF * slip, -cap, cap);
      this.powerplant.revFree(engineTorque - tClutch, h);
      this.clutchSlipping = cap > 1 && Math.abs(slip) > 3;
      axleDriveTorque = tClutch * totalRatio * c.driveEfficiency;
    }

    // ---- Driveline ----
    // The driven wheels are NOT split-and-integrated here: their drive torque
    // splits through the diffs AND their angular integration are coupled (the
    // reflected engine inertia is common-mode across each axle -- see
    // driveline.js), so they are stepped as a set AFTER the force loop, once
    // every driven wheel's contact-reaction torque is known. `axleDriveTorque`
    // and the reflected inertia computed above feed that step.

    // ---- Brakes (per wheel) ----
    // The driver's SERVICE brake (per front/rear) and the HANDBRAKE (rears only),
    // assembled into the per-wheel torque the force loop reads -- which has no idea
    // whether a Nm came from the pedal, the handbrake, ABS easing or ESC adding.
    const fBrake = brakeAmt * c.brakeTorque * c.brakeBias * 0.5; // per front wheel
    const rBrake = brakeAmt * c.brakeTorque * (1 - c.brakeBias) * 0.5;
    const eBrake = this.ebrakePedal * c.ebrakeTorque * 0.5; // per rear wheel (handbrake, ramped)
    const base = [fBrake, fBrake, rBrake, rBrake]; // SERVICE brake (ABS scaled this)
    const ebr = [0, 0, eBrake, eBrake]; // HANDBRAKE (its own term -- no aid touched it)
    // Assemble: ABS eased the service brake (brakeScale), ESC added to a wheel
    // (brakeAdd), the handbrake is exempt. The force loop reads these blind.
    const brakeTorque = anyAid
      ? [
          base[0] * aidCmd.brakeScale[0] + aidCmd.brakeAdd[0] + ebr[0],
          base[1] * aidCmd.brakeScale[1] + aidCmd.brakeAdd[1] + ebr[1],
          base[2] * aidCmd.brakeScale[2] + aidCmd.brakeAdd[2] + ebr[2],
          base[3] * aidCmd.brakeScale[3] + aidCmd.brakeAdd[3] + ebr[3],
        ]
      : [fBrake, fBrake, rBrake + eBrake, rBrake + eBrake];

    // ---- Vertical loads with weight transfer (owned by the chassis module) ----
    // The chassis turns the prior-substep body accel (_ax, _ay) + CG geometry into
    // the per-wheel PRE-clamp loads. RigidChassis = the legacy quasi-static algebra
    // (instant transfer); SprungChassis adds roll/pitch lag but reduces to the same
    // steady state. On non-flat terrain, per-corner road heights feed the compliant
    // chassis's spring bases (other chassis ignore the 4th arg).
    let roadZ = null;
    if (!this.terrain.flat) {
      roadZ = this.layout.wheels.map((w) => {
        const wx = this.x + cs * w.pos[0] - sn * w.pos[1];
        const wy = this.y + sn * w.pos[0] + cs * w.pos[1];
        return this.terrain.sample(wx, wy).height;
      });
    }
    // The chassis receives the CONTACT-force specific accel (tyre forces only,
    // prior substep) -- not total coordinate accel. Contact forces act at ground
    // level and generate the lean/dive couples; aero drag acts ~at the CG (no
    // couple) and gravity is not a contact force. Consequences that fall out:
    // a PARKED car on a slope carries the real downhill axle shift (its holding
    // forces are contact forces), and an AIRBORNE car carries no phantom pitch
    // from drag -- spin is conserved with no flag. The wheel-spin reaction
    // torque (prior substep) is the drive/brake equal-and-opposite on the body.
    // The tyre vertical law is nonlinear; the quarter-car is a linear spring through the static
    // operating point (F = preT - kt*stroke, static compression = preT/kt). Feed it the SECANT rate at
    // each corner's STATIC load, so preT/kt reproduces the tyre's true static deflection exactly. The
    // dynamic tangent differs from this secant by <0.2% over the whole load range (the tyre is very
    // nearly linear near the operating point), so one scalar serves both without a visible error.
    const _cfg = this.cfg, _wb = this.wheelBase, _Wt = _cfg.mass * 9.81;
    const tyreRates = this.tyres.map((tyre, i) => {
      const axle = this.layout.wheels[i].axle;
      const axleLoad = axle === 0 ? _Wt * _cfg.cgToRearAxle / _wb : _Wt * _cfg.cgToFrontAxle / _wb;
      const staticCorner = Math.max(1, axleLoad / 2); // per wheel position (dual split is internal to the tyre)
      return tyre.verticalRate(staticCorner, { secant: true });
    });
    // Rim-stop geometry/rate per corner, so a hard landing bottoms onto the rim in the chassis dynamics
    // (not just the quasi-static tyre law). Never engages in normal ride.
    const tyreClearance = this.tyres.map((t) => t.sidewallClearance);
    const tyreRimRate = this.tyres.map((t) => t.cornerRimRate);
    const loads = this.chassis.computeLoads(this._axT, this._ayT, h, roadZ, this._wheelPitchTq, tyreRates, tyreClearance, tyreRimRate);

    // ---- Per-wheel tire forces ----
    let Fx = 0; // body-frame total force
    let Fy = 0;
    let Mz = 0; // yaw moment about CG
    let FxT = 0; // tyre-force-only sums (the chassis couples' specific force)
    let FyT = 0;
    let sumLoad = 0; // total contact load (scales rolling resistance; 0 = airborne)
    let wheelPitchTq = 0; // Newton's 3rd law on the wheel spin-up torque (+ nose-up)
    const rollAngle = this.rollAngle; // body roll this step -> drives camber thrust
    // Per-wheel scratch for the deferred, coupled driven-axle integration below:
    // each driven wheel's inertia, contact geometry and slide state, gathered in
    // the force loop and consumed once the axle set is stepped as a whole.
    const nWheels = this.layout.wheelCount;
    const wheelInertias = new Array(nWheels);
    const drivenIdx = [];
    const vFwdArr = new Array(nWheels);
    const vLatWArr = new Array(nWheels);
    const radArr = new Array(nWheels);
    const slippingArr = new Array(nWheels);
    for (let i = 0; i < this.layout.wheelCount; i++) {
      const w = this.wheels[i];
      const tyre = this._wheelTyre(i); // front tyre for 0,1; rear for 2,3
      const [px, py] = this._wpos[i];
      const load = Math.max(0, loads[i]);
      w.load = load;
      // Normal load that GRIP scales with. On flat it is the vertical load; on a
      // slope the !flat block below reduces it to the road-normal component (load*cos).
      let N = load;

      // Contact-point velocity (body frame)
      const vwx = vLong - this.yawRate * py;
      const vwy = vLat + this.yawRate * px;

      // Into wheel frame (steer)
      const d = w.steer;
      const cd = Math.cos(d);
      const sd = Math.sin(d);
      const vFwd = vwx * cd + vwy * sd;
      const vLatW = -vwx * sd + vwy * cd;

      // Force CAPACITY (N), load-sensitive: the tyre makes less grip-per-kg the harder
      // it's pressed past its RATED load (globally-concave power law -> weight transfer and
      // its front/rear split shift the handling balance). Carried as a FORCE, not a mu
      // coefficient, so it stays finite at zero load (mu = cap/N would blow up).
      let cap = tyre.capacityAt(load);
      let roadNormal = FLAT_NORMAL; // world contact normal; overwritten by the sampled normal on a slope
      if (!this.terrain.flat) {
        const s = this.terrain.sample(this.x + cs * px - sn * py, this.y + sn * px + cs * py);
        const n = s.normal;
        roadNormal = n;
        // Resolve the corner's VERTICAL load into the local contact frame. The part
        // along the road normal -- N = load*nz = load*cos(tilt) -- is what grip scales
        // with (a slope presses the patch less, so it makes less grip); the in-plane
        // remainder load*(nx,ny) = load*sin(tilt) is the downhill gravity pull. ONE
        // cosine, applied here at the tyre -- the chassis stays a vertical-load
        // distributor (loads sum to mg). This is what makes grip fall ~cos and the
        // hold condition mu >= tan(tilt) EMERGE instead of the wrong mu >= sin(tilt).
        N = load * n[2];
        cap = tyre.capacityAt(N) * s.mu; // capacity at the NORMAL load, x per-corner surface mu
        // Down-slope gravity, applied at THIS contact point with its CG moment, so a
        // wheel on a tilted bump pushes AND yaws the car (not just the body). Driven
        // by the FULL vertical load, NOT N -- load*nz*(nx,ny) would be the old R4
        // sin*cos under-count. Summed on a uniform grade -> the whole-car mg*sin pull
        // with ~zero net moment (the static loads balance moments).
        const wsx = load * n[0], wsy = load * n[1]; // world-frame push (load*sin)
        const bsx = cs * wsx + sn * wsy, bsy = -sn * wsx + cs * wsy; // body frame
        Fx += bsx;
        Fy += bsy;
        Mz += px * bsy - py * bsx;
      }
      // (No handbrake grip cut here any more: a locked wheel's slide to its
      // SLIDING friction level now emerges from slip state -- the deflection
      // saturates at the curve's full-sliding slip and the per-tyre plateau
      // (lockGrip) does the rest. One mechanism for any locked wheel.)

      // ---- Transient (relaxation-length) tyre model ----
      // Track the contact-patch carcass deflection (ux,uy, metres) instead of an
      // instantaneous slip. The deflection relaxes toward its steady value at a
      // rate set by rolling speed / relaxation length, and is wound by the slip
      // SPEED (not the slip ratio), so at V=0 it becomes a pure spring that holds
      // a parked car -- no velocity floor, no settle hack. Backward-Euler on the
      // decay term gives amplification sigma/(sigma+h|V|) in (0,1]: unconditionally
      // stable and monotone at every speed, including a dead stop.
      // Stage 4 radius assignment. QuarterCarChassis owns a real tyre spring, so read its
      // LIVE compression state. Other chassis expose no tyre-compression DOF and use the
      // declared quasi-static N/k fallback. Never infer quarter compression from its dynamic
      // contact force: that would misread tyre damping as geometry.
      const liveDeflection = N > LOAD_EPSILON ? this.chassis.tyreDeflection(i) : 0;
      const radiusGeom = liveDeflection == null
        ? tyre.radiusGeometry(N, tyreRates[i])
        : tyre.radiusGeometryFromDeflection(liveDeflection);
      const r = radiusGeom.effectiveRollingRadius;
      w.radius = tyre.radius; // FREE radius: undeformed mesh geometry
      w.loadedRadius = radiusGeom.staticLoadedRadius; // wheel-centre height (visible squat)
      w.effectiveRadius = r; // rolling kinematics + force/torque transformer
      // Live tyre shape for the deformable 3D tyre mesh (renderer): the crowned tread radius, the
      // contact-patch footprint it makes, and the sidewall clearance. Cosmetic only -- no force reads these.
      w.crownRadius = radiusGeom.treadCrownRadius || tyre.radius;
      w.contactLength = radiusGeom.patch ? radiusGeom.patch.length : 0;
      w.contactWidth = radiusGeom.patch ? radiusGeom.patch.width : 0;
      w.sidewallHeight = radiusGeom.sidewallHeight; // free radius - rim radius (bulge limit)
      // Stage 5 peak slips consume this EXACT Stage-4 per-wheel geometry -- never a second
      // N/k reconstruction or the reference helper. A quarter-car damping transient can have
      // N>epsilon while its spring compression (and therefore geometric patch) is zero; that
      // is explicitly NO SHEAR PATCH and must release state before any peak division below.
      // ONE bounded-patch evaluation owns peaks, trail and relaxation lengths. This is both
      // the hot-loop cost bound and the consistency guarantee: every transient/steady consumer
      // sees the same live per-wheel geometry and stiffness state by construction.
      const brush = tyre.brushResponse(N, radiusGeom);
      const srPeak = brush.longitudinalPeak, saPeak = brush.lateralPeak;
      const pneumaticTrail = brush.pneumaticTrail;
      const sigX = brush.relaxationLongitudinal, sigY = brush.relaxationLateral;
      const hasShearPatch = N > LOAD_EPSILON && srPeak > 0 && saPeak > 0;
      w.srPeak = srPeak; w.saPeak = saPeak; w.hasShearPatch = hasShearPatch;
      w.sigX = sigX; w.sigY = sigY;
      w.pneumaticTrail = pneumaticTrail;
      const Vabs = Math.abs(vFwd); // raw rolling speed; NO 1.5 floor
      // Relaxation lengths are C/k from that same response: yaw-softened lateral C_Falpha
      // over lateral carcass shear rate; tread-only longitudinal C_Fkappa over the stiffer
      // fore-aft rate. SIGMA_MIN remains solely the non-zero breakaway/division guard.
      const Vsx = w.omega * r - vFwd; // longitudinal slip speed (m/s)
      const Vsy = vLatW; // lateral slip speed (m/s)
      // ELASTOPLASTIC carcass state (Dupont-Hayward-Armstrong return map -- the
      // literature-standard cure for presliding drift of Dahl/LuGre-class
      // states). The deflection u is ELASTIC STRAIN ONLY, bounded by
      // construction on the breakaway ellipse (the deflection at the force
      // peak); everything beyond breakaway is interface SLIP, which stores no
      // strain and does no work on release.
      //   1. Elastic predictor (refresh kernel):
      //        u* = (sigma*u + h*sigma*Vs) / (sigma + h*Vref)
      //      Vref = max(|vFwd|, |omega*r|): new rubber enters the print at the
      //      tread speed OR the ground speed, whichever moves it. Steady states
      //      are the TRUE slips (locked kappa = -1, spun +1, 45-deg slide = 45).
      //   2. Regime, on the COMBINED ellipse rhoP = hypot(ux*/bx, uy*/by) -- the
      //      patch is ONE contact carrying ONE vector friction limit (per-axis
      //      selection would be a square yield surface with unphysical corners):
      //      STICK (rhoP <= 1): accept the predictor; force from the state.
      //      SLIP  (rhoP > 1): radial return -- pin the state ON the ellipse
      //      (its direction keeps evolving continuously); force from the
      //      INSTANTANEOUS slip: the adhesion region that carries the
      //      relaxation length has vanished in full slide, so kinetic force
      //      follows the current slip velocity with no lag -- and regrip is
      //      instant, the state already sitting at breakaway.
      //      Restick = the predictor re-entering the ellipse: the same single
      //      test, no flags, no velocity band; it cannot chatter because the
      //      predictor drifts inward iff the instantaneous slip is sub-peak.
      //   3. Dead stop (Vs = 0, Vref = 0): a pure spring that holds a parked
      //      car; a SUSTAINED shove winds through breakaway into kinetic creep.
      //   NO PATCH, NO SHEAR: an unloaded tyre has no print to wind -- release.
      const bx = srPeak * sigX, by = saPeak * sigY; // breakaway (peak-force) deflections
      const uxPrev = w.ux, uyPrev = w.uy; // state rates feed the carcass hysteresis below
      const Vref = Math.max(Vabs, Math.abs(w.omega * r));

      // Camber, CONTACT-RELATIVE (vs the local road normal, so banking/uneven terrain is
      // correct): chassis camber (static alignment mirrored L/R + body roll) inclined by the
      // road plane. Feeds BOTH the Stage-2 capacity loss AND the Stage-3 thrust below.
      const side = this.layout.wheels[i].side; // +1 left, -1 right
      const chassisCamber = tyre.staticCamber * side - tyre.camberGain * rollAngle;
      const camber = contactRelativeCamber(chassisCamber, this.heading + d, roadNormal);
      // Camber THRUST as an equivalent lateral SLIP (brush model): the camber-equivalent slip
      // angle (tyre.camberSlip) becomes a lateral slip VELOCITY, Vref*tan(alpha_gamma), ADDED to
      // the lateral slip that winds the deflection. So camber thrust builds through the SAME
      // relaxation + curve as slip-angle force (live capacity, load-dependent peak
      // slip, combined-slip ellipse) -- vanishing at rest (Vref 0) and releasing when camber
      // goes, with no separate force, gain, or speed gate. The MINUS matches the fLat = -Fmag*dirY
      // sign convention so positive contact camber thrusts toward the lean (rolling-test confirmed).
      // EFFECTIVE lateral slip velocity: the kinematic slip plus the camber-equivalent slip.
      // The camber wind = (signed TREAD speed omega*r) * tan(alpha_gamma). Using the signed
      // tread speed -- NOT sign(omega)*Vref -- makes it CONTINUOUS through wheel lock: as omega
      // decays to 0 under braking the wind smoothly vanishes (a locked wheel is not rolling, so
      // no conical thrust), then builds the other way as the wheel reverses (the conical path
      // reverses). In normal rolling omega*r ~ Vref so the magnitude is unchanged. Used
      // consistently EVERYWHERE lateral slip is consumed -- the predictor AND the sliding
      // branch's slip angle / gy / direction / kinetic magnitude -- so camber thrust is
      // continuous across breakaway and a straight-rolling wheel pushed into a slide by camber
      // alone still has a defined direction (no 0/0). The steady deflection normalises by Vref,
      // so the steady camber slip is alpha_gamma * (omega*r / Vref): the FULL alpha_gamma in free
      // rolling (omega*r == Vref) and under wheelspin (omega*r is the dominant speed, so Vref =
      // omega*r), but SCALED DOWN toward zero under braking as omega*r falls below the ground
      // speed Vref -- vanishing exactly at lockup.
      const VsyEff = Vsy - w.omega * r * Math.tan(tyre.camberSlip(N, camber, r, brush.patch));

      let slipping = false;
      if (!hasShearPatch) {
        // No patch (airborne / unloaded, or a normal force pressed to nothing): release
        // the stored shear -- nothing to wind. N, not raw vertical load: on a slope the
        // patch is set by the contact-normal force.
        w.ux = 0;
        w.uy = 0;
      } else {
        const uxp = (sigX * w.ux + h * sigX * Vsx) / (sigX + h * Vref);
        const uyp = (sigY * w.uy + h * sigY * VsyEff) / (sigY + h * Vref);
        const rhoP = Math.hypot(uxp / bx, uyp / by);
        if (rhoP <= 1) {
          w.ux = uxp;
          w.uy = uyp;
        } else {
          slipping = true;
          w.ux = uxp / rhoP;
          w.uy = uyp / rhoP;
        }
      }
      // Slips + normalized components, branch-consistent. STICK: from the state
      // (steady rolling identical to the old model -- high-speed feel unchanged).
      // SLIP: the instantaneous slips; kappa = Vsx/Vref is the classic ratio and
      // bounded (|Vsx| <= 2*Vref by construction); slipAngle saturates at +-90
      // deg in a non-rotating slide. rho may be Infinity there -- the curve is
      // written Inf-safe and returns the analytic kinetic limit (= lockGrip).
      let sx, sy, rho, dirX, dirY;
      if (!hasShearPatch) {
        w.slipRatio = w.slipAngle = 0;
        sx = sy = rho = dirX = dirY = 0;
      } else if (!slipping) {
        w.slipRatio = w.ux / sigX;
        w.slipAngle = Math.atan2(w.uy, sigY);
        sx = w.slipRatio / srPeak;
        sy = Math.tan(w.slipAngle) / saPeak;
        rho = Math.hypot(sx, sy);
        const inv = rho > 1e-5 ? 1 / rho : 0;
        dirX = sx * inv;
        dirY = sy * inv;
      } else {
        w.slipRatio = Vref > 0 ? Vsx / Vref : 0;
        w.slipAngle = Math.atan2(VsyEff, Vref); // VsyEff: camber-equivalent slip carries into the slide too
        const gx = Vsx / srPeak, gy = VsyEff / saPeak;
        const g = Math.hypot(gx, gy); // > 0 whenever there is slip OR camber (camber alone can enter the slide)
        dirX = gx / g;
        dirY = gy / g;
        rho = Vref > 0 ? g / Vref : Infinity;
        sx = dirX * Math.min(rho, 1e9); // finite stand-ins for downstream sign/size consumers
        sy = dirY * Math.min(rho, 1e9);
      }

      // Camber CAPACITY loss (Stage 2): the width-strip normal-load redistribution reduces TOTAL
      // friction capacity (the concave load-sensitivity kernel makes an overloaded shoulder lose
      // more than the lightened one gains), so it scales the COMMON force capacity -- braking AND
      // cornering. 1.0 at zero camber. Uses the SAME contact-relative `camber` as the thrust above,
      // so the Stage-2 downside and Stage-3 upside act on one camber value: moderate camber gains
      // lateral force (thrust) while excess loses it (capacity) -- the optimum emerges, not tuned.
      // Reuse the width-strip solve for skid-mark geometry. Cambered force already
      // needs it; an upright tyre solves it only while actually sliding. No visual
      // approximation feeds back into force, and there is never a second strip solve.
      const stripState = camber !== 0 || slipping
        ? tyre.normalStrips({ load: N, patch: brush.patch, camber }) : null;
      const camberCap = tyre.camberCapacityRatio(N, camber, brush.patch, stripState);
      cap *= camberCap;
      w.camberCap = camberCap; // telemetry (not in the golden trace)
      w.skidStrips = slipping && stripState ? stripState.strips : null;
      w.capEff = cap;          // final post-terrain, post-camber force capacity (N)

      // Combined-slip force from the parabolic-pressure brush integral. Direction follows
      // the vector of stiffness-normalized shear demand; magnitude rises to capacity at
      // rho=1, then the shrinking adhesion region leaves the kinetic sliding plateau.
      // The rubber limit is one isotropic circle; directional construction differences
      // already emerge through C_Fkappa/C_Falpha and their derived peak coordinates.
      let fLong = 0;
      let fLat = 0;
      const curveResponse = tyre.curve.response(rho); // one force + first-moment evaluation
      if (rho > 1e-5) {
        const Fmag = cap * curveResponse.force;
        fLong = Fmag * dirX;
        fLat = -Fmag * dirY; // camber thrust is IN here -- it wound the deflection via VsyCam
      }

      // Carcass hysteresis (Kelvin-Voigt: damper parallel to the carcass spring,
      // acting on the STATE rate). The state is elastic-only by construction now
      // (pinned on the breakaway ellipse in full slide, where its rate ~ 0), so
      // the damper is automatically silent in slides and live in the stick
      // regime -- the slide-to-stop ring and parked settle it exists for.
      // SIGNS follow each axis's spring: fLong = +k*ux -> +c*dux; fLat = -k*uy
      // -> -c*duy (a copied minus on the longitudinal axis made an ANTI-damper
      // that pumped the free-wheel spin mode and ate ~20% of steady lateral
      // force through the ellipse clamp).
      if (hasShearPatch) {
        fLong += (tyre.damp * N * (w.ux - uxPrev)) / h;
        fLat -= (tyre.damp * N * (w.uy - uyPrev)) / h;
      }

      // Damping shares the same circular contact capacity as brush shear.
      if (cap > 1e-9) {
        const q = Math.hypot(fLong, fLat) / cap;
        if (q > 1) { fLong /= q; fLat /= q; }
      }

      // Wheel angular dynamics. fLong now comes from the RELAXED longitudinal
      // deflection ux (a smooth, bounded function of wheel state), so the drive +
      // tyre-reaction part integrates explicitly without the old grip/slide hack.
      // When the clutch is locked, the driven wheels also carry the engine's
      // reflected flywheel inertia, so the same torque spins them up more slowly --
      // exactly as a real geartrain (the flywheel is rigidly along for the ride).
      w.contactTorque = fLong * r;
      wheelInertias[i] = tyre.inertia;
      if (w.driven) {
        // Deferred: the driven wheels are integrated as a coupled axle set after
        // the loop (their reflected engine inertia is shared, not per-wheel).
        // Their contact torque is now known; stash what that step + the skid
        // telemetry need, and leave w.omega untouched (still start-of-step).
        drivenIdx.push(i);
        vFwdArr[i] = vFwd; vLatWArr[i] = vLatW; radArr[i] = r; slippingArr[i] = slipping;
      } else {
        // Free-rolling wheel: its own inertia, no drive torque, its own brake.
        // The brake is Coulomb friction OPPOSING rotation: it can decelerate the
        // wheel to a stop and hold it there, but never spin it backwards. Clamping
        // at 0 (static stick) is what makes hard braking stable -- it replaces both
        // the tanh brake and the old low-speed omega snap.
        const wheelInertia = tyre.inertia;
        const omFree = w.omega - (h * w.contactTorque) / wheelInertia; // no drive on a free wheel
        const dBrake = (brakeTorque[i] * h) / wheelInertia; // max |delta-omega| from the brake
        const omegaPrev = w.omega;
        w.omega = Math.abs(omFree) <= dBrake ? 0 : omFree - Math.sign(omFree) * dBrake;
        // Wheel-spin reaction on the body (mounts + calipers): I*d(omega) exchanged
        // this substep (captures the brake's Coulomb clamp exactly).
        wheelPitchTq += (wheelInertia * (w.omega - omegaPrev)) / h;
        // Contact-patch sliding speed drives skid darkness; rho drives wheel tint.
        w.slipSpeed = Math.hypot(w.omega * r - vFwd, vLatW);
        // Rubber deposition rate = frictional power dissipated by a SLIDING patch
        // (|F|*Vs, watts). Zero in stick -- a rolling patch carries force
        // elastically and abrades nothing -- and zero at zero load, because the
        // force is: an airborne wheel can spin freely without painting the road.
        w.slidePower = slipping ? Math.hypot(fLong, fLat) * w.slipSpeed : 0;
      }
      w.spin = Math.min(1, rho);
      w.fLong = fLong;
      w.fLat = fLat;

      // Self-aligning torque: the lateral force acts a pneumatic-trail distance
      // BEHIND the contact centre, making a moment that steers the wheel back
      // toward its travel -- straight-line stability and self-straightening out of
      // a slide. The same brush integral supplies the force centroid as adhesion
      // recedes, so aligning torque peaks before grip then fades (and may briefly
      // reverse as the sliding rear region dominates). It's a moment about the
      // vertical axis (frame-invariant under steer), so it adds straight onto the
      // yaw moment, on top of the lateral force's moment about the CG.
      // The trail sits behind the patch along the ROLLING direction, so the
      // aligning torque follows the sign of the rolling speed: it FADES to zero at
      // a standstill (no roll, no trail) and FLIPS in reverse -- where it turns
      // destabilising (the shopping-trolley / caster-flip effect). tanh blends
      // smoothly through zero so there's no jump at the standstill.
      const tp = pneumaticTrail * curveResponse.trailScale;
      w.alignTrail = tp;
      const rollDir = Math.tanh(vFwd / 1.5); // +1 forward, 0 at rest, -1 reverse
      w.alignRollDir = rollDir;
      const mAlign = -rollDir * tp * fLat;
      w.mAlign = mAlign;

      // Rotate wheel force into the body frame
      const fbx = fLong * cd - fLat * sd;
      const fby = fLong * sd + fLat * cd;
      Fx += fbx;
      Fy += fby;
      Mz += px * fby - py * fbx + mAlign;
      FxT += fbx; // tyre-only sums (exclude slope-gravity/aero) -> chassis couples
      FyT += fby;
      sumLoad += load;
    }

    // ---- Coupled driven-axle angular integration ----
    // Now that every driven wheel's contact-reaction torque is known, step each
    // driven axle as a set through its diffs. The driveline carries the reflected
    // flywheel (Je) in each axle's COMMON mode only and integrates the LSD lock
    // implicitly, so an open diff lets one wheel spin while the other grips and a
    // spool holds them together -- from the same equations (see driveline.js). The
    // wheels' BRAKES are handed in and solved INSIDE the diff too: a one-wheel
    // brake (ESC/ABS, split-mu) then hits the difference mode on the wheel inertia
    // instead of the welded common-mode inertia. Je is the FULL reflected inertia
    // (0 when the clutch is open).
    const drivenOmega = this.driveline.stepAxles(
      axleDriveTorque, this.wheels, wheelInertias, lockedReflectedInertia * nDriven, brakeTorque, h, c);
    for (let k = 0; k < drivenIdx.length; k++) {
      const i = drivenIdx[k];
      const w = this.wheels[i];
      const omegaPrev = w.omega;
      w.omega = drivenOmega[i]; // drive + diff + brake already resolved together
      // Wheel-spin reaction on the body: I*d(omega) exchanged this substep. Summed
      // with the per-wheel inertia (wheel + its share of the reflected flywheel),
      // so the axle's net (common-mode) pitch reaction is preserved -- an open diff
      // redistributing speed L<->R moves no net angular momentum, hence no phantom
      // pitch from the split.
      wheelPitchTq += ((wheelInertias[i] + lockedReflectedInertia) * (w.omega - omegaPrev)) / h;
      const r = radArr[i];
      w.slipSpeed = Math.hypot(w.omega * r - vFwdArr[i], vLatWArr[i]);
      w.slidePower = slippingArr[i] ? Math.hypot(w.fLong, w.fLat) * w.slipSpeed : 0;
    }

    // ---- Resistance (body frame) ----
    // Rolling resistance is Crr x N: it lives in the contact patches, so it
    // scales with the ACTUAL total contact load -- exactly 1.0x on steady flat
    // ground, fluctuating honestly over bumps, and ZERO for an airborne car
    // (wheels off the ground can't roll-resist; only aero remains).
    const loadFrac = sumLoad / (c.mass * GRAVITY);
    Fx += -c.rollResist * loadFrac * vLong - c.airResist * vLong * Math.abs(vLong);
    Fy += -c.rollResist * loadFrac * vLat - c.airResist * vLat * Math.abs(vLat);
    // Constant rolling resistance: the speed-proportional terms above fade to
    // nothing near a stop, so without this the car coasts forever at low speed.
    // tanh-smoothed through zero so it can't shove a stopped car backwards.
    // Scales with weight (~Crr x m x g) so the coast-down deceleration is the
    // same whatever the mass -- as in reality. The slider is the force at the
    // reference mass.
    Fx += -c.rollStatic * (c.mass / DEFAULTS.mass) * loadFrac * Math.tanh(vLong / 0.5);

    // (Per-corner slope gravity is applied per wheel in the force loop above, with
    // each corner's moment about the CG, so an angled bump under one wheel pushes
    // and yaws the car. Grip there now scales with the NORMAL load N = load*cos(tilt),
    // so a slope cuts grip ~cos and the hold condition mu >= tan(tilt) emerges.
    // Refinement left: the tyre FORCE directions are still in the body horizontal
    // plane, not each wheel's tilted tangent plane -- a uniform ~1/cos absolute-scale
    // effect (~1.5%/6.4% at 10/20 deg) that CANCELS in the grip/pull ratio, so it
    // leaves mu >= tan(tilt) exact. When added, rotate the push AND the grip together
    // (a half-rotation would wrongly collapse the threshold to mu >= sin(tilt)).)

    // ---- Integrate body ----
    const ax = Fx / c.mass;
    const ay = Fy / c.mass;
    this._ax = ax;
    this._ay = ay;
    // Contact-force specific accel + wheel-spin reaction for next substep's
    // chassis couples (same one-substep-lag convention as _ax always had).
    this._axT = FxT / c.mass;
    this._ayT = FyT / c.mass;
    this._wheelPitchTq = wheelPitchTq;
    this.accelMag = Math.hypot(ax, ay);

    const wax = cs * ax - sn * ay;
    const way = sn * ax + cs * ay;
    this.vx += wax * h;
    this.vy += way * h;

    const yawAccel = Mz / this.inertiaT.Izz;
    this.yawRate += yawAccel * h;

    // (No settle hack: the relaxation-length tyre carcass holds a parked car at
    // a dead stop on its own -- a stationary wheel develops a steady deflection
    // force opposing any nudge, instead of being teleported to zero.)

    this.heading += this.yawRate * h;
    this.x += this.vx * h;
    this.y += this.vy * h;
  }

  // Set per-wheel front steer angles from a reference CG steer angle.
  _applyAckermann(ref) {
    if (Math.abs(ref) < 1e-4) {
      this.steerAngleL = this.steerAngleR = ref;
    } else {
      const L = this.wheelBase;
      const t = this.cfg.frontTrack; // Ackermann geometry is set by the STEERED (front) axle's track
      const R = L / Math.tan(Math.abs(ref)); // turn radius at CG
      const inner = Math.atan(L / (R - t / 2));
      const outer = Math.atan(L / (R + t / 2));
      if (ref > 0) {
        // turning left -> left wheel is inner
        this.steerAngleL = inner;
        this.steerAngleR = outer;
      } else {
        this.steerAngleL = -outer;
        this.steerAngleR = -inner;
      }
    }
    // Apply to the steered axle's wheels (left index, then right). For the car
    // that's the front axle = wheels 0 (FL) and 1 (FR), as before.
    const [li, ri] = this.layout.front.wheelIndices;
    this.wheels[li].steer = this.steerAngleL;
    this.wheels[ri].steer = this.steerAngleR;
  }

  // Readable gear label for the HUD (the transmission knows its own state).
  get gearLabel() {
    return this.transmission.label;
  }
}
