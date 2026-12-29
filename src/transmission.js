// Pluggable drivetrain "gearboxes".
//
// The Vehicle owns the shared physics -- the engine/flywheel, the clutch
// torque-link, the differential and the wheels. A Transmission only decides
// which gear is engaged (the ratio) and shapes how the clutch behaves. Swapping
// `vehicle.transmission` swaps the whole driving character (full manual vs.
// automated-manual) without touching the physics, and a TransferCase can wrap
// any of them to add a range multiplier.
//
// Shift intent is CAPABILITY-NEUTRAL: the controller layer always offers both a sequential request
// (controls.shiftUp / shiftDown) AND an absolute H-gate (controls.gear: -1 = R, 0 = N, 1..N, or null =
// no gate). Each box consumes the intents according to its mechanism. The full manual accepts an
// absolute gate or translates up/down into a neighbouring gate; the AMT and DCT interpret up/down
// through their own selectors; autos/EV may ignore them. This keeps devices and gearboxes decoupled.
//
// Contract the Vehicle relies on (see vehicle.js `update` / `_step`):
//   update(controls, s, dt)  once per step: choose gear + drive direction; may set `event`
//   ratio                    signed gearbox x final drive (incl. transfer range)
//   neutral, reverse         booleans
//   gearIndex                0-based forward gear (for mode-switch hand-off)
//   label                    HUD text: "N" / "3" / "R"
//   shifting                 HUD red state (held, not slotted in yet)
//   stallable                can the engine stall? (gates the engine integration)
//   engagement(base, s)      clutch-engagement policy (auto-clutch, shift dip, neutral)
//   pedals(controls)         map raw pedals -> drive intent { throttle, brake }
//   takeEvent()              one-shot 'engaged' for HUD/audio
//   reset()                  back to the resting gear
//   adopt(prev, speed)       carry the current gear across a mode switch
//
// `s` is a read-only snapshot the Vehicle hands in. The richer form (for update())
// is { rpm, engineOmega, axleOmega, speed, vLong, wheelRadius, throttle, clutchPedal,
// manualClutchTimer }; engagement(base, s) gets the engine-aware subset
//   { speed, throttle, brake, manualClutchTimer, slip, cranking, engineOmega,
//     idleOmega, running } so a box can decide off the engine's status (revs / load).

import { clamp, RPM } from "./utils.js";

// Gear ratios are PER-VEHICLE now (cfg.gearRatios is the forward-ratio array, any
// length; cfg.reverseRatio is reverse), so a Fiat can run a 4-speed and a G63 a
// 9-speed. The DEFAULTS hold the legacy 6-speed set. The reference fallback below is
// only used if a cfg somehow lacks the array.
export const DEFAULT_GEAR_RATIOS = [3.6, 2.1, 1.48, 1.15, 0.95, 0.82];
export const DEFAULT_REVERSE_RATIO = 3.4;

const CLUTCH_FREE_SHIFT = 0.6; // clutch pedal past this -> synchros handle the shift (free)
const REVMATCH_WINDOW = 500; // rpm tolerance for a clean clutchless (float) engagement

// Forward ratios + count for this vehicle (from cfg; falls back to the legacy set).
function ratiosOf(cfg) { return cfg.gearRatios || DEFAULT_GEAR_RATIOS; }

// Signed gearbox ratio for a sequential position: -1 = R, 0 = N, 1..topGear.
function gearbox(g, cfg) {
  if (g === -1) return -(cfg.reverseRatio ?? DEFAULT_REVERSE_RATIO);
  if (g <= 0) return 0;
  const ratios = ratiosOf(cfg);
  return ratios[g - 1] ?? ratios[ratios.length - 1]; // clamp to top gear if over-range
}

// --- UI control descriptors: each gearbox "presents" what it can tune. They
// reference vehicle-config keys; the tuning panel renders them generically. ---
const FINAL_DRIVE = { key: "finalDrive", label: "Final drive", min: 2.0, max: 6.5, step: 0.05, fmt: (v) => `${v.toFixed(2)}:1` };
// A "no clutch" checkbox: direct rigid drive (e.g. an EV). When on, the clutch
// torque / bite / slip controls below are irrelevant, so they hide.
const CLUTCHLESS_TOGGLE = { key: "clutchless", label: "Clutchless (direct)", toggle: true };
const hideIfClutchless = (cfg) => !!cfg.clutchless;
const CLUTCH_CONTROLS = [
  { key: "clutchMaxTorque", label: "Clutch torque", min: 200, max: 2000, step: 25, fmt: (v) => `${v} Nm`, hide: hideIfClutchless },
  { key: "clutchBite", label: "Bite point", min: 0.1, max: 0.9, step: 0.05, fmt: (v) => `${Math.round(v * 100)}%`, hide: hideIfClutchless },
  { key: "clutchTakeup", label: "Takeup band", min: 0.05, max: 0.5, step: 0.05, fmt: (v) => `${Math.round(v * 100)}%`, hide: hideIfClutchless },
  { key: "clutchSlip", label: "Clutch slip", min: 0, max: 1, step: 0.05, fmt: (v) => (v === 0 ? "off" : `${Math.round(v * 100)}%`), hide: hideIfClutchless },
];
const AUTO_SHIFT_POINTS = [
  { key: "upshiftRpm", label: "Upshift", min: 3000, max: 8500, step: 100, fmt: (v) => `${v} rpm` },
  { key: "downshiftRpm", label: "Downshift", min: 1200, max: 5000, step: 100, fmt: (v) => `${v} rpm` },
];

