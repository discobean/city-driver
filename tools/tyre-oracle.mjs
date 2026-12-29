// Tyre-model physics oracle (the de-hack gates). Locks the MECHANISMS that
// replaced the audit-confirmed hacks: the analytic adhesion/sliding brush curve,
// the patch-refresh elastoplastic deflection kernel, and the
// locked-wheel behaviours that must now EMERGE from slip state (no handbrake mu
// cut, no anti-windup clamp).
//
//   node tools/tyre-oracle.mjs      exit 1 on any failed gate

import { Vehicle } from "../src/vehicle.js";
import { makeTyre } from "../src/tyre.js";
import { PHYSICS_DT } from "../src/config.js";

const G = 9.81;
let failed = false;
function check(name, ok, detail) {
  console.log(`${ok ? "PASS" : "FAIL"} [${name}] ${detail}`);
  if (!ok) failed = true;
}
const C = (o = {}) => ({ throttle: 0, brake: 0, steer: 0, ebrake: false, clutch: false, shiftUp: false, shiftDown: false, ...o });
// The vehicle takes a steering-WHEEL angle in degrees; these scripts speak fraction-of-lock. Convert at
// the boundary like a gamepad does (frac * car full-lock degrees).
const sd = (v, c) => ({ ...c, steerDeg: (c.steer ?? 0) * ((v.cfg.maxSteer * 180) / Math.PI) * v.cfg.steeringRatio });

// ---- 1. Curve well-formedness across the whole lockGrip domain -----------------
{
  let ok = true, worst = "", integralWorst = 0, trailWorst = 0;
  for (let lg = 0.2; lg <= 0.951; lg += 0.05) {
    const t = makeTyre("sport", 0.32);
    t.lockGrip = lg;
    const c = t.curve;
    const peak = c.f(1);
    const slope = c.f(1e-7) / 1e-7;
    const plateauErr = Math.abs(c.f(Infinity) - lg) / (1 - lg + 1e-9);
    const fullSlideErr = Math.abs(c.f(c.fullSlideRho) - lg);
    let mono = true, prev = peak;
    for (let r = 1.001; r <= c.fullSlideRho; r *= 1.04) { const v = c.f(r); if (v > prev + 1e-9) mono = false; prev = v; }
    const good = Math.abs(peak - 1) < 1e-10 && Math.abs(slope - c.slope) < 1e-5 && plateauErr < 1e-12 && fullSlideErr < 1e-12 && mono && c.localSlideRatio > 0 && c.localSlideRatio < 1;
    if (!good && !worst) worst = `lockGrip ${lg.toFixed(2)}: peak ${peak.toFixed(6)} slope ${slope.toFixed(4)}/${c.slope.toFixed(4)} plateauErr ${plateauErr.toExponential(2)} fullSlideErr ${fullSlideErr.toExponential(2)} mono ${mono}`;
    ok = ok && good;
    // Independent midpoint integration of the declared local bristle law. This
    // catches algebra errors in BOTH the force primitive and its first moment.
    for (const rho of [0.15, 0.6, 1, 1.35, 0.95 * c.fullSlideRho]) {
      const y = Math.min(1, rho * c.yPeak), n = 12000;
      let force = 0, moment = 0;
      for (let j = 0; j < n; j++) {
        const x = (j + 0.5) / n, p = 6 * x * (1 - x), elastic = 6 * y * x;
        const shear = elastic <= p ? elastic : c.localSlideRatio * p;
        force += shear / n; moment += x * shear / n;
      }
      const analytic = c.response(rho);
      const peakRaw = 3 * c.yPeak * (1 - c.yPeak) ** 2
        + c.localSlideRatio * (3 * c.yPeak ** 2 - 2 * c.yPeak ** 3);
      integralWorst = Math.max(integralWorst, Math.abs(force / peakRaw - analytic.force));
      trailWorst = Math.max(trailWorst, Math.abs(6 * (moment / force - 0.5) - analytic.trailScale));
    }
  }
  ok &&= integralWorst < 2e-4 && trailWorst < 2e-4;
  check("curve-wellformed", ok,
    ok ? `lockGrip 0.20..0.95: closed form matches independent bristle integration (force ${integralWorst.toExponential(1)}, trail ${trailWorst.toExponential(1)}), peaks at rho=1 and reaches exact plateau` : (worst || `integration force ${integralWorst} trail ${trailWorst}`));
}

