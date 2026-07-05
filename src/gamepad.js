// Shared standard-mapping gamepad -> game controls. BOTH the /controller debug page and the live game
// input (src/controllers/gamepad.js) read from here, so the bindings you confirm on /controller are
// exactly what drives the car -- they can never drift apart.
//
// Indices are the W3C "standard gamepad" layout (PS5 DualSense, Xbox, ... all report the same here).

const STICK_DEADZONE = 0.08; // ignore tiny left-stick noise around centre

// The first connected gamepad (or null). Browsers expose pads only after they've sent input.
export function firstGamepad() {
  const pads = navigator.getGamepads ? navigator.getGamepads() : [];
  for (const p of pads) if (p && p.connected) return p;
  return null;
}

// A racing wheel reports through the same Gamepad API but with a device-specific id. Match the common
// Logitech wheels so the controller manager can route a wheel to the G29 module and a pad to the
// standard module. (Extend the pattern for other wheels -- Fanatec / Thrustmaster -- as needed.)
const WHEEL_ID = /G29|G920|G923|G27|G25|Driving Force|Logitech.*(Wheel|Racing)|Fanatec|Thrustmaster/i;
export function isWheel(gp) { return !!gp && WHEEL_ID.test(gp.id || ""); }

// First connected NON-wheel pad (for the standard-gamepad module).
export function firstPad() {
  const pads = navigator.getGamepads ? navigator.getGamepads() : [];
  for (const p of pads) if (p && p.connected && !isWheel(p)) return p;
  return null;
}

// First connected wheel (for the G29 module).
export function firstWheel() {
  const pads = navigator.getGamepads ? navigator.getGamepads() : [];
  for (const p of pads) if (p && p.connected && isWheel(p)) return p;
  return null;
}

// Normalised controls from a standard-mapping pad (null if no pad). throttle/brake/steer are analog
// (0..1, 0..1, -1..1); the rest are booleans -- a button is either held or not.
export function readGamepad(gp) {
  if (!gp) return null;
  const btn = (i) => gp.buttons[i] || { value: 0, pressed: false };
  const axis = (i) => (typeof gp.axes[i] === "number" ? gp.axes[i] : 0);
  const lx = axis(0);
  return {
    throttle: btn(7).value,                          // R2 trigger
    brake: btn(6).value,                             // L2 trigger
    steer: Math.abs(lx) < STICK_DEADZONE ? 0 : lx,   // left stick X (- left, + right)
    ebrake: btn(0).pressed,                          // Cross  -> handbrake
    clutch: btn(11).pressed,                         // R3 (right stick click)
    shiftUp: btn(5).pressed,                         // R1
    shiftDown: btn(4).pressed,                        // L1
    reset: btn(3).pressed,                           // Triangle
  };
}

// Any input at all? Used to wake the UI (hide the start hint) on the first controller touch.
export function anyGamepadInput(gp) {
  if (!gp) return false;
  for (const b of gp.buttons) if (b && b.pressed) return true;
  for (const a of gp.axes) if (Math.abs(a) > 0.5) return true;
  return false;
}

// Labels for the /controller mapping panel -- keyed to readGamepad() so the panel always matches the
// real bindings. kind: "uni" = 0..1 bar, "bi" = centre-zero bar, "bool" = on/off.
export const MAPPING = [
  { key: "throttle", name: "Throttle", src: "R2 trigger", kind: "uni" },
  { key: "brake", name: "Brake", src: "L2 trigger", kind: "uni" },
  { key: "steer", name: "Steer", src: "Left stick X", kind: "bi" },
  { key: "ebrake", name: "Handbrake", src: "Cross ✕", kind: "bool" },
  { key: "shiftUp", name: "Shift up", src: "R1", kind: "bool" },
  { key: "shiftDown", name: "Shift down", src: "L1", kind: "bool" },
  { key: "clutch", name: "Clutch", src: "R3 (stick click)", kind: "bool" },
  { key: "reset", name: "Reset", src: "Triangle △", kind: "bool" },
];