// Base class: sensible no-ops so a transmission only overrides what it changes.
class Transmission {
  constructor(cfg) {
    this.cfg = cfg;
    this.event = null;
  }
  reset() {}
  adopt() {}
  update(_controls, _s, _dt) {}
  get name() { return ""; } // registry key for the UI
  get controls() { return []; } // tunables this gearbox presents to the panel
  get ratio() { return 0; }
  get neutral() { return false; }
  get reverse() { return false; }
  get gearIndex() { return 0; }
  get label() { return "N"; }
  get shifting() { return false; }
  get stallable() { return false; }
  get hasClutch() { return false; } // does the UI show/accept a clutch pedal?
  get clutchless() { return false; } // does this box run with NO clutch (rigid direct drive)?
  // How the engine connects to the gearbox -- the Vehicle's torque-link switches on this:
  //   "clutch"    friction clutch, lock/slip (manual, AMT)
  //   "rigid"     bolted solid, locked in gear (EV single-speed reduction)
  //   "converter" fluid torque converter (slush-box automatic)
  //   "dct"       dual-clutch: shares the "clutch" path when settled, two-clutch crossover on a shift
  get coupling() { return "clutch"; }
  engagement(base) { return this.neutral ? 0 : base; }
  pedals(controls) { return { throttle: controls.throttle, brake: controls.brake }; }
  takeEvent() {
    const e = this.event;
    this.event = null;
    return e;
  }
}

// ---------------------------------------------------------------------------
// Full manual: an H-PATTERN box with a real neutral. Stallable; you work the clutch and match the revs
// yourself. An absolute H-gate (`controls.gear`: -1 = R, 0 = N, 1..N) selects a gear directly. Relative
// up/down intent is also accepted as a usability control: it chooses the neighbouring forward gate but
// still goes through the same unload, clutch and rev-match mechanics. Down from first stops at N;
// reverse remains explicit so an extra downshift can never engage it accidentally.
//
// Selecting a gear tries to slot it: it first comes OUT into neutral (only when the box is unloaded --
// off-throttle, or clutch in), then drops INTO the gear once the dogs line up (rev-matched, or clutch
// in). Hold the gate and it keeps trying (the HUD stays red until it slots).
export class ManualGearbox extends Transmission {
  constructor(cfg) {
    super(cfg);
    this._seqGear = 1; // engaged gear: -1 = R, 1..6 (meaningful when !_neutral)
    this._neutral = true; // start out of gear (N)
    this._target = null; // gear being attempted (the selected gate, until it slots)
    this._prevGate = null; // last H-gate value, to detect a change of selection
    this._prevUp = false;
    this._prevDown = false;
  }

  reset() {
    this._seqGear = 1;
    this._neutral = true;
    this._target = null;
    this._prevGate = null;
    this._prevUp = this._prevDown = false;
    this.event = null;
  }

  // Carry the current gear across a switch from another transmission.
  adopt(prev, speed) {
    if (speed < 1) return; // stopped -> stay in neutral (the constructor default)
    this._neutral = false;
    this._seqGear = prev.reverse ? -1 : prev.gearIndex + 1;
  }

  update(controls, s) {
    const MAXG = ratiosOf(this.cfg).length;
    // Absolute H-gate selection (null = no gate device / nothing selected -> leave the box alone).
    const raw = controls.gear;
    const gate = raw == null ? null : Math.max(-1, Math.min(MAXG, raw));
    const gateChanged = gate != null && gate !== this._prevGate;
    if (gateChanged) this._target = gate; // absolute selection wins if both arrive this frame
    this._prevGate = gate;

    // Relative selection is edge-triggered, while its target stays latched until the normal manual
    // shift succeeds. A second quick press steps from the pending target, so requests can be queued.
    const upEdge = !!controls.shiftUp && !this._prevUp;
    const downEdge = !!controls.shiftDown && !this._prevDown;
    this._prevUp = !!controls.shiftUp;
    this._prevDown = !!controls.shiftDown;
    if (!gateChanged && (upEdge || downEdge)) {
      const current = this._target ?? (this._neutral ? 0 : this._seqGear);
      if (upEdge) this._target = current < 0 ? 0 : Math.min(MAXG, current + 1);
      else this._target = current > 1 ? current - 1 : 0;
    }

    // No clutch means no shortcut: you can't unload a torque-locked box under power, and you can't slot
    // a gear without matching revs. So clutchless => clutchIn false -> LIFT off (to come out) and
    // REV-MATCH (to go in). A real clutchless / dog box: lift-shift, no banging gears under throttle.
    const clutchIn = !this.clutchless && s.clutchPedal > CLUTCH_FREE_SHIFT;

    if (this._target == null) return; // nothing selected to act on
    if (!this._neutral && this._seqGear === this._target) { this._target = null; return; } // already there

    // Phase 1: come out of the current gear. Needs the box unloaded, else it's
    // torque-locked and won't budge (the HUD stays red while you keep trying).
    if (!this._neutral) {
      if (!clutchIn && s.throttle > 0.2) return;
      this._neutral = true; // out of gear, sitting in neutral
    }

    // Selecting neutral itself -> settle there.
    if (this._target === 0) { this._target = null; return; }

    // Phase 2: drop into the target gear once the dogs line up.
    if (clutchIn || this._revMatched(this._target, s)) {
      this._seqGear = this._target;
      this._neutral = false;
      this.event = "engaged";
      this._target = null;
    }
  }

  // Are the engine and the target gear close enough to slot the dogs in?
  _revMatched(g, s) {
    const ratio = gearbox(g, this.cfg) * this.cfg.finalDrive;
    // The input shaft and crank must agree in direction as well as speed.
    const target = s.axleOmega * ratio;
    return target * s.engineOmega >= 0 && Math.abs(s.engineOmega - target) * RPM <= REVMATCH_WINDOW;
  }

  get ratio() { return gearbox(this._seqGear, this.cfg) * this.cfg.finalDrive; }
  get neutral() { return this._neutral; }
  get reverse() { return !this._neutral && this._seqGear === -1; }
  get gearIndex() { return this._seqGear >= 1 ? this._seqGear - 1 : 0; }
  get label() {
    if (this._neutral) return "N";
    return this._seqGear === -1 ? "R" : String(this._seqGear);
  }
  get shifting() { return this._target != null; }
  get stallable() { return true; }
  get clutchless() { return !!this.cfg.clutchless; }
  get coupling() { return this.clutchless ? "rigid" : "clutch"; }
  get hasClutch() { return !this.clutchless; } // a clutch you work -- unless removed (direct drive)
  get name() { return "manual"; }
  get controls() { return [FINAL_DRIVE, CLUTCHLESS_TOGGLE, ...CLUTCH_CONTROLS]; }
  engagement(base) { return this._neutral ? 0 : base; }
}

