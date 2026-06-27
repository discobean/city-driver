// Keyboard + gamepad input -> normalized control values for the vehicle.

import { firstGamepad, readGamepad, anyGamepadInput } from "./gamepad.js";

export class Input {
  constructor() {
    this.keys = new Set();
    this.onFirstKey = null;
    this._firstKeyFired = false;

    window.addEventListener("keydown", (e) => {
      // Avoid the page scrolling on arrows / space.
      if (
        [
          "ArrowUp",
          "ArrowDown",
          "ArrowLeft",
          "ArrowRight",
          " ",
          "Space",
        ].includes(e.key)
      ) {
        e.preventDefault();
      }
      this.keys.add(e.code);
      if (!this._firstKeyFired && this.onFirstKey) {
        this._firstKeyFired = true;
        this.onFirstKey();
      }
    });

    window.addEventListener("keyup", (e) => this.keys.delete(e.code));
    // Drop all keys if the window loses focus so the car doesn't run away.
    window.addEventListener("blur", () => this.keys.clear());
  }

  has(...codes) {
    return codes.some((c) => this.keys.has(c));
  }

  // Returns { throttle, brake, steer, ebrake, clutch, shiftUp, shiftDown, reset }, blending the keyboard
  // with a connected controller (see gamepad.js for the mapping).
  sample() {
    const up = this.has("KeyW", "ArrowUp");
    const down = this.has("KeyS", "ArrowDown");
    const left = this.has("KeyA", "ArrowLeft");
    const right = this.has("KeyD", "ArrowRight");
    const kb = {
      throttle: up ? 1 : 0,
      brake: down ? 1 : 0,
      steer: (right ? 1 : 0) - (left ? 1 : 0),
      ebrake: this.has("Space"),
      clutch: this.has("KeyC"),
      shiftUp: this.has("KeyE"), // held -> keep trying to engage the next gear up
      shiftDown: this.has("KeyQ"),
      reset: this.has("KeyR"),
    };

    const pad = firstGamepad();
    // The first controller touch wakes the UI too, so a controller-only player isn't stuck on the hint.
    if (!this._firstKeyFired && this.onFirstKey && anyGamepadInput(pad)) {
      this._firstKeyFired = true;
      this.onFirstKey();
    }
    const gp = readGamepad(pad);
    if (!gp) {
      return { ...kb, ebrake: kb.ebrake ? 1 : 0, clutch: kb.clutch ? 1 : 0 };
    }
    // Blend: the analog triggers/stick take over where used; either source can hold a button. So you can
    // mix the two and neither cancels the other.
    return {
      throttle: Math.max(kb.throttle, gp.throttle),
      brake: Math.max(kb.brake, gp.brake),
      steer: Math.max(-1, Math.min(1, kb.steer + gp.steer)),
      ebrake: kb.ebrake || gp.ebrake ? 1 : 0,
      clutch: kb.clutch || gp.clutch ? 1 : 0,
      shiftUp: kb.shiftUp || gp.shiftUp,
      shiftDown: kb.shiftDown || gp.shiftDown,
      reset: kb.reset || gp.reset,
    };
  }
}
