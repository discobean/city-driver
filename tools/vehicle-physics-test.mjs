// Dynamic integration tests. Run a single group with node --test-name-pattern=... .
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeRng } from "../src/utils.js";
import { solveClutch, solveCrossover } from "../src/clutch.js";
import { Vehicle } from "../src/vehicle.js";
import { applyPreset } from "../src/presets.js";
import { PHYSICS_DT as dt } from "../src/config.js";

const h = dt / 4;
const controls = (over = {}) => ({
  throttle: 0, brake: 0, steerDeg: 0, ebrake: 0, clutch: 0,
  shiftUp: false, shiftDown: false, gear: null, ...over,
});
function run(v, frames, input = {}) {
  for (let i = 0; i < frames; i++)
    v.update(dt, controls(typeof input === "function" ? input(i) : input));
}
function car(box, mustang = false) {
  const v = new Vehicle(0, 0);
  if (mustang) applyPreset("mustang_gt", v, box);
  if (box && box !== v.gearboxName) v.setGearbox(box);
  return v;
}
function roll(v, speed) {
  v.vx = v.localVx = speed;
  for (const w of v.wheels) w.omega = speed / w.radius;
}
const degrees = (a) => a * 180 / Math.PI;

for (const mustang of [false, true]) for (const sign of [1, -1]) {
  test(`ESC countersteer ${mustang ? "Mustang" : "default"} spin ${sign}`, () => {
    function slide(esc) {
      const v = car(null, mustang);
      v.cfg.escAmount = esc;
      roll(v, 25);
      run(v, 30);
      v.yawRate = sign;
      let peak = 0;
      for (let i = 0; i < 90; i++) {
        run(v, 1, { steerDeg: -60 * sign });
        peak = Math.max(peak, Math.abs(degrees(Math.atan2(v.localVy, v.localVx))));
      }
      return peak;
    }
    const off = slide(0), on = slide(mustang ? 0.5 : 1);
    console.log("ESC peak sideslip deg", { off, on });
    assert.ok(on < off);
  });
}

test("gyro damps yaw in both travel directions", () => {
  for (const speed of [-12, 12]) {
    function disturbance(amount) {
      const v = car("manual");
      v.cfg.gyroAmount = amount;
      roll(v, speed);
      run(v, 20);
      v.yawRate = 0.15;
      run(v, 120);
      return Math.abs(degrees(v.heading));
    }
    const off = disturbance(0), on = disturbance(1);
    console.log("gyro heading deg", { speed, off, on });
    assert.ok(on < off);
  }
});

test("gyro correction vanishes continuously through sideways travel", () => {
  for (const vx of [-1e-6, 0, 1e-6]) {
    const v = car("manual");
    v.cfg.gyroAmount = 1;
    v.vx = vx;
    v.vy = 10;
    v.yawRate = 0.5;
    v._step(h, controls());
    assert.ok(Math.abs(v.gyroCorr) < 1e-6);
  }
});

test("limiter cuts and restores fuel at held full throttle", () => {
  const v = car("manual");
  const rpm = [];
  for (let i = 0; i < 600; i++) {
    run(v, 1, { throttle: 1 });
    if (i >= 300) rpm.push(v.rpm);
  }
  const min = Math.min(...rpm), max = Math.max(...rpm);
  console.log("limiter rpm", { min, max });
  assert.ok(max >= v.cfg.redlineRpm && min <= v.cfg.redlineRpm - v.cfg.revBounce);
  assert.ok(rpm.filter((r, i) => r >= v.cfg.redlineRpm && rpm[i - 1] < v.cfg.redlineRpm).length > 1);
  v.powerplant.engineOmega = max * Math.PI / 30;
  v.powerplant.update({ throttle: 1, tcCut: 1 }, h);
  assert.ok(v.powerplant.torque() < 0);
});

function airborne(v) {
  run(v, 1);
  v.terrain = { flat: false, sample: () => ({ height: -30, normal: [0, 0, 1], mu: 1 }) };
}