// ---------------------------------------------------------------------------
// Automated-manual: an R/N/D shift gate stepped by +/- at a stop (D auto-shifts, never stalls, slips the
// clutch away from a stop). Reverse is a SELECTED position (step the gate to R), not a brake gesture --
// the base gate + neutral live here; the slush box and DCT extend it (gear caps / sport).
export class AutomatedManualGearbox extends Transmission {
  constructor(cfg) {
    super(cfg);
    this._gearIndex = 0; // 0-based into the gear ratios
    this._mode = "forward"; // 'reverse' | 'neutral' | 'forward' (the shift gate; D = forward)
    this._shiftTimer = 0;
    this._prevUp = false;
    this._prevDown = false;
  }

  reset() {
    this._gearIndex = 0;
    this._mode = "forward";
    this._shiftTimer = 0;
    this._prevUp = this._prevDown = false;
    this.event = null;
  }

  adopt(prev, speed) {
    // Stopped -> keep the constructor default (D/forward): a real automatic sits in DRIVE at a standstill
    // (foot on the brake), it does NOT inherit a manual's H-gate NEUTRAL. Only carry the gear/direction
    // across a swap that happens while MOVING (stay in gear, keep rolling). Mirrors ManualGearbox.adopt,
    // which likewise keeps its own rest state (N) when stopped -- without this guard, switching from a
    // manual sitting in N left the auto stuck in neutral while its HUD read "D" (sat there, free-revving).
    if (speed < 1) return;
    this._gearIndex = prev.gearIndex;
    this._mode = prev.reverse ? "reverse" : prev.neutral ? "neutral" : "forward";
  }

  update(controls, s, dt) {
    const stopped = s.speed < 0.8 && Math.abs(s.vLong) < 0.8;

    // Shift gate via +/- edges (SPEED CONTEXT). STOPPED: step the direction gate R <-> N <-> D -- a
    // direction change is interlocked to a stop, so you can't slam into reverse at speed (and reverse
    // is a deliberate SELECTION, never a brake gesture). MOVING forward: the box's own moving control
    // (base auto: none; the slush caps gears, the DCT sports -- see _movingShift overrides).
    const upEdge = controls.shiftUp && !this._prevUp;
    const downEdge = controls.shiftDown && !this._prevDown;
    this._prevUp = !!controls.shiftUp;
    this._prevDown = !!controls.shiftDown;
    if (stopped) {
      if (this._mode === "forward") this._gearIndex = 0; // pull away in 1st
      if (upEdge) this._stepGate(+1);        // R -> N -> D
      else if (downEdge) this._stepGate(-1); // D -> N -> R
    } else if (this._mode === "forward") {
      this._movingShift(upEdge, downEdge, s);
    }

    // Auto up/downshift (forward gears only), on road speed (wheel-implied engine rpm), capped at this
    // box's top gear. ONE reference for up and down, so the box never hunts.
    this._shiftTimer -= dt;
    if (this._mode === "forward" && this._shiftTimer <= 0) {
      const groundRpm = this._groundRpm(s);
      if (groundRpm > this.cfg.upshiftRpm && s.vLong > 0.5 && this._gearIndex < this._topGearIndex()) {
        this._gearIndex++;
        this._shiftTimer = 0.4;
      } else if ((groundRpm < this.cfg.downshiftRpm || this._gearIndex > this._topGearIndex()) && this._gearIndex > 0) {
        this._gearIndex--; // downshift on low revs, OR to drop under a lowered gear cap (slush 3/2/1)
        this._shiftTimer = 0.4;
      }
    }
  }

  // Step the direction gate one detent (+1 toward Drive, -1 toward Reverse). Only reached at a stop.
  _stepGate(dir) {
    const order = ["reverse", "neutral", "forward"];
    const next = order[clamp(order.indexOf(this._mode) + dir, 0, order.length - 1)];
    if (next !== this._mode) { this._mode = next; this._gearIndex = 0; this.event = "engaged"; }
  }
  _movingShift() {} // base automatic has no manual control while moving (slush/DCT override)
  _topGearIndex() { return ratiosOf(this.cfg).length - 1; } // slush caps this
  // Driven-wheel speed in the DRIVE direction (so the clutch-launch logic is symmetric in reverse).
  // omegaTI already includes the signed ratio. Positive means travelling in gear.
  _driveOmega(s) { return s.omegaTI; }

  _groundRpm(s) {
    // Mode-aware via the ratio getter (single source of truth) -- so if this is ever called outside the
    // forward-gated shift block it uses the REVERSE ratio in reverse, not a stale forward one.
    return (Math.abs(s.vLong) / s.wheelRadius) * Math.abs(this.ratio) * RPM;
  }

  get ratio() {
    if (this._mode === "neutral") return 0;
    const g = this._mode === "reverse" ? -1 : this._gearIndex + 1;
    return gearbox(g, this.cfg) * this.cfg.finalDrive;
  }
  get neutral() { return this._mode === "neutral"; }
  get reverse() { return this._mode === "reverse"; }
  get gearIndex() { return this._gearIndex; }
  // HUD gear text -- the gearbox is the SINGLE source of truth for what the UI shows (no gear logic
  // lives outside here). R / N when the gate is there; otherwise "<tag> (<engaged gear>)", e.g. "D (1)".
  // The tag is the forward-gate mode: "D" for a plain automatic; subclasses override _forwardTag (the
  // DCT shows "S" in sport). It sits in "D (1)" at a standstill (creep in 1st) and steps the number as
  // it auto-shifts.
  get label() {
    if (this._mode === "reverse") return "R";
    if (this._mode === "neutral") return "N";
    return `${this._forwardTag()} (${this._gearIndex + 1})`;
  }
  _forwardTag() { return "D"; } // Drive; the DCT overrides to "S" in sport mode
  get shifting() { return false; }
  get stallable() { return false; }
  get hasClutch() { return false; } // auto-managed -- no driver clutch
  get clutchless() { return false; } // an automated-manual IS an automated clutch -- never clutchless
  get name() { return "amt"; }
  // Same clutch as the manual box, plus the auto up/downshift points it owns.
  get controls() { return [FINAL_DRIVE, ...CLUTCH_CONTROLS, ...AUTO_SHIFT_POINTS]; }