// ---- 2. Locked-wheel force = the curve's own deep-slide value ------------------
// Straight line, full brake, no ABS: each locked wheel's |fLong|/N must equal
// f(rho) at ITS live slip -- the mechanism, with no clamp distorting it.
{
  const v = new Vehicle(0, 0, 0);
  v.vx = 25; v.localVx = 25;
  for (const w of v.wheels) w.omega = 25 / w.radius;
  let checked = 0, worst = 0;
  for (let f = 0; f < 240; f++) {
    v.update(PHYSICS_DT, C({ brake: 1 }));
    if (v.speed < 8) break;
    for (let i = 0; i < 4; i++) {
      const w = v.wheels[i];
      if (w.omega !== 0 || w.load === 0) continue; // locked wheels only
      const tyre = v.tyres[i];
      const rho = Math.hypot(w.slipRatio / w.srPeak, Math.tan(w.slipAngle) / w.saPeak);
      const expect = tyre.curve.f(Math.max(rho, 1e-6)) * (tyre.capacityAt(w.load) / w.load);
      const got = Math.abs(w.fLong) / w.load;
      worst = Math.max(worst, Math.abs(got - expect) / expect);
      checked++;
    }
  }
  check("locked-force-is-curve", checked > 100 && worst < 0.03,
    `${checked} locked-wheel samples: |fLong|/N matches the curve at the live slip within ${(worst * 100).toFixed(1)}% (<3%)`);
}

// ---- 3. ABS keeps braking near peak (aids regression after the unclamp) --------
{
  const run = (abs) => {
    const v = new Vehicle(0, 0, 0);
    v.cfg.absAmount = abs;
    v.vx = 25; v.localVx = 25;
    for (const w of v.wheels) w.omega = 25 / w.radius;
    let t = 0;
    while (v.speed > 5 && t < 6) { v.update(PHYSICS_DT, C({ brake: 1 })); t += PHYSICS_DT; }
    return (25 - 5) / t; // mean decel
  };
  const dAbs = run(0.8), dLock = run(0);
  check("abs-beats-lockup", dAbs > dLock * 1.05 && dAbs > 7,
    `ABS mean decel ${dAbs.toFixed(1)} m/s^2 vs locked ${dLock.toFixed(1)} (ABS holds near peak; lockup pays the sliding penalty -- the whole point)`);
}

// ---- 4. Lockup kills steering -- the 3x clamp used to keep it alive ------------
{
  const latAt = (locked) => {
    const v = new Vehicle(0, 0, 0);
    v.vx = 20; v.localVx = 20;
    for (const w of v.wheels) w.omega = locked ? 0 : 20 / w.radius;
    let sum = 0, n = 0;
    for (let f = 0; f < 60; f++) {
      v.update(PHYSICS_DT, sd(v, C({ steer: 0.5, brake: locked ? 1 : 0 })));
      sum += Math.abs(v.wheels[0].fLat) + Math.abs(v.wheels[1].fLat); n++;
    }
    return sum / n;
  };
  const rolling = latAt(false), locked = latAt(true);
  check("lockup-kills-steering", locked < 0.25 * rolling,
    `front lateral force locked/rolling = ${(locked / rolling * 100).toFixed(0)}% (< 25%; the clamp era held ~3x too much)`);
}

