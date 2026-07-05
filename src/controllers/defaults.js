// Per-device DEFAULT profiles -- the "defaults at the top" so each controller knows how it maps its
// raw hardware onto the normalized driver-intent state (see ./manager.js for the shape). One entry
// per device; the modules read these, and the /controller debug page + in-game panel render them.
//
// Everything here is DEVICE mapping (which axis/button, deadzones, sensitivity). The physical
// mechanism limits (steering-rack rate, clutch/handbrake actuator rate) live in the vehicle, shared
// by every device -- see src/vehicle.js. Keep that split: mapping here, mechanism there.

// Device metadata for the UI (order = display order). `id` keys into CONTROLLER_DEFAULTS.
export const PROFILES = [
  {
    id: "keyboard",
    label: "Keyboard",
    icon: "⌨️",
    description: "WASD / arrows to drive. Digital keys are shaped into analog steering. " +
      "Number row is an H-gate (1-6, 0 = N, reverse key) so you can drive a full manual; Q/E paddle-shift the rest.",
  },
  {
    id: "gamepad",
    label: "PS5 Controller",
    icon: "🎮",
    description: "DualSense / Xbox / any standard-mapping pad. Analog triggers + left stick, " +
      "L1/R1 sequential paddles. No H-gate, so it can't drive a full manual (that's intentional).",
  },
  {
    id: "g29",
    label: "G29 Wheel",
    icon: "🏎️",
    description: "Logitech G29 wheel + pedals + H-shifter. True analog steering and pedals, an " +
      "absolute H-pattern gate, and paddles. Confirm the axis/button indices on the /controller page.",
  },
];

export const CONTROLLER_DEFAULTS = {
  // ---- Keyboard -----------------------------------------------------------
  // A digital device: the module models the missing "hands" (steer ramp) and pedals read 1 while held
  // -- the vehicle's actuator rate limits do the rest. Tune the feel here, per-device.
  keyboard: {
    steerRate: 3.2,     // how fast the steer COMMAND ramps toward full lock while a key is held (1/s)
    steerReturn: 4.5,   // how fast it recentres when you let go (1/s) -- a touch quicker than turn-in
    // Key bindings (KeyboardEvent.code). Steering/pedals are held; the H-gate keys are momentary
    // presses that LATCH the selected gear (a keyboard has no physical gate).
    keys: {
      throttle: ["KeyW", "ArrowUp"],
      brake: ["KeyS", "ArrowDown"],
      left: ["KeyA", "ArrowLeft"],
      right: ["KeyD", "ArrowRight"],
      ebrake: ["Space"],
      clutch: ["KeyC"],
      shiftUp: ["KeyE"],
      shiftDown: ["KeyQ"],
      reset: ["KeyR"],
    },
    // H-gate: number row selects an absolute gear for a full-manual box (ignored by other boxes).
    // Digit0 -> neutral, Digit1..Digit6 -> forward gears, the reverse key -> R.
    gateForward: ["Digit1", "Digit2", "Digit3", "Digit4", "Digit5", "Digit6", "Digit7", "Digit8"],
    gateNeutral: ["Digit0"],
    gateReverse: ["Backquote"], // the ` / ~ key, left of 1
  },

  // ---- Standard gamepad (PS5 DualSense, Xbox, ...) -------------------------
  // Analog device: sticks/triggers pass through with a deadzone + expo for fine control near centre.
  // Button/axis indices are the W3C "standard mapping" (see src/gamepad.js readGamepad()).
  gamepad: {
    steerDeadzone: 0.08, // ignore left-stick noise around centre
    steerExpo: 0.6,      // 0 = linear, 1 = fully cubic -- softer near centre for precise small inputs
    triggerDeadzone: 0.03,
    steerAxis: 0,        // left stick X
    buttons: {
      throttle: 7,       // R2
      brake: 6,          // L2
      ebrake: 0,         // Cross / A
      clutch: 11,        // R3 (right stick click)
      shiftUp: 5,        // R1
      shiftDown: 4,      // L1
      reset: 3,          // Triangle / Y
    },
  },

  // ---- Logitech G29 (non-standard mapping) --------------------------------
  // BEST-GUESS indices for a G29 on Chrome/macOS -- they vary by OS/browser/firmware, so treat these as
  // defaults to CONFIRM on the /controller page (which shows every live axis + button). Fixing a wrong
  // index is a one-line change here.
  //
  // Pedals report as SEPARATE axes that REST at +1 and swing to -1 when floored, so each is normalized
  // by {rest, full}: norm = clamp((raw - rest) / (full - rest), 0, 1).
  g29: {
    steerAxis: 0,
    steerDeadzone: 0.0,  // a wheel has a real centre -- no deadzone needed by default
    steerExpo: 0.0,      // linear: the wheel angle IS the driver's intent
    // Physical lock-to-lock rotation the wheel is set to in Logitech G HUB. The controller maps this
    // 1:1 onto the CAR's steering-wheel travel (2 * maxSteer * steeringRatio), so turning the wheel N
    // degrees turns the in-game wheel N degrees -- and full lock lands wherever the car's ratio puts it.
    // If the car needs MORE rotation than this, you run out of lock (raise it in G HUB); if less, full
    // lock arrives before the physical stop. 900 = the G29 default.
    wheelRangeDeg: 900,
    pedals: {
      throttle: { axis: 2, rest: 1, full: -1 }, // axis rests at +1 (up), swings to -1 (floored)
      brake: { axis: 5, rest: 1, full: -1 },
      clutch: { axis: 1, rest: 1, full: -1 },
    },
    // H-shifter gate: each gear position is a button that is HELD while the stick sits in that gate.
    // No gear button held == the stick is in the middle == Neutral. gears[i] is the button for gear i+1.
    shifter: {
      gears: [12, 13, 14, 15, 16, 17], // 1st .. 6th
      reverse: 18,                       // push-down + right gate
    },
    // Wheel paddles (sequential -- used by DCT-sport / AMT, ignored by a full manual).
    paddles: { up: 5, down: 4 },
    // Wheel face buttons.
    buttons: { ebrake: 0, reset: 3 }, // triangle
  },
};

