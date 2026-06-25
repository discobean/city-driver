// Keyboard input -> normalized control values for the vehicle.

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

  // Returns { throttle, brake, steer, ebrake, reset }
  sample() {
    const up = this.has("KeyW", "ArrowUp");
    const down = this.has("KeyS", "ArrowDown");
    const left = this.has("KeyA", "ArrowLeft");
    const right = this.has("KeyD", "ArrowRight");
    const ebrake = this.has("Space");
    const clutch = this.has("KeyC");
    const reset = this.has("KeyR");

    return {
      throttle: up ? 1 : 0,
      brake: down ? 1 : 0,
      steer: (right ? 1 : 0) - (left ? 1 : 0),
      ebrake: ebrake ? 1 : 0,
      clutch: clutch ? 1 : 0,
      shiftUp: this.has("KeyE"), // held -> keep trying to engage the next gear up
      shiftDown: this.has("KeyQ"),
      reset,
    };
  }
}
