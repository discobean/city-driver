// Standard-mapping gamepad controller (PS5 DualSense, Xbox, ...). An analog device: the sticks and
// triggers pass straight through with a small deadzone + steer expo for fine control near centre.
// Button/axis indices come from the `gamepad` profile (W3C standard mapping). It exports sequential
// up/down paddles (L1/R1) but NO H-gate -- a pad honestly can't drive a full manual, which is the
// intended separation of concerns (the full manual only listens to the H-gate).

import { CONTROLLER_DEFAULTS, shapeSteer, neutralState } from "./defaults.js";
import { firstPad } from "../gamepad.js";

export class GamepadController {
  constructor(cfg = CONTROLLER_DEFAULTS.gamepad) {
    this.id = "gamepad";
    this.cfg = cfg;
  }

  isConnected() { return !!firstPad(); }
  get deviceName() { return firstPad()?.id || null; }

  // carHalfDeg = the car's steering-wheel degrees at full lock (fed by the manager). A stick is a RELATIVE
  // device, so full deflection means "full lock for whatever car this is".
  sample(_dt, carHalfDeg = 0) {
    const gp = firstPad();
    if (!gp) return neutralState();
    const b = this.cfg.buttons;
    const val = (i) => gp.buttons[i]?.value ?? 0;
    const on = (i) => !!gp.buttons[i]?.pressed;
    const dz = (v) => (v < this.cfg.triggerDeadzone ? 0 : v);

    const lx = gp.axes[this.cfg.steerAxis] ?? 0;
    const frac = shapeSteer(lx, { deadzone: this.cfg.steerDeadzone, expo: this.cfg.steerExpo });
    return {
      throttle: dz(val(b.throttle)),
      brake: dz(val(b.brake)),
      steerDeg: frac * carHalfDeg,
      clutch: on(b.clutch) ? 1 : 0,
      ebrake: on(b.ebrake) ? 1 : 0,
      shiftUp: on(b.shiftUp),
      shiftDown: on(b.shiftDown),
      gear: null,
      reset: on(b.reset),
    };
  }

  deactivate() {}
}