  // Clutch engagement CAP during a launch. Two regimes:
  //  - WRONG WAY (omegaTI < 0 -- rolling backward in a forward gear after a spin, or forward in reverse):
  //    there's no forward road speed to ramp on, so bite as FIRMLY as the revved engine can hold -- ramp
  //    engagement with how far the engine has spun up above idle. It revs first (light bite, can't stall),
  //    then feeds real forward torque in to arrest the roll quickly. Self-limiting: if it over-bites and
  //    the revs droop, revUp falls and the bite eases, so the engine can neither stall nor just free-rev.
  //    (The old code read |speed| as forward progress, so 20 km/h of BACKWARD roll engaged the clutch ~85%
  //    and stalled the idling engine; a fixed light slip instead just free-revved and barely moved it.)
  //  - FORWARD: heavy slip from a stop, easing in with road speed (the normal launch).
  // Returns 1 (no cap) once rolling cleanly the drive way, or when the driver works the pedal / lifts off.
  _launchCap(s) {
    if (s.manualClutchTimer > 0 || s.throttle <= 0.02) return 1;
    // Two cooperating terms; take the greater:
    //  - WHEEL ramp: engage with the DRIVEN-WHEEL speed (omegaTI), NOT body speed -- a clutch can only take
    //    up to where the wheels are actually turning. Heavy slip while they're slow (a standstill launch),
    //    firming as they spin up toward ~3x idle where the lock takes over. Crucially this also slips when
    //    the wheels SUDDENLY slow relative to the body -- driven wheels locked by the handbrake, or stopped
    //    because the car has spun sideways (their roll direction is now across the slide): omegaTI ~ 0 while
    //    the body still slides at speed, so the engine FREE-REVS instead of being dragged down to a stall.
    //  - REV load: firms with how far the ENGINE has revved above idle (capped ~0.7), but ONLY while the
    //    wheels are clearly rolling BACKWARD (omegaTI < 0 -- a backward roll after a spin): the wheels are
    //    moving, so it bites to arrest the roll (engine revs up first, can't stall), faded out as the roll
    //    nears a stop so a handbrake-held wheel at omegaTI ~ 0 does NOT bite. The wheel ramp does the rest.
    const dOmega = this._driveOmega(s); // drive-direction wheel speed (mirrors forward when in reverse)
    const wheelRamp = clamp(0.2 + 0.8 * (dOmega / (3 * s.idleOmega)), 0.2, 1);
    const back = clamp(-dOmega / s.idleOmega, 0, 1); // 0 stopped/going-the-drive-way, 1 rolling the WRONG way
    const revLoad = back * clamp(0.2 + 0.3 * Math.max(0, s.engineOmega / s.idleOmega - 1), 0.2, 0.7);
    return Math.max(wheelRamp, revLoad) * (1 - this.cfg.clutchSlip);
  }

  // STALL GUARD (on-throttle). The tell-tale of an impending stall is the engine being DRAGGED DOWN --
  // decelerating while still low -- which is the OPPOSITE of a healthy launch (revving UP), so we can catch
  // it without touching launches. When the engine is on the gas yet decelerating below ~2x idle (a clutch
  // loaded onto slow / handbrake-locked / spun-sideways driven wheels is hauling it under), cap the clutch
  // so it demands no more than the engine is making (a sliver under, to leave room to recover) -- it then
  // bottoms out a bit above idle and climbs back instead of dying. Engine-size-agnostic (1900 Nm W16 clutch
  // or 100 Nm econobox). Off-throttle is handled separately (AMT opens near a stop; DCT below).
  _stallGuard(e, s) {
    // Fires only once the engine has actually been dragged BELOW idle on the gas -- the unmistakable sign
    // it's being hauled under (a healthy launch sits ABOVE idle and revs UP, so it's never touched). It's a
    // STATE, not a rate, so it can't chatter the way a "decelerating" test does (the guard catching the
    // engine would momentarily stop the droop and switch itself off, letting the drag resume). Cap the
    // clutch to a FRACTION of what the engine is making (the deeper it has sagged, the harder we back off,
    // ~0.35x at/below idle), so it gets a real surplus to climb back on instead of dying -- works against a
    // hard drag (AWD wheels swinging backward in a spin) and is engine-size-agnostic.
    if (s.engineTorque !== undefined && s.throttle > 0.02 && s.engineOmega < s.idleOmega) {
      const f = clamp(0.35 + 0.7 * (s.engineOmega / s.idleOmega - 0.5), 0.35, 0.7);
      return Math.min(e, Math.max(0, s.engineTorque * f) / Math.max(1, this.cfg.clutchMaxTorque));
    }
    return e;
  }

  engagement(base, s) {
    if (this._mode === "neutral" || s.cranking) return 0; // open for starting
    let e = Math.min(base, this._launchCap(s));
    if (this._shiftTimer > 0) e *= clamp(1 - this._shiftTimer / 0.25, 0, 1); // dip during a shift
    // Off throttle, open the clutch ONLY when the car is near a stop -- when the DRIVE-direction wheel
    // speed has dropped below idle, so that a closed clutch would drag the engine below idle (it would
    // either creep on the idle governor or lug/stall). Opening lets it coast to a stop and drop to idle.
    // ABOVE idle (any real speed, either direction) the clutch stays closed for steady ENGINE BRAKING.
    if (s.throttle < 0.02 && this._driveOmega(s) < s.idleOmega) e = 0;
    return this._stallGuard(e, s);
  }

  // Normal pedals in every gate: throttle drives (the negative reverse ratio takes the car backward in R),
  // brake stops. No swap -- reverse is a SELECTED gear now, not "hold the brake".
  pedals(controls) { return { throttle: controls.throttle, brake: controls.brake }; }
}

