// Logitech G29 wheel controller. A racing wheel is the richest device: TRUE analog steering and three
// real pedals, an absolute H-pattern shifter, AND sequential paddles. It exports BOTH shift channels
// (H-gate `gear` from the shifter, `shiftUp`/`shiftDown` from the paddles) and lets each gearbox pick
// what it needs -- a full manual takes the gate, a DCT-sport takes the paddles.
//
// The wheel reports through the Gamepad API with a NON-STANDARD mapping, so every index is data-driven
// from the `g29` profile in ./defaults.js -- confirm/adjust them on the /controller page (it shows the
// live raw axes + buttons). Pedals rest at +1 and swing to -1 when floored, so each is normalized by
// its {rest, full}.

import { loadG29, saveG29, shapeSteer, normalizePedal, neutralState } from "./defaults.js";
import { firstWheel } from "../gamepad.js";

export class WheelController {
  constructor(cfg = loadG29()) {
    this.id = "g29";
    this.cfg = cfg; // starts from the saved calibration (see defaults.js loadG29)
  }

  isConnected() { return !!firstWheel(); }
  get deviceName() { return firstWheel()?.id || null; }

  // Calibration: the wheel's physical lock-to-lock rotation (degrees). Persisted so the game picks it up
  // next load. This is the ONLY knob that makes the on-screen wheel track the real one (see /controller).
  setWheelRange(deg) {
    this.cfg.wheelRangeDeg = deg;
    saveG29("wheelRangeDeg", deg);
  }

  // The H-shifter gate: each gear position is a button HELD while the stick sits in that gate. No gear
  // button held == the stick is in the middle == Neutral (0). Reverse is its own gate button.
  _gate(gp) {
    const s = this.cfg.shifter;
    if (gp.buttons[s.reverse]?.pressed) return -1;
    for (let i = 0; i < s.gears.length; i++) {
      if (gp.buttons[s.gears[i]]?.pressed) return i + 1;
    }
    return 0; // middle -> neutral
  }

  sample() {
    const gp = firstWheel();
    if (!gp) return neutralState();
    const c = this.cfg;
    const on = (i) => !!gp.buttons[i]?.pressed;
    const pedal = (p) => normalizePedal(gp.axes[p.axis] ?? p.rest, p);

    // The wheel's TRUE physical angle in steering-wheel degrees: axis (-1..1 across its full physical
    // rotation) * half its lock-to-lock range. Car-independent -- the car clamps this to its own lock, so
    // one wheel range works across every car. Set wheelRangeDeg to match your Logitech G HUB rotation.
    const frac = shapeSteer(gp.axes[c.steerAxis] ?? 0, { deadzone: c.steerDeadzone, expo: c.steerExpo });
    return {
      throttle: pedal(c.pedals.throttle),
      brake: pedal(c.pedals.brake),
      steerDeg: frac * (c.wheelRangeDeg / 2),
      clutch: pedal(c.pedals.clutch),
      ebrake: on(c.buttons.ebrake) ? 1 : 0,
      shiftUp: on(c.paddles.up),
      shiftDown: on(c.paddles.down),
      gear: this._gate(gp),
      reset: on(c.buttons.reset),
    };
  }

  deactivate() {}
}
