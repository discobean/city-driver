// Twin-track (per-wheel) car physics.
//
// Each of the 4 wheels has its own vertical load, slip angle, longitudinal slip
// ratio and rotational speed. Tire forces use a linear-with-friction-circle
// model so longitudinal and lateral grip compete (spin the wheels and you lose
// cornering force -> power oversteer). Engine torque comes from a torque curve
// through an automatic gearbox and a rear differential whose lock can be tuned
// from open to fully locked (the "LSD"). Front wheels steer with Ackermann
// geometry. SI units throughout: m, kg, N, Nm, rad, s.

import { clamp, approach, RPM } from "./utils.js";
import { makeGearbox } from "./transmission.js";
import { RwdDriveline, makeDriveline } from "./driveline.js";

const GRAVITY = 9.81;

// Engine torque curve: rpm -> fraction of peak torque (interpolated).
const TORQUE_CURVE = [
  [800, 0.5],
  [2000, 0.78],
  [3000, 0.9],
  [4000, 1.0],
  [5200, 1.0],
  [6200, 0.93],
  [7200, 0.78],
  [8000, 0.6],
];

function curveLookup(rpm) {
  const c = TORQUE_CURVE;
  if (rpm <= c[0][0]) return c[0][1];
  if (rpm >= c[c.length - 1][0]) return c[c.length - 1][1];
  for (let i = 0; i < c.length - 1; i++) {
    if (rpm <= c[i + 1][0]) {
      const [r0, t0] = c[i];
      const [r1, t1] = c[i + 1];
      return t0 + ((t1 - t0) * (rpm - r0)) / (r1 - r0);
    }
  }
  return 1;
}

// Pristine defaults (never mutated) so the tuning panel can reset.
export const DEFAULTS = {
  // Body / geometry
  mass: 1300, // kg
  inertiaScale: 1.6, // yaw inertia = mass * this
  cgToFrontAxle: 1.32, // CG -> front axle (m)
  cgToRearAxle: 1.42, // CG -> rear axle (m)
  cgToFront: 2.2, // CG -> front bumper (visual)
  cgToRear: 2.2, // CG -> rear bumper (visual)
  halfWidth: 0.9, // half body width (visual)
  trackWidth: 1.62, // distance between L/R wheels (m)
  cgHeight: 0.55, // CG height -> weight transfer (m)
  wheelRadius: 0.32,
  wheelInertia: 1.8, // per wheel (kg m^2), incl. some driveline reflection

  // Tires
  tireGrip: 1.3, // peak friction coefficient (mu); kept below the rollover
  // threshold (~track/2·cgHeight) so the car slides on its tires, not by lifting
  // the inside wheels
  lockGrip: 0.6, // mu fraction when a tire is locked (handbrake)
  corneringStiffness: 11, // lateral force per rad of slip, x load
  longStiffness: 18, // longitudinal force per unit slip ratio, x load

  // Engine
  peakTorque: 420, // Nm
  redlineRpm: 7400,
  revBounce: 250, // rpm the limiter lets the revs fall before re-firing (the "bounce"); 0 = sits on the limiter
  idleRpm: 900,
  engineBraking: 22, // Nm of engine braking per 1000 rpm, off-throttle
  flywheelMass: 11, // kg -- heavier = lazy, momentum-rich revs; lighter = snappy & stall-prone

  // Clutch (sits between engine and gearbox)
  clutchMaxTorque: 650, // Nm the clutch holds when fully engaged
  clutchBite: 0.5, // pedal-release fraction at which it fully grabs
  clutchSlip: 0.0, // grabbiness loss: 0 normal .. 1 fully slipping (never grips)

  // Gearbox (automatic) + final drive
  finalDrive: 3.7,
  driveEfficiency: 0.9,
  upshiftRpm: 6500,
  downshiftRpm: 2700,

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

  // Driver aids (0 = off, 1 = most aggressive)
  tcAmount: 0, // traction control: cuts engine torque to limit wheelspin
  absAmount: 0, // ABS: eases brake pressure to limit lockup

  // Resistance (realistic aero so the engine can pull the taller gears)
  rollResist: 9.0, // speed-proportional drag (N per m/s) -- dominates mid-range
  rollStatic: 250, // rolling resistance at the reference mass (N); scales with weight
  airResist: 0.5,

  // Steering
  maxSteer: 0.62, // rad (~35.5 deg)
  steerSpeed: 3.4,
};