test("pitch receives actual wheel angular momentum during an airborne EV launch", () => {
  const v = car("reduction");
  v.setPowerplant("motor");
  airborne(v);
  let error = 0;
  v._resolveIntent(controls({ throttle: 1 }));
  for (let i = 0; i < 192; i++) {
    const before = v.wheels.map(w => w.omega);
    v._step(h, controls({ throttle: 1 }));
    assert.ok(v.wheels.every(w => w.load === 0));
    const moment = v.wheels.reduce((m, w, k) => m + v.tyres[k].inertia * (w.omega - before[k]) / h, 0);
    error = Math.max(error, Math.abs(v._wheelPitchTq - moment));
  }
  console.log("airborne pitch deg, max torque error Nm", degrees(v.pitchAngle), error);
  assert.ok(error < 1e-9);
});

test("manual clutch synchronises below idle without alternating saturated torque", () => {
  const v = car("manual");
  roll(v, 3);
  const ratio = v.cfg.gearRatios[1] * v.cfg.finalDrive;
  v.powerplant.engineOmega = v.driveline.axleOmega(v.wheels) * ratio;
  const input = controls({ gear: 2, throttle: 0.3 });
  v.transmission.update(input, v._txSnapshot(input), dt);
  assert.equal(v.gearLabel, "2");
  v._resolveIntent(input);
  let flips = 0, peak = 0, previous = 0, maxSlip = 0;
  for (let i = 0; i < 240; i++) {
    const before = v.engineOmega;
    v._step(h, input);
    const torque = v.powerplant.torque() - (v.engineOmega - before) * v.powerplant.flywheelInertia / h;
    if (previous * torque < 0) flips++;
    peak = Math.max(peak, Math.abs(torque));
    previous = torque;
    maxSlip = Math.max(maxSlip, Math.abs(v.engineOmega - ratio * v.driveline.axleOmega(v.wheels)));
  }
  console.log("clutch", { flips, peak, maxSlip });
  assert.ok(peak < v.cfg.clutchMaxTorque && maxSlip < 1e-6);
});

// Check the coupled speeds regardless of whether combustion continues.
for (const throttle of [0.2, 0.3]) test(`Mustang clutch launch at ${throttle}`, () => {
  const v = car("manual", true);
  run(v, 80, { clutch: 1, gear: 1 });
  run(v, 300, i => ({ throttle, clutch: Math.max(0, 1 - i / 240), gear: 1 }));
  const mismatch = v.engineOmega - v.transmission.ratio * v.driveline.axleOmega(v.wheels);
  console.log("Mustang launch", { speed: v.speed, mismatch, running: v.engineRunning });
  assert.equal(v.gearLabel, "1");
  assert.ok(v.speed > 0 && Math.abs(mismatch) < 1e-6);
});

test("manual clutch can stall, bump start and crank", () => {
  const v = car("manual");
  run(v, 60, { clutch: 1, gear: 1 });
  run(v, 120, { gear: 1, brake: 1 });
  assert.ok(!v.engineRunning);
  run(v, 50, { clutch: 1, gear: 2 });
  roll(v, 10);
  run(v, 70, { gear: 2 });
  assert.ok(v.engineRunning && v.rpm > v.cfg.idleRpm);
  v.reset(0, 0);
  v.shutOff();
  run(v, 1, { gear: 1 });
  v.startEngine();
  run(v, 30);
  assert.ok(v.cranking && v.vx > 0);
  run(v, 90, { clutch: 1 });
  assert.ok(v.engineRunning);
});

test("DCT clutch crossover finishes without stalling or persistent slip", () => {
  const v = car("dct");
  v.cfg.upshiftRpm = 3500;
  v.cfg.downshiftRpm = 1500;
  let lastCrossover = -Infinity, settled = 0;
  for (let f = 0; f < 480; f++) {
    run(v, 1, { throttle: 0.7 });
    if (v.transmission.crossover) lastCrossover = f;
    // Allow the gearbox's 250 ms post-shift cooldown for synchronisation.
    if (lastCrossover >= 0 && (f - lastCrossover) * dt >= 0.25) {
      const shaft = v.transmission.ratio * v.driveline.axleOmega(v.wheels);
      assert.ok(Math.abs(v.engineOmega - shaft) < 1e-8, "residual slip after crossover");
      assert.equal(v.clutchSlipping, false);
      settled++;
    }
    assert.ok(v.engineRunning);
  }
  assert.ok(settled > 0 && v.gearIndex > 0);
});

