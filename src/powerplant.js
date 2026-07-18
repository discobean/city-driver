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

// Engine torque curve: a list of [rpm, fraction-of-peak] points, linearly
// interpolated. The DEFAULT (legacy) shape; a spec-tuned engine swaps this for a
// fitted curve (fitTorqueCurve), and a future EV swaps in its own flat+constant-
// power generator -- all read through the same curveLookup.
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
// The spec that DESCRIBES the legacy curve above. While the cfg spec equals these,
// the engine uses TORQUE_CURVE verbatim (byte-identical); change any and it refits.
const DEFAULT_PEAK_TQ_RPM = 4600; // mid of the 4000-5200 plateau
const DEFAULT_PEAK_PW_KW = 254; // ~peak of fraction*peakTorque*omega on the legacy curve
const DEFAULT_PEAK_PW_RPM = 6200;

// Linear interp of a [rpm, fraction] curve. Outside the range it clamps to the ends.
function curveLookup(rpm, curve) {
  const c = curve;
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

const RADPS = Math.PI / 30; // rpm -> rad/s

// Shape-preserving (Fritsch-Carlson monotone cubic) Hermite through (xs,ys),
// sampled every `step` so the stored LINEAR lookup reads smooth. Monotone within
// each rise/fall run and zero-sloped at a turning point -> no overshoot, a smooth
// torque peak. Returns dense [x, y] points.
function sampleMonotone(xs, ys, step) {
  const n = xs.length;
  const d = []; // secant slopes
  for (let i = 0; i < n - 1; i++) d[i] = (ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]);
  const m = new Array(n); // tangents
  m[0] = d[0];
  m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) { m[i] = 0; m[i + 1] = 0; continue; }
    const a = m[i] / d[i], b = m[i + 1] / d[i];
    const s = a * a + b * b;
    if (s > 9) { const t = 3 / Math.sqrt(s); m[i] = t * a * d[i]; m[i + 1] = t * b * d[i]; }
  }
  const out = [];
  for (let x = xs[0]; x <= xs[n - 1] - 1e-6; x += step) {
    let i = 0;
    while (i < n - 2 && x > xs[i + 1]) i++;
    const h = xs[i + 1] - xs[i], t = (x - xs[i]) / h, t2 = t * t, t3 = t2 * t;
    const y = (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h * m[i] + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h * m[i + 1];
    out.push([x, y]);
  }
  out.push([xs[n - 1], ys[n - 1]]); // exact endpoint
  return out;
}

// Fit a normalized torque curve (fraction of peakTorque) from the engine SPEC:
// peak torque @ its rpm, peak power @ its rpm, idle, redline. The power point pins
// the torque there to P/omega, so power genuinely peaks near peakPowerRpm and the
// dyno reads the quoted numbers. Validated so the fit can't go non-monotone or >1.
function fitTorqueCurve(c) {
  const Tpk = c.peakTorque;
  const rIdle = c.idleRpm;
  const rT = clamp(c.peakTorqueRpm ?? DEFAULT_PEAK_TQ_RPM, rIdle + 300, 7000);
  const rP = Math.max(rT + 300, c.peakPowerRpm ?? DEFAULT_PEAK_PW_RPM);
  const rRed = Math.max(rP + 300, c.redlineRpm);
  const pwKw = c.peakPowerKw ?? DEFAULT_PEAK_PW_KW;
  const fP = clamp((pwKw * 1000) / (rP * RADPS) / Tpk, 0.05, 0.985); // power-peak torque, < peak
  const fIdle = 0.45; // idle torque ~45% of peak
  const fRed = clamp((0.88 * pwKw * 1000) / (rRed * RADPS) / Tpk, 0.05, fP - 0.02); // taper to redline
  return sampleMonotone([rIdle, rT, rP, rRed], [fIdle, 1.0, fP, fRed], 160);
}