// ---- 5. Windup gone: wheelspin reads true slip, not a clamp pin ----------------
{
  // A true burnout needs torque >> grip: manual box, revs up, clutch dumped at a
  // standstill. kappa must reach ~+1 (the true spin ratio (wr-v)/wr at v~0) --
  // the clamp era could never read past 0.33 no matter how hard the spin.
  // (The AMT launch self-regulates near peak slip ~0.2 via its clutch policy --
  // correct behaviour, but not a windup test.)
  const v = new Vehicle(0, 0, 0);
  v.setGearbox("manual"); // adopts NEUTRAL at a standstill -- select 1st via the H-gate (clutch in to slot it)
  for (let f = 0; f < 30; f++) v.update(PHYSICS_DT, C({ clutch: true, gear: 1 }));
  for (let f = 0; f < 120; f++) v.update(PHYSICS_DT, C({ throttle: 1, clutch: true })); // rev against the clutch
  let spin = 0;
  for (let f = 0; f < 120; f++) { // dump it
    v.update(PHYSICS_DT, C({ throttle: 1, clutch: false }));
    spin = Math.max(spin, v.wheels[2].slipRatio, v.wheels[3].slipRatio);
  }
  check("wheelspin-true-slip", spin > 0.7 && spin < 1.3 && Number.isFinite(spin),
    `clutch-dump burnout peak kappa = ${spin.toFixed(2)} (true slip ~ +1; the clamp pinned all spin at 0.33)`);
}

// ---- 6. Non-rotating lateral slide: bounded state, kinetic force ---------------
// The v1-design hole (handbrake 180 / spin-out: Vref ~ 0, full lateral Vs):
// deflection must park at the curve's full-sliding slip, force at kinetic level,
// with NO unbounded windup (was 20 m in 2 s pre-fix).
{
  const v = new Vehicle(0, 0, 0);
  // Allow enough travel above 5 m/s for >40 locked-wheel samples after
  // the 48-frame settling period, even when the tyre dissipates speed quickly.
  v.vy = 12; v.localVy = 12;
  let maxUy = 0, worst = 0, n = 0, maxBreakawayY = 0, worstIdentity = 0, identityN = 0;
  for (let f = 0; f < 240; f++) {
    v.update(PHYSICS_DT, C({ brake: 0, ebrake: true }));
    for (let i = 0; i < 4; i++) {
      const w = v.wheels[i];
      maxUy = Math.max(maxUy, Math.abs(w.uy));
      maxBreakawayY = Math.max(maxBreakawayY, w.saPeak * w.sigY);
      if (w.hasShearPatch && w.sigY > 0.0200001) { // outside the numerical sigma floor
        const tyre = v.tyres[i];
        const expect = tyre.capacityAt(w.load) * tyre.curve.slope / (tyre.tyreCount * tyre.carcassShearStiffnessLat);
        const got = w.saPeak * w.sigY;
        worstIdentity = Math.max(worstIdentity, Math.abs(got - expect) / expect); identityN++;
      }
      // Per-wheel gate (the car yaws as it slides -- body-frame windows drift):
      // each loaded wheel's total force magnitude must sit ON the curve at its
      // own live slip, deep in the sliding branch. Same criterion as the
      // locked-force gate: the mechanism, wherever the slide takes the body.
      if (f > 48 && v.speed > 5 && w.load > 0 && w.omega === 0) {
        const tyre = v.tyres[i];
        const rho = Math.hypot(w.slipRatio / w.srPeak, Math.tan(w.slipAngle) / w.saPeak);
        if (rho > 2) {
          const expect = tyre.curve.f(rho) * (tyre.capacityAt(w.load) / w.load);
          const got = Math.hypot(w.fLong, w.fLat) / w.load;
          worst = Math.max(worst, Math.abs(got - expect) / expect);
          n++;
        }
      }
    }
  }
  // The elastoplastic state is provably bounded by the breakaway ellipse:
  // |uy| <= saPeak*sigY. Both factors are live/derived, so record the largest
  // breakaway product any wheel saw during the slide (+10% numerical margin).
  const uBound = maxBreakawayY * 1.1;
  check("lateral-slide-bounded", maxUy < uBound && n > 40 && worst < 0.1 && identityN > 100 && worstIdentity < 1e-10,
    `90-deg slide: ${n} locked samples, max |uy| ${maxUy.toFixed(3)} m < bound ${uBound.toFixed(3)}; breakaway identity cap*S/k exact over ${identityN} samples (worst ${worstIdentity.toExponential(1)}); curve err ${(worst * 100).toFixed(1)}%`);
}

