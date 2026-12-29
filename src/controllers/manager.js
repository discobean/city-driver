// The module ON TOP of the controllers: it holds one instance of each device module, tracks which one
// is active, and hands the game a single normalized driver-intent state each frame. The game listens
// only to this -- adding a new device is adding a module here, nothing in the physics changes.
//
// Selection is EXCLUSIVE (one driving device at a time) and persisted. In "auto" it prefers a wheel,
// then a pad, then the keyboard; a specific pick is honored while that device is connected and falls
// back to the keyboard if it unplugs. The manager also owns the "first input wakes the UI" behaviour
// for every device (keyboard keydown or the first pad/wheel touch).

import { KeyboardController } from "./keyboard.js";
import { GamepadController } from "./gamepad.js";
import { WheelController } from "./wheel.js";
import { CustomController } from "./custom.js";
import { PROFILES, neutralState } from "./defaults.js";
import { firstWheel, firstPad, anyGamepadInput } from "../gamepad.js";

const KEY = "cd_controller"; // persisted selection: "auto" | "keyboard" | "gamepad" | "g29" | "custom"

export class ControllerManager {
  constructor() {
    this.keyboard = new KeyboardController();
    this.gamepad = new GamepadController();
    this.wheel = new WheelController();
    this.custom = new CustomController();
    this.byId = { keyboard: this.keyboard, gamepad: this.gamepad, g29: this.wheel, custom: this.custom };

    this.selectedId = "auto";
    this._carHalfDeg = 0; // car's full-lock steering-wheel degrees (set by setSteeringReference each frame)
    try { const s = localStorage.getItem(KEY); if (s) this.selectedId = s; } catch {}

    this.onFirstInput = null; // wired by main.js to hide the help overlay + start audio
    this._listeners = [];     // UI subscribers, re-run on connect/disconnect/select
    this._firstFired = false;
    this.keyboard.onInput = () => this._fireFirst();

    this._shifts = [];
    this._lastShift = null;
    this._source = null;
    this._paddles = new Map(); // remember held buttons across device switches
    for (const device of [this.keyboard, this.custom]) {
      device.onShift = request => {
        if (device === this._activeSource()) this._shifts.push(request);
      };
    }
    window.addEventListener("blur", () => this.discardShifts());

    window.addEventListener("gamepadconnected", () => { this._fireFirst(); this._notify(); });
    window.addEventListener("gamepaddisconnected", () => this._notify());
  }

  // Subscribe to device-list / selection changes (returns an unsubscribe fn).
  subscribe(fn) {
    this._listeners.push(fn);
    return () => { this._listeners = this._listeners.filter((f) => f !== fn); };
  }
  _notify() { for (const fn of this._listeners) fn(); }

  _fireFirst() {
    if (this._firstFired || !this.onFirstInput) return;
    this._firstFired = true;
    this.onFirstInput();
  }

  // Which device actually drives right now.
  get activeId() {
    if (this.selectedId !== "auto") {
      return this.byId[this.selectedId]?.isConnected() ? this.selectedId : "keyboard";
    }
    if (this.wheel.isConnected()) return "g29";       // auto: wheel > pad > keyboard
    if (this.gamepad.isConnected()) return "gamepad";
    return "keyboard";
  }

  get active() { return this.byId[this.activeId]; }

  // The car's steering-wheel angle at full lock, in degrees (maxSteer road-wheel rad * ratio). RELATIVE
  // devices (keyboard, stick) scale their -1..1 by this so full deflection = full lock for THIS car; a
  // real wheel ignores it (it reports absolute physical degrees and the car clamps). Refresh on car/tune
  // change -- main.js calls it every frame.
  setSteeringReference(maxSteerRad, steeringRatio) {
    this._carHalfDeg = (maxSteerRad * 180) / Math.PI * steeringRatio;
  }

  select(id) {
    this.discardShifts();
    this.selectedId = id;
    try { localStorage.setItem(KEY, id); } catch {}
    for (const c of Object.values(this.byId)) c.deactivate?.(); // drop transient shaping on hand-off
    this._notify();
  }

  // Selection can also change implicitly on hot-plug or fallback.
  _activeSource() {
    const device = this.active;
    if (device !== this._source) {
      this.discardShifts();
      this._source = device;
    }
    return device;
  }

  discardShifts() {
    this._shifts.length = 0;
  }

  // One normalized driver-intent state for the frame (see ./defaults.js neutralState for the shape).
  sample(dt, frozen = false) {
    // Wake the UI on the first pad/wheel touch too (keyboard wakes via its own keydown hook).
    if (!this._firstFired) {
      const gp = firstWheel() || firstPad();
      if (anyGamepadInput(gp)) this._fireFirst();
    }
    const device = this._activeSource();
    const frame = device.sample(dt, this._carHalfDeg) || neutralState();
    if (device === this.wheel || device === this.gamepad) {
      const previous = this._paddles.get(device);
      for (const key of ["shiftUp", "shiftDown"]) {
        if (frame[key] && !previous?.[key]) this._shifts.push({ [key]: true });
      }
      this._paddles.set(device, frame);
    }
    if (frozen || frame.reset) this.discardShifts();
    return frame;
  }

  // Sample pedals and steering once per display frame. Only a physics tick
  // consumes an event. The wheel's physical H-gate stays a continuous state.
  forStep(frame) {
    const next = this._shifts[0];
    const last = this._lastShift;
    // Transmissions detect rising edges. Separate identical consecutive
    // presses with a released tick so the second one is observable.
    const repeat = next && last && ((next.shiftUp && last.shiftUp) ||
      (next.shiftDown && last.shiftDown) || (next.gear != null && next.gear === last.gear));
    this._lastShift = repeat ? null : this._shifts.shift();
    return { ...frame, shiftUp: false, shiftDown: false, ...this._lastShift };
  }

  // Snapshot for the in-game panel + /controller page.
  list() {
    return PROFILES.map((p) => {
      const c = this.byId[p.id];
      return {
        ...p,
        connected: c.isConnected(),
        deviceName: c.deviceName,
        active: this.activeId === p.id,
        selected: this.selectedId === p.id,
      };
    });
  }
}
