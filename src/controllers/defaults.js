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
    description: "WASD / arrows to drive. Digital keys are shaped into analog steering and throttle. " +
      "Number row selects H-gate positions (1-6, 0 = N, reverse key); Q/E also step through manual gears for convenience.",
  },
  {
    id: "gamepad",
    label: "PS5 Controller",
    icon: "🎮",
    description: "DualSense / Xbox / any standard-mapping pad. Analog triggers + left stick, " +
      "L1/R1 relative shifting works with sequential and full-manual gearboxes.",
  },
  {
    id: "g29",
    label: "G29 Wheel",
    icon: "🏎️",
    description: "Logitech G29 wheel + pedals + H-shifter. True analog steering and pedals, an " +
      "absolute H-pattern gate, and paddles. Confirm the axis/button indices on the /controller page.",
  },
  {
    id: "custom",
    label: "Custom Controller",
    icon: "🛠️",
    description: "Map every control yourself with the wizard — any pad axis/button OR keyboard key per " +
      "control. Digital keys stay a clean 1/0 (no steer ramp). Add an H-gate for a full manual too.",
  },
];

export const CONTROLLER_DEFAULTS = {
  // ---- Keyboard -----------------------------------------------------------
  // A digital device: the module models the missing "hands" (steer ramp) and pedals read 1 while held
  // -- the vehicle's actuator rate limits do the rest. Tune the feel here, per-device.
  keyboard: {
    steerRate: 3.2,     // how fast the steer COMMAND ramps toward full lock while a key is held (1/s)
    steerReturn: 4.5,   // how fast it recentres when you let go (1/s) -- a touch quicker than turn-in
    // Foot model: a keyboard throttle key is on/off, so ramp the throttle COMMAND the way a driver rolls
    // onto/off the pedal. A touch faster than the vehicle's clutch actuator (3/s), and quicker still to
    // lift so you can breathe the throttle mid-corner. Analog devices (wheel/pad) pass their real pedal
    // through untouched -- this shaping is the keyboard's alone.
    throttleRate: 5.0,   // roll-on: how fast throttle ramps up while the key is held (1/s)
    throttleReturn: 7.0, // lift-off: how fast it falls back to 0 when released (1/s) -- quicker than roll-on
    // Brake foot model, same idea. A shade quicker than throttle: an emergency stab wants to land
    // promptly, but still ramps so you can modulate (threshold braking) instead of snapping to a lock-up.
    brakeRate: 6.0,      // press: how fast brake ramps up while the key is held (1/s)
    brakeReturn: 8.0,    // release: how fast it falls back to 0 when released (1/s) -- quicker than press
    // Key bindings (KeyboardEvent.code). Steering/pedals are held; H-gate keys are momentary absolute
    // selections because a keyboard has no physical lever whose position can be reported continuously.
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
    // Wheel paddles provide relative shift intent; the H-shifter still provides absolute selection.
    paddles: { up: 4, down: 5 },
    // Wheel face buttons.
    buttons: { ebrake: 0, reset: 3 }, // triangle
  },

  // ---- Custom (user-mapped via the wizard) --------------------------------
  // The ONLY device whose mapping the user builds by hand. Each control binds to ONE source: a pad
  // axis, a pad button, or a keyboard key -- captured live in the wizard (see ./wizard.js). A binding
  // is a small tagged record read by ./custom.js; the shape is:
  //   { src: "key",    code: "KeyW" }                         -- digital 1/0
  //   { src: "button", index: 7 }                             -- pad button (analog .value or pressed)
  //   { src: "axis",   index: 2, lo: 1, hi: -1 }              -- pad axis, calibrated rest->full
  // Analog controls read a digital source as 1/0; digital controls read an analog source as (>0.5).
  // `steer` is bidirectional: either one calibrated axis, or a left/right pair of digital bindings.
  // Everything is null until mapped, and the whole object is persisted verbatim under "cd_custom".
  custom: {
    controls: {
      throttle: null,  // analog 0..1
      brake: null,     // analog 0..1
      steer: null,     // { kind:"axis", index, left, right } OR { kind:"keys", left, right }
      ebrake: null,    // digital
      clutch: null,    // digital
      shiftUp: null,   // digital (momentary paddle)
      shiftDown: null, // digital (momentary paddle)
      reset: null,     // digital
    },
    // Optional H-gate for a full manual. null == not configured (paddles-only, like the pad).
    // forward[i] selects gear i+1; reverse -> -1; neutral -> 0. Each entry is a digital binding.
    gears: null, // { forward: [b1, b2, ...], reverse: b|null, neutral: b|null }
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

// ---- Custom-controller mapping persistence -------------------------------------------------------
// Unlike the wheel (a couple of tuned scalars), the custom device is ENTIRELY user-built, so the whole
// mapping is stored as one blob and loaded back merged over the empty template above. saveCustom takes
// the complete mapping object the wizard assembled; clearCustom wipes it (the panel's "reset" path).
const CUSTOM_KEY = "cd_custom";
export function loadCustom() {
  try {
    const saved = JSON.parse(localStorage.getItem(CUSTOM_KEY) || "null");
    if (!saved) return structuredCloneMap(CONTROLLER_DEFAULTS.custom);
    return {
      controls: { ...CONTROLLER_DEFAULTS.custom.controls, ...(saved.controls || {}) },
      gears: saved.gears || null,
    };
  } catch {
    return structuredCloneMap(CONTROLLER_DEFAULTS.custom);
  }
}
export function saveCustom(mapping) {
  try { localStorage.setItem(CUSTOM_KEY, JSON.stringify(mapping)); } catch {}
}
export function clearCustom() {
  try { localStorage.removeItem(CUSTOM_KEY); } catch {}
}
export function hasCustomMapping() {
  const m = loadCustom();
  return Object.values(m.controls).some((b) => b != null);
}
// A tiny deep copy for the template (no Date/Map/etc. inside, so JSON round-trip is exact).
function structuredCloneMap(o) { return JSON.parse(JSON.stringify(o)); }

// Human-readable label for a single binding record -- shared by the panel summary and the wizard.
export function describeBinding(b) {
  if (!b) return "—";
  if (b.src === "key") return keyLabel(b.code);
  if (b.src === "button") return `Btn ${b.index}`;
  if (b.src === "axis") return `Axis ${b.index}`;
  if (b.kind === "axis") return `Axis ${b.index}`;
  if (b.kind === "keys") return `${describeBinding(b.left)} / ${describeBinding(b.right)}`;
  return "?";
}
// KeyboardEvent.code -> a short friendly label (KeyW -> "W", ArrowLeft -> "←", Space -> "Space").
export function keyLabel(code) {
  if (!code) return "—";
  if (code.startsWith("Key")) return code.slice(3);
  if (code.startsWith("Digit")) return code.slice(5);
  if (code.startsWith("Arrow")) return { ArrowUp: "↑", ArrowDown: "↓", ArrowLeft: "←", ArrowRight: "→" }[code];
  return code;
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
      ["Throttle ramp", `${d.throttleRate}/s roll-on · ${d.throttleReturn}/s lift`],
      ["Brake ramp", `${d.brakeRate}/s press · ${d.brakeReturn}/s release`],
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
  if (id === "custom") {
    const m = loadCustom();
    const c = m.controls;
    const steer = c.steer
      ? (c.steer.kind === "axis" ? `axis ${c.steer.index}` : describeBinding(c.steer))
      : "not mapped";
    const gears = m.gears
      ? `${(m.gears.forward || []).length} fwd` +
        (m.gears.reverse ? " · R" : "") + (m.gears.neutral ? " · N" : "")
      : "none (paddles only)";
    return [
      ["Throttle / Brake", `${describeBinding(c.throttle)}  /  ${describeBinding(c.brake)}`],
      ["Steer", steer],
      ["Handbrake / Clutch", `${describeBinding(c.ebrake)}  /  ${describeBinding(c.clutch)}`],
      ["Paddles (up / down)", `${describeBinding(c.shiftUp)} / ${describeBinding(c.shiftDown)}`],
      ["Reset", describeBinding(c.reset)],
      ["H-gate", gears],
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
