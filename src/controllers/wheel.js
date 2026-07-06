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
import { G29Hid, hidSupported } from "./webhid.js";
import { WheelHelperClient } from "./wheelHelper.js";

export class WheelController {
  constructor(cfg = loadG29()) {
    this.id = "g29";
    this.cfg = cfg; // starts from the saved calibration (see defaults.js loadG29)
    this.onHidChange = null; // UI hook: fired when either output transport's state changes

    // Two output transports for commanding the wheel (reading still goes through the Gamepad API above):
    //   * WebHID  -- browser-native, works on Windows/ChromeOS, blocked on macOS (OS claims the wheel).
    //   * helper  -- optional local node-hid process (../../wheel-helper/), the macOS answer.
    // We prefer the helper when it's available and fall back to WebHID. Both speak identical bytes.
    this.hid = new G29Hid();
    this.helper = new WheelHelperClient();
    this.helper.onChange = () => {
      if (this.helper.isAvailable()) this.helper.setRange(this.cfg.wheelRangeDeg);
      this.onHidChange?.();
    };
    this.helper.setRange(this.cfg.wheelRangeDeg); // cache so it applies the instant the helper connects

    // WebHID: whenever a wheel is (re)adopted -- silent reconnect, hot-replug, native-mode re-enumeration
    // -- re-apply the saved range and refresh the UI.
    this.hid.onReopen = (up) => {
      if (up) this.hid.setRange(this.cfg.wheelRangeDeg);
      this.onHidChange?.();
    };
    // Re-open a wheel granted on a previous visit (no prompt) and push the saved range straight to it.
    this.hid.tryReconnect().then((ok) => {
      if (ok) this.hid.setRange(this.cfg.wheelRangeDeg);
      this.onHidChange?.();
    });
  }

  isConnected() { return !!firstWheel(); }
  get deviceName() { return firstWheel()?.id || null; }

  // Calibration: the wheel's physical lock-to-lock rotation (degrees). Persisted so the game picks it up
  // next load, AND commanded straight to the wheel so the physical rotation matches the on-screen wheel
  // without a Logitech G HUB round-trip. Sent on BOTH transports -- whichever owns the wheel obeys, the
  // other is a silent no-op.
  setWheelRange(deg) {
    this.cfg.wheelRangeDeg = deg;
    saveG29("wheelRangeDeg", deg);
    this.helper.setRange(deg); // preferred on macOS (caches until the helper connects)
    this.hid.setRange(deg);    // WebHID fallback (Windows / ChromeOS)
  }

  // Output plumbing for the /controller calibration UI.
  supportsHid() { return hidSupported(); }
  helperEnabled() { return this.helper.isEnabled(); }
  // Which transport is actually driving the wheel right now: "helper" | "webhid" | null.
  hidTransport() { return this.helper.isAvailable() ? "helper" : (this.hid.isConnected() ? "webhid" : null); }
  isHardwareConnected() { return this.hidTransport() !== null; }
  hardwareName() { return this.helper.isAvailable() ? this.helper.deviceName : this.hid.deviceName; }
  hidReport() { return this.hid.out; }        // WebHID detected {reportId, length}, or null
  hidError() { return this.hid.lastError; }    // last WebHID write-failure message, or null

  // Turn the local node-hid helper transport on/off (persisted). Enabling starts the auto-connect loop.
  enableHelper() { this.helper.enable(); }
  disableHelper() { this.helper.disable(); }

  // Grant the wheel over WebHID (needs a user gesture — call from a click) and apply the current range so
  // the physical lock-to-lock immediately matches the slider. Returns true on success.
  async connectHardware() {
    const ok = await this.hid.connect();
    if (ok) await this.hid.setRange(this.cfg.wheelRangeDeg);
    return ok;
  }

  // Switch a G29 stuck in compatibility mode to native mode -- via whichever transport owns the wheel.
  // The wheel re-plugs itself, then the range is re-applied. Harmless if already native (brief recalibrate).
  async forceNativeMode() {
    if (this.helper.isAvailable()) { this.helper.setNativeMode(); return true; }
    return this.hid.setNativeMode();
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
