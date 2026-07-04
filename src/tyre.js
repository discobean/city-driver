// Pluggable tyres. Same modular pattern as transmission / driveline / powerplant,
// but fitted PER AXLE -- the car has a front tyre and a rear tyre, each a Tyre
// instance you can pick a TYPE for (a preset bundle of grip + carcass) and set a
// DIAMETER on independently (a free axis). The vehicle's per-wheel force model
// reads `grip`/`cornering`/`relaxLat`/... straight off the relevant axle's tyre.
//
// Diameter isn't cosmetic: `radius` feeds the gearing (axle rad/s -> road speed),
// so a taller tyre is taller gearing -- higher top speed, lazier acceleration,
// and the speedo reads accordingly -- plus more rotating inertia.

import { clamp } from "./utils.js";

const BASE_RADIUS = 0.32; // m -- the reference radius the inertia is quoted at
const BASE_INERTIA = 1.8; // kg.m^2 per wheel at BASE_RADIUS (incl. driveline reflection)

// Normalized linear-range slope of the combined-slip curve: the legacy global
// B*C (1.83 * 1.46). Held constant across every lockGrip so the per-tyre curve
// derivation (see `get curve`) can never silently change a compound's
// below-limit stiffness -- saPeak/srPeak keep their "slip at peak" meaning.
const CURVE_SLOPE = 1.83 * 1.46;

// Tyre types: a preset bundle of the rubber's character, calibrated to the REAL
// compound it represents. The two handling-defining numbers:
//   `grip`      = peak lateral coefficient (μ): touring all-season ~0.9, summer
//                 performance ~1.05-1.15, race slick ~1.4-1.6, A/T on tarmac ~0.7.
//   `cornering` = lateral stiffness; the slip ANGLE at peak grip is atan(2.2/cornering):
//                 a real tyre peaks at ~6-9 deg (slick sharper ~5, A/T vaguer ~12), so
//                 the values are set to land there (sport 17 -> 7.4 deg, slick 22 -> 5.7 deg).
//                 (Earlier defaults peaked at 11-14 deg -- far too soft, which made every
//                 car plough and slide at the limit. saPeak = clamp(2.2/cornering,...).)
// `loadSens` is the LOAD SENSITIVITY: the fraction of grip lost per unit of
// relative overload (Fz/Fz_static - 1). Real rubber makes less grip-per-kg the
// harder you press it, and that concavity is what makes lateral load transfer
// (and its front/rear split) actually move the handling balance. Slicks are the
// most load-sensitive (peaky); off-road/all-terrain the least.
// `trail` is the base PNEUMATIC TRAIL (m): how far behind the contact centre the
// lateral force acts. It sets the self-aligning torque -- the wheel's tendency to
// steer back toward its travel (straight-line stability + self-straightening). It
// shrinks toward 0 as the tyre saturates, so the aligning torque (and steering
// feel) peaks before peak grip then collapses -- the "going light" cue.
// `lockGrip` is the SLIDING/PEAK friction ratio (kinetic/static of the compound):
// it sets the force curve's full-slide plateau per tyre (see `get curve`), so a
// LOCKED wheel -- handbrake, service brake, ESC, any -- falls to sliding grip
// through one mechanism. Dry rubber slides at ~0.7-0.8 of peak; slicks lower
// (peakier compounds shed more), hard drift rubber higher (flatter curve).
export const TYRE_TYPES = [
  { name: "sport",   label: "Sport",    grip: 1.12, lockGrip: 0.70, cornering: 17, longitudinal: 18, relaxLat: 0.55, relaxLong: 0.35, damp: 0.4, loadSens: 0.15, trail: 0.032 }, // summer performance (Model 3 P etc.): ~1.0 g, peak 7.4 deg
  { name: "touring", label: "Touring",  grip: 0.95, lockGrip: 0.75, cornering: 14, longitudinal: 15, relaxLat: 0.65, relaxLong: 0.42, damp: 0.4, loadSens: 0.12, trail: 0.030 }, // all-season road: ~0.85-0.9 g, peak 8.9 deg
  { name: "slick",   label: "Slick",    grip: 1.50, lockGrip: 0.60, cornering: 22, longitudinal: 23, relaxLat: 0.42, relaxLong: 0.28, damp: 0.4, loadSens: 0.22, trail: 0.036 }, // race slick: ~1.5 g, sharp peak 5.7 deg
  { name: "drift",   label: "Drift",    grip: 0.95, lockGrip: 0.80, cornering: 12, longitudinal: 14, relaxLat: 0.6,  relaxLong: 0.4,  damp: 0.4, loadSens: 0.10, trail: 0.030 }, // hard, slide-friendly: ~0.95 g, broad/forgiving peak 10.4 deg
  { name: "offroad", label: "Off-road", grip: 0.75, lockGrip: 0.75, cornering: 10, longitudinal: 11, relaxLat: 0.75, relaxLong: 0.5,  damp: 0.4, loadSens: 0.08, trail: 0.026 }, // A/T on tarmac: ~0.7 g, vague peak 12.4 deg
];