// Gear ratios + shift logic live in transmission.js; the diffs/torque-split
// live in driveline.js. These are the shared engine/clutch constants.
const CLUTCH_STIFF = 600; // clutch lock stiffness (Nm per rad/s of slip)
const FLYWHEEL_R2 = 0.02; // effective flywheel radius^2 (m^2): inertia = mass * this
const STARTER_TORQUE = 190; // Nm the starter motor cranks with (kept below rear-tire grip so an in-gear crank lurches the car rather than spinning the tyres)
const CRANK_TIME = 0.5; // seconds the starter cranks before the engine catches
const IDLE_AUTHORITY = 55; // Nm the idle governor can add (manual mode) -- enough to idle, not to survive a clutch dump
const SUBSTEPS = 4; // internal integration sub-steps for stability

// Combined-slip tire curve (simplified Pacejka). Force rises to a peak at
// normalized slip = 1, then falls toward a sliding plateau (~0.75 of peak).
// That falloff past the peak is what lets the tires break away and slide.
const TIRE_B = 1.83;
const TIRE_C = 1.46;
const TIRE_CB = TIRE_B * TIRE_C; // initial slope factor

const CONFIG = { ...DEFAULTS };

// Wheel layout indices.
const FL = 0, FR = 1, RL = 2, RR = 3;

export class Vehicle {
  constructor(x, y, heading = 0) {
    this.cfg = CONFIG;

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
    this.steerAngle = 0; // reference (CG) steer angle
    this.steerAngleL = 0;
    this.steerAngleR = 0;

    // Drivetrain: two pluggable modules. The transmission (transmission.js)
    // picks the gear/ratio + clutch policy; the driveline (driveline.js) splits
    // the drive torque to the wheels through its diffs. The Vehicle owns the
    // engine, the clutch torque-link and the wheels in between.
    this.transmission = makeGearbox("amt", this.cfg); // automated-manual by default
    this.driveline = new RwdDriveline(); // RWD by default
    this.shiftEvent = null; // 'engaged' one-frame HUD/audio feedback (from the transmission)

    // Engine / clutch state (shared, drivetrain-agnostic)
    this.rpm = this.cfg.idleRpm;
    this.engineOmega = this.cfg.idleRpm / RPM; // engine speed (rad/s), its own state
    this.clutchPedal = 0; // 0 = released/engaged, 1 = fully depressed
    this.ebrakePedal = 0; // handbrake, ramped 0..1 so it's progressive (analogue)
    this.clutchSlipping = false;
    this._manualClutchTimer = 0; // suppresses auto launch-slip while you work the clutch
    this.engineRunning = true; // can become false (stalled) in manual mode
    this._starterTimer = 0; // starter cranking countdown
    this._limiterCut = false; // rev limiter latched (fuel cut) -> bounce
    this._throttleAmt = 0;
    this._brakeAmt = 0;

    // Per-wheel state. Each: angular speed, slip ratio, slip angle, load, forces
    this.wheels = [FL, FR, RL, RR].map(() => ({
      omega: 0, // rad/s
      slipRatio: 0,
      slipAngle: 0,
      load: 0,
      steer: 0,
      spin: 0, // |slip| magnitude, for the renderer
      driven: false,
    }));
    this._applyDriven();

    // Telemetry
    this.slipFront = 0;
    this.slipRear = 0;
    this.rearSlipRatio = 0;
    this.accelMag = 0;
    this.tcActive = false; // traction control currently cutting torque
    this.absActive = false; // ABS currently modulating a brake

    // Body-frame accel from previous step (for weight transfer)
    this._ax = 0;
    this._ay = 0;

    this.recompute();
  }

