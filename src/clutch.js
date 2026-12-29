// Dry friction at the end of the substep. Each trial evaluates the drivetrain
// from the SAME initial state, including tyre reactions, LSD and brake stick.
// A sliding plate transmits its capacity in the direction of slip. A sticking
// plate takes just the torque that synchronises the two sides.

// Bracket a decreasing residual. The end stops are the friction limits. On
// each fixed stick/slip region the residual is affine, so interpolation is
// exact. Bisect if successive interpolations fail to shrink the bracket.
function balance(trial, limit) {
  let lo = trial(-limit);
  if (lo.error <= 0) return lo;
  let hi = trial(limit);
  if (hi.error >= 0) return hi;
  let previousWidth = Infinity;
  for (let i = 0; i < 100; i++) {
    const width = hi.x - lo.x;
    const fraction = width > previousWidth / 2 ? 0.5 : lo.error / (lo.error - hi.error);
    const x = lo.x + width * fraction;
    if (x === lo.x || x === hi.x) break;
    const mid = trial(x);
    if (Math.abs(mid.error) < 1e-11) return mid;
    if (mid.error > 0) lo = mid;
    else hi = mid;
    previousWidth = width;
  }
  return Math.abs(lo.error) < Math.abs(hi.error) ? lo : hi;
}

// Efficiency is output power / input power. When the wheels drive the
// engine, the torque required at the wheels is larger than the crank's
// reflected load. Apply the loss in the actual direction of power flow.
function transmitted(torque, carrier, efficiency) {
  return torque * carrier < 0 ? torque / efficiency : torque * efficiency;
}

// free = crank speed after engine torque alone.
export function solveClutch(step, free, mobility, ratio, cap, efficiency) {
  // Trial axle torque sets the shaft speed, hence the impulse required
  // to synchronise. Only the plate capacity limits this impulse.
  const result = balance(x => {
    const { wheels, carrier } = step(x);
    const t = Math.max(-cap, Math.min(cap, (free - ratio * carrier) / mobility));
    const crank = free - t * mobility;
    return { x, wheels, crank, slip: crank - ratio * carrier,
      error: transmitted(t * ratio, carrier, efficiency) - x };
  }, Math.abs(ratio) * cap / efficiency);
  return result;
}

// During a DCT shift both friction plates share one crank and one carrier.
// For a trial carrier speed, order the two input shaft speeds low to high.
// If the crank sticks to the lower shaft, the higher plate pulls at -capHi,
// and vice versa. Project these two candidate torques onto the friction
// limits. This covers both sliding, either sticking and coincident targets.
export function solveCrossover(step, free, mobility, shift, capacity, efficiency) {
  const { fromRatio, toRatio, fromEng, toEng } = shift;
  const a = { r: fromRatio, cap: capacity * fromEng };
  const b = { r: toRatio, cap: capacity * toEng };
  const limit = (a.cap * Math.abs(a.r) + b.cap * Math.abs(b.r)) / efficiency;
  return balance(t => {
    const { wheels, carrier } = step(t);
    const [lo, hi] = a.r * carrier <= b.r * carrier ? [a, b] : [b, a];
    const tLo = Math.max(-lo.cap, Math.min(lo.cap, (free - lo.r * carrier) / mobility + hi.cap));
    const tHi = Math.max(-hi.cap, Math.min(hi.cap, (free - hi.r * carrier) / mobility - lo.cap));
    const crank = free - (tLo + tHi) * mobility;
    const output = transmitted(tLo * lo.r, carrier, efficiency) + transmitted(tHi * hi.r, carrier, efficiency);
    return { x: t, wheels, crank, error: output - t };
  }, limit);
}