// The sliders a tyre presents to the tuning panel (they target the tyre instance,
// not the global config). Diameter is shown; radius is the stored value.
const TYRE_CONTROLS = [
  { key: "grip", label: "Grip (μ)", min: 0.6, max: 2.5, step: 0.05, fmt: (v) => v.toFixed(2) },
  { key: "cornering", label: "Cornering stiff.", min: 4, max: 24, step: 0.5, fmt: (v) => v.toFixed(1) },
  { key: "longitudinal", label: "Long. stiff.", min: 6, max: 30, step: 0.5, fmt: (v) => v.toFixed(1) },
  { key: "lockGrip", label: "Sliding grip", min: 0.2, max: 0.95, step: 0.05, fmt: (v) => v.toFixed(2) },
  { key: "loadSens", label: "Load sens.", min: 0, max: 0.4, step: 0.01, fmt: (v) => v.toFixed(2) },
  { key: "ratedLoad", label: "Rated load", min: 1500, max: 7000, step: 100, fmt: (v) => `${Math.round(v)} N` },
  { key: "trail", label: "Pneumatic trail", min: 0, max: 0.08, step: 0.005, fmt: (v) => `${(v * 100).toFixed(1)} cm` },
  { key: "camberStiff", label: "Camber stiff.", min: 0, max: 5, step: 0.1, fmt: (v) => (v === 0 ? "off" : v.toFixed(1)) },
  { key: "camberGain", label: "Camber gain", min: 0, max: 1.2, step: 0.05, fmt: (v) => v.toFixed(2) },
  { key: "staticCamber", label: "Static camber", min: -0.06, max: 0.06, step: 0.005, fmt: (v) => `${(v * 57.3).toFixed(1)}°` },
  { key: "camberGripGain", label: "Camber grip", min: 0, max: 5, step: 0.1, fmt: (v) => v.toFixed(1) },
  { key: "muLongScale", label: "Long grip ×", min: 0.7, max: 1.3, step: 0.01, fmt: (v) => v.toFixed(2) },
  { key: "muLatScale", label: "Lat grip ×", min: 0.7, max: 1.3, step: 0.01, fmt: (v) => v.toFixed(2) },
  { key: "peakSlipLoadGain", label: "Peak-slip load gain", min: 0, max: 0.6, step: 0.05, fmt: (v) => (v === 0 ? "off" : v.toFixed(2)) },
  { key: "radius", label: "Diameter", min: 0.26, max: 0.42, step: 0.005, fmt: (v) => `${Math.round(v * 200)} cm` },
  { key: "width", label: "Tyre width", min: 0.135, max: 0.36, step: 0.005, fmt: (v) => `${Math.round(v * 1000)} mm` },
  { key: "aspectRatio", label: "Aspect ratio", min: 0.25, max: 0.75, step: 0.05, fmt: (v) => `${Math.round(v * 100)}%` },
];

