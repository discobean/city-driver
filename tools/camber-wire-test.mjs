// Stage 3 WIRED: camber thrust as an equivalent lateral slip (Vref*tan(camberSlip)) injected
// before the relaxation predictor; contact-relative camber in the force path; the linear
// camberStiff placeholder removed. These vehicle-level tests confirm the wiring behaviours
// Codex listed: no thrust at rest, transient buildup + release through the relaxation state,
// the correct sign (negative camber helps), and the EMERGENT moderate-help / excess-loss
// crossover from Stage-3 thrust vs Stage-2 capacity (no tuned "optimal camber"). Banking
// geometry is unit-tested in camber-geom-test; the ellipse/dual in camber-test.

import { Vehicle } from "../src/vehicle.js";
import { PHYSICS_DT } from "../src/config.js";
import { applyPreset } from "../src/presets.js";

const DEG = Math.PI / 180;
let failed = false;
const ok = (cond, msg) => { console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`); if (!cond) failed = true; };
const C = (o = {}) => ({ throttle: 0, brake: 0, steer: 0, steerDeg: 0, ebrake: false, clutch: false, shiftUp: false, shiftDown: false, ...o });
const setCamber = (v, g) => { for (const t of v.tyres) t.staticCamber = g * DEG; };
const sumLatAbs = (v) => v.wheels.reduce((a, w) => a + Math.abs(w.fLat), 0);

// 1) NO thrust at rest: a stationary cambered car develops no lateral force from camber (Vref=0
//    -> VsyCam=0). Compare camber vs no-camber sitting still -> identical.
{
  const a = new Vehicle(0, 0, 0); applyPreset("gtr_r35", a); setCamber(a, 4);
  const b = new Vehicle(0, 0, 0); applyPreset("gtr_r35", b);
  // brake held so the DCT idle-creep can't roll it -> genuinely at rest (Vref = 0)
  for (let f = 0; f < 80; f++) { a.update(PHYSICS_DT, C({ brake: 1 })); b.update(PHYSICS_DT, C({ brake: 1 })); }
  ok(a.speed < 1e-3 && Math.abs(sumLatAbs(a) - sumLatAbs(b)) < 1e-6, `at rest (v=${a.speed.toExponential(1)}): camber makes no lateral force (Vref=0 -> no thrust)`);
}

// 2) BUILDUP through relaxation + 3) RELEASE. Roll straight with camber (the camber thrust of
//    the two front wheels is mirror-cancelling for net Fy, so track a single wheel's |fLat| as
//    it builds from motion start; then zero the camber and watch it decay).
{
  const v = new Vehicle(0, 0, 0); applyPreset("gtr_r35", v); setCamber(v, 5);
  for (let f = 0; f < 120; f++) v.update(PHYSICS_DT, C({ throttle: 1 })); // get rolling straight
  const early = Math.abs(v.wheels[0].fLat);
  for (let f = 0; f < 60; f++) v.update(PHYSICS_DT, C({ throttle: 0.3 }));
  const settled = Math.abs(v.wheels[0].fLat);
  setCamber(v, 0); // remove camber
  for (let f = 0; f < 60; f++) v.update(PHYSICS_DT, C({ throttle: 0.3 }));
  const released = Math.abs(v.wheels[0].fLat);
  ok(settled > early * 0.5 && settled > 50 && released < settled * 0.3,
    `rolling camber builds a lateral force (${early.toFixed(0)} -> ${settled.toFixed(0)} N) and releases when camber goes (-> ${released.toFixed(0)} N)`);
}

// 4) SIGN + 5) EMERGENT CROSSOVER: fixed sub-limit steer, sweep static camber, measure steady
//    lateral accel (yawRate*speed). Negative (helpful) camber must beat positive, and the curve
//    must PEAK at some negative camber then fall (thrust gain overtaken by Stage-2 loss) --
//    reported, not required to sit in a fixed range.
{
  const steadyAy = (g) => {
    const v = new Vehicle(0, 0, 0); applyPreset("aventador", v); setCamber(v, g);
    const full = (v.cfg.maxSteer * 180 / Math.PI) * v.cfg.steeringRatio;
    let ay = 0;
    for (let f = 0; f < 600; f++) { v.update(PHYSICS_DT, f < 160 ? C({ throttle: 1 }) : C({ throttle: 0.35, steerDeg: 0.35 * full })); if (f >= 560) ay += v.yawRate * v.speed; }
    return ay / 40;
  };
  const sweep = [4, 0, -2, -4, -6, -8, -12, -18].map((g) => [g, steadyAy(g)]);
  const peak = sweep.reduce((a, b) => (b[1] > a[1] ? b : a));
  const ayPos = steadyAy(2), ayNeg = steadyAy(-2);
  const excess = sweep[sweep.length - 1][1]; // -18 deg
  ok(ayNeg > ayPos && peak[0] < 0 && peak[1] > excess,
    `helpful camber is NEGATIVE (ay -2deg ${ayNeg.toFixed(3)} > +2deg ${ayPos.toFixed(3)}); grip peaks at ${peak[0]}deg (${peak[1].toFixed(3)}) then falls to ${excess.toFixed(3)} at -18deg -- emergent optimum`);
  console.log(`  camber sweep (aventador steady ay): ${sweep.map(([g, a]) => `${g}:${a.toFixed(2)}`).join("  ")}`);
}

// 6) CAMBER-DRIVEN SLIDING stays FINITE: a slick at low pressure and extreme camber can push
//    the deflection past breakaway on a STRAIGHT roll (Vsx~Vsy~0) -- the branch where the old
//    raw-Vsy sliding path produced 0/0 NaN. All force states must be finite, and a straight-
//    rolling wheel must carry a camber-driven lateral slip (the camber velocity is in the slide).
{
  const v = new Vehicle(0, 0, 0); applyPreset("gtr_r35", v);
  for (const t of v.tyres) { t.applyType("slick"); t.pressureColdPa = 140000; t.staticCamber = 82 * DEG; }
  let finite = true, sawLatSlip = false;
  for (let f = 0; f < 300; f++) {
    v.update(PHYSICS_DT, C({ throttle: 0.5 }));
    for (const w of v.wheels) {
      if (![w.fLat, w.ux, w.uy, w.slipAngle, w.slipRatio].every(Number.isFinite)) finite = false;
      if (Math.abs(w.omega) > 1 && Math.abs(w.slipAngle) > 1e-4) sawLatSlip = true;
    }
  }
  ok(finite && sawLatSlip, `camber-driven sliding (slick, 82deg, straight): all states finite (no 0/0 NaN), lateral slip carries the camber`);
}

// 7) CONTINUITY across breakaway: ramping camber smoothly on a straight-cruising wheel must not
//    jump the lateral force (symmetric static camber keeps the car straight, so one wheel's fLat
//    is isolated). The old bug dropped the camber term in the sliding branch -> a step at breakaway.
{
  const v = new Vehicle(0, 0, 0); applyPreset("gtr_r35", v);
  for (const t of v.tyres) t.applyType("slick");
  for (let f = 0; f < 160; f++) v.update(PHYSICS_DT, C({ throttle: 1 })); // get rolling
  let prev = v.wheels[0].fLat, maxJump = 0;
  for (let f = 0; f < 300; f++) {
    const g = (f / 300) * 60 * DEG; // ramp camber 0 -> 60deg smoothly (through breakaway)
    for (const t of v.tyres) t.staticCamber = g;
    v.update(PHYSICS_DT, C({ throttle: 0.3 }));
    maxJump = Math.max(maxJump, Math.abs(v.wheels[0].fLat - prev));
    prev = v.wheels[0].fLat;
  }
  ok(maxJump < 150, `force continuous across the stick->slide breakaway under a camber ramp (max 1-frame jump ${maxJump.toFixed(1)} N)`);
}

// 8) FORWARD vs REVERSE sign: camber thrust must FLIP with roll direction (the conical path
//    reverses). Coast at +/-12 m/s with the same static camber; a wheel's lateral force reverses.
{
  const coastFLat = (dir) => {
    const v = new Vehicle(0, 0, 0); applyPreset("gtr_r35", v);
    for (const t of v.tyres) t.staticCamber = 5 * DEG;
    v.vx = dir * 12; v.vy = 0; // world velocity (heading 0)
    for (const w of v.wheels) w.omega = (dir * 12) / w.radius; // rolling at that speed
    for (let f = 0; f < 25; f++) v.update(PHYSICS_DT, C()); // coast (no drive/brake)
    return v.wheels[0].fLat;
  };
  const fwd = coastFLat(1), rev = coastFLat(-1);
  ok(fwd * rev < 0 && Math.abs(fwd) > 20 && Math.abs(rev) > 20,
    `camber thrust flips sign with roll direction: forward ${fwd.toFixed(0)} N, reverse ${rev.toFixed(0)} N (opposite)`);
}

// 9) CONTINUITY through WHEEL LOCK: hold a cambered wheel at a fixed vx (car moving 12 m/s) and
//    sweep its omega through 0 -- i.e. a wheel locking while the car still rolls. The camber wind
//    uses the signed TREAD speed omega*r, so fLat passes smoothly through omega=0 (locked -> no
//    thrust); sign(omega)*Vref would step by ~2*Vref*tan(alpha) at the crossing.
{
  const fLatAtOmega = (omega) => {
    const v = new Vehicle(0, 0, 0); applyPreset("gtr_r35", v);
    for (const t of v.tyres) t.staticCamber = 5 * DEG;
    for (let f = 0; f < 25; f++) { v.vx = 12; v.vy = 0; v.yawRate = 0; for (const w of v.wheels) w.omega = omega; v.update(PHYSICS_DT, C()); } // hold state, let uy settle
    return v.wheels[0].fLat;
  };
  const omegas = []; for (let o = 3; o >= -3; o -= 0.25) omegas.push(o); // tread speed +~1 .. -~1 m/s, through lock
  const fs = omegas.map(fLatAtOmega);
  let maxStep = 0, atLock = 0;
  for (let k = 1; k < fs.length; k++) { const step = Math.abs(fs[k] - fs[k - 1]); maxStep = Math.max(maxStep, step); if (Math.abs(omegas[k]) < 0.13) atLock = Math.max(atLock, step); }
  ok(fs.every(Number.isFinite) && atLock < 40 && maxStep < 60,
    `fLat continuous as a cambered wheel locks (omega through 0 at 12 m/s): max step near lock ${atLock.toFixed(1)} N, worst ${maxStep.toFixed(1)} N`);
}

// 10) WHEELSPIN: camber thrust scales with the TREAD speed omega*r, not the (tiny) ground speed.
//     Hold the car barely moving (vFwd ~ 1 m/s) with the wheels spinning fast (omega*r ~ 5 m/s)
//     -> Vref = omega*r, so the camber-equivalent slip is the FULL alpha_gamma (not reduced by
//     the small vFwd). The spinning wheel's slip angle should be ~= -alpha_gamma (had we keyed
//     the wind off vFwd instead of omega*r, it would be ~5x smaller).
{
  const v = new Vehicle(0, 0, 0); applyPreset("gtr_r35", v);
  for (const t of v.tyres) t.staticCamber = 5 * DEG;
  for (let f = 0; f < 25; f++) { v.vx = 1; v.vy = 0; v.yawRate = 0; for (const w of v.wheels) w.omega = 20; v.update(PHYSICS_DT, C()); } // allow for spin-down over four substeps
  const w = v.wheels[0], t = v.tyres[0];
  const g = t.radiusGeometry(w.load, t.verticalRate()), patch = t.brushContactPatch(w.load, g);
  const alphaGamma = t.camberSlip(w.load, t.staticCamber * v.layout.wheels[0].side, g.effectiveRollingRadius, patch); // full alpha_gamma at this load/camber
  const ratio = -w.slipAngle / alphaGamma; // slip angle carries the FULL camber slip (ratio ~ 1)
  ok(Math.abs(w.omega * t.radius) > Math.abs(v.localVx) * 3 && alphaGamma > 1e-4 && ratio > 0.6 && ratio < 1.4,
    `wheelspin (omega*r=${(w.omega * t.radius).toFixed(1)} >> vFwd=${v.localVx.toFixed(1)}): slip angle carries full alpha_gamma (ratio ${ratio.toFixed(2)} ~ 1, not ~0.2 as ground-speed keying would give)`);
}

console.log(failed ? "\nFAIL" : "\nOK  Stage 3 camber thrust wired + physical");
process.exit(failed ? 1 : 0);