// ---------------------------------------------------------------------------
// Slush box: a real TORQUE-CONVERTER automatic. It reuses the AMT's forward/reverse
// selection + auto up/downshift (the planetary gears are just "which ratio"), but the
// engine couples to the gearbox through a FLUID converter instead of a friction clutch.
// The converter (a) multiplies torque at high slip (~2:1 launch), (b) lets the engine
// idle while stopped (creep, never stalls), (c) freewheels on a coast, and (d) has a
// LOCK-UP clutch that ties it RIGIDLY (engine == turbine) at cruise to recover the fluid-slip
// loss. Crucially the lock-up only CLOSES once the converter is already at the coupling point
// (speed ratio ~ 1), so the rigid tie is seamless, and it is a steady on/off -- never the
// per-substep lock/slip TOGGLE that made the heavy bus blow up on the AMT. While OPEN the fluid
// coupling reflects no flywheel inertia at all. The Vehicle's "converter" torque-link arm reads
// converterTorques() (open) or takes the rigid-lock path (locked) each substep.
const SLUSH_LOCK_SR = 0.92; // speed ratio at/above which the lock-up clutch may close (engine ~ turbine -> shuts seamlessly)
const SLUSH_CONTROLS = [
  { key: "stallSpeedRpm", label: "Stall speed", min: 1000, max: 3500, step: 50, fmt: (v) => `${v} rpm` },
  { key: "stallTorqueRatio", label: "Stall mult", min: 1.5, max: 2.5, step: 0.05, fmt: (v) => `${v.toFixed(2)}:1` },
  { key: "lockupSpeed", label: "Lock-up speed", min: 5, max: 30, step: 1, fmt: (v) => `${Math.round(v * 3.6)} km/h` },
  { key: "overrunBraking", label: "Lift-off braking", min: 0, max: 1, step: 0.05, fmt: (v) => `${Math.round(v * 100)}%` },
];

export class SlushBox extends AutomatedManualGearbox {
  constructor(cfg) {
    super(cfg);
    this._lock = 0; // lock-up clutch fraction 0..1 (ramped)
    this._cap = ratiosOf(cfg).length - 1; // max forward gear index -- D (uncapped); +/- moving = 3/2/1
  }
  reset() { super.reset(); this._lock = 0; this._cap = ratiosOf(this.cfg).length - 1; }
  adopt(prev, speed) { super.adopt(prev, speed); this._lock = 0; }

  // The console gate below D: while MOVING, +/- caps the top gear (D -> 3 -> 2 -> 1) for engine braking.
  _movingShift(upEdge, downEdge) {
    const top = ratiosOf(this.cfg).length - 1;
    if (downEdge) this._cap = Math.max(0, this._cap - 1);
    else if (upEdge) this._cap = Math.min(top, this._cap + 1);
  }
  _topGearIndex() { return this._cap; }
  // Selecting D at the stop clears any cap (full auto again).
  _stepGate(dir) { super._stepGate(dir); if (this._mode === "forward") this._cap = ratiosOf(this.cfg).length - 1; }

  update(controls, s, dt) {
    super.update(controls, s, dt); // forward/reverse selection + auto up/downshift (reused from the AMT)
    const c = this.cfg;
    // Lock-up clutch: close ONLY once the turbine has all but caught the engine (SR ~ 1) in a cruise
    // gear under power -- then a rigid engine<->turbine tie costs no speed jump and is unconditionally
    // stable (the flywheel just rides with the wheels, integrated implicitly). It is NOT what carries
    // the drive through the coupling (the converter + engine-rpm upshift do that); it only recovers the
    // cruise slip loss. Released whenever NOT driving (lift-off / brake / handbrake) so the open
    // converter handles the coast (overrun engine braking, reduced) -- and out of 1st / reverse / low
    // speed / mid-shift.
    const Ne = s.engineOmega, Nt = s.axleOmega * this.ratio;
    const SR = Ne > 1 ? Nt / Ne : 0;
    const driving = controls.throttle > 0.05 && controls.brake < 0.02 && !controls.ebrake;
    const wantLock = driving && this._mode === "forward" && this._gearIndex >= ((c.lockupMinGear ?? 2) - 1)
      && Math.abs(s.vLong) > (c.lockupSpeed ?? 5) && SR > SLUSH_LOCK_SR && this._shiftTimer <= 0;
    // Debounce: the gate must hold continuously ~0.3 s before the clutch is treated as locked, so a
    // momentary SR brush past 0.92 never snaps it shut (and a kickdown/lift releases it at once).
    const rate = dt / 0.3;
    this._lock = wantLock ? Math.min(1, this._lock + rate) : Math.max(0, this._lock - rate);
  }

  // Slush box shifts on ROAD SPEED (inherited groundRpm) for BOTH up and down -- one reference, so no
  // hunting. The lock-up clutch (which closes at WOT once SR>0.92) carries the drive through the
  // coupling point, so the engine-vs-wheel converter slip no longer needs a separate engine-rpm upshift.