export class Tyre {
  constructor(typeName = "sport", radius = BASE_RADIUS) {
    this.applyType(typeName);
    this.radius = radius;
    // Carcass geometry (BASELINE, rendering-only for now -- no physics reads it
    // yet). Honest dimensions chosen so a 225/45R17 lands at the reference 0.32 m
    // radius: outer radius = rim radius + sidewall = 0.216 + 0.225*0.45 = 0.317.
    // `width` is the section width (m); `aspectRatio` is sidewall/width, which
    // fixes the rim (alloy) radius via `rimRadius`. These are the hooks the later
    // patch/pressure/temperature physics will consume (see the roadmap).
    this.width = 0.225; // section width (m)
    this.aspectRatio = 0.45; // sidewall height / section width
    // Rated load (N): the vertical load this tyre's grip (mu) is quoted at. Load
    // sensitivity is measured RELATIVE to it. A tyre property -- independent of
    // the car's CG -- so the Vehicle seeds it per corner at build time, after
    // which it stays put (changing mass/CG no longer silently re-references grip).
    this.ratedLoad = 3500;
    // Camber: a leaned wheel makes a sideways "camber thrust". camberStiff is the
    // thrust per radian of camber (x load); 0 = OFF (default, byte-identical). Body
    // roll tilts the wheel by camberGain*roll; staticCamber is a constant alignment
    // lean (rad). Per-corner setup values, independent of the compound.
    this.camberStiff = 0;
    this.camberGain = 0.8;
    this.staticCamber = 0;
    this.camberGripGain = 2.0; // how much INTO-turn camber widens the lateral grip ceiling
    // Friction-envelope shape. muLongScale / muLatScale turn the friction CIRCLE
    // into an ellipse (e.g. 1.1 / 0.95 = more longitudinal than lateral grip).
    // peakSlipLoadGain grows the slip-at-peak with load (real tyres need more slip
    // to reach peak when heavily loaded). All defaults (1, 1, 0) reproduce the
    // isotropic, load-independent circle exactly.
    this.muLongScale = 1;
    this.muLatScale = 1;
    this.peakSlipLoadGain = 0;
  }

  // Apply a type preset -- sets the rubber character but LEAVES the radius alone
  // (diameter is a free axis, independent of the compound).
  applyType(name) {
    const t = TYRE_TYPES.find((x) => x.name === name) || TYRE_TYPES[0];
    this.type = t.name;
    this.grip = t.grip;
    this.lockGrip = t.lockGrip;
    this.cornering = t.cornering;
    this.longitudinal = t.longitudinal;
    this.relaxLat = t.relaxLat;
    this.relaxLong = t.relaxLong;
    this.damp = t.damp;
    this.loadSens = t.loadSens;
    this.trail = t.trail;
  }

  // Rotating inertia grows with size (~ m r^2). Bigger tyre = lazier to spin up.
  get inertia() {
    const k = this.radius / BASE_RADIUS;
    return BASE_INERTIA * k * k;
  }

  // Rim (alloy) radius: the outer radius less the sidewall (width * aspect).
  // Floored so a fat/low-profile combination can't invert the rim. Baseline
  // geometry for rendering; the eventual sidewall-stiffness / pressure model
  // will read the same numbers.
  get rimRadius() {
    return Math.max(0.05, this.radius - this.width * this.aspectRatio);
  }

