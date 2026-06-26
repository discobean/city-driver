// Pluggable powerplants: the thing that makes torque. Same modular pattern as
// transmission.js / driveline.js.
//
// The Vehicle owns the CLUTCH (the torque link to the driveline); a powerplant
// owns its own crank speed (engineOmega) and produces torque from throttle +
// rpm. A CombustionEngine idles, cranks, rev-limits and can stall; an
// ElectricMotor (future) has none of those -- it drops in by overriding only
// what differs (no idle, no crank, no stall, regen instead of engine braking).
//
// Interface the Vehicle calls each substep:
//   update(s, dt)               advance state (limiter latch, starter, stall) and
//                               set the torque for this step. s = { throttle, tcCut }.
//   torque()                    crank torque (Nm) produced this step.
//   lockTo(omega)               LOCKED clutch branch: drive engineOmega from the wheels.
//   revFree(net, dt)            SLIP branch: integrate the free-revving flywheel.
//   setIgnition(on)             key RUN/OFF: master fuel+spark enable (gates run/start/catch).
//   start()                     crank request (no-op for a motor / key off / already running).
//   reset()
//   getters: rpm, engineOmega, idleOmega, redline, flywheelInertia, ignition,
//            starterTorqueCap, stallable, cranking, running, name, label, controls

import { clamp, approach, RPM } from "./utils.js";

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

const FLYWHEEL_R2 = 0.02; // effective flywheel radius^2 (m^2): inertia = mass * this
const STARTER_TORQUE = 190; // Nm the starter cranks with (the clutch caps an in-gear lurch with it)
const CRANK_TIME = 0.5; // seconds the starter cranks before the engine catches
const IDLE_AUTHORITY = 55; // Nm the idle governor can add -- enough to idle, not to survive a clutch dump
// Firing window (fractions of idle). Below STALL the crank is too slow to sustain
// combustion -> it dies. At/above CATCH (with ignition live) it FIRES -- whether the
// crank got there from the starter or from the wheels (a roll/bump start). The small
// gap CATCH>STALL is hysteresis so it can't flutter at the boundary. (Real firing vs
// lugging stall is load-dependent; these are realistic placeholders until the torque
// curve makes the threshold emergent -- see the torque-curve TODO.)
const STALL_FRAC = 0.45; // ~405 rpm at 900 idle
const CATCH_FRAC = 0.55; // ~495 rpm at 900 idle

// UI control descriptors (the tuning panel renders them generically). The keys
// live in the vehicle config but are conceptually owned by the powerplant.
const ENGINE_CONTROLS = [
  { key: "peakTorque", label: "Peak torque", min: 150, max: 900, step: 10, fmt: (v) => `${v} Nm` },
  { key: "redlineRpm", label: "Redline", min: 5000, max: 9000, step: 100, fmt: (v) => `${v} rpm` },
  { key: "revBounce", label: "Limiter bounce", min: 0, max: 800, step: 25, fmt: (v) => (v === 0 ? "hard" : `${v} rpm`) },
  { key: "flywheelMass", label: "Flywheel", min: 3, max: 28, step: 0.5, fmt: (v) => `${v.toFixed(1)} kg` },
  { key: "idleRpm", label: "Idle", min: 600, max: 1400, step: 25, fmt: (v) => `${v} rpm` },
  { key: "engineBraking", label: "Engine braking", min: 0, max: 60, step: 1, fmt: (v) => `${v} Nm/krpm` },
];

// Base: a torque source coupled through the clutch. Defaults are motor-shaped
// (no idle / no crank / no stall) so a subclass overrides only what differs.
class Powerplant {
  constructor(cfg) {
    this.cfg = cfg;
    this.engineOmega = cfg.idleRpm / RPM; // owned state (rad/s)
    this._torque = 0;
    this._ignition = true;
  }
  reset() {
    this.engineOmega = this.cfg.idleRpm / RPM;
    this._torque = 0;
    this._ignition = true;
  }
  update(_s, _dt) {}
  torque() { return this._torque; }
  lockTo(omega) { this.engineOmega = omega; }
  revFree(net, dt) {
    this.engineOmega = Math.max(0, this.engineOmega + (dt * net) / this.flywheelInertia);
  }
  setIgnition(on) { this._ignition = !!on; } // a motor has no stall, so this just gates power
  start() {}
  get flywheelInertia() { return Math.max(0.04, this.cfg.flywheelMass * FLYWHEEL_R2); }
  get starterTorqueCap() { return Infinity; }
  get rpm() { return Math.max(0, this.engineOmega * RPM); }
  get idleOmega() { return 0; }
  get redline() { return this.cfg.redlineRpm; }
  get ignition() { return this._ignition; }
  get stallable() { return false; }
  get cranking() { return false; }
  get running() { return true; }
  get name() { return ""; }
  get label() { return ""; }
  get controls() { return []; }
}