  // The converter's fluid torques this substep -- a difference-of-squares coupling that works in BOTH
  // directions, with C sized off the dialled stall speed (C = peakTorque/Ne_stall^2, so the engine
  // settles near that rpm at WOT against a held turbine):
  //  - DRIVE / BACKWARD ROLL (turbine at or below pump speed, Nt<=Ne): T_pump = C*(Ne^2 - Nt*|Nt|),
  //    multiplied by TR (the stall ratio at stall, fading to 1:1 at the coupling point, capped at the
  //    stall ratio). The slip is SIGN-AWARE (Nt*|Nt|, not Nt^2): a turbine spinning BACKWARD (Nt<0 --
  //    rolling back in D, e.g. on a hill) is a DEEPER slip than stall, so it gets MORE forward torque,
  //    not less -- exactly what resists the rollback. (The stator stays locked through this whole range.)
  //  - OVERRUN (turbine faster, lift-off, Nt>Ne): the fluid drives the pump UP and brakes the turbine,
  //    with NO multiplication (stator freewheels, TR=1) and a looser coupling (overrunBraking < 1). The
  //    engine spins up toward the wheels and its own drag retards the car -- so an automatic DOES
  //    engine-brake on a lift-off, but LESS than a rigid manual (the fluid slip bleeds it off).
  converterTorques(engineOmega, omegaTI, throttle = 0) {
    const c = this.cfg;
    // In neutral the disconnected turbine can follow the pump. With no
    // turbine inertia or parasitic losses modelled there is no steady load.
    const Ne = engineOmega;
    if (this.neutral || Ne <= 1) return { pump: 0, turbine: 0 };
    const C = c.peakTorque / Math.pow(c.stallSpeedRpm / RPM, 2);
    const Nt = omegaTI; // signed engine-side turbine speed: <0 == turbine spinning backward (rolling back in D)
    if (Nt > Ne) {
      // Overrun = ENGINE BRAKING, an OFF-throttle thing: fade it out as you get back on the gas (none at
      // WOT -- the engine is driving / just slipping). The retarding torque the converter delivers is the
      // engine's OWN drag (pumping/friction) transmitted through the fluid; it can never exceed that drag
      // at the speed the engine spins up to -- a fluid coupling can't extract more than the engine absorbs.
      // That physical ceiling (engineBraking is Nm per 1000 crank rpm) is the honest limit, and it also
      // keeps the big-slip transient (a hard lift-off into a downshift) from spiking.
      const over = (c.overrunBraking ?? 0.6) * Math.max(0, 1 - throttle);
      const engineDrag = c.engineBraking * ((Nt * RPM) / 1000); // engine's retarding torque at the wheel-implied rpm
      const mag = Math.min(C * over * (Nt * Nt - Ne * Ne), engineDrag);
      return { pump: -mag, turbine: -mag * this._torqueScale() };
    }
    const pump = C * (Ne * Ne - Nt * Math.abs(Nt)); // sign-aware slip: Nt<0 (backward) -> > stall, not less
    const SR = Nt / Ne; // <0 backward, 0 stall, 1 coupling
    const TR = 1 + (c.stallTorqueRatio - 1) * clamp(1 - SR / c.couplingSR, 0, 1); // multiplication maxes out at stall
    return { pump, turbine: TR * pump * this._torqueScale() };
  }
  // No clutch dip -- the converter absorbs the shift; just ease the turbine torque during a band swap.
  _torqueScale() { return this._shiftTimer > 0 ? clamp(1 - this._shiftTimer / 0.3, 0.5, 1) : 1; }
  // Lock-up state read by the Vehicle's converter arm: locked == treat engine+turbine as ONE rigid
  // body (the proven, stable rigid-clutch path); open == fluid converter. Never locked mid-shift.
  get locked() { return this._shiftTimer <= 0 && this._lock >= 0.999; }
  get lockup() { return this._shiftTimer > 0 ? 0 : this._lock; } // HUD: lock-up fraction (0 = open converter)

  get coupling() { return "converter"; }
  get name() { return "slushbox"; }
  // HUD gear text is the base AMT label: "D" while sitting in Drive at a standstill (the converter creeps
  // in gear -- no declutch), the gear number once rolling, and honestly "N"/"R" for those gate positions.
  // (Earlier this forced "D" even in neutral, which hid an auto stuck in N -- see AutomatedManualGearbox.adopt.)
  get controls() { return [FINAL_DRIVE, ...AUTO_SHIFT_POINTS, ...SLUSH_CONTROLS]; }
}

// ---------------------------------------------------------------------------
// Dual-clutch (DCT): two clutches on two input shafts (odd / even gears) feeding a
// common output. One clutch drives while the other has the next gear PRE-SELECTED.
// A shift is a CROSSOVER -- the off-going clutch releases as the on-coming engages,
// overlapping, so torque to the wheels never breaks (unlike the single-clutch AMT,
// which must declutch -> shift -> reclutch through a real torque hole). The engine
// rev-matches as the on-coming clutch pulls it to the new gear's speed -- that falls
// out of the physics, not a scripted blip. We model the two CLUTCHES + their handoff
// (the mechanism); the two physical input shafts' tiny inertia is negligible next to
// the flywheel and is omitted. SETTLED = one clutch locked (rigid, full engine
// braking, like a manual); the Vehicle's "dct" arm reads crossover() each substep and
// otherwise falls through to the shared locked/slip clutch path (cruise lock, launch
// slip, creep).
//
// Modes: AUTO (auto-shifts on road speed, like the AMT) or SPORT (paddle-only). The
// UI Auto button forces AUTO; pulling a paddle drops it to SPORT. A road DCT also
// CREEPS at idle in gear (a sliver of clutch bite), so it sits in "D" and eases
// against the brakes -- see engagement().
const DCT_CONTROLS = [
  { key: "dctShiftTime", label: "Shift time", min: 0.05, max: 0.5, step: 0.01, fmt: (v) => `${Math.round(v * 1000)} ms` },
  { key: "dctCreep", label: "Creep", min: 0, max: 60, step: 2, fmt: (v) => (v === 0 ? "off" : `${v} Nm`) },
];

export class DualClutchGearbox extends AutomatedManualGearbox {
  constructor(cfg) {
    super(cfg);
    this._auto = true; // AUTO (auto-shift) vs SPORT (paddle-only)
    this._fromGear = null; // off-going 0-based gear during a crossover (null = settled)
    this._xTimer = 0; // crossover time remaining (s)
    this._prevUp = false;
    this._prevDown = false;
  }
  reset() {
    super.reset();
    this._auto = true;
    this._fromGear = null;
    this._xTimer = 0;
    this._prevUp = this._prevDown = false;
  }
  adopt(prev, speed) {
    super.adopt(prev, speed);
    this._fromGear = null;
    this._xTimer = 0;
  }

