// Pluggable driver aids (the electronic controls). Same modular pattern as
// powerplant / transmission / driveline -- but the Vehicle runs a FIXED PIPELINE of
// all of them every substep instead of swapping one. Each aid READS a read-only
// sensor snapshot and WRITES an actuator command bus, so the engine and the brakes
// consume plain numbers and never know an aid produced them ("the brakes are not
// aware they are being controlled by ABS or stability control -- just the module
// controls it"). Every aid is an exact no-op while its % knob is 0, which is what
// lets the sim stay byte-identical with the aids off.
//
// Contract:
//   update(sense, cmd, h)   read `sense`; MUTATE `cmd`; set `active` for the HUD lamp
//   reset()                 clear any latched state
//   name / label / controls registry key, HUD label, the % slider(s) the panel renders
//
// The command bus (the actuators read these downstream, blind to who set them):
//   cmd.tcCut          engine torque-cut multiplier 0..1  (1 = full power) -> powerplant
//   cmd.brakeScale[i]  per-wheel SERVICE-brake multiplier 0..1  (ABS eases)
//   cmd.brakeAdd[i]    per-wheel ADDITIVE brake torque (Nm)      (ESC adds)
// (The driver's handbrake is a THIRD term the Vehicle adds outside the bus, so no
// aid can touch it -- a deliberate handbrake drift stays the driver's.)

import { clamp } from "./utils.js";

const GRAVITY = 9.81;
const FL = 0, FR = 1, RL = 2, RR = 3;

// ESC calibration (constants, iterated against the behaviour tests -- not a magic
// physics derivation; the analytic understeer gradient is a sign-gated follow-up).
const ESC_VMIN = 3;        // m/s -- below this ESC stands down (parking-lot / reverse guard)
const ESC_MU = 0.95;       // grip estimate for the reference-yaw friction cap
const ESC_KYAW = 1.0;      // yaw-error weight in the intervention demand
const ESC_KBETA = 2.5;     // sideslip weight
const ESC_BRATE_K = 1.5;   // weight on the sideslip-DIVERGING term (beta * d(beta))
const ESC_GAIN = 0.9;      // demand -> corrective yaw-moment scale
const ESC_GRIP_FRAC = 0.9; // never demand more than this fraction of a wheel's grip
const ESC_CUT_K = 0.6;     // demand -> engine-cut depth (oversteer only)
const ESC_CUT_MAX = 0.7;   // most ESC will cut the engine
// Dash tell-tale gating: a real ESC lamp follows ACTUATION (the unit actually grabbing a brake /
// cutting torque), NOT the controller's raw internal demand. The sideslip-RATE term below carries
// no deadband, so ordinary-cornering jitter keeps `demand` marginally positive -- which would
// flicker the lamp even when the applied correction is sub-perceptual (e.g. a heavy bus on grippy-
// enough tyres holds ~1-3 deg of steady sideslip whose discrete-step jitter trips it). Light the
// lamp only once ESC grabs a brake past ~1% of the car's service-brake torque, or cuts >3% engine.
const ESC_LAMP_BRAKE = 0.01; // applied ESC brake torque / service-brake torque to count as intervening
const ESC_LAMP_CUT = 0.03;   // engine-cut fraction to count as intervening

class Aid {
  constructor(cfg) { this.cfg = cfg; this.active = false; }
  update(_sense, _cmd, _h) {}
  reset() { this.active = false; }
  get name() { return ""; }
  get label() { return ""; }
  get controls() { return []; }
}

// ---------------------------------------------------------------------------
// Traction control: cut engine torque when a driven wheel spins past a target
// slip. Lifted verbatim from the old inline rule (same 0.30-0.24*amt target, *5
// ramp), so it is byte-identical -- on AND off.
const TC_CONTROLS = [
  { key: "tcAmount", label: "Traction control", min: 0, max: 1, step: 0.05, fmt: (v) => (v === 0 ? "off" : `${Math.round(v * 100)}%`) },
];
export class TractionControl extends Aid {
  update(s, cmd) {
    this.active = false;
    const amt = s.cfg.tcAmount;
    if (amt <= 0 || s.throttle <= 0) return;
    let spin = 0; // worst wheelspin among the driven wheels
    // Drive slip is relative to requested torque direction, including a
    // launch from rest (when the ground velocity has no sign yet).
    const drive = s.reverse ? -1 : 1;
    for (const w of s.wheels) if (w.driven) spin = Math.max(spin, drive * w.slipRatio);
    const targetSlip = 0.3 - 0.24 * amt; // 0.30 gentle .. 0.06 aggressive
    if (spin > targetSlip) {
      const cut = Math.min(1, (spin - targetSlip) * 5);
      cmd.tcCut = Math.min(cmd.tcCut, 1 - cut); // arbitrate: deepest cut wins (TC vs ESC)
      if (cut > 0.02) this.active = true;
    }
  }
  get name() { return "tc"; }
  get label() { return "Traction control"; }
  get controls() { return TC_CONTROLS; }
}