// Petrol engine: torque curve + idle governor + latching rev limiter (with
// bounce) + starter cranking + stall.
export class CombustionEngine extends Powerplant {
  constructor(cfg) {
    super(cfg);
    this._starterTimer = 0;
    this._limiterCut = false;
    this._running = true;
    this._ignition = true; // master enable (fuel + spark). Spawns ON, engine alive.
  }
  reset() {
    super.reset();
    this._starterTimer = 0;
    this._limiterCut = false;
    this._running = true;
    this._ignition = true;
  }
  // Ignition (the key's RUN position): fuel + spark. With it OFF the engine can't
  // run, can't be started (starter or bump), and a running engine dies at once.
  setIgnition(on) {
    this._ignition = !!on;
    if (!this._ignition) { this._running = false; this._starterTimer = 0; }
  }
  get ignition() { return this._ignition; }
  // Crank the starter (momentary). No-op unless the key is ON and the engine is
  // actually stopped -- you can't start a running engine or one with no spark.
  start() {
    if (this._ignition && !this._running && this._starterTimer <= 0) this._starterTimer = CRANK_TIME;
  }

  update(s, dt) {
    const c = this.cfg;
    const idle = this.idleOmega;
    // Key OFF cuts fuel + spark: a running engine dies and the starter disengages.
    if (!this._ignition) { this._running = false; this._starterTimer = 0; }
    const rpm = Math.max(c.idleRpm, this.engineOmega * RPM);
    // Rev limiter: a latching fuel cut. Cuts on touching the redline, re-fires
    // only once the revs have fallen by `revBounce`, so it bounces off it.
    if (rpm >= c.redlineRpm) this._limiterCut = true;
    else if (rpm < c.redlineRpm - c.revBounce) this._limiterCut = false;
    const revLimit = this._limiterCut ? 0 : 1;

    if (this._starterTimer > 0) {
      // Starter cranking: spins the engine up to a low crank speed and holds it
      // there (speed forced, not torque-driven), then it fires (ignition is live --
      // start() only armed the starter with the key ON).
      this._starterTimer -= dt;
      this.engineOmega = approach(this.engineOmega, idle * 0.3, 200 * dt);
      if (this._starterTimer <= 0 && this._ignition) {
        this._running = true;
        this.engineOmega = Math.max(this.engineOmega, idle);
      }
      this._torque = 0;
    } else if (this._running) {
      const driveNm =
        s.throttle > 0 ? s.throttle * c.peakTorque * curveLookup(rpm) * revLimit * (s.tcCut ?? 1) : 0;
      // Idle governor: limited authority to hold idle (so a clutch dump stalls).
      const idleGov = this.engineOmega < idle ? Math.min(IDLE_AUTHORITY, 80 * (idle - this.engineOmega)) : 0;
      this._torque = driveNm + idleGov - c.engineBraking * (rpm / 1000);
    } else {
      // Stalled: no combustion, just pumping losses.
      this._torque = -c.engineBraking * (rpm / 1000) * 0.4;
    }
  }

  // LOCKED branch -- the wheels drive the crank rigidly. Pure setter: the engine
  // turns at whatever the wheels demand. (The Vehicle only locks at/above idle, so
  // this never pins below idle; a sub-idle lug is routed to revFree, which stalls.)
  lockTo(omega) {
    this.engineOmega = omega;
    this._checkRunState();
  }

  // SLIP branch -- integrate the free-revving flywheel. The engine is self-contained:
  // if its own speed falls too far below idle it dies; if the wheels (or starter)
  // spin it back up past the firing speed with the key on, it CATCHES -- a clutch /
  // bump start with no special case. No matter what box drives it.
  revFree(net, dt) {
    this.engineOmega = Math.max(0, this.engineOmega + (dt * net) / this.flywheelInertia);
    this._checkRunState();
  }

  // Self-contained run latch, keyed only on crank speed + ignition. The single owner
  // of both edges: a running engine STALLS below STALL_FRAC*idle; a stopped one FIRES
  // at/above CATCH_FRAC*idle while the key is on (a bump/clutch start -- the wheels
  // cranked it past the firing speed). Skipped mid-crank: the starter owns that fire.
  _checkRunState() {
    if (!this._ignition) { this._running = false; return; }
    if (this._running) {
      if (this.engineOmega < this.idleOmega * STALL_FRAC) this._running = false;
    } else if (this._starterTimer <= 0 && this.engineOmega >= this.idleOmega * CATCH_FRAC) {
      this._running = true;
    }
  }

  get starterTorqueCap() { return STARTER_TORQUE; }
  get idleOmega() { return this.cfg.idleRpm / RPM; }
  get stallable() { return true; } // engine CAN stall (now self-contained; not a gate)
  get cranking() { return this._starterTimer > 0; }
  get running() { return this._running; }
  get name() { return "engine"; }
  get label() { return "Petrol engine"; }
  get controls() { return ENGINE_CONTROLS; }
}

// Available powerplants for the UI (ElectricMotor drops in here later).
export const POWERPLANTS = [
  { name: "engine", label: "Petrol engine", make: (cfg) => new CombustionEngine(cfg) },
];

export function makePowerplant(name, cfg) {
  const e = POWERPLANTS.find((p) => p.name === name) || POWERPLANTS[0];
  return e.make(cfg);
}