  // Combined-slip curve shape, PER TYRE, derived from lockGrip (the rubber's
  // sliding/peak friction ratio) with the Magic-Formula E shape factor. Three
  // constraints pin the three DOF -- nothing is tuned:
  //   plateau (full slide)  sin(C*pi/2) = lockGrip  ->  C = 2 - (2/pi)*asin(lockGrip)
  //   linear-range slope    f'(0) = C*B = S0        ->  B = S0/C   (S0 = the legacy
  //     1.46*1.83 slope, so every compound's below-limit stiffness is UNCHANGED --
  //     cornering/longitudinal keep their meaning through saPeak/srPeak)
  //   peak at rho = 1, value 1                      ->  E = (B - T)/(B - atan B),
  //     T = tan(pi/(2C))  (E merely reshapes the approach; slope is E-independent)
  // rhoSlide is where the post-peak curve is within the model's declared 3%
  // convergence tolerance of the plateau -- the slip beyond which the patch is
  // fully sliding. It feeds the kernel's Dahl saturation term (vehicle.js): a
  // non-rotating sliding wheel's deflection parks THERE (kinetic force), instead
  // of winding without bound. All cached on lockGrip.
  get curve() {
    if (this._curve && this._curve.lockGrip === this.lockGrip) return this._curve;
    const Lk = clamp(this.lockGrip, 0.2, 0.95); // C -> 1 (no peak) is the degenerate limit
    const C = 2 - (2 / Math.PI) * Math.asin(Lk);
    const B = CURVE_SLOPE / C;
    const T = Math.tan(Math.PI / (2 * C));
    const E = (B - T) / (B - Math.atan(B));
    // PHI written as B*rho*(1-E) + E*atan(B*rho): algebraically identical to the
    // textbook B*rho - E*(B*rho - atan(B*rho)) but Inf-SAFE -- a non-rotating
    // slide evaluates f(Infinity) and the textbook form is Inf - Inf = NaN; this
    // form gives the analytic kinetic limit sin(C*pi/2) = lockGrip exactly
    // (E < 1 across the whole domain, so the Inf term keeps its sign).
    const f = (rho) => {
      const br = B * rho;
      return Math.sin(C * Math.atan(br * (1 - E) + E * Math.atan(br)));
    };
    this._curve = { lockGrip: this.lockGrip, B, C, E, f };
    return this._curve;
  }

  // Effective grip at a given vertical load. `grip` is the μ at the tyre's RATED
  // load; load sensitivity bends μ down as the tyre is pressed harder than that
  // and up as it goes light -- a linear falloff, floored/capped so μ stays sane
  // at extreme load. This concavity is the mechanism behind weight-transfer
  // handling: an overloaded outer tyre can't repay the grip its lightened inner
  // partner lost, so an axle (or the car) that piles on transfer makes less total
  // grip. Referencing the RATED load (a tyre constant) rather than the live
  // static corner load decouples this from where the CG sits.
  gripAt(load) {
    if (!(this.ratedLoad > 0)) return this.grip;
    const rel = load / this.ratedLoad - 1; // 0 at the rated load
    return this.grip * clamp(1 - this.loadSens * rel, 0.35, 1.6);
  }

  get controls() { return TYRE_CONTROLS; }

  // Persist / restore the full tuned state (type + any slider overrides + size).
  serialize() {
    return {
      type: this.type, radius: this.radius, width: this.width, aspectRatio: this.aspectRatio,
      grip: this.grip, lockGrip: this.lockGrip,
      cornering: this.cornering, longitudinal: this.longitudinal,
      relaxLat: this.relaxLat, relaxLong: this.relaxLong, damp: this.damp,
      loadSens: this.loadSens, trail: this.trail, ratedLoad: this.ratedLoad,
      camberStiff: this.camberStiff, camberGain: this.camberGain, staticCamber: this.staticCamber,
      camberGripGain: this.camberGripGain,
      muLongScale: this.muLongScale, muLatScale: this.muLatScale, peakSlipLoadGain: this.peakSlipLoadGain,
    };
  }
  restore(o) {
    if (!o) return;
    if (o.type) this.applyType(o.type);
    for (const k of ["radius", "width", "aspectRatio", "grip", "lockGrip", "cornering", "longitudinal", "relaxLat", "relaxLong", "damp", "loadSens", "trail", "ratedLoad", "camberStiff", "camberGain", "staticCamber", "camberGripGain", "muLongScale", "muLatScale", "peakSlipLoadGain"]) {
      if (typeof o[k] === "number") this[k] = o[k];
    }
  }
}

export function makeTyre(typeName, radius) {
  return new Tyre(typeName, radius);
}
