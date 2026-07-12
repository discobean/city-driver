// Stage 3: contact-relative camber geometry, contactRelativeCamber(chassisCamber, wheelHeading,
// roadNormal). WIRED into the force path (feeds both the Stage-2 capacity loss and the Stage-3
// thrust), so banking / uneven terrain is treated correctly. Covers flat ground, +/- banking,
// left/right wheels, steering on a bank, mirror symmetry, longitudinal grade, combined
// grade+bank, arbitrary normals, and the direct asin(dot) identity.

import { contactRelativeCamber } from "../src/vehicle.js";

const DEG = Math.PI / 180;
let failed = false;
const ok = (cond, msg) => { console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`); if (!cond) failed = true; };
const near = (a, b, tol = 1e-9) => Math.abs(a - b) <= tol;

// A road banked by `bank` (rad) about the travel direction `heading` (Z rotated about the
// longitudinal axis): n = (sinθ·sinβ, −cosθ·sinβ, cosβ). Flat when bank = 0.
const bankedNormal = (heading, bank) => [Math.sin(heading) * Math.sin(bank), -Math.cos(heading) * Math.sin(bank), Math.cos(bank)];
const FLAT = [0, 0, 1];

// 1) FLAT ground: contact camber == chassis camber, for any camber and any heading/steer.
{
  let allOk = true;
  for (const g of [-6, -2, 0, 3, 8]) for (const h of [0, 30, 90, 200]) {
    if (!near(contactRelativeCamber(g * DEG, h * DEG, FLAT), g * DEG)) allOk = false;
  }
  ok(allOk, `flat ground: contact camber == chassis camber for every camber x heading (steer on flat never changes camber)`);
}

// 2) POSITIVE / NEGATIVE banking, zero chassis camber: |contact camber| == bank angle, and
//    +bank / -bank mirror (opposite sign).
{
  const heading = 0;
  const cp = contactRelativeCamber(0, heading, bankedNormal(heading, 5 * DEG));
  const cm = contactRelativeCamber(0, heading, bankedNormal(heading, -5 * DEG));
  ok(near(Math.abs(cp), 5 * DEG) && near(Math.abs(cm), 5 * DEG) && near(cp, -cm),
    `zero-camber wheel on a bank is cambered by the bank angle: +5deg -> ${(cp / DEG).toFixed(2)}deg, -5deg -> ${(cm / DEG).toFixed(2)}deg (mirror)`);
}

// 3) LEFT / RIGHT wheels on the SAME bank: same bank contribution, differ only by their static
//    camber (staticCamber*side, opposite L/R). So (left - right) == 2*staticCamber.
{
  const bank = 4 * DEG, heading = 0, staticC = 2 * DEG; // side +1 left, -1 right
  const left = contactRelativeCamber(staticC * 1, heading, bankedNormal(heading, bank));
  const right = contactRelativeCamber(staticC * -1, heading, bankedNormal(heading, bank));
  // both see the same bank; the difference is the static-camber mirror, 2*staticC to first order
  ok(Math.abs((left - right) - 2 * staticC) < 5e-4,
    `left/right on a bank differ by the static-camber mirror (left ${(left / DEG).toFixed(2)}deg, right ${(right / DEG).toFixed(2)}deg, diff ${((left - right) / DEG).toFixed(2)}deg ~ 2x static ${(2 * staticC / DEG).toFixed(1)}deg)`);
}

// 4) STEERING on a bank: steering rotates the wheel relative to the bank axis, so the bank's
//    LATERAL component (hence contact camber) changes. Steering to align the wheel with the
//    bank/travel axis leaves the full bank as camber; steering 90deg across it removes it.
{
  const bank = 6 * DEG, n = bankedNormal(0, bank); // bank about the x-axis (heading 0)
  const straight = contactRelativeCamber(0, 0, n);          // wheel along the bank axis -> full bank
  const across = contactRelativeCamber(0, 90 * DEG, n);     // wheel across the bank -> bank is longitudinal, ~0 camber
  ok(Math.abs(Math.abs(straight) - 6 * DEG) < 1e-9 && Math.abs(across) < 1e-9 && Math.abs(straight) > Math.abs(across),
    `steering on a bank changes contact camber: along-axis ${(straight / DEG).toFixed(2)}deg (full bank), across-axis ${(across / DEG).toFixed(2)}deg (~0)`);
}

// 5) MIRROR symmetry: reflecting the scene left<->right (flip chassis camber AND the road's
//    lateral tilt) negates the contact camber.
{
  let allOk = true;
  for (const g of [1, 4, -3]) for (const b of [3, -5]) for (const h of [0, 25]) {
    const orig = contactRelativeCamber(g * DEG, h * DEG, bankedNormal(h * DEG, b * DEG));
    // mirror about the wheel's longitudinal plane: camber -> -camber, bank -> -bank (lateral flip)
    const mir = contactRelativeCamber(-g * DEG, h * DEG, bankedNormal(h * DEG, -b * DEG));
    if (!near(orig, -mir, 1e-12)) allOk = false;
  }
  ok(allOk, `mirror symmetry: flipping camber + bank negates contact camber exactly`);
}

// A road with longitudinal GRADE (pitched about the lateral axis): n tilts toward the rolling
// direction L. n = (cosθ·sinG, sinθ·sinG, cosG). This is the normal component atan2 mishandled.
const gradeNormal = (heading, grade) => [Math.cos(heading) * Math.sin(grade), Math.sin(heading) * Math.sin(grade), Math.cos(grade)];
// The wheel spin axis, computed INDEPENDENTLY here for the identity test.
const spinAxis = (chassisCamber, heading) => [-Math.sin(heading) * Math.cos(chassisCamber), Math.cos(heading) * Math.cos(chassisCamber), Math.sin(chassisCamber)];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = (v) => { const m = Math.hypot(...v); return [v[0] / m, v[1] / m, v[2] / m]; };

// 6) PURE LONGITUDINAL GRADE with nonzero chassis camber: the grade is about the lateral axis,
//    so the vertical camber-lean projects onto a tilted normal -> contact camber = asin(sinγ·cosG),
//    slightly LESS than chassis camber (this is exactly where atan2 was wrong).
{
  const g = 6 * DEG, grade = 25 * DEG, heading = 40 * DEG;
  const got = contactRelativeCamber(g, heading, gradeNormal(heading, grade));
  const expect = Math.asin(Math.sin(g) * Math.cos(grade));
  ok(near(got, expect) && got < g && got > 0, `pure longitudinal grade: contact camber ${(got / DEG).toFixed(3)}deg = asin(sinγ·cosG) ${(expect / DEG).toFixed(3)}deg (< chassis ${g / DEG}deg)`);
}

// 7) SIMULTANEOUS grade AND bank (the normal has BOTH rolling-axis and lateral components) ==
//    the asin(dot) definition. atan2 distorted this case.
{
  const heading = 35 * DEG, grade = 18 * DEG, bank = 12 * DEG, g = 4 * DEG;
  // compose: tilt Z by grade about lateral, then by bank about longitudinal, then renormalise
  const gN = gradeNormal(heading, grade), bN = bankedNormal(heading, bank);
  const n = norm([gN[0] + bN[0], gN[1] + bN[1], gN[2] + bN[2] - 1]); // combined, renormalised
  const got = contactRelativeCamber(g, heading, n);
  const expect = Math.asin(Math.max(-1, Math.min(1, dot(n, spinAxis(g, heading)))));
  ok(near(got, expect), `grade+bank combined: contact camber ${(got / DEG).toFixed(3)}deg == asin(n·S) ${(expect / DEG).toFixed(3)}deg`);
}

// 8) ARBITRARY normalized normals x headings x cambers: identity against asin(clamp(dot(n, S))).
{
  let allOk = true, cases = 0;
  const raws = [[0.1, -0.2, 0.97], [-0.3, 0.15, 0.94], [0.25, 0.25, 0.93], [-0.05, -0.4, 0.9], [0.4, 0.1, 0.91]];
  for (const raw of raws) for (const h of [0, 47, 123, 250, 310]) for (const g of [-7, 0, 5]) {
    const n = norm(raw), got = contactRelativeCamber(g * DEG, h * DEG, n);
    const expect = Math.asin(Math.max(-1, Math.min(1, dot(n, spinAxis(g * DEG, h * DEG)))));
    if (!near(got, expect, 1e-12)) allOk = false;
    cases++;
  }
  ok(allOk, `${cases} arbitrary normals x headings x cambers: contact camber === asin(clamp(dot(normal, spinAxis)))`);
}

// 9) zero everything -> zero
ok(contactRelativeCamber(0, 0, FLAT) === 0, `zero camber on flat ground -> 0`);

console.log(failed ? "\nFAIL" : "\nOK  contact-relative camber geometry sane (dormant)");
process.exit(failed ? 1 : 0);
