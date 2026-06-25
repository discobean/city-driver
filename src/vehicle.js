// Twin-track (per-wheel) car physics.
//
// Each of the 4 wheels has its own vertical load, slip angle, longitudinal slip
// ratio and rotational speed. Tire forces use a linear-with-friction-circle
// model so longitudinal and lateral grip compete (spin the wheels and you lose
// cornering force -> power oversteer). Engine torque comes from a torque curve
// through an automatic gearbox and a rear differential whose lock can be tuned
// from open to fully locked (the "LSD"). Front wheels steer with Ackermann
// geometry. SI units throughout: m, kg, N, Nm, rad, s.

import { clamp, sign, approach } from "./utils.js";

const GRAVITY = 9.81;
const RPM = 60 / (2 * Math.PI); // rad/s -> rpm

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

  // Differential / LSD (rear-wheel drive)
  diffLock: 0.3, // 0 = open, 1 = fully locked
  diffPreload: 60, // Nm always-on locking torque

  // Brakes
  brakeTorque: 5500, // Nm total at full brake (strong enough to reach tire grip)
  ebrakeTorque: 1700, // Nm rear handbrake
  brakeBias: 0.62, // fraction of service braking to the front

  // Driver aids (0 = off, 1 = most aggressive)
  tcAmount: 0, // traction control: cuts engine torque to limit wheelspin
  absAmount: 0, // ABS: eases brake pressure to limit lockup

  // Resistance (realistic aero so the engine can pull the taller gears)
  rollResist: 9.0,
  airResist: 0.5,

  // Steering
  maxSteer: 0.62, // rad (~35.5 deg)
  steerSpeed: 3.4,
};