test("ABS releases locked wheels in both travel directions", () => {
  for (const dir of [-1, 1]) {
    const stop = amount => {
      const v = car("manual", true);
      v.cfg.absAmount = amount;
      roll(v, dir * 15);
      let active = 0, locked = 0;
      for (let f = 0; f < 600 && v.speed > 0.5; f++) {
        run(v, 1, { brake: 1 });
        if (v.absActive) active++;
        locked += v.wheels.filter(w => Math.abs(w.omega) < 1e-8).length;
      }
      assert.ok(v.speed <= 0.5);
      return { active, locked, distance: Math.abs(v.x) };
    };
    const off = stop(0), on = stop(1);
    console.log("ABS", dir, off, on);
    assert.ok(on.active > 0 && on.locked < off.locked);
  }
});

function reverse(v) {
  run(v, 8, i => ({ shiftDown: i === 0 || i === 4 }));
  assert.ok(v.reverse);
}
test("traction control detects driven wheelspin on ice in both gears", () => {
  for (const dir of [-1, 1]) {
    const v = car("slushbox", true);
    v.setTerrain("ice");
    if (dir < 0) reverse(v);
    let active = 0, peak = 0;
    for (let f = 0; f < 240; f++) {
      run(v, 1, { throttle: 1 });
      if (v.tcActive) active++;
      peak = Math.max(peak, dir * v.wheels[2].slipRatio);
    }
    console.log("traction", { dir, peak, active });
    assert.ok(active > 0 && dir * v.localVx > 0);
  }
});

test("aero drag opposes the velocity with constant magnitude at equal speed", () => {
  for (const a of [0, Math.PI / 4, Math.PI / 2, Math.PI]) {
    const v = car("manual");
    airborne(v);
    const x = Math.cos(a), y = Math.sin(a);
    v.vx = 30 * x;
    v.vy = 30 * y;
    v._step(h, controls());
    const fx = v.cfg.mass * v._ax, fy = v.cfg.mass * v._ay;
    console.log("drag N", degrees(a), Math.hypot(fx, fy));
    assert.ok(Math.abs(fx * y - fy * x) < 1e-9);
    assert.ok(Math.abs(fx * x + fy * y + 900 * v.cfg.airResist) < 1e-9);
  }
});

test("converter neutral unloads the turbine for free revving", () => {
  const v = car("slushbox", true);
  run(v, 300, i => ({ shiftDown: i === 0, throttle: 1 }));
  console.log("converter neutral rpm", v.rpm);
  assert.ok(v.neutral && v.speed === 0 && v.rpm >= v.cfg.redlineRpm - v.cfg.revBounce - 100);
  assert.deepEqual(v.transmission.converterTorques(v.engineOmega, 0, 1), { pump: 0, turbine: 0 });
});

test("direct manual ignores hidden friction-clutch settings and carries crank inertia", () => {
  const v = car("manual", true);
  v.cfg.clutchless = true;
  v.cfg.clutchSlip = 1;
  roll(v, 8);
  v.powerplant.engineOmega = v.driveline.axleOmega(v.wheels) * v.transmission.ratio;
  run(v, 60, { gear: 1, throttle: 0.6 });
  const error = v.engineOmega - v.driveline.axleOmega(v.wheels) * v.transmission.ratio;
  console.log("direct manual", { error, speed: v.speed });
  assert.ok(!v.neutral && v.speed > 8 && Math.abs(error) < 1e-9);
  run(v, 1, { gear: 0 });
  assert.ok(v.neutral);
});

test("manual rev match respects shaft direction", () => {
  for (const dir of [1, -1]) {
    const v = car("manual", true);
    roll(v, 10 * dir);
    v.powerplant.engineOmega = Math.abs(v.driveline.axleOmega(v.wheels)) * v.cfg.reverseRatio * v.cfg.finalDrive;
    run(v, 1, { gear: -1 });
    console.log("reverse selection at", dir * 10, v.gearLabel);
    assert.equal(v.reverse, dir < 0);
  }
});

