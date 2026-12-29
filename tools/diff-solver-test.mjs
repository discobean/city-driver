// Oracle for the coupled differential solve (driveline.js). Locks the invariants
// the diff model rests on, at the unit level (the byte-golden replay + burnout-test
// cover it in the running car):
//   - common mode carries the flywheel; the wheel-to-wheel DIFFERENCE does not;
//   - an open diff diverges (winner-take-all), a spool holds together;
//   - brakes act INSIDE the coupled solve, so a one-wheel brake hits the difference
//     mode (wheel inertia), not the welded common-mode inertia (P1);
//   - the LSD lock/preload is a Coulomb clutch: it stops a tiny split at zero and
//     holds, never drives it through (P2);
//   - a wheel braked to rest sticks at 0 without reversing;
//   - NO configuration injects rotational kinetic energy -- measured on the TRUE
//     metric INCLUDING the reflected flywheel (0.5*Je*carrier^2), for the 2-output
//     axle AND the full 4-wheel AWD tree, over a large fuzz.
//
//   node tools/diff-solver-test.mjs
import { solveAxle, AwdDriveline } from "../src/driveline.js";

const h = 1 / 480, Jw = 1.2;
let pass = 0, fail = 0;
const ok = (n, c, e = "") => { (c ? pass++ : fail++); console.log(`${c ? "PASS" : "FAIL"}  ${n}${e ? "  " + e : ""}`); };
const near = (a, b, t = 1e-9) => Math.abs(a - b) <= t;
// solveAxle(omL,omR, JL,JR, Je, Te, RL,RR, lock,preload, BL,BR, h)
const E2 = (a, b, Je) => 0.5 * Jw * (a * a + b * b) + 0.5 * Je * ((a + b) / 2) ** 2; // incl flywheel