// ---------------------------------------------------------------------------
// ABS: ease a wheel's SERVICE brake when it locks. Writes a per-wheel multiplier
// (NOT a subtractive delta -- base*(1-cut) is the only form bit-identical to the
// old inline `abs()`). The handbrake term is outside the scale, so it stays exempt.
const ABS_CONTROLS = [
  { key: "absAmount", label: "ABS", min: 0, max: 1, step: 0.05, fmt: (v) => (v === 0 ? "off" : `${Math.round(v * 100)}%`) },
];
export class AntilockBrakes extends Aid {
  update(s, cmd) {
    this.active = false;
    const amt = s.cfg.absAmount;
    if (amt <= 0 || s.brake <= 0) return; // only the SERVICE brake; nothing to ease if not braking
    const targetLock = -(0.28 - 0.2 * amt); // -0.28 gentle .. -0.08 aggressive (slipRatio)
    for (let i = 0; i < s.wheels.length; i++) {
      // Lock is relative to actual travel, even while coasting in neutral
      // or rolling against the selected gear on a slope.
      const w = s.wheels[i];
      const slip = w.slipRatio * Math.sign(w.groundSpeed ?? s.vLong);
      if (slip < targetLock) {
        const cut = Math.min(1, (targetLock - slip) * 5);
        cmd.brakeScale[i] *= 1 - cut;
        if (cut > 0.02) this.active = true;
      }
    }
  }
  get name() { return "abs"; }
  get label() { return "ABS"; }
  get controls() { return ABS_CONTROLS; }
}