for (const box of ["amt", "dct"]) test(`${box} reverse coast stays coupled above idle`, () => {
  const v = car(box, true);
  reverse(v);
  run(v, 300, { throttle: 0.65 });
  const shaft = v.driveline.axleOmega(v.wheels) * v.transmission.ratio;
  run(v, 1);
  console.log(box, "reverse coast", { shaft, engagement: v.clutchEngagement });
  assert.ok(shaft > v.powerplant.idleOmega && v.clutchEngagement > 0);
  assert.ok(v.localVx < 0);
});

test("suspension reserves sprung weight on both axles throughout the balance slider", () => {
  for (const front of [0.4, 0.6, 0.35, 0.65, 0.5]) {
    const v = car("slushbox", true);
    Object.assign(v.cfg, { unsprungMass: 350, cgToFrontAxle: 2.5 * (1 - front), cgToRearAxle: 2.5 * front });
    v.relayout();
    v.shutOff(); // static weight before converter creep
    run(v, 1);
    assert.ok(v.chassis._preS.every(p => p > 0));
    assert.ok(Math.abs(v.wheels.reduce((sum, w) => sum + w.load, 0) - v.cfg.mass * 9.81) < 1e-8);
    v.startEngine();
    run(v, 180, { throttle: 0.7 });
    assert.ok(Number.isFinite(v.speed) && v.wheels.every(w => Number.isFinite(w.load)));
  }
});

test("secant rate is reused only while the load and tyre construction are identical", () => {
  const v = car("slushbox", true);
  const t = v.tyres[0];
  let solves = 0;
  const solve = t.verticalDeflection.bind(t);
  t.verticalDeflection = load => { solves++; return solve(load); };
  run(v, 10);
  console.log("secant inversions, one corner in ten frames", solves);
  assert.equal(solves, 1);
  const load = 4000;
  for (const key of ["width", "aspectRatio", "radius", "treadCrownRatio", "beltBendingRate",
                     "sidewallRate", "pressureColdPa", "tyreCount"]) {
    t[key] *= key === "tyreCount" ? 2 : 1.02;
    const before = solves;
    const rate = t.verticalRate(load, { secant: true });
    assert.equal(rate, load / solve(load));
    assert.equal(solves, before + 1);
  }
  assert.equal(t.verticalRate(4500, { secant: true }), 4500 / solve(4500));
});

test("clutch backdrive dissipates energy in both gears, including during crossover", () => {
  const crankJ = 0.2, axleJ = 2;
  const energy = (crank, axle) => (crankJ * crank ** 2 + axleJ * axle ** 2) / 2;
  for (const ratio of [10, -10]) {
    const initial = 101 / ratio;
    const step = torque => {
      const carrier = initial + h * torque / axleJ;
      return { carrier, wheels: [carrier] };
    };
    const shift = { fromRatio: ratio, toRatio: ratio * 0.8, fromEng: 1, toEng: 0 };
    for (const result of [solveClutch(step, 100, h / crankJ, ratio, 650, 0.9),
                          solveCrossover(step, 100, h / crankJ, shift, 650, 0.9)]) {
      const delta = energy(result.crank, result.wheels[0]) - energy(100, initial);
      console.log("backdrive energy change J", delta);
      assert.ok(delta < 0);
      assert.ok(Math.abs(result.crank - result.wheels[0] * ratio) < 1e-9);
    }
  }
});

function stoppedMustang(direct, pedals = {}) {
  const v = car("manual", true);
  v.cfg.clutchless = direct;
  v.shutOff();
  run(v, 5, { gear: 1, ...pedals });
  assert.equal(v.gearLabel, "1");
  v.startEngine();
  return v;
}

for (const throttle of [0.3, 1]) test(`one starter press launches direct-drive Mustang at ${throttle}`, () => {
  const v = stoppedMustang(true);
  // Observe the exact firing substep. By the end of a display tick the
  // newly running engine may already be slowing under load.
  const input = controls({ gear: 1, throttle });
  v._resolveIntent(input);
  let catchRpm;
  for (let i = 0; i < 240; i++) {
    v._step(h, input);
    const shaft = v.transmission.ratio * v.driveline.axleOmega(v.wheels);
    assert.ok(Math.abs(v.engineOmega - shaft) < 1e-8);
    if (v.engineRunning) catchRpm ??= v.rpm;
    if (catchRpm !== undefined) assert.ok(v.engineRunning);
  }
  for (let f = 0; f < 660; f++) {
    run(v, 1, input);
    assert.ok(v.engineRunning);
  }
  console.log("direct starter", { throttle, catchRpm, speed: v.speed });
  assert.ok(catchRpm >= 0.55 * v.cfg.idleRpm && v.speed > 5);
});