  update(controls, s, dt) {
    const MAXG = ratiosOf(this.cfg).length;
    const stopped = s.speed < 0.8 && Math.abs(s.vLong) < 0.8;

    const upEdge = controls.shiftUp && !this._prevUp, downEdge = controls.shiftDown && !this._prevDown;
    this._prevUp = !!controls.shiftUp;
    this._prevDown = !!controls.shiftDown;

    // A crossover in flight: run it down, ignore new shift requests until it lands.
    if (this._xTimer > 0) {
      this._xTimer = Math.max(0, this._xTimer - dt);
      if (this._xTimer === 0) {
        this._fromGear = null;
        this.event = "engaged";
        this._shiftTimer = 0.25; // brief auto-shift cooldown (anti-hunt)
      }
      return;
    }
    this._shiftTimer = Math.max(0, this._shiftTimer - dt);

    // STOPPED: +/- steps the direction gate R <-> N <-> D (reverse is a selection, not a brake gesture).
    if (stopped) {
      if (this._mode === "forward") this._gearIndex = 0;
      this._fromGear = null;
      if (upEdge) this._stepGate(+1);
      else if (downEdge) this._stepGate(-1);
      return;
    }

    // MOVING, SPORT: a paddle press drops out of AUTO and shifts (forward gears only).
    if (this._mode === "forward" && (upEdge || downEdge)) {
      this._auto = false;
      if (upEdge && this._gearIndex < MAXG - 1) this._beginShift(this._gearIndex + 1);
      else if (downEdge && this._gearIndex > 0) this._beginShift(this._gearIndex - 1);
      return;
    }

    // AUTO: shift on road speed (one reference up & down, like the AMT -- no hunting). Suppressed while the
    // HANDBRAKE is applied: the driven wheels are locked / the car is sliding (e.g. a handbrake spin), so a
    // downshift crossover would just engage the clutches onto stopped wheels and lug the engine -- a real
    // DCT holds its gear through a slide. Settled, the box then rides the stall-guarded engagement path.
    if (this._auto && this._mode === "forward" && this._shiftTimer <= 0 && !controls.ebrake) {
      const groundRpm = this._groundRpm(s);
      if (groundRpm > this.cfg.upshiftRpm && s.vLong > 0.5 && this._gearIndex < MAXG - 1) this._beginShift(this._gearIndex + 1);
      else if (groundRpm < this.cfg.downshiftRpm && this._gearIndex > 0) this._beginShift(this._gearIndex - 1);
    }
  }

  _beginShift(toGear) {
    this._fromGear = this._gearIndex; // off-going clutch holds the gear we're leaving
    this._gearIndex = toGear; // on-coming clutch is the new gear (already pre-selected)
    this._xTimer = this.cfg.dctShiftTime ?? 0.12;
  }

  // Mode control -- the UI Auto button forces AUTO; a paddle (above) drops to SPORT.
  setAuto(on) { this._auto = !!on; }
  toggleAuto() { this._auto = !this._auto; }
  get autoMode() { return this._auto; }
  get modeLabel() { return this._auto ? "AUTO" : "SPORT"; }

  // The crossover the Vehicle's "dct" arm reads -- null when settled (one clutch locked).
  // While shifting: the off-going (from) and on-coming (to) gear ratios + their engagements.
  // The two engagements sum to 1 (off-going releases 1->0 as on-coming engages 0->1), so the
  // total clutch capacity -- and thus the torque to the wheels -- never gaps.
  get crossover() {
    if (this._xTimer <= 0 || this._fromGear == null) return null;
    const x = clamp(1 - this._xTimer / (this.cfg.dctShiftTime ?? 0.12), 0, 1); // 0 -> 1 over the shift
    const fd = this.cfg.finalDrive;
    return {
      fromRatio: gearbox(this._fromGear + 1, this.cfg) * fd,
      toRatio: gearbox(this._gearIndex + 1, this.cfg) * fd,
      fromEng: 1 - x,
      toEng: x,
    };
  }

  get coupling() { return "dct"; }
  get name() { return "dct"; }
  get shifting() { return false; } // seamless -- no HUD "held, not slotted in" red state
  get controls() { return [FINAL_DRIVE, ...CLUTCH_CONTROLS, ...AUTO_SHIFT_POINTS, ...DCT_CONTROLS]; }

  // A road DCT creeps at idle in gear (slips a clutch off idle) instead of fully declutching like
  // the AMT, so it sits in "D" and eases against the brakes. Same launch slip off a stop. NO shift
  // dip -- the dual-clutch crossover (Vehicle "dct" arm) carries torque through the shift.
  engagement(base, s) {
    const c = this.cfg;
    if (this._mode === "neutral" || s.cranking) return 0; // open both for starting
    let e = Math.min(base, this._launchCap(s)); // shared launch slip (heavy from a stop / rolling wrong-way)
    // Creep: off-throttle near a stop the ECU slips a clutch to a gentle creep TORQUE (dctCreep, Nm)
    // -- NOT a fixed engagement fraction, which on a strong clutch would be a huge load. Crucially it
    // BACKS OFF as the engine is dragged below idle toward stall, so creep delivers only as much as the
    // engine's idle reserve can hold and can NEVER stall it -- exactly how a real DCT protects the engine.
    if (s.throttle < 0.02 && this._driveOmega(s) < s.idleOmega) {
      if (s.speed < 2.5) {
        const sustain = clamp((s.engineOmega - 0.6 * s.idleOmega) / (0.4 * s.idleOmega), 0, 1); // 1 at idle -> 0 by 0.6*idle
        const creepFrac = (c.dctCreep ?? 20) / Math.max(1, c.clutchMaxTorque); // Nm target -> engagement fraction
        e = Math.min(e, creepFrac * sustain);
      } else {
        e = 0; // moving but driven wheels below idle (coasting down / spun sideways) -> OPEN like a manual
      }                  //  off-throttle, so the engine isn't lugged dead. Only CREEP when actually near a stop.
    }
    return this._stallGuard(e, s);
  }

  // Forward-gate tag for the HUD label (base composes "<tag> (<gear>)"): AUTO shows "D (n)", SPORT "S (n)".
  _forwardTag() { return this._auto ? "D" : "S"; }
}