// Fixed forward gear ratios (not exposed as sliders).
const GEAR_RATIOS = [3.6, 2.1, 1.48, 1.15, 0.95, 0.82];
const REVERSE_RATIO = 3.4;
const DIFF_MAX_LOCK = 1400; // Nm max LSD locking torque at full lock
const CLUTCH_STIFF = 600; // clutch lock stiffness (Nm per rad/s of slip)
const FLYWHEEL_R2 = 0.02; // effective flywheel radius^2 (m^2): inertia = mass * this
const CLUTCH_FREE_SHIFT = 0.6; // clutch pedal past this -> synchros handle the shift (free)
const REVMATCH_WINDOW = 500; // rpm tolerance for a clean clutchless (float) engagement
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

    // Drivetrain state
    this.gearIndex = 0; // 0-based into GEAR_RATIOS
    this.reverse = false;
    this.neutral = false; // true = out of gear (manual mode)
    this._seqGear = 1; // currently ENGAGED gear: -1=R, 1..6 (meaningful when !neutral)
    this._gapLo = 0; // lower gear of the neutral gap you're sitting in (N = gap above 0)
    this._target = null; // gear being attempted while a shift key is held (null = idle)
    this._prevShiftUp = false;
    this._prevShiftDown = false;
    this.shiftEvent = null; // 'blocked' | 'engaged' for one-frame HUD/audio feedback
    this.rpm = this.cfg.idleRpm;
    this.engineOmega = this.cfg.idleRpm / RPM; // engine speed (rad/s), its own state
    this.clutchPedal = 0; // 0 = released/engaged, 1 = fully depressed
    this.clutchSlipping = false;
    this._manualClutchTimer = 0; // suppresses auto launch-slip while you work the clutch
    this.manualMode = false; // false = automated-manual (stall-proof), true = full manual
    this.engineRunning = true; // can become false (stalled) in manual mode
    this._starterTimer = 0; // starter cranking countdown
    this.shiftTimer = 0;
    this.mode = "forward"; // 'forward' | 'reverse'
    this._prevW = false;
    this._prevS = false;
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
    this.wheels[RL].driven = true;
    this.wheels[RR].driven = true;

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

  // Switch between automated-manual (stall-proof) and full manual (stallable +
  // you row the gears yourself).
  setManualMode(on) {
    this.manualMode = on;
    this._target = null;
    if (on) {
      // Neutral when stopped (safe), otherwise hold the current gear.
      if (this.speed < 1) {
        this.neutral = true;
        this._seqGear = 1;
        this._gapLo = 0;
      } else {
        this.neutral = false;
        this._seqGear = this.reverse ? -1 : this.gearIndex + 1;
        this._gapLo = Math.max(0, this._seqGear - 1);
      }
    } else {
      this.engineRunning = true; // automated mode is always running
      this._starterTimer = 0;
      this.neutral = false;
      this.mode = "forward";
    }
  }

  // Sequential shifter (manual mode), held-to-engage with a real neutral.
  //
  // Holding a shift key tries to slot the chosen gear: it first comes OUT into
  // neutral (only possible when the box is unloaded -- off-throttle, or clutch
  // in), then drops INTO the gear once the dogs line up (rev-matched, or clutch
  // in). Letting go leaves it wherever it is -- if it's out of gear you STAY in
  // neutral, and can then row up/down into the gear above or below the gap.
  // Call once per frame; sets `shiftEvent` for HUD/audio.
  handleShift(controls) {
    const up = !!controls.shiftUp;
    const down = !!controls.shiftDown;
    const upEdge = up && !this._prevShiftUp;
    const downEdge = down && !this._prevShiftDown;
    this._prevShiftUp = up;
    this._prevShiftDown = down;
    if (!this.manualMode) return;

    const MAXG = GEAR_RATIOS.length;
    const clutchIn = this.clutchPedal > CLUTCH_FREE_SHIFT;

    // A fresh press picks the single gear to go for, based on the gate we're in.
    // Engaged: up/down head to the adjacent gear. In neutral: up takes the gear
    // above the gap, down the gear below it (gap 0 = N, so down from there -> R).
    if (upEdge || downEdge) {
      if (!this.neutral) {
        const g = this._seqGear;
        if (upEdge && g < MAXG) { this._gapLo = g; this._target = g + 1; }
        else if (downEdge && g > -1) { this._gapLo = g - 1; this._target = g - 1; }
      } else {
        if (upEdge) this._target = Math.min(MAXG, this._gapLo + 1);
        else if (downEdge) this._target = this._gapLo <= 0 ? -1 : this._gapLo;
      }
    }

    // Not holding a shift key -> stop trying. Whatever's engaged stays engaged;
    // if we're out of gear we STAY in neutral (no snapping back).
    if (!up && !down) { this._target = null; return; }
    if (this._target == null) return; // nothing that way (at a gear limit)
    if (!this.neutral && this._seqGear === this._target) { this._target = null; return; }

    // Phase 1: come out of the current gear. Needs the box unloaded, else it's
    // torque-locked and won't budge (the HUD stays red while you keep trying).
    if (!this.neutral) {
      if (!clutchIn && this._throttleAmt > 0.2) return;
      this.neutral = true; // out of gear, sitting in the gap
    }

    // Selecting neutral itself -> settle there (gap 0 = N).
    if (this._target === 0) {
      this._gapLo = 0;
      this._target = null;
      return;
    }

    // Phase 2: drop into the target gear once the dogs line up.
    if (clutchIn || this._revMatched(this._target)) {
      this._seqGear = this._target;
      this.reverse = this._target === -1;
      if (this._target >= 1) this.gearIndex = this._target - 1;
      this.neutral = false;
      this.shiftEvent = "engaged";
      this._target = null;
    }
  }

  // True while a shift key is held and the gear hasn't slotted in yet -- the HUD
  // shows the gear in red until it engages.
  get shifting() {
    return this.manualMode && this._target != null;
  }

  // Are the engine and the selected gear close enough to slot the dogs in?
  _revMatched(seqGear) {
    const axleOmega = (this.wheels[RL].omega + this.wheels[RR].omega) / 2;
    const ratio = (seqGear === -1 ? -REVERSE_RATIO : GEAR_RATIOS[seqGear - 1]) * this.cfg.finalDrive;
    const syncRpm = Math.abs(axleOmega * ratio) * RPM;
    return Math.abs(this.rpm - syncRpm) <= REVMATCH_WINDOW;
  }

  // Crank the starter. Only relevant in manual mode when the engine is dead.
  startEngine() {
    if (this.manualMode && !this.engineRunning && this._starterTimer <= 0) {
      this._starterTimer = CRANK_TIME;
    }
  }

  get speed() {
    return Math.hypot(this.vx, this.vy);
  }
  // Speed implied by the driven (rear) wheel rotation -- what a transmission
  // speedometer reads. Drops to ~0 when the wheels lock, jumps up on wheelspin.
  get wheelSpeed() {
    return (
      Math.abs((this.wheels[RL].omega + this.wheels[RR].omega) / 2) * this.cfg.wheelRadius
    );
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
    this.gearIndex = 0;
    this.reverse = false;
    this.neutral = this.manualMode; // manual starts out of gear (N)
    this._seqGear = 1; // engaged gear once one is selected
    this._gapLo = 0; // N gap: up -> 1st, down -> R
    this._target = null;
    this._prevShiftUp = this._prevShiftDown = false;
    this.mode = "forward";
    this._prevW = this._prevS = false;
    this._throttleAmt = this._brakeAmt = 0;
    this.rpm = this.cfg.idleRpm;
    this.engineOmega = this.cfg.idleRpm / RPM;
    this.clutchPedal = 0;
    this.clutchSlipping = false;
    this._manualClutchTimer = 0;
    this.engineRunning = true;
    this._starterTimer = 0;
    this._ax = this._ay = 0;
    for (const w of this.wheels) {
      w.omega = w.slipRatio = w.slipAngle = w.spin = 0;
      w.slipSpeed = w.fLong = w.fLat = 0;
    }
  }

  // Resolve raw W/S inputs into throttle/brake + forward/reverse mode. Reverse
  // only engages on a fresh brake press once the car has come to a stop; while
  // moving forward the brake just brakes.
  _resolveIntent(controls) {
    const vLong = this.localVx;
    const W = controls.throttle > 0;
    const S = controls.brake > 0;
    const Wedge = W && !this._prevW;
    const Sedge = S && !this._prevS;
    this._prevW = W;
    this._prevS = S;

    if (this.manualMode) {
      // Gear (including reverse) is selected with the shifter, not the pedals.
      this._throttleAmt = controls.throttle;
      this._brakeAmt = controls.brake;
      this.reverse = !this.neutral && this._seqGear === -1;
      return;
    }

    const stopped = this.speed < 0.8 && Math.abs(vLong) < 0.8;
    if (stopped) {
      this.gearIndex = 0; // always pull away in 1st
      // Don't flip to reverse if the throttle is also down (brake-stand burnout).
      if (this.mode === "forward" && Sedge && controls.throttle < 0.02) this.mode = "reverse";
      else if (this.mode === "reverse" && Wedge && controls.brake < 0.02) this.mode = "forward";
    }

    if (this.mode === "reverse") {
      this._throttleAmt = controls.brake; // brake pedal drives backward
      this._brakeAmt = controls.throttle; // throttle pedal brakes the reversing car
    } else {
      this._throttleAmt = controls.throttle;
      this._brakeAmt = controls.brake; // brake pedal just brakes
    }
    this.reverse = this.mode === "reverse";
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

  // controls: { throttle, brake, steer, ebrake }
  update(dt, controls) {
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

    // ---- Clutch pedal (ramped so the bite is progressive on a keyboard) ----
    this.clutchPedal = approach(this.clutchPedal, controls.clutch ? 1 : 0, 3 * h);
    // Working the clutch hands you full manual control for a moment (so a
    // rev-and-dump actually dumps), suppressing the automatic launch-slip.
    if (this.clutchPedal > 0.15) this._manualClutchTimer = 1.2;
    else this._manualClutchTimer = Math.max(0, this._manualClutchTimer - h);

    // ---- Gearbox: signed total ratio (negative in reverse) ----
    const gr = this.reverse ? -REVERSE_RATIO : GEAR_RATIOS[this.gearIndex];
    const totalRatio = gr * c.finalDrive;
    const axleOmega = (this.wheels[RL].omega + this.wheels[RR].omega) / 2;
    const idleOmega = c.idleRpm / RPM;

    // Engine speed is its own state -> rpm, with a free-rev limiter.
    this.rpm = Math.max(c.idleRpm, this.engineOmega * RPM);
    const revLimit = this.rpm > c.redlineRpm ? Math.max(0, 1 - (this.rpm - c.redlineRpm) / 500) : 1;

    // Auto shift (forward gears only) from actual road speed -- automated mode
    // only; in full manual you row the gears yourself.
    const groundRpm = (Math.abs(vLong) / c.wheelRadius) * Math.abs(totalRatio) * RPM;
    this.shiftTimer -= h;
    if (!this.manualMode && !this.reverse && this.shiftTimer <= 0) {
      if (groundRpm > c.upshiftRpm && vLong > 0.5 && this.gearIndex < GEAR_RATIOS.length - 1) {
        this.gearIndex++;
        this.shiftTimer = 0.4;
      } else if (groundRpm < c.downshiftRpm && this.gearIndex > 0) {
        this.gearIndex--;
        this.shiftTimer = 0.4;
      }
    }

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
        const spin = Math.max(this.wheels[RL].slipRatio, this.wheels[RR].slipRatio);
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
    const release = 1 - this.clutchPedal; // 0 depressed .. 1 fully released
    let engagement = clamp(release / Math.max(c.clutchBite, 0.05), 0, 1) * (1 - c.clutchSlip);
    // Auto-clutch conveniences -- automated-manual mode only.
    if (!this.manualMode) {
      // Slip the clutch from a stop so the revs can build (unless you're working it yourself).
      if (this._manualClutchTimer <= 0 && throttleAmt > 0.02 && this.speed < 6) {
        engagement = Math.min(engagement, clamp(0.2 + this.speed * 0.13, 0.2, 1) * (1 - c.clutchSlip));
      }
      if (this.speed < 1.5 && throttleAmt < 0.02) engagement = 0; // hold the clutch in at rest
    }
    if (this.shiftTimer > 0) engagement *= clamp(1 - this.shiftTimer / 0.25, 0, 1); // dip during a shift
    if (this.neutral) engagement = 0; // neutral: drivetrain disconnected
    const cap = c.clutchMaxTorque * engagement;

    const slip = this.engineOmega - omegaTI;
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
      if (!this.manualMode) {
        this.engineOmega = Math.max(idleOmega, this.engineOmega); // automated mode can't stall
      } else if (running && this.engineOmega < stallOmega) {
        this.engineRunning = false; // STALL
      }
      this.engineOmega = Math.max(0, this.engineOmega);
      this.clutchSlipping = cap > 1 && Math.abs(slip) > 3;
      axleDriveTorque = tClutch * totalRatio * c.driveEfficiency;
    }
    this.rpm = Math.max(0, this.engineOmega * RPM);

    // ---- Differential split (RWD) with LSD ----
    const wRL = this.wheels[RL];
    const wRR = this.wheels[RR];
    const lockCap = c.diffPreload + c.diffLock * DIFF_MAX_LOCK;
    const lockStiff = c.diffLock * 400; // Nm per rad/s of speed difference
    let tLock = clamp(lockStiff * (wRR.omega - wRL.omega), -lockCap, lockCap);
    // Preload: a minimum locking torque opposing any speed difference.
    if (c.diffPreload > 0) {
      tLock += clamp(
        -c.diffPreload * Math.sign(wRL.omega - wRR.omega),
        -c.diffPreload,
        c.diffPreload
      );
      tLock = clamp(tLock, -lockCap, lockCap);
    }
    const driveTorque = [0, 0, axleDriveTorque / 2 + tLock, axleDriveTorque / 2 - tLock];

    // ---- Brakes (per wheel) ----
    const fBrake = brakeAmt * c.brakeTorque * c.brakeBias * 0.5; // per front wheel
    const rBrake = brakeAmt * c.brakeTorque * (1 - c.brakeBias) * 0.5;
    const eBrake = controls.ebrake * c.ebrakeTorque * 0.5; // per rear wheel (handbrake)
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
      if (i >= RL && controls.ebrake > 0) mu *= 1 - controls.ebrake * (1 - c.lockGrip);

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

  // Readable gear label for the HUD.
  get gearLabel() {
    if (this.manualMode) {
      if (this.neutral) return "N";
      return this._seqGear === -1 ? "R" : String(this._seqGear);
    }
    if (this.reverse) return "R";
    if (this.speed < 0.4 && this.localVx < 0.4) return "N";
    return String(this.gearIndex + 1);
  }
}