// Electric-motor curve: flat MAX torque (fraction 1) from 0 up to the base speed,
// then CONSTANT POWER -- T = Pmax/omega, so fraction = rpm_base/rpm -- to the rev
// limit. Defined by just max torque + max power; the base speed where the two meet
// is derived (omega_base = Pmax/Tmax). Dense [rpm, fraction] points the same lookup
// reads. (This is the EV's whole "curve": no idle, full torque from a standstill.)
function motorCurve(c) {
  const Tmax = c.peakTorque;
  const Pmax = (c.peakPowerKw ?? DEFAULT_PEAK_PW_KW) * 1000; // W
  const maxRpm = c.redlineRpm;
  const rpmBase = clamp(Pmax / Tmax / RADPS, 100, maxRpm); // omega_base = Pmax/Tmax
  const out = [[0, 1]];
  if (rpmBase < maxRpm - 1) {
    out.push([rpmBase, 1]);
    for (let rpm = rpmBase + 150; rpm < maxRpm; rpm += 150) out.push([rpm, rpmBase / rpm]);
    out.push([maxRpm, rpmBase / maxRpm]);
  } else {
    out.push([maxRpm, 1]); // base speed past the rev limit -> flat torque throughout
  }
  return out;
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
  { key: "peakTorque", label: "Peak torque", min: 150, max: 1300, step: 10, fmt: (v) => `${v} Nm` },
  { key: "peakTorqueRpm", label: "Peak torque @", min: 1000, max: 6500, step: 100, fmt: (v) => `${v} rpm` },
  { key: "peakPowerKw", label: "Peak power", min: 50, max: 800, step: 5, fmt: (v) => `${v} kW` },
  { key: "peakPowerRpm", label: "Peak power @", min: 2000, max: 8500, step: 100, fmt: (v) => `${v} rpm` },
  { key: "redlineRpm", label: "Redline", min: 2000, max: 9000, step: 100, fmt: (v) => `${v} rpm` },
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
  // Free-rev the flywheel on its own net torque (explicit step, floored at 0).
  revFree(net, dt) {
    this.engineOmega = Math.max(0, this.engineOmega + (dt * net) / this.flywheelInertia);
  }
  // Free-rev while FLUID-coupled (torque converter). A fluid coupling can slow the engine but never
  // STALL it; the idle controller holds idle. Base motor has no idle/stall, so it is just revFree.
  revFreeFluid(net, dt) { this.revFree(net, dt); }
  setIgnition(on) { this._ignition = !!on; } // a motor has no stall, so this just gates power
  start() {}
  // Active [rpm, fraction] torque shape for the dyno (null = nothing to plot).
  dynoCurve() { return null; }
  get flywheelInertia() { return Math.max(0.04, this.cfg.flywheelMass * FLYWHEEL_R2); }
  get starterTorqueCap() { return Infinity; }
  get rpm() { return Math.max(0, this.engineOmega * RPM); }
  get idleOmega() { return 0; }
  get redline() { return this.cfg.redlineRpm; }
  get ignition() { return this._ignition; }
  get stallable() { return false; }
  get cranking() { return false; }
  get running() { return true; }
  // Capabilities the UI queries to show/hide controls (a motor has neither).
  get hasStarter() { return false; }
  get hasIgnition() { return false; }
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
    this.curve = TORQUE_CURVE; // [rpm, fraction] points (the active torque shape)
    this._curveSig = null;
    this._refreshCurve();
  }

  // Pick the active torque curve from the spec. While the shape spec equals the
  // legacy defaults the curve IS TORQUE_CURVE (byte-identical); change any shape
  // knob and it refits. Cheap signature guard so update() can call it every step.
  _refreshCurve() {
    const c = this.cfg;
    const rT = c.peakTorqueRpm ?? DEFAULT_PEAK_TQ_RPM;
    const pwKw = c.peakPowerKw ?? DEFAULT_PEAK_PW_KW;
    const rP = c.peakPowerRpm ?? DEFAULT_PEAK_PW_RPM;
    const sig = `${rT},${pwKw},${rP},${c.peakTorque},${c.idleRpm},${c.redlineRpm}`;
    if (sig === this._curveSig) return;
    this._curveSig = sig;
    const stockShape = rT === DEFAULT_PEAK_TQ_RPM && pwKw === DEFAULT_PEAK_PW_KW && rP === DEFAULT_PEAK_PW_RPM;
    this.curve = stockShape ? TORQUE_CURVE : fitTorqueCurve(c);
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
  // The live torque shape, refreshed from the current spec, for the garage dyno.
  dynoCurve() { this._refreshCurve(); return this.curve; }

  update(s, dt) {
    const c = this.cfg;
    const idle = this.idleOmega;
    this._refreshCurve(); // pick up any spec change (no-op while the shape is stock)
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
        s.throttle > 0 ? s.throttle * c.peakTorque * curveLookup(rpm, this.curve) * revLimit * (s.tcCut ?? 1) : 0;
      // Idle governor: limited authority to hold idle (so a clutch dump stalls).
      const idleGov = this.engineOmega < idle ? Math.min(IDLE_AUTHORITY, 80 * (idle - this.engineOmega)) : 0;
      // Engine braking is an OFF-THROTTLE phenomenon -- pumping work against a (partly)
      // closed throttle, near-zero at WOT when the butterfly is open. So gate the drag
      // by (1 - throttle): full when coasting, none at WOT. The published peakTorque is
      // already the NET dyno figure, so nothing extra is subtracted at full throttle --
      // subtracting a fixed term there (the old bug) under-powers small engines into
      // NEGATIVE net torque (e.g. a 39 Nm engine vs a 22 Nm/krpm default debit).
      this._torque = driveNm + idleGov - c.engineBraking * (1 - s.throttle) * (rpm / 1000);
    } else {
      // Stalled: no combustion, just pumping + friction losses. These RESIST the crank's real
      // rotation, so they must read its ACTUAL speed -- not the idle-clamped `rpm` above, which is
      // only valid for a running engine (one that never turns below idle). A dead crank can sit at
      // ANY speed, including zero: read the true speed and the loss is a viscous drag that opposes
      // rotation and vanishes at rest. With the idle clamp it was instead a constant, sign-blind,
      // idle-magnitude torque that MOTORED the stopped engine -- and, through an engaged clutch, the
      // wheels -- backwards (a stalled, stopped car crept in reverse at ~109 rpm). Real speed fixes it.
      this._torque = -c.engineBraking * ((this.engineOmega * RPM) / 1000) * 0.4;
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

  // FLUID-coupled rev (torque converter). Same flywheel step, but a converter is fluid: it can slow the
  // engine yet never STALL it -- the idle speed controller adds fuel (idle-up) to hold idle against the
  // pump load. So a RUNNING engine is floored at idle here; this is exactly why an automatic doesn't
  // stall. It cannot resurrect a DEAD engine (running stays false -> you still need the key/starter).
  revFreeFluid(net, dt) {
    this.engineOmega = Math.max(0, this.engineOmega + (dt * net) / this.flywheelInertia);
    if (this._running && this._ignition && this.engineOmega < this.idleOmega) this.engineOmega = this.idleOmega;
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
  get hasStarter() { return true; }
  get hasIgnition() { return true; }
  get name() { return "engine"; }
  get label() { return "Petrol engine"; }
  get controls() { return ENGINE_CONTROLS; }
}

// What an electric motor presents to the tuning panel: just max torque + max power
// (+ a rev cap, regen, rotor inertia). The base speed isn't a knob -- it's derived.
const MOTOR_CONTROLS = [
  { key: "peakTorque", label: "Max torque", min: 100, max: 1200, step: 10, fmt: (v) => `${v} Nm` },
  { key: "peakPowerKw", label: "Max power", min: 30, max: 600, step: 5, fmt: (v) => `${v} kW` },
  { key: "redlineRpm", label: "Max rpm", min: 4000, max: 20000, step: 250, fmt: (v) => `${v} rpm` },
  { key: "evRegen", label: "Regen brake", min: 0, max: 120, step: 5, fmt: (v) => (v === 0 ? "off" : `${v} Nm/krpm`) },
  { key: "flywheelMass", label: "Rotor inertia", min: 1, max: 20, step: 0.5, fmt: (v) => `${v.toFixed(1)} kg` },
];

// Electric motor: full torque from 0 rpm, then constant power. No idle, no stall,
// no starter, no ignition -- it makes max torque at a standstill, so it pulls away
// in gear with the clutch out. A motor-shaped Powerplant: it overrides only the
// torque it makes and its curve; everything else (no idle/crank/stall) is the base.
export class ElectricMotor extends Powerplant {
  constructor(cfg) {
    super(cfg);
    this.engineOmega = 0; // a motor rests at 0 -- no idle
    this.curve = motorCurve(cfg);
    this._curveSig = null;
  }
  reset() { super.reset(); this.engineOmega = 0; }
  _refreshCurve() {
    const c = this.cfg;
    const sig = `${c.peakTorque},${c.peakPowerKw},${c.redlineRpm}`;
    if (sig === this._curveSig) return;
    this._curveSig = sig;
    this.curve = motorCurve(c);
  }
  update(s, _dt) {
    this._refreshCurve();
    const c = this.cfg;
    const rpm = Math.abs(this.engineOmega) * RPM;
    if (s.throttle > 0) {
      const lim = rpm >= c.redlineRpm ? 0 : 1; // hard rev cap (no fuel-cut bounce)
      this._torque = s.throttle * c.peakTorque * curveLookup(rpm, this.curve) * lim * (s.tcCut ?? 1);
    } else {
      // Regenerative braking off-throttle -- it must OPPOSE the rotation, so the sign
      // follows the SIGNED crank speed, not |rpm|. (With |rpm| a backward-rolling EV --
      // e.g. spun around while still in D -- got a braking torque in its own direction
      // of travel, which fed back and ran the speed away to absurd values.)
      this._torque = -(c.evRegen ?? 0) * ((this.engineOmega * RPM) / 1000);
    }
  }
  dynoCurve() { this._refreshCurve(); return this.curve; }
  get idleOmega() { return 0; }
  get name() { return "motor"; }
  get label() { return "Electric motor"; }
  get controls() { return MOTOR_CONTROLS; }
}

// Available powerplants for the UI.
export const POWERPLANTS = [
  { name: "engine", label: "Petrol engine", make: (cfg) => new CombustionEngine(cfg) },
  { name: "motor", label: "Electric motor", make: (cfg) => new ElectricMotor(cfg) },
];

export function makePowerplant(name, cfg) {
  const e = POWERPLANTS.find((p) => p.name === name) || POWERPLANTS[0];
  return e.make(cfg);
}