// ---------------------------------------------------------------------------
// Single-speed reduction: the EV gearbox. An electric motor makes full torque
// from a standstill across its whole rev range, so there is nothing to shift --
// the car runs one fixed reduction gear from the motor to the wheels (real EVs,
// e.g. Tesla / Leaf, use a single ~9:1 fixed reduction; the proper name is a
// "single-speed reduction gearbox"). The motor bolts straight to it, so the drive
// is rigid (clutchless), it can't stall, and there is no rev-matching or launch
// slip. Reverse just runs the motor the other way -- SELECTED via the R/N/D gate (+/- at a stop) like
// the automated-manual, with normal pedals (gas backs it up through the negative ratio).
//
// The whole box is ONE tunable: the reduction ratio. (No gearbox*finalDrive split
// -- the reduction IS the total motor->wheel ratio, which is the only thing to set.)
const REDUCTION = { key: "reductionRatio", label: "Reduction", min: 4, max: 15, step: 0.1, fmt: (v) => `${v.toFixed(1)}:1` };
export class SingleSpeedReduction extends Transmission {
  constructor(cfg) {
    super(cfg);
    this._mode = "forward"; // 'reverse' | 'neutral' | 'forward' -- the R/N/D gate
    this._prevUp = false;
    this._prevDown = false;
  }

  reset() {
    this._mode = "forward";
    this._prevUp = this._prevDown = false;
    this.event = null;
  }

  adopt(prev, speed) {
    // Stopped -> keep the constructor default (D/forward): an EV rests in DRIVE at a standstill, it does
    // not inherit a manual's H-gate NEUTRAL (same rule as the automatic boxes -- see AMT adopt). Only
    // carry the direction across a swap made while MOVING.
    if (speed < 1) return;
    this._mode = prev.reverse ? "reverse" : prev.neutral ? "neutral" : "forward";
  }

  update(controls, s) {
    // R/N/D gate via +/- edges, interlocked to a stop (an EV reverses by running the motor the other
    // way -- selected, never a brake gesture). There is no forward gear to shift, so no moving control.
    const upEdge = controls.shiftUp && !this._prevUp;
    const downEdge = controls.shiftDown && !this._prevDown;
    this._prevUp = !!controls.shiftUp;
    this._prevDown = !!controls.shiftDown;
    if (s.speed < 0.8 && Math.abs(s.vLong) < 0.8) {
      const order = ["reverse", "neutral", "forward"];
      const dir = upEdge ? +1 : downEdge ? -1 : 0;
      if (dir) {
        const next = order[clamp(order.indexOf(this._mode) + dir, 0, order.length - 1)];
        if (next !== this._mode) { this._mode = next; this.event = "engaged"; }
      }
    }
  }

  get ratio() {
    if (this._mode === "neutral") return 0;
    const r = this.cfg.reductionRatio;
    return this._mode === "reverse" ? -r : r;
  }
  get neutral() { return this._mode === "neutral"; }
  get reverse() { return this._mode === "reverse"; }
  get gearIndex() { return 0; } // only ever one forward gear
  get label() {
    if (this._mode === "reverse") return "R";
    if (this._mode === "neutral") return "N";
    return "D"; // a single-speed has no gear number -- it's just "drive"
  }
  get shifting() { return false; }
  get stallable() { return false; }
  get hasClutch() { return false; } // direct drive: no driver clutch pedal
  get clutchless() { return true; } // rigid motor<->reduction coupling (no clutch at all)
  get coupling() { return "rigid"; }
  get name() { return "reduction"; }
  get controls() { return [REDUCTION]; }

  // Normal pedals: throttle drives (negative ratio in R runs the motor backward), brake stops. No swap.
  pedals(controls) { return { throttle: controls.throttle, brake: controls.brake }; }
}

// ---------------------------------------------------------------------------
// Transfer case: wraps any transmission and multiplies its ratio by a selected
// range (high/low). A drop-in extra reduction -- e.g. crawler low range. (An
// AWD torque split would also live here, but needs the driveline to drive the
// front axle, which is RWD-only today.)
export class TransferCase extends Transmission {
  constructor(inner, ranges = { high: 1.0, low: 2.5 }) {
    super(inner.cfg);
    this.inner = inner;
    this.ranges = ranges;
    this.range = "high";
  }
  setRange(name) {
    if (name in this.ranges) this.range = name;
  }
  reset() { this.inner.reset(); }
  adopt(prev, speed) { this.inner.adopt(prev, speed); }
  update(controls, s, dt) { this.inner.update(controls, s, dt); }
  get ratio() { return this.inner.ratio * this.ranges[this.range]; }
  get neutral() { return this.inner.neutral; }
  get reverse() { return this.inner.reverse; }
  get gearIndex() { return this.inner.gearIndex; }
  get label() { return this.inner.label; }
  get shifting() { return this.inner.shifting; }
  get stallable() { return this.inner.stallable; }
  get hasClutch() { return this.inner.hasClutch; }
  get clutchless() { return this.inner.clutchless; }
  get coupling() { return this.inner.coupling; }
  get name() { return this.inner.name; }
  get controls() { return this.inner.controls; }
  engagement(base, s) { return this.inner.engagement(base, s); }
  pedals(controls) { return this.inner.pedals(controls); }
  takeEvent() { return this.inner.takeEvent(); }
}

// Available gearboxes for the UI (the `name` matches each class's `get name()`).
export const GEARBOXES = [
  { name: "amt", label: "Automated-manual", make: (cfg) => new AutomatedManualGearbox(cfg) },
  { name: "dct", label: "Dual-clutch (DCT)", make: (cfg) => new DualClutchGearbox(cfg) },
  { name: "slushbox", label: "Automatic (slush box)", make: (cfg) => new SlushBox(cfg) },
  { name: "manual", label: "Full manual", make: (cfg) => new ManualGearbox(cfg) },
  { name: "reduction", label: "Single-speed reduction", make: (cfg) => new SingleSpeedReduction(cfg) },
];

export function makeGearbox(name, cfg) {
  const entry = GEARBOXES.find((g) => g.name === name) || GEARBOXES[0];
  return entry.make(cfg);
}
