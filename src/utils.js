// Small math + RNG helpers.

export const RPM = 60 / (2 * Math.PI); // rad/s -> rpm

export const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
export const lerp = (a, b, t) => a + (b - a) * t;
export const sign = (v) => (v < 0 ? -1 : v > 0 ? 1 : 0);

// Roll/pitch/yaw inertia of the body as a uniform box (L long, W wide, H tall).
// Single source so the Vehicle's inertia tensor and the compliant chassis can't
// drift apart. Izz uses the SAME L,W convention; callers that keep a legacy scalar
// yaw inertia just ignore it.
export const boxInertia = (m, L, W, H) => ({
  Ixx: (m * (W * W + H * H)) / 12, // roll  (about the long axis)
  Iyy: (m * (L * L + H * H)) / 12, // pitch (about the lateral axis)
  Izz: (m * (L * L + W * W)) / 12, // yaw   (about the vertical axis)
});

// Move `current` toward `target` by at most `maxDelta` (frame-rate aware easing
// when used with dt-scaled maxDelta).
export function approach(current, target, maxDelta) {
  const d = target - current;
  if (Math.abs(d) <= maxDelta) return target;
  return current + Math.sign(d) * maxDelta;
}

// Deterministic seeded RNG (mulberry32) so the generated city is stable.
export function makeRng(seed) {
  let a = seed >>> 0;
  return function rng() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const randRange = (rng, lo, hi) => lo + (hi - lo) * rng();
export const randInt = (rng, lo, hi) => Math.floor(randRange(rng, lo, hi + 1));
export const pick = (rng, arr) => arr[Math.floor(rng() * arr.length)];