// 1) Common mode = (Te - RA - RB)/(Jw + Je/2), independent of lock.
{
  const Je = 16, Te = 800, RA = 100, RB = 250;
  for (const lock of [0, 0.3, 1]) {
    const [a, b] = solveAxle(50, 50, Jw, Jw, Je, Te, RA, RB, lock, 0, 0, 0, h);
    ok(`common mode invariant (lock=${lock})`, near((a - 50) + (b - 50), h * (Te - RA - RB) / (Jw + Je / 2)));
  }
}
// 2) Open-diff difference on the WHEEL inertia (not welded).
{
  const [a, b] = solveAxle(50, 50, Jw, Jw, 16, 800, 100, 250, 0, 0, 0, 0, h);
  ok("open-diff difference on wheel inertia", near(a - b, -h * (100 - 250) / Jw));
}
// 3) Winner-take-all vs spool.
{
  let l = 60, r = 55; for (let i = 0; i < 200; i++)[l, r] = solveAxle(l, r, Jw, Jw, 16, 1200, 80, 400, 0, 0, 0, 0, h);
  ok("open diff diverges (one wheel runs away)", (l - r) > 5, `split ${(l - r).toFixed(1)}`);
  let s = 60, t = 55; for (let i = 0; i < 200; i++)[s, t] = solveAxle(s, t, Jw, Jw, 16, 1200, 80, 400, 1, 0, 0, 0, h);
  // Viscous lock: the spool holds a small steady residual (it needs a nonzero
  // difference to make its holding torque) -- tiny vs the open diff's 100+ rad/s.
  ok("spool holds together + stable", Math.abs(s - t) < 1 && Number.isFinite(s), `split ${(s - t).toFixed(3)}`);
}
// 4) P1 -- one-wheel brake acts through the difference mode (>> welded).
{
  const Je = 32, B = 1000;
  const [a] = solveAxle(50, 50, Jw, Jw, Je, 0, 0, 0, 0, 0, B, 0, h);
  ok("P1 one-wheel brake hits the difference mode", Math.abs(a - 50) > 4 * Math.abs(-B * h / (Jw + Je / 2)),
    `braked dOmega ${(a - 50).toFixed(3)}`);
}
// 5) P2 -- lock/preload stops a tiny split at 0 (no overshoot).
{
  const [a, b] = solveAxle(0.01, 0, Jw, Jw, 32, 0, 0, 0, 0, 400, 0, 0, h);
  ok("P2 preload sticks a tiny split at 0", Math.abs(a - b) < 1e-6, `split ${(a - b).toExponential(2)}`);
}
// 6) Reviewer counterexample: two coupled brakes must not inject energy.
{
  const Je = 18.5;
  const [a, b] = solveAxle(0.01, 0.012, Jw, Jw, Je, 0, 0, 0, 0, 0, 1173, 1467, h);
  ok("two-brake coupled solve does not inject energy", E2(a, b, Je) <= E2(0.01, 0.012, Je) + 1e-9,
    `E ${E2(0.01, 0.012, Je).toExponential(3)} -> ${E2(a, b, Je).toExponential(3)} J`);
}
// 7) Brake stick: a slow wheel under a huge brake stops at 0, does not reverse.
{
  const [a] = solveAxle(0.5, 40, Jw, Jw, 20, 0, 0, 0, 0, 0, 5000, 0, h);
  ok("brake stick: braked wheel clamps to 0 (no reverse)", a > -1e-3 && a < 0.5, `omL' ${a.toExponential(2)}`);
}
// 8) Fuzz (2-output): with no drive, brakes+lock only dissipate TRUE KE (incl flywheel).
{
  let seed = 12345; const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  let worst = 0, bad = 0;
  for (let n = 0; n < 40000; n++) {
    const oL = (rnd() - 0.5) * 140, oR = (rnd() - 0.5) * 140, Je = rnd() * 40;
    const lock = rnd() < 0.5 ? 0 : rnd(), pre = rnd() < 0.5 ? 0 : rnd() * 400;
    const BL = rnd() < 0.4 ? 0 : rnd() * 3000, BR = rnd() < 0.4 ? 0 : rnd() * 3000;
    const [a, b] = solveAxle(oL, oR, Jw, Jw, Je, 0, 0, 0, lock, pre, BL, BR, h);
    if (!Number.isFinite(a) || !Number.isFinite(b)) { bad++; continue; }
    const dE = E2(a, b, Je) - E2(oL, oR, Je);
    worst = Math.max(worst, dE); if (dE > 1e-6) bad++;
  }
  ok("fuzz axle (40k): no-drive coasting never injects energy", bad === 0, `worst dE ${worst.toExponential(2)} J`);
}
// For constant applied torque, midpoint carrier speed gives exact shaft
// work. Test both end stops, staggered axles and a nonzero flywheel.
for (const f of [0, 0.25, 0.4, 0.5, 0.8, 1]) {
  const cfg = { centerBias: f, centerLock: 0, centerPreload: 0,
    frontDiffLock: 0, frontDiffPreload: 0, rearDiffLock: 0, rearDiffPreload: 0 };
  const dl = new AwdDriveline({ wheelCount: 4, front: { wheelIndices: [0, 1] }, rear: { wheelIndices: [2, 3] } }, cfg);
  const initial = [20, 20, 50, 50], J = [1, 1, 1.5, 1.5], T = 500;
  const wheels = o => o.map(omega => ({ omega, contactTorque: 0 }));
  const carrier = o => dl.axleOmega(wheels(o));
  for (const Je of [0, 20]) {
    const energy = o => 0.5 * (o.reduce((sum, w, i) => sum + J[i] * w ** 2, 0) + Je * carrier(o) ** 2);
    const after = dl.stepAxles(T, wheels(initial), J, Je, [0, 0, 0, 0], h, cfg);
    const work = T * h * (carrier(initial) + carrier(after)) / 2;
    const gain = energy(after) - energy(initial);
    ok(`AWD shaft work f=${f} Je=${Je}`, near(gain, work) && near(carrier(initial), f * 20 + (1 - f) * 50),
       `KE / work = ${(gain / work).toFixed(5)}`);
  }
}