test("starter times out without firing against a held brake", () => {
  for (const direct of [false, true]) {
    const v = stoppedMustang(direct, { brake: 1 });
    for (let i = 0; i < 120; i++) {
      run(v, 1, { gear: 1, brake: 1 });
      assert.ok(!v.engineRunning);
    }
    assert.ok(!v.cranking && v.speed < 1e-6);
  }
});

test("starter spins up in neutral, with clutch down, and in automated boxes", () => {
  for (const [box, input] of [
    ["manual", {}], ["manual", { gear: 1, clutch: 1 }], ["amt", {}], ["dct", {}], ["slushbox", {}],
  ]) {
    const v = car(box, true);
    v.shutOff();
    run(v, 60, input);
    v.startEngine();
    run(v, 120, input);
    assert.ok(v.engineRunning && !v.cranking && v.rpm > 0.95 * v.cfg.idleRpm);
    if (box === "manual") assert.equal(v.speed, 0);
  }
});

test("starter torque transmitted through the engaged clutch is limited", () => {
  const v = stoppedMustang(false);
  const input = controls({ gear: 1 });
  v._resolveIntent(input);
  let peak = 0;
  for (let i = 0; i < 240 && v.cranking; i++) {
    const omega = v.engineOmega;
    const before = v.wheels.map(w => w.omega);
    v._step(h, input);
    // Recover input torque from the two driven wheel balances, independent
    // of the engine's reported torque. No service or parking brake.
    const axle = [2, 3].reduce((sum, j) => sum + v.wheels[j].contactTorque
      + v.tyres[j].inertia * (v.wheels[j].omega - before[j]) / h, 0);
    const transmitted = axle / (v.transmission.ratio * v.cfg.driveEfficiency);
    // Crank deceleration can also supply clutch torque. Account for the
    // measured change of flywheel momentum before bounding the starter.
    const inertiaTorque = v.powerplant.flywheelInertia * (v.engineOmega - omega) / h;
    assert.ok(transmitted + inertiaTorque <= 190 + 1e-8);
    if (inertiaTorque >= 0) peak = Math.max(peak, transmitted);
  }
  // At zero shaft speed all starter torque goes through the clutch.
  const held = stoppedMustang(false, { brake: 1 });
  run(held, 1, { gear: 1, brake: 1 });
  assert.ok(held.cranking && held.engineOmega === 0);
  assert.equal(held.powerplant.torque(), 190);
  console.log("starter peak clutch Nm while accelerating", peak);
  assert.ok(peak > 0 && peak <= 190 + 1e-8);
});