// ---------------------------------------------------------------------------
// Electronic stability control: keep the car's yaw near the driver's intent.
// Builds a REFERENCE yaw rate from a single-track model (steer + speed, with an
// understeer-gradient denominator and a friction cap), compares it to the measured
// yaw and to the sideslip, and brakes ONE wheel (+ cuts the engine in oversteer) to
// make a corrective yaw moment. A % knob sets how hard and how early it acts.
const ESC_CONTROLS = [
  { key: "escAmount", label: "Stability ctrl", min: 0, max: 1, step: 0.05, fmt: (v) => (v === 0 ? "off" : `${Math.round(v * 100)}%`) },
];
export class StabilityControl extends Aid {
  constructor(cfg) { super(cfg); this._betaPrev = 0; }
  reset() { this.active = false; this._betaPrev = 0; }
  update(s, cmd, h) {
    this.active = false;
    const amt = s.cfg.escAmount;
    if (amt <= 0) return; // OFF -> exact no-op (byte-identity)
    const v = s.vLong; // forward speed (signed); ESC is a forward-only aid
    if (v < ESC_VMIN) { this._betaPrev = s.beta; return; } // low-speed / reverse stand-down

    // Reference (target) yaw rate -- single-track GAIN form: numerator carries v, so
    // it -> 0 as v -> 0 (no g/v blow-up); denominator >= 0.5*L > 0 always. Then the
    // friction cap: a real car can't yaw faster than grip allows (|ay| = r*v <= mu*g).
    const L = s.wheelBase; // from the layout (NOT cfg)
    const Kus = s.cfg.escUndersteer; // POSITIVE = understeer (a tunable, not the CG split)
    const refRaw = (v * s.steerAngle) / Math.max(L + Kus * v * v, 0.5 * L);
    const rLimit = (ESC_MU * GRAVITY) / Math.max(v, 1);
    const ref = clamp(refRaw, -rLimit, rLimit);

    // Two errors: yaw vs reference, and sideslip (with its divergence rate).
    const yawErr = s.yawRate - ref; // >0: rotating MORE left than intended
    const beta = s.beta;
    const betaRate = (beta - this._betaPrev) / h;
    this._betaPrev = beta;

    // Trigger: blend the two past their deadbands (deadband shrinks with the % knob).
    // The beta*betaRate term fires only while sideslip is DIVERGING -- it goes quiet
    // for a held/recovering slide, so ESC won't ride the brakes through a catch.
    const yawDead = 0.12 - 0.08 * amt;  // 0.12 .. 0.04 rad/s
    const betaDead = 0.14 - 0.08 * amt; // 0.14 .. 0.06 rad
    const yawTerm = Math.max(0, Math.abs(yawErr) - yawDead);
    const betaTerm = Math.max(0, Math.abs(beta) - betaDead) + Math.max(0, beta * betaRate) * ESC_BRATE_K;
    let demand = ESC_KYAW * yawTerm + ESC_KBETA * betaTerm;
    // Stand down for a DELIBERATE handbrake drift: scale the whole demand by the
    // handbrake, so BOTH the corrective brake and the engine cut defer (a firm pull
    // -> ESC fully off). The car's slide is then the driver's, not ESC's to fight.
    demand *= Math.max(0, 1 - 1.3 * s.ebrake);
    if (!(demand > 0)) return; // also catches any NaN (it must never reach the actuators)
    // `active` (the dash lamp) is set BELOW, and only on MEANINGFUL actuation -- never here on
    // demand>0 alone (see ESC_LAMP_* above: that would flicker the lamp on sub-perceptual demand).

    // Oversteer (tail out, yawing past the reference in the turn direction) vs
    // understeer (nose won't tuck). Brake the OUTER FRONT to curb oversteer, the
    // INNER REAR to curb understeer. (+steer/+yaw/+py = LEFT; FL0 FR1 RL2 RR3.)
    // Countersteer can oppose the actual spin. Counter excess yaw on the outer
    // front of the current rotation. For a yaw deficit follow the requested turn.
    const oversteer = Math.sign(yawErr) === Math.sign(s.yawRate) && Math.abs(s.yawRate) > Math.abs(ref);
    const wheel = oversteer ? (s.yawRate > 0 ? FR : FL) : (ref > 0 ? RL : RR);

    // Corrective yaw moment, sized off real yaw inertia and the % knob. (The handbrake
    // stand-down is already folded into `demand` above, so it covers this too.)
    const MzReq = s.Izz * demand * ESC_GAIN * (0.4 + 0.6 * amt);

    // Convert the moment to a brake torque at that wheel, capped at the wheel's grip
    // so ESC never demands more than the tyre can give. Sign of the moment is exact:
    // a braked wheel makes fbx<0, contributing Mz += -py*fbx -> braking a LEFT wheel
    // (py>0) adds LEFT yaw, a RIGHT wheel adds RIGHT yaw (matches vehicle.js Mz term).
    const py = Math.abs(s.wpos[wheel][1]);
    const r = s.wheels[wheel].radius;
    const FxNeed = MzReq / Math.max(py, 0.1);
    const gripCap = ESC_GRIP_FRAC * s.wheels[wheel].load * ESC_MU;
    const escTorque = Math.min(FxNeed, gripCap) * r;

    // Self-limit against the ABS lock target: ESC is the OUTER loop and must not
    // command a wheel into lock (a locked tyre makes no lateral force -- it would
    // defeat ESC's own purpose). Skip if the wheel is already at/over the lock slip.
    const lockTarget = -(0.28 - 0.2 * Math.max(s.cfg.absAmount, 0.5));
    if (s.wheels[wheel].slipRatio > lockTarget && s.wheels[wheel].load > 1) {
      cmd.brakeAdd[wheel] += escTorque;
      if (escTorque > ESC_LAMP_BRAKE * s.cfg.brakeTorque) this.active = true; // a real grab lights the lamp
    }

    // Oversteer also cuts the engine (arbitrate with TC via min -- deepest wins).
    if (oversteer && s.throttle > 0) {
      const escCut = clamp(demand * ESC_CUT_K * (0.5 + 0.5 * amt), 0, ESC_CUT_MAX);
      cmd.tcCut = Math.min(cmd.tcCut, 1 - escCut);
      if (escCut > ESC_LAMP_CUT) this.active = true; // a real torque cut lights the lamp
    }
  }
  get name() { return "esc"; }
  get label() { return "Stability control"; }
  get controls() { return ESC_CONTROLS; }
}

// The fixed aids pipeline (run in this order each substep). Not a swap-one registry
// like powerplant -- the Vehicle holds the whole list and runs all three.
export const AIDS = [
  { name: "tc", label: "Traction control", make: (cfg) => new TractionControl(cfg) },
  { name: "abs", label: "ABS", make: (cfg) => new AntilockBrakes(cfg) },
  { name: "esc", label: "Stability control", make: (cfg) => new StabilityControl(cfg) },
];

export function makeAids(cfg) {
  return AIDS.map((a) => a.make(cfg));
}