// ---- G29 calibration persistence ----------------------------------------------------------------
// The wheel's physical rotation range can't be read from the browser (no G HUB on macOS), so it's a
// user-calibrated value saved here and shared by the game + the /controller page. Only the tuned keys
// are stored; everything else falls back to the defaults above.
const G29_KEY = "cd_g29";
export function loadG29() {
  try {
    const saved = JSON.parse(localStorage.getItem(G29_KEY) || "null") || {};
    return { ...CONTROLLER_DEFAULTS.g29, ...saved };
  } catch {
    return { ...CONTROLLER_DEFAULTS.g29 };
  }
}
export function saveG29(key, value) {
  try {
    const cur = JSON.parse(localStorage.getItem(G29_KEY) || "null") || {};
    cur[key] = value;
    localStorage.setItem(G29_KEY, JSON.stringify(cur));
  } catch {}
}

// Shape a raw analog steering input: deadzone around centre, then expo for finer control near centre.
// x in [-1,1] -> [-1,1].
export function shapeSteer(x, { deadzone = 0, expo = 0, sensitivity = 1 } = {}) {
  let v = x * sensitivity;
  const s = Math.sign(v);
  const m = Math.abs(v);
  if (m <= deadzone) return 0;
  const scaled = (m - deadzone) / (1 - deadzone); // rescale so travel past the deadzone spans 0..1
  const shaped = (1 - expo) * scaled + expo * scaled * scaled * scaled;
  return Math.max(-1, Math.min(1, s * shaped));
}

// Normalize a pedal axis that rests at `rest` and bottoms at `full` -> 0 (up) .. 1 (floored).
export function normalizePedal(raw, { rest = 1, full = -1 } = {}) {
  const t = (raw - rest) / (full - rest);
  return Math.max(0, Math.min(1, t));
}

// Human-readable [label, value] rows summarising a device's default mapping -- shared by the in-game
// panel and the /controller debug page so both describe the profile the same way.
export function settingsSummary(id) {
  const d = CONTROLLER_DEFAULTS[id];
  if (id === "keyboard") {
    const k = d.keys;
    return [
      ["Steer ramp", `${d.steerRate}/s turn · ${d.steerReturn}/s centre`],
      ["Throttle / Brake", `${k.throttle.join(" ")}  /  ${k.brake.join(" ")}`],
      ["Steer (L / R)", `${k.left.join(" ")}  /  ${k.right.join(" ")}`],
      ["Handbrake / Clutch", `${k.ebrake.join(" ")}  /  ${k.clutch.join(" ")}`],
      ["Paddles (up / down)", `${k.shiftUp.join(" ")} / ${k.shiftDown.join(" ")}`],
      ["H-gate", `${d.gateForward.slice(0, 6).join(" ")} · N ${d.gateNeutral.join(" ")} · R ${d.gateReverse.join(" ")}`],
    ];
  }
  if (id === "gamepad") {
    const b = d.buttons;
    return [
      ["Steer", `axis ${d.steerAxis} · deadzone ${d.steerDeadzone} · expo ${d.steerExpo}`],
      ["Throttle / Brake", `btn ${b.throttle} (R2) / btn ${b.brake} (L2)`],
      ["Paddles (up / down)", `btn ${b.shiftUp} (R1) / btn ${b.shiftDown} (L1)`],
      ["Handbrake / Clutch", `btn ${b.ebrake} / btn ${b.clutch}`],
      ["Reset", `btn ${b.reset}`],
    ];
  }
  const p = d.pedals, sh = d.shifter; // g29
  return [
    ["Steer", `axis ${d.steerAxis} · ${loadG29().wheelRangeDeg}° range (calibrate on /controller)`],
    ["Pedals (T / B / C)", `axis ${p.throttle.axis} / ${p.brake.axis} / ${p.clutch.axis}`],
    ["H-shifter gears", `btn ${sh.gears.join(",")}`],
    ["Reverse gate", `btn ${sh.reverse}`],
    ["Paddles (up / down)", `btn ${d.paddles.up} / ${d.paddles.down}`],
    ["Handbrake / Reset", `btn ${d.buttons.ebrake} / btn ${d.buttons.reset}`],
  ];
}

// A neutral driver-intent state -- the shape every controller module returns, all inputs at rest.
// `steerDeg` is the requested STEERING-WHEEL angle in degrees (the car clamps it to its own lock).
// `gear: null` means "no H-gate selection", which every gearbox reads as "leave my gear alone".
export function neutralState() {
  return {
    throttle: 0, brake: 0, steerDeg: 0, clutch: 0, ebrake: 0,
    shiftUp: false, shiftDown: false, gear: null, reset: false,
  };
}
