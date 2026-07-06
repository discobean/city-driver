// User-mapped controller. It's the standard pad module's sibling, but instead of fixed W3C indices it
// reads a mapping the user built in the wizard (see ./wizard.js): every control binds to ONE source --
// a pad axis, a pad button, or a keyboard key. That's the whole point of the device, so it can mix a
// keyboard handbrake with pad pedals, or be 100% keyboard, etc.
//
// The two coercion rules the user asked for live here and nowhere else:
//   * an ANALOG control (throttle/brake/steer) reading a DIGITAL source is a clean 1/0 -- and, crucially,
//     with NO keyboard "hand model" ramp: the value is instantaneous, the vehicle's own rack/actuator
//     rates do the smoothing (same split as every other device: mapping here, mechanism in the vehicle).
//   * a DIGITAL control (handbrake/clutch/shift/reset/gate) reading an ANALOG source trips at >0.5.
//
// Because a keyboard key can be bound while the (separate) keyboard device isn't the active one, this
// module keeps its OWN pressed-key set -- it can't lean on KeyboardController.

import { CONTROLLER_DEFAULTS, loadCustom, neutralState } from "./defaults.js";
import { firstPad } from "../gamepad.js";
import { clamp } from "../utils.js";

export class CustomController {
  constructor(cfg = loadCustom()) {
    this.id = "custom";
    this.cfg = cfg || CONTROLLER_DEFAULTS.custom;
    this.keys = new Set();        // own key state (the keyboard device may not be active)
    this._gear = null;            // latched H-gate selection (null until first gate press)
    this._heldGate = new Set();   // gate bindings held last frame, for rising-edge latching

    window.addEventListener("keydown", (e) => this.keys.add(e.code));
    window.addEventListener("keyup", (e) => this.keys.delete(e.code));
    window.addEventListener("blur", () => this.keys.clear());
  }

  // Re-read the saved mapping (called after the wizard writes a new one).
  reload() { this.cfg = loadCustom(); this._gear = null; this._heldGate.clear(); }

  // A mapping that binds any pad axis/button needs a pad present; a pure-keyboard mapping is always
  // "connected". Unmapped == not connected, so it never wins auto-fallback before it's set up.
  isConnected() {
    if (!this._hasAnyBinding()) return false;
    return this._needsPad() ? !!firstPad() : true;
  }
  get deviceName() {
    if (!this._hasAnyBinding()) return "not configured";
    return this._needsPad() ? (firstPad()?.id || "waiting for pad…") : "Keyboard mapping";
  }

  sample(_dt, carHalfDeg = 0) {
    const c = this.cfg.controls;
    if (!c) return neutralState();
    const gp = firstPad();
    const held = (code) => this.keys.has(code);

    this._latchGears(gp, held);
    return {
      throttle: this._analog(c.throttle, gp, held),
      brake: this._analog(c.brake, gp, held),
      steerDeg: this._steerFrac(c.steer, gp, held) * carHalfDeg,
      clutch: this._digital(c.clutch, gp, held) ? 1 : 0,
      ebrake: this._digital(c.ebrake, gp, held) ? 1 : 0,
      shiftUp: this._digital(c.shiftUp, gp, held),
      shiftDown: this._digital(c.shiftDown, gp, held),
      gear: this._gear,
      reset: this._digital(c.reset, gp, held),
    };
  }

  deactivate() {} // no transient shaping to drop -- the point of this device is that there isn't any

  // ---- binding readers ----------------------------------------------------
  // 0..1 value of a binding. Digital source (key / plain button) -> 1 or 0; analog axis -> calibrated.
  _analog(b, gp, held) {
    if (!b) return 0;
    if (b.src === "key") return held(b.code) ? 1 : 0;
    if (!gp) return 0;
    if (b.src === "button") return clamp(gp.buttons[b.index]?.value ?? 0, 0, 1);
    if (b.src === "axis") {
      const raw = gp.axes[b.index] ?? b.lo ?? 0;
      const lo = b.lo ?? 0, hi = b.hi ?? 1;
      if (hi === lo) return 0;
      return clamp((raw - lo) / (hi - lo), 0, 1);
    }
    return 0;
  }
  // Boolean of a binding. Analog source trips at >0.5 so a pedal can act as a clutch switch etc.
  _digital(b, gp, held) {
    if (!b) return false;
    if (b.src === "key") return held(b.code);
    if (!gp) return false;
    if (b.src === "button") return !!gp.buttons[b.index]?.pressed;
    if (b.src === "axis") return this._analog(b, gp, held) > 0.5;
    return false;
  }
  // Steering fraction -1..1. Either one calibrated axis (left/right raw endpoints) or a digital
  // left/right pair -> {-1,0,1}. No expo, no deadzone tweaks: the wizard captured the real endpoints,
  // and a keyboard pair is deliberately a raw 1/0 the way the user asked.
  _steerFrac(s, gp, held) {
    if (!s) return 0;
    if (s.kind === "axis") {
      if (!gp) return 0;
      const raw = gp.axes[s.index] ?? 0;
      if (s.right === s.left) return 0;
      return clamp(((raw - s.left) / (s.right - s.left)) * 2 - 1, -1, 1);
    }
    // keys / buttons pair
    const l = this._digital(s.left, gp, held) ? 1 : 0;
    const r = this._digital(s.right, gp, held) ? 1 : 0;
    return r - l;
  }

  // Latch the H-gate on the rising edge of any gate binding (a button box has no gate that "stays put",
  // so like the keyboard we remember the last selection). Neutral -> 0, reverse -> -1, forward[i] -> i+1.
  _latchGears(gp, held) {
    const g = this.cfg.gears;
    if (!g) { this._gear = null; return; }
    const edge = (b, gearVal) => {
      if (!b) return;
      const on = this._digital(b, gp, held);
      const id = keyOf(b);
      const was = this._heldGate.has(id);
      if (on && !was) this._gear = gearVal;
      if (on) this._heldGate.add(id); else this._heldGate.delete(id);
    };
    (g.forward || []).forEach((b, i) => edge(b, i + 1));
    edge(g.reverse, -1);
    edge(g.neutral, 0);
  }

  // ---- introspection ------------------------------------------------------
  _hasAnyBinding() {
    const c = this.cfg.controls || {};
    return Object.values(c).some((b) => b != null);
  }
  _needsPad() {
    const c = this.cfg.controls || {};
    const usesPad = (b) => {
      if (!b) return false;
      if (b.src === "button" || b.src === "axis") return true;
      if (b.kind === "axis") return true;                 // steer axis
      if (b.kind === "keys") return usesPad(b.left) || usesPad(b.right);
      return false;
    };
    if (Object.values(c).some(usesPad)) return true;
    const g = this.cfg.gears;
    if (g) return [...(g.forward || []), g.reverse, g.neutral].some(usesPad);
    return false;
  }
}

// Stable identity for a binding (rising-edge bookkeeping only -- order-independent within a record).
function keyOf(b) { return `${b.src || b.kind}:${b.index ?? b.code ?? ""}`; }