// ---- 7. Locked-stop recoil: elastic-only ----------------------------------------
// Brake-locked slide to a stop; on release the car may rock back on the stored
// ELASTIC strain only (the elastoplastic state cannot store more than breakaway:
// energy bound ~0.6 m/s; the clamp era leaked 1.36, the Dahl tail 1.63; the
// return map measures ~0.07). Gate at the elastic bound + margin.
{
  const v = new Vehicle(0, 0, 0);
  v.vx = 15; v.localVx = 15;
  for (const w of v.wheels) w.omega = 15 / w.radius;
  while (v.speed > 0.05) v.update(PHYSICS_DT, C({ brake: 1 }));
  let minV = 0;
  for (let f = 0; f < 240; f++) { v.update(PHYSICS_DT, C()); minV = Math.min(minV, v.localVx); }
  check("locked-stop-recoil", minV > -1.05,
    `release after a locked stop: backward recoil ${minV.toFixed(2)} m/s (elastic-only bound 0.60 + margin; clamp era leaked 1.36, the Dahl tail 1.63)`);
}

// ---- 8. Parked stick-slip: holds below breakaway, creeps under a big shove -----
{
  // Held wheels (handbrake locks the rears): the carcass spring + Coulomb stick
  // must HOLD against a shove below the held wheels' sliding capacity, and creep
  // once the shove exceeds it -- stick-slip, not a wall and not a leak.
  // (Free-rolling wheels rolling away under a push is correct and untested here.)
  const hold = (push) => {
    const v = new Vehicle(0, 0, 0);
    for (let f = 0; f < 600; f++) {
      v.vx += (push / v.cfg.mass) * PHYSICS_DT;
      v.update(PHYSICS_DT, C({ ebrake: true }));
    }
    return Math.abs(v.x);
  };
  const small = hold(2000);  // well below the locked rears' sliding capacity (~4.8 kN)
  const big = hold(9000);    // well above it
  check("parked-holds-small-shove", small < 0.6,
    `2 kN sustained shove, handbrake held: drifts ${small.toFixed(2)} m in 5 s (held by carcass stick)`);
  check("parked-big-shove-moves", big > small * 3,
    `9 kN shove overruns the held rears (${big.toFixed(1)} m) -- stick-slip, not an artificial wall`);
}

// ---- 9. Full drive cycle on every gearbox (the stall-regression armour) --------
{
  const cycle = (box) => {
    const v = new Vehicle(0, 0, 0);
    if (box !== "amt") v.setGearbox(box);
    const phases = [
      [120, C()],                                  // idle
      [240, C({ throttle: 1 })],                   // pull away
      [180, C({ brake: 1 })],                      // brake to stop (or reverse for slush at rest)
      [120, C()],                                  // sit
      [180, C({ throttle: 0.5, steer: 0.4 })],     // drive + turn
      [120, C({ ebrake: true })],                  // handbrake stop
    ];
    for (const [n, ctrl] of phases) {
      for (let f = 0; f < n; f++) {
        v.update(PHYSICS_DT, sd(v, box === "manual" ? { ...ctrl, clutch: v.speed < 1 && ctrl.throttle > 0 } : ctrl));
        if (!Number.isFinite(v.x + v.vx + v.wheels[0].omega)) return `NaN in ${box}`;
      }
    }
    if (box !== "manual" && !v.engineRunning) return `${box} stalled`;
    return "ok";
  };
  const results = ["amt", "dct", "slushbox", "manual"].map((b) => [b, cycle(b)]);
  const bad = results.filter(([, r]) => r !== "ok");
  check("drive-cycle-all-boxes", bad.length === 0,
    bad.length ? bad.map(([b, r]) => `${b}: ${r}`).join("; ") : "idle/launch/stop/turn/handbrake clean on AMT, DCT, slush, manual (no stall, no NaN)");
}

process.exit(failed ? 1 : 0);
