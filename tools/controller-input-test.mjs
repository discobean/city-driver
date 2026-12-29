// Real device listeners and manager, with a DOM-free frame clock.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ControllerManager } from "../src/controllers/manager.js";

let pads;
Object.defineProperty(globalThis, "localStorage", { value: null, configurable: true });
Object.defineProperty(globalThis, "navigator", { value: { getGamepads: () => pads }, configurable: true });

function setup(id = "keyboard") {
  pads = [];
  globalThis.window = new EventTarget();
  const manager = new ControllerManager();
  const key = code => ({ src: "key", code });
  manager.custom.cfg = {
    controls: { shiftUp: key("KeyE"), shiftDown: key("KeyQ") },
    gears: { forward: [key("Digit1")] },
  };
  manager.select(id);
  return manager;
}
const keyEvent = (type, code, repeat = false) =>
  window.dispatchEvent(Object.assign(new Event(type), { code, repeat }));
function tap(code) {
  keyEvent("keydown", code);
  keyEvent("keyup", code);
}
function step(m, frame) {
  const s = m.forStep(frame);
  return s.shiftUp ? "up" : s.shiftDown ? "down" : s.gear;
}

for (const id of ["keyboard", "custom"]) {
  for (const hz of [144, 165, 240]) test(`${id} at ${hz} Hz delivers each tap once`, () => {
    const m = setup(id);
    let acc = 0;
    const expected = [], actual = [];
    const taps = [["Digit1", 1], ["KeyE", "up"], ["KeyQ", "down"]];
    for (let i = 0; i < hz; i++) {
      acc += 120;
      if (acc < hz) {
        const [code, request] = taps[expected.length % taps.length];
        tap(code);
        expected.push(request);
      }
      const frame = m.sample(1 / hz);
      if (acc >= hz) {
        acc -= hz;
        const request = step(m, frame);
        if (request != null) actual.push(request);
      }
    }
    assert.equal(expected.length, hz - 120);
    console.log(id, hz, "received", actual.length, "of", expected.length);
    assert.deepEqual(actual, expected);
  });

  test(`${id} preserves rapid presses and ignores repeats across catch-up steps`, () => {
    const m = setup(id);
    tap("KeyE");
    keyEvent("keydown", "KeyE");
    keyEvent("keydown", "KeyE", true);
    const frame = m.sample(1 / 30);
    assert.deepEqual(Array.from({ length: 4 }, () => step(m, frame)), ["up", null, "up", null]);
  });

  test(`${id} clears pending shifts across interruptions`, () => {
    for (const reason of ["reset", "freeze", "blur", "switch"]) {
      const m = setup(id);
      tap("Digit1");
      tap("KeyQ");
      if (reason === "switch") {
        m.select(id === "custom" ? "keyboard" : "custom");
        tap("KeyE");
        m.select(id);
      } else if (reason === "blur") window.dispatchEvent(new Event("blur"));
      else if (reason === "reset") {
        keyEvent("keydown", "KeyR");
        if (id === "custom") m.custom.cfg.controls.reset = { src: "key", code: "KeyR" };
        assert.ok(m.sample(1 / 240).reset);
        keyEvent("keyup", "KeyR");
      } else {
        m.sample(1 / 240, true);
      }
      const frame = m.sample(1 / 120);
      for (let i = 0; i < 3; i++) assert.equal(step(m, frame), null, reason);
    }
  });
}

test("sampled pad presses survive zero-step frames and clear on automatic fallback", () => {
  for (const id of ["auto", "custom"]) {
    const m = setup(id);
    const button = { pressed: true, value: 1 };
    if (id === "custom") m.custom.cfg.gears.forward = [{ src: "button", index: 5 }];
    pads = [{ id: "pad", connected: true, buttons: [,,,,,button], axes: [] }];
    m.sample(1 / 240);
    button.pressed = false;
    const frame = m.sample(1 / 240);
    assert.equal(step(m, frame), id === "custom" ? 1 : "up");
    assert.equal(step(m, frame), null);
    button.pressed = true;
    m.sample(1 / 240);
    pads = [];
    assert.equal(step(m, m.sample(1 / 120)), null);
  }
});

test("a held key cannot reissue a shift after a freeze or a drag between frames", () => {
  const m = setup();
  keyEvent("keydown", "KeyE");
  m.sample(1 / 240, true);
  tap("Digit1");
  m.discardShifts();
  keyEvent("keydown", "KeyE", true);
  assert.equal(step(m, m.sample(1 / 120)), null);
  keyEvent("keyup", "KeyE");
  tap("KeyE");
  assert.equal(step(m, m.sample(1 / 120)), "up");
});

test("holding a number across a zero-step frame selects once, including gate-only custom bindings", () => {
  for (const id of ["keyboard", "custom"]) {
    const m = setup(id);
    m.custom.cfg.controls = {};
    assert.equal(m.activeId, id);
    keyEvent("keydown", "Digit1");
    m.sample(1 / 240);
    assert.equal(step(m, m.sample(1 / 240)), 1);
    assert.equal(step(m, m.sample(1 / 120)), null);
  }
});

test("returning to a pad with a held paddle cannot replay a discarded press", () => {
  const m = setup("gamepad");
  const button = { pressed: true, value: 1 };
  pads = [{ id: "pad", connected: true, buttons: [,,,,,button], axes: [] }];
  m.sample(1 / 240);
  m.select("keyboard");
  m.sample(1 / 240);
  m.select("gamepad");
  assert.equal(step(m, m.sample(1 / 120)), null);
  button.pressed = false;
  m.sample(1 / 240);
  button.pressed = true;
  assert.equal(step(m, m.sample(1 / 120)), "up");
});