test("DCT crossover obeys each plate's dry-friction law", () => {
  const rng = makeRng(0xdecaf);
  const sticking = [0, 0], sliding = [0, 0];
  for (let i = 0; i < 4000; i++) {
    const ratios = [2 + 4 * rng(), 8 + 6 * rng()];
    if (i % 2) ratios.reverse();
    const [fromRatio, toRatio] = ratios;
    const toEng = rng(), fromEng = 1 - toEng;
    const capacity = 200 + 900 * rng();
    const caps = [capacity * fromEng, capacity * toEng];
    const mobility = h / (0.1 + 0.4 * rng());
    const axleMobility = h / (1 + 9 * rng());
    const initial = 120 * rng() - 60;
    const free = i % 3 === 2 ? 800 * rng() : initial * ratios[i % 3] + (rng() - 0.5) * mobility * capacity;
    const step = torque => {
      const carrier = initial + torque * axleMobility;
      return { carrier, wheels: [carrier] };
    };
    const shift = { fromRatio, toRatio, fromEng, toEng };
    const result = solveCrossover(step, free, mobility, shift, capacity, 1);
    const carrier = result.wheels[0];

    // Independently bisect the monotone crank momentum residual at the
    // observed shaft speeds. A jump through zero means a sticking plate.
    let lo = free - mobility * capacity, hi = free + mobility * capacity;
    for (let j = 0; j < 55; j++) {
      const x = (lo + hi) / 2;
      const drag = caps[0] * Math.sign(x - fromRatio * carrier)
                 + caps[1] * Math.sign(x - toRatio * carrier);
      if (x - free + mobility * drag > 0) hi = x;
      else lo = x;
    }
    assert.ok(Math.abs(result.crank - (lo + hi) / 2) < 1e-8, `crank case ${i}`);

    // Unity efficiency makes both momentum balances linear in the two
    // unknown plate torques. Recover them without using solver internals.
    const sum = (free - result.crank) / mobility;
    const output = (carrier - initial) / axleMobility;
    const from = (output - toRatio * sum) / (fromRatio - toRatio);
    const torques = [from, sum - from];
    for (let p = 0; p < 2; p++) {
      const slip = result.crank - ratios[p] * carrier;
      const torque = torques[p], cap = caps[p];
      assert.ok(Math.abs(torque) <= cap + 1e-7, `capacity case ${i}, plate ${p}`);
      if (Math.abs(torque) < cap - 1e-7) {
        assert.ok(Math.abs(slip) < 1e-8, `stick case ${i}, plate ${p}`);
        sticking[p]++;
      }
      if (Math.abs(slip) >= 1e-8) {
        assert.ok(Math.abs(torque - Math.sign(slip) * cap) < 1e-7, `slide case ${i}, plate ${p}`);
        sliding[p]++;
      }
    }
  }
  console.log("DCT plate cases", { sticking, sliding });
  for (const n of [...sticking, ...sliding]) assert.ok(n > 0);
});

test("airborne EV body pitch balances wheel spin momentum", () => {
  const v = car("reduction");
  v.setChassis("quarter");
  v.setPowerplant("motor");
  airborne(v);
  run(v, 120); // let the wheels settle on the droop stops
  const spin = () => v.wheels.reduce((sum, w, i) => sum + v.tyres[i].inertia * w.omega, 0);
  // Translational angular momentum about the total CG. Subtracting
  // the sprung body's vertical velocity cancels free fall because the
  // mass-weighted lever arms sum to zero, and leaves its own term zero.
  const c = v.chassis;
  const vertical = () => c.vzw.reduce((sum, vz, i) =>
    sum + c._mus * c.pos[i][0] * (vz - c.vz), 0);
  const input = controls({ throttle: 1 });
  v._resolveIntent(input);
  // computeLoads consumes the preceding substep's reaction. Offset both
  // chassis readings by one substep to measure the same impulse interval.
  const spin0 = spin();
  v._step(h, input);
  const q0 = c.q, vertical0 = vertical();
  for (let i = 1; i < 192; i++) {
    v._step(h, input);
    assert.ok(v.wheels.every(w => w.load === 0));
  }
  const wheels = spin() - spin0;
  v._step(h, input);
  assert.ok(v.wheels.every(w => w.load === 0));
  const body = c._Iyy * (c.q - q0);
  const centres = vertical() - vertical0;
  // Positive q is nose up, positive wheel spin is nose down. As in the
  // quarter oracle's low-speed airborne test, allow 15% for angular
  // momentum in vertical wheel motion omitted from this two-term balance.
  console.log("body pitch, wheel centres and spin Nm s", body, centres, wheels);
  assert.ok(wheels > 0 && Math.abs(body - wheels) < 0.15 * wheels);
  // Including the unsprung term should close to numerical precision.
  assert.ok(Math.abs(body + centres - wheels) < 1e-8 * wheels);
});

for (const name of ["gtr_r35", "volvo_bus"]) test(`${name} upshifts and continues accelerating`, () => {
  const v = car();
  applyPreset(name, v);
  run(v, 600, { throttle: 1 });
  const halfway = v.speed;
  run(v, 600, { throttle: 1 });
  console.log(name, "km/h at 5 and 10 seconds", halfway * 3.6, v.speed * 3.6, v.gearLabel);
  assert.ok(v.gearIndex > 0 && v.speed > halfway);
});