// 9) Fuzz AWD: the full 4-wheel tree, TRUE KE incl flywheel on the 4-wheel carrier.
{
  const dl = new AwdDriveline({ wheelCount: 4, front: { wheelIndices: [0, 1] }, rear: { wheelIndices: [2, 3] } });
  const Jw4 = [Jw, Jw, Jw, Jw];
  const E4 = (o, Je, f) => 0.5 * Jw * (o[0] ** 2 + o[1] ** 2 + o[2] ** 2 + o[3] ** 2) + 0.5 * Je * ((f * (o[0] + o[1]) + (1 - f) * (o[2] + o[3])) / 2) ** 2;
  let seed = 777; const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const L = () => (rnd() < 0.5 ? 0 : rnd()), P = () => (rnd() < 0.5 ? 0 : rnd() * 300);
  let worst = 0, bad = 0;
  for (let n = 0; n < 40000; n++) {
    const om = [0, 1, 2, 3].map(() => (rnd() - 0.5) * 100), Je = rnd() * 40;
    const wheels = om.map((o) => ({ omega: o, contactTorque: 0 }));
    const brakes = [0, 1, 2, 3].map(() => (rnd() < 0.5 ? 0 : rnd() * 3000));
    const cfg = { centerBias: 0.3 + 0.4 * rnd(), centerLock: L(), frontDiffLock: L(), rearDiffLock: L(), centerPreload: P(), frontDiffPreload: P(), rearDiffPreload: P() };
    const out = dl.stepAxles(0, wheels, Jw4, Je, brakes, h, cfg);
    if (out.some((x) => !Number.isFinite(x))) { bad++; continue; }
    const dE = E4(out, Je, cfg.centerBias) - E4(om, Je, cfg.centerBias);
    worst = Math.max(worst, dE); if (dE > 1e-6) bad++;
  }
  ok("fuzz AWD (40k): no-drive coasting never injects energy", bad === 0, `worst dE ${worst.toExponential(2)} J`);
}

// 10) Brake-STAGE isolation fuzz: the brakes must dissipate from the drive+LSD
//     result (omFree) whatever the drive, contact, lock, preload, bias, or
//     staggered front/rear inertia -- i.e. the second stage alone never adds
//     energy on top of the first. omFree = solve with brakes off; out = with them.
{
  const dl = new AwdDriveline({ wheelCount: 4, front: { wheelIndices: [0, 1] }, rear: { wheelIndices: [2, 3] } });
  let seed = 24680; const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const L = () => (rnd() < 0.5 ? 0 : rnd()), P = () => (rnd() < 0.5 ? 0 : rnd() * 300);
  let worst = 0, bad = 0;
  for (let n = 0; n < 40000; n++) {
    const Jf = 0.8 + rnd() * 1.5, Jr = 0.8 + rnd() * 1.5, J4 = [Jf, Jf, Jr, Jr]; // staggered front/rear
    const E4 = (o, Je, f) => 0.5 * (J4[0] * o[0] ** 2 + J4[1] * o[1] ** 2 + J4[2] * o[2] ** 2 + J4[3] * o[3] ** 2) + 0.5 * Je * ((f * (o[0] + o[1]) + (1 - f) * (o[2] + o[3])) / 2) ** 2;
    const om = [0, 1, 2, 3].map(() => (rnd() - 0.5) * 100), Je = rnd() * 40, Te = (rnd() - 0.5) * 3000;
    const wheels = om.map((o) => ({ omega: o, contactTorque: (rnd() - 0.5) * 2000 })); // arbitrary contact
    const cfg = { centerBias: 0.3 + 0.4 * rnd(), centerLock: L(), frontDiffLock: L(), rearDiffLock: L(), centerPreload: P(), frontDiffPreload: P(), rearDiffPreload: P() };
    const noBrake = dl.stepAxles(Te, wheels, J4, Je, [0, 0, 0, 0], h, cfg);       // stage 1 (drive + LSD)
    const brakes = [0, 1, 2, 3].map(() => (rnd() < 0.5 ? 0 : rnd() * 3000));
    const out = dl.stepAxles(Te, wheels, J4, Je, brakes, h, cfg);                 // + stage 2 (brakes)
    if (out.some((x) => !Number.isFinite(x))) { bad++; continue; }
    const dE = E4(out, Je, cfg.centerBias) - E4(noBrake, Je, cfg.centerBias); // brake stage alone must not add energy
    worst = Math.max(worst, dE); if (dE > 1e-6) bad++;
  }
  ok("brake stage dissipates (arbitrary drive/contact/lock/bias/staggered)", bad === 0, `worst dE ${worst.toExponential(2)} J`);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