  recompute() {
    const c = this.cfg;
    this.wheelBase = c.cgToFrontAxle + c.cgToRearAxle;
    this.inertia = c.mass * c.inertiaScale;
    // Body-frame wheel positions (px forward, py left)
    const t = c.trackWidth / 2;
    this._wpos = [
      [c.cgToFrontAxle, t], // FL
      [c.cgToFrontAxle, -t], // FR
      [-c.cgToRearAxle, t], // RL
      [-c.cgToRearAxle, -t], // RR
    ];
  }

  // Swap the gearbox by name (see GEARBOXES). The new box inherits the current
  // gear so a mid-drive switch doesn't lurch.
  setGearbox(name) {
    const prev = this.transmission;
    this.transmission = makeGearbox(name, this.cfg);
    this.transmission.adopt(prev, this.speed);
    if (!this.transmission.stallable) {
      this.engineRunning = true; // automated mode is always running
      this._starterTimer = 0;
    }
  }
  // Convenience boolean wrapper (full manual on/off).
  setManualMode(on) { this.setGearbox(on ? "manual" : "amt"); }
  get gearboxName() { return this.transmission.name; }
  get manualMode() { return this.transmission.stallable; } // full manual = stallable

  // Swap the drive layout: "RWD" (default) / "FWD" / "AWD". The wheels keep
  // their motion -- only where the drive torque goes changes.
  setLayout(name) {
    this.driveline = makeDriveline(name);
    this._applyDriven();
  }
  _applyDriven() {
    const d = this.driveline.driven;
    for (let i = 0; i < 4; i++) this.wheels[i].driven = d[i];
  }
  get driveLayout() { return this.driveline.label; }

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
      wheelRadius: this.cfg.wheelRadius,
      throttle: controls.throttle, // raw pedal (manual torque-lock + auto direction)
      clutchPedal: this.clutchPedal,
      manualClutchTimer: this._manualClutchTimer,
    };
  }

  // Crank the starter. Only relevant when the box can stall the engine.
  startEngine() {
    if (this.transmission.stallable && !this.engineRunning && this._starterTimer <= 0) {
      this._starterTimer = CRANK_TIME;
    }
  }

  get speed() {
    return Math.hypot(this.vx, this.vy);
  }
  // Speed implied by the driven-wheel rotation -- what a transmission
  // speedometer reads. Drops to ~0 when the wheels lock, jumps up on wheelspin.
  get wheelSpeed() {
    return Math.abs(this.driveline.axleOmega(this.wheels)) * this.cfg.wheelRadius;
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
    this.transmission.reset();
    this.shiftEvent = null;
    this._throttleAmt = this._brakeAmt = 0;
    this.rpm = this.cfg.idleRpm;
    this.engineOmega = this.cfg.idleRpm / RPM;
    this.clutchPedal = 0;
    this.ebrakePedal = 0;
    this.clutchSlipping = false;
    this._manualClutchTimer = 0;
    this.engineRunning = true;
    this._starterTimer = 0;
    this._limiterCut = false;
    this._ax = this._ay = 0;
    for (const w of this.wheels) {
      w.omega = w.slipRatio = w.slipAngle = w.spin = 0;
      w.slipSpeed = w.fLong = w.fLat = 0;
    }
  }

  // Map raw pedals into throttle/brake intent. How they map (and whether a
  // brake press means "reverse") is the transmission's call -- it has already
  // decided the drive direction in its update().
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

  // Engine torque (Nm) at the crank for a given rpm and throttle.
  engineTorque(rpm, throttle) {
    const c = this.cfg;
    const drive = throttle * c.peakTorque * curveLookup(rpm);
    // Engine braking when off throttle (scales with rpm).
    const brake = (1 - throttle) * c.engineBraking * (rpm / 1000);
    return drive - brake;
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
    const h = dt / SUBSTEPS;
    for (let i = 0; i < SUBSTEPS; i++) this._step(h, controls);

    // Telemetry roll-up
    this.slipFront = (this.wheels[FL].slipAngle + this.wheels[FR].slipAngle) / 2;
    this.slipRear = (this.wheels[RL].slipAngle + this.wheels[RR].slipAngle) / 2;
    this.rearSlipRatio = Math.max(
      Math.abs(this.wheels[RL].slipRatio),
      Math.abs(this.wheels[RR].slipRatio)
    );
  }

  _step(h, controls) {
    const c = this.cfg;

    // ---- Steering (smoothed, with Ackermann) ----
    this.steer = controls.steer;
    const speed = this.speed;
    const steerReduction = clamp(1 - speed / 70, 0.35, 1);
    const target = this.steer * c.maxSteer * steerReduction;
    this.steerAngle = approach(this.steerAngle, target, c.steerSpeed * h);
    this._applyAckermann(this.steerAngle);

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
    const W = controls.throttle; // raw, for the settle check
    const S = controls.brake;

    // ---- Clutch + handbrake (ramped so they're progressive on a keyboard) ----
    this.clutchPedal = approach(this.clutchPedal, controls.clutch ? 1 : 0, 3 * h);
    this.ebrakePedal = approach(this.ebrakePedal, controls.ebrake ? 1 : 0, 5 * h);
    // Working the clutch hands you full manual control for a moment (so a
    // rev-and-dump actually dumps), suppressing the automatic launch-slip.
    if (this.clutchPedal > 0.15) this._manualClutchTimer = 1.2;
    else this._manualClutchTimer = Math.max(0, this._manualClutchTimer - h);

    // ---- Gearbox ratio + driven-axle speed (both from the pluggable modules) ----
    const totalRatio = this.transmission.ratio;
    const axleOmega = this.driveline.axleOmega(this.wheels);
    const idleOmega = c.idleRpm / RPM;

    // Engine speed is its own state -> rpm.
    this.rpm = Math.max(c.idleRpm, this.engineOmega * RPM);
    // Rev limiter: a latching fuel cut. It cuts on touching the redline and only
    // re-fires once the revs have fallen by `revBounce`, so the engine bounces
    // off the limiter on its own friction (revBounce = 0 -> sits on it).
    if (this.rpm >= c.redlineRpm) this._limiterCut = true;
    else if (this.rpm < c.redlineRpm - c.revBounce) this._limiterCut = false;
    const revLimit = this._limiterCut ? 0 : 1;

    // ---- Engine torque: cranking / running / stalled ----
    const stallOmega = idleOmega * 0.45;
    let engineTorque;
    if (this._starterTimer > 0) {
      // Starter cranking: it spins the engine up to a low crank speed and holds
      // it there (the engine speed is forced, not torque-driven).
      this._starterTimer -= h;
      this.engineOmega = approach(this.engineOmega, idleOmega * 0.3, 200 * h);
      engineTorque = 0;
      if (this._starterTimer <= 0) {
        this.engineRunning = true; // it fires
        this.engineOmega = Math.max(this.engineOmega, idleOmega);
      }
    } else if (this.engineRunning) {
      let driveNm = throttleAmt > 0 ? throttleAmt * c.peakTorque * curveLookup(this.rpm) * revLimit : 0;
      if (c.tcAmount > 0 && throttleAmt > 0) {
        let spin = 0; // worst wheelspin among the DRIVEN wheels
        for (const w of this.wheels) if (w.driven && w.slipRatio > spin) spin = w.slipRatio;
        const targetSlip = 0.3 - 0.24 * c.tcAmount; // 0.30 (gentle) .. 0.06 (aggressive)
        if (spin > targetSlip) {
          const cut = Math.min(1, (spin - targetSlip) * 5);
          driveNm *= 1 - cut;
          if (cut > 0.02) this.tcActive = true;
        }
      }
      // Idle governor: limited authority to hold idle (so a clutch dump stalls it in manual mode).
      const idleGov = this.engineOmega < idleOmega ? Math.min(IDLE_AUTHORITY, 80 * (idleOmega - this.engineOmega)) : 0;
      engineTorque = driveNm + idleGov - c.engineBraking * (this.rpm / 1000);
    } else {
      // Stalled: no combustion, just pumping losses.
      engineTorque = -c.engineBraking * (this.rpm / 1000) * 0.4;
    }

    // ---- Clutch: torque link between the engine and the transmission ----
    const omegaTI = axleOmega * totalRatio; // engine-side speed of the wheels (signed)
    const slip = this.engineOmega - omegaTI; // >0: engine drives wheels; <0: engine braking
    const release = 1 - this.clutchPedal; // 0 depressed .. 1 fully released
    let engagement = clamp(release / Math.max(c.clutchBite, 0.05), 0, 1) * (1 - c.clutchSlip);
    // The transmission shapes engagement: auto-clutch from a stop, the dip
    // during an auto-shift, and the neutral disconnect are all its policy.
    engagement = this.transmission.engagement(engagement, {
      speed: this.speed,
      throttle: throttleAmt,
      brake: brakeAmt,
      manualClutchTimer: this._manualClutchTimer,
    });
    // Off throttle, the engine may only BRAKE the car, never drive it. If it's
    // spinning faster than the driveshaft (slip > 0 -> it would push the car:
    // idle creep, or a slipping-clutch limit cycle), open the clutch so the car
    // coasts and brakes to a stop on its own. Engine braking (engine slower) is
    // untouched. Skipped while cranking, so an in-gear start can still lurch.
    if (throttleAmt < 0.02 && slip > 0 && this._starterTimer <= 0) engagement = 0;
    const cap = c.clutchMaxTorque * engagement;

    const running = this.engineRunning && this._starterTimer <= 0;
    const flywheelInertia = Math.max(0.04, c.flywheelMass * FLYWHEEL_R2);
    let axleDriveTorque;
    if (this._starterTimer > 0) {
      // Cranking: the clutch passes only the starter's (limited) torque to the
      // wheels -- enough to lurch the car in gear, not enough to spin the tyres.
      const effCap = Math.min(cap, STARTER_TORQUE);
      const tClutch = clamp(CLUTCH_STIFF * slip, -effCap, effCap);
      axleDriveTorque = tClutch * totalRatio * c.driveEfficiency;
      this.clutchSlipping = false;
    } else if (Math.abs(CLUTCH_STIFF * slip) <= cap && omegaTI >= idleOmega && running) {
      // Clutch holds: engine and wheels turn together. The flywheel's reflected
      // inertia resists axle acceleration -> a heavier flywheel picks up lazily
      // AND coasts longer off-throttle (less engine braking on the car).
      this.engineOmega = Math.max(idleOmega, omegaTI);
      this.clutchSlipping = false;
      const engineAngAccel = (this._ax / c.wheelRadius) * totalRatio; // from last step
      axleDriveTorque =
        (engineTorque - flywheelInertia * engineAngAccel) * totalRatio * c.driveEfficiency;
    } else {
      // Clutch slips: capacity-limited torque, engine spins on its own. The
      // flywheel inertia sets how fast it revs (and how easily it stalls).
      const tClutch = clamp(CLUTCH_STIFF * slip, -cap, cap);
      this.engineOmega += (h * (engineTorque - tClutch)) / flywheelInertia;
      if (!this.transmission.stallable) {
        this.engineOmega = Math.max(idleOmega, this.engineOmega); // can't stall
      } else if (running && this.engineOmega < stallOmega) {
        this.engineRunning = false; // STALL
      }
      this.engineOmega = Math.max(0, this.engineOmega);
      this.clutchSlipping = cap > 1 && Math.abs(slip) > 3;
      axleDriveTorque = tClutch * totalRatio * c.driveEfficiency;
    }
    this.rpm = Math.max(0, this.engineOmega * RPM);

    // ---- Driveline: split the drive torque to the wheels through its diffs ----
    const driveTorque = this.driveline.distribute(axleDriveTorque, this.wheels, c);

    // ---- Brakes (per wheel) ----
    const fBrake = brakeAmt * c.brakeTorque * c.brakeBias * 0.5; // per front wheel
    const rBrake = brakeAmt * c.brakeTorque * (1 - c.brakeBias) * 0.5;
    const eBrake = this.ebrakePedal * c.ebrakeTorque * 0.5; // per rear wheel (handbrake, ramped)
    // ABS: ease off a wheel's *service* brake if it's locking (the handbrake is
    // intentionally exempt, so it can still lock the rears).
    const abs = (i, base) => {
      if (c.absAmount <= 0 || base <= 0) return base;
      const targetLock = -(0.28 - 0.2 * c.absAmount); // -0.28 (gentle) .. -0.08 (aggressive)
      const slip = this.wheels[i].slipRatio;
      if (slip < targetLock) {
        const cut = Math.min(1, (targetLock - slip) * 5);
        if (cut > 0.02) this.absActive = true;
        return base * (1 - cut);
      }
      return base;
    };
    const brakeTorque = [
      abs(0, fBrake),
      abs(1, fBrake),
      abs(2, rBrake) + eBrake,
      abs(3, rBrake) + eBrake,
    ];

    // ---- Vertical loads with weight transfer ----
    const staticF = (c.mass * GRAVITY * c.cgToRearAxle) / this.wheelBase;
    const staticR = (c.mass * GRAVITY * c.cgToFrontAxle) / this.wheelBase;
    const longXfer = (c.mass * this._ax * c.cgHeight) / this.wheelBase; // +accel loads rear
    const latXferF = (c.mass * this._ay * c.cgHeight) / c.trackWidth * 0.5;
    const latXferR = latXferF;
    // +ay (leftward) shifts load to the right (-y) wheels.
    const loads = [
      staticF * 0.5 - longXfer * 0.5 + latXferF, // FL (left)
      staticF * 0.5 - longXfer * 0.5 - latXferF, // FR (right)
      staticR * 0.5 + longXfer * 0.5 + latXferR, // RL
      staticR * 0.5 + longXfer * 0.5 - latXferR, // RR
    ];

    // ---- Per-wheel tire forces ----
    let Fx = 0; // body-frame total force
    let Fy = 0;
    let Mz = 0; // yaw moment about CG
    for (let i = 0; i < 4; i++) {
      const w = this.wheels[i];
      const [px, py] = this._wpos[i];
      const load = Math.max(0, loads[i]);
      w.load = load;

      // Contact-point velocity (body frame)
      const vwx = vLong - this.yawRate * py;
      const vwy = vLat + this.yawRate * px;

      // Into wheel frame (steer)
      const d = w.steer;
      const cd = Math.cos(d);
      const sd = Math.sin(d);
      const vFwd = vwx * cd + vwy * sd;
      const vLatW = -vwx * sd + vwy * cd;

      // Grip coefficient (rear loses grip under handbrake -> easy drift)
      let mu = c.tireGrip;
      if (i >= RL && this.ebrakePedal > 0) mu *= 1 - this.ebrakePedal * (1 - c.lockGrip);

      // Slips
      const r = c.wheelRadius;
      const V = Math.max(Math.abs(vFwd), 1.5);
      const slipAngle = Math.atan2(vLatW, V);
      const kappa = (w.omega * r - vFwd) / V;
      w.slipAngle = slipAngle;
      w.slipRatio = kappa;

      // Peak slip points (where grip maxes out) come from the stiffness sliders.
      const saPeak = clamp(2.2 / c.corneringStiffness, 0.07, 0.6);
      const srPeak = clamp(2.0 / c.longStiffness, 0.04, 0.35);

      // Combined-slip force: rises to mu*load at normalized slip = 1, then falls
      // toward the sliding plateau. Past the peak the tire LETS GO and slides.
      const sx = kappa / srPeak;
      const sy = Math.tan(slipAngle) / saPeak;
      const rho = Math.hypot(sx, sy);
      let fLong = 0;
      let fLat = 0;
      if (rho > 1e-5) {
        const Fmag = mu * load * Math.sin(TIRE_C * Math.atan(TIRE_B * rho));
        fLong = (Fmag * sx) / rho;
        fLat = (-Fmag * sy) / rho;
      }

      // Wheel angular dynamics. In the grip region (rho<=1) use a semi-implicit
      // update for stability; once sliding (rho>1) integrate explicitly so the
      // wheel can actually spin up (wheelspin) or lock (braking).
      const bt = brakeTorque[i] * Math.tanh(w.omega * 4); // smooth brake sign
      const net = driveTorque[i] - bt; // drive/brake torque applied to the wheel
      const peakTorque = mu * load * r; // most torque the tire can react before sliding
      if (rho <= 1 && Math.abs(net) <= peakTorque) {
        // Gripping: stable semi-implicit update toward the rolling speed.
        const kSlope = (mu * load * TIRE_CB) / srPeak; // dFlong/dkappa near 0
        const k = (kSlope * r * r) / V;
        const cterm = (kSlope * r * vFwd) / V;
        w.omega =
          (w.omega + (h * (net + cterm)) / c.wheelInertia) /
          (1 + (h * k) / c.wheelInertia);
      } else {
        // Saturated: the tire can't hold the applied torque, so the wheel spins
        // up (wheelspin) or decelerates to a stop (lockup under braking).
        w.omega += (h * (net - fLong * r)) / c.wheelInertia;
      }
      if (brakeTorque[i] > 0 && Math.abs(vFwd) < 0.5 && w.omega * vFwd < 0) {
        w.omega = 0; // settle a near-locked wheel at very low speed
      }

      // Contact-patch sliding speed drives skid darkness; rho drives wheel tint.
      w.slipSpeed = Math.hypot(w.omega * r - vFwd, vLatW);
      w.spin = Math.min(1, rho);
      w.fLong = fLong;
      w.fLat = fLat;

      // Rotate wheel force into the body frame
      const fbx = fLong * cd - fLat * sd;
      const fby = fLong * sd + fLat * cd;
      Fx += fbx;
      Fy += fby;
      Mz += px * fby - py * fbx;
    }

    // ---- Resistance (body frame) ----
    Fx += -c.rollResist * vLong - c.airResist * vLong * Math.abs(vLong);
    Fy += -c.rollResist * vLat - c.airResist * vLat * Math.abs(vLat);
    // Constant rolling resistance: the speed-proportional terms above fade to
    // nothing near a stop, so without this the car coasts forever at low speed.
    // tanh-smoothed through zero so it can't shove a stopped car backwards.
    // Scales with weight (~Crr x m x g) so the coast-down deceleration is the
    // same whatever the mass -- as in reality. The slider is the force at the
    // reference mass.
    Fx += -c.rollStatic * (c.mass / DEFAULTS.mass) * Math.tanh(vLong / 0.5);

    // ---- Integrate body ----
    const ax = Fx / c.mass;
    const ay = Fy / c.mass;
    this._ax = ax;
    this._ay = ay;
    this.accelMag = Math.hypot(ax, ay);

    const wax = cs * ax - sn * ay;
    const way = sn * ax + cs * ay;
    this.vx += wax * h;
    this.vy += way * h;

    const yawAccel = Mz / this.inertia;
    this.yawRate += yawAccel * h;

    // Settle when essentially stopped with no driver input. Skipped while the
    // starter is cranking, so it can lurch the car forward if you're in gear
    // with the clutch out.
    if (this.speed < 0.35 && W < 0.01 && S < 0.01 && this._starterTimer <= 0) {
      this.vx = this.vy = 0;
      this.yawRate = 0;
      for (const w of this.wheels) w.omega = 0;
    }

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
      const t = this.cfg.trackWidth;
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
    this.wheels[FL].steer = this.steerAngleL;
    this.wheels[FR].steer = this.steerAngleR;
  }

  // Readable gear label for the HUD (the transmission knows its own state).
  get gearLabel() {
    return this.transmission.label;
  }
}
