// Keyboard controller module. Owns the raw key state (moved out of the old src/input.js) and turns it
// into the normalized driver-intent state. A keyboard is a DIGITAL device, so its job is to model the
// analog that the hardware lacks: a "hand model" ramps the steer command toward full lock (the tunable
// the user thinks of as keyboard "steer speed"), and a matching "foot model" rolls the throttle and
// brake on and off. The clutch/handbrake get their progressive feel from the vehicle's actuator-rate
// limits instead. It also exposes absolute gear selections on the number
// row; Q/E remain relative shift requests that every multi-speed gearbox may interpret.

import { CONTROLLER_DEFAULTS } from "./defaults.js";
import { approach } from "../utils.js";

const NO_SCROLL = new Set(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", " ", "Space"]);

export class KeyboardController {
  constructor(cfg = CONTROLLER_DEFAULTS.keyboard) {
    this.id = "keyboard";
    this.cfg = cfg;
    this.keys = new Set();
    this._steer = 0;    // ramped steer command (-1..1)
    this._throttle = 0; // ramped throttle command (0..1) -- the "foot model" (see cfg.throttleRate)
    this._brake = 0;    // ramped brake command (0..1) -- same foot model (see cfg.brakeRate)
    this.onShift = null;
    this.onInput = null; // fired on the first keydown (manager wires the UI wake to it)

    window.addEventListener("keydown", (e) => this._onKey(e, true));
    window.addEventListener("keyup", (e) => this._onKey(e, false));
    // Drop all keys if the window loses focus so the car doesn't run away.
    window.addEventListener("blur", () => this.keys.clear());
  }

  // The keyboard is always available.
  isConnected() { return true; }
  get deviceName() { return "Keyboard"; }

  _onKey(e, down) {
    if (down && NO_SCROLL.has(e.key)) e.preventDefault();
    if (down) {
      const fresh = !this.keys.has(e.code);
      this.keys.add(e.code);
      if (fresh && !e.repeat) this._selectGear(e.code);
      if (this.onInput) this.onInput();
    } else {
      this.keys.delete(e.code);
    }
  }

  _has(codes) { return codes.some((c) => this.keys.has(c)); }

  // A number-row press is an absolute selection event, rather than persistent gate state. This lets
  // Q/E move away and a later press of the same number select it again cleanly.
  _selectGear(code) {
    const c = this.cfg;
    const fwd = c.gateForward.indexOf(code);
    if (fwd >= 0) this.onShift?.({ gear: fwd + 1 });
    else if (c.gateNeutral.includes(code)) this.onShift?.({ gear: 0 });
    else if (c.gateReverse.includes(code)) this.onShift?.({ gear: -1 });
    else if (c.keys.shiftUp.includes(code)) this.onShift?.({ shiftUp: true });
    else if (c.keys.shiftDown.includes(code)) this.onShift?.({ shiftDown: true });
  }

  // carHalfDeg = the car's steering-wheel degrees at full lock (fed by the manager). A keyboard is a
  // RELATIVE device, so full deflection means "full lock for whatever car this is".
  sample(dt, carHalfDeg = 0) {
    const k = this.cfg.keys;
    const dir = (this._has(k.right) ? 1 : 0) - (this._has(k.left) ? 1 : 0);
    // Hand model: ramp the steer COMMAND (a -1..1 fraction of lock) toward the pressed direction; recentre
    // a touch quicker. Then express it as degrees of THIS car's lock for the physics.
    const rate = (dir === 0 ? this.cfg.steerReturn : this.cfg.steerRate) * Math.max(0, dt);
    this._steer = approach(this._steer, dir, rate);
    // Foot model: ramp the throttle COMMAND toward held (1) / released (0). Lifting is quicker than
    // rolling on (throttleReturn > throttleRate) so a keyboard can still breathe the pedal off a corner.
    const tTarget = this._has(k.throttle) ? 1 : 0;
    const tRate = (tTarget === 0 ? this.cfg.throttleReturn : this.cfg.throttleRate) * Math.max(0, dt);
    this._throttle = approach(this._throttle, tTarget, tRate);
    // ...and the brake the same way -- a shade quicker so an emergency stab lands promptly while still
    // leaving room to modulate (threshold braking) rather than snapping straight to a lock-up.
    const bTarget = this._has(k.brake) ? 1 : 0;
    const bRate = (bTarget === 0 ? this.cfg.brakeReturn : this.cfg.brakeRate) * Math.max(0, dt);
    this._brake = approach(this._brake, bTarget, bRate);
    return {
      throttle: this._throttle,
      brake: this._brake,
      steerDeg: this._steer * carHalfDeg,
      clutch: this._has(k.clutch) ? 1 : 0,
      ebrake: this._has(k.ebrake) ? 1 : 0,
      shiftUp: this._has(k.shiftUp),
      shiftDown: this._has(k.shiftDown),
      gear: null,
      reset: this._has(k.reset),
    };
  }

  // Drop transient shaping when we hand off / stop being the active device.
  deactivate() { this._steer = 0; this._throttle = 0; this._brake = 0; }
}
