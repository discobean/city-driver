// Pluggable tyres. Same modular pattern as transmission / driveline / powerplant,
// but fitted PER AXLE -- the car has a front tyre and a rear tyre, each a Tyre
// instance you can pick a TYPE for (a preset bundle of grip + carcass) and set a
// DIAMETER on independently (a free axis). The vehicle's per-wheel force model
// reads grip/capacity, derived brush stiffness, relaxation and geometry off the relevant tyre.
//
// Diameter isn't cosmetic: `radius` feeds the gearing (axle rad/s -> road speed),
// so a taller tyre is taller gearing -- higher top speed, lazier acceleration,
// and the speedo reads accordingly -- plus more rotating inertia.

import { clamp } from "./utils.js";

const BASE_RADIUS = 0.32; // m -- the default carcass radius (a round 225/45R17-ish)
// The baseline carcass geometry (a 225/45R17-ish reference). ONE source of truth
// for the default size, shared by the constructor, `resetSize()` (car swaps + the
// tuning-panel Reset), so a car that leaves `modes.wheels` unset always lands on a
// consistent radius/width/aspect/rim -- never on the previous car's fitted size.
// (radius is held at the round BASE_RADIUS 0.32, not the exact 0.317 a true
// 225/45R17 computes -- keeping the reference tidy.)
const BASE_WIDTH = 0.225; // section width (m)
const BASE_ASPECT = 0.45; // sidewall height / section width

const MM_PER_IN = 25.4; // rim diameter is quoted in inches
const GRAVITY = 9.81;

// --- Rotating inertia from explicit component masses --------------------------
// The wheel assembly's rotating parts are the TYRE, the RIM (wheel) and the
// brake disc + HUB -- each a distinct part with its own mass and its own radius of
// gyration, so inertia = SUM m_i * k_i^2 (the assembly's true integral(r^2 dm)).
// This deliberately does NOT touch cfg.unsprungMass: the upright, caliper and
// control arms are unsprung but do NOT rotate, and their share of unsprung mass
// varies wildly (Fiat vs supercar vs live-axle SUV vs bus). unsprungMass is left
// to the vertical (quarter-car) dynamics; the rotating masses are their own axis.
//
// Component masses are AUTHORED per axle when a preset overrides them (a heavy
// truck tyre + steel rim on the bus); otherwise they DEFAULT to physical
// construction estimates from the fitted size:
//   tyre : casing+tread wrapping the circumference -> areal density * width * 2*pi*r
//   rim  : alloy wheel, scaling with rim diameter * section width
//   hub  : brake disc + hub + bearing, clustered near the axle
// The default estimates land a 225/45R17 assembly at ~11 kg tyre + ~9 kg rim + ~8 kg
// hub (~28 kg rotating, the balance of a ~45 kg corner being the non-rotating parts).
const TYRE_AREAL = 24.5;  // kg/m^2 of tread footprint (calibrates 225/45R17 -> ~11 kg)
const RIM_AREAL = 95;     // kg / (rim-dia.m * width.m) for a cast-alloy wheel
const HUB_PER_RIMDIA = 18.5; // kg per m of rim diameter (disc + hub + bearing)
const K_TYRE = 0.92; // tyre radius of gyration, as a fraction of OUTER radius (a tread ring)
const K_RIM = 0.70;  // rim  radius of gyration, as a fraction of rim radius (barrel + spokes)
const K_HUB = 0.45;  // disc+hub radius of gyration, as a fraction of rim radius (annulus near the axle)
function defaultTyreMass({ width, radius }) { return TYRE_AREAL * width * 2 * Math.PI * radius; }
function defaultRimMass({ width, radius, aspectRatio }) { return RIM_AREAL * 2 * (radius - width * aspectRatio) * width; }
function defaultHubMass({ width, radius, aspectRatio }) { return HUB_PER_RIMDIA * 2 * (radius - width * aspectRatio); }

// --- Inflation pressure + nominal contact-patch geometry ----------------------
// A pneumatic tyre is a pressure vessel: to first order the vertical load is carried
// by the inflation pressure acting over the contact patch, so patch AREA = load /
// patch-pressure. This gives real, load- and pressure-dependent geometry with NO
// tuning -- the physical foundation the transient, camber and Stage-9 vertical
// stiffness models consume.
//
// The load is carried by the pressure DIFFERENTIAL across the carcass (atmosphere
// pushes back on the outside everywhere but the patch), so the load-bearing pressure
// is GAUGE, not absolute:
//   p_gauge = pressureColdPa                                      [cold gauge pressure]
//   p_patch = carcassFactor * p_gauge                             [mean contact pressure]
//   area    = load / p_patch
//   width   = PATCH_WIDTH_FRAC * sectionWidth  (reduced model, below)
//   length  = area / width
// (pressureAbs = pressureColdPa + P_ATM is kept ONLY for the future gas-law model,
// where absolute pressure and temperature scale together -- it is NOT the patch pressure.)
//
// carcassFactor (>= 1) is the one honest fudge made EXPLICIT: the carcass/sidewall
// carries ~20-35% of the load in parallel with the air, so the mean contact pressure
// is really ~1.1-1.4x gauge and area = load/p_gauge alone OVER-reads the patch.
// Kept at 1.0 here (pure membrane) and exposed per tyre so it can be raised (or made
// construction-dependent) later WITHOUT a silent hidden constant -- it will matter
// once relaxation length is tied to patch length (an over-long patch -> over-long sigma).
const P_ATM = 101325; // Pa, standard atmosphere (gauge -> absolute)
const PA_PER_PSI = 6894.757; // exact-enough lbf/in^2 -> Pa; pressure is stored in Pa and only DISPLAYED in psi
const PSI = (pa) => pa / PA_PER_PSI;
const DEFAULT_PRESSURE_PA = 230000; // Pa gauge (~2.3 bar): a sane car cold placard pressure
// Effective contact WIDTH as a fraction of section width. The tread that actually
// touches is narrower than the nominal section (rounded crown + shoulders). This is a
// REDUCED construction model held constant for now -- it is NOT tuned per vehicle, and
// load/pressure-dependent widening + camber-driven narrowing arrive with the strip model.
const PATCH_WIDTH_FRAC = 0.8;
// Absolute tread crown radius from the authored dimensionless `treadCrownRatio`, scaling as the
// contact WIDTH SQUARED (not linearly). At the base tread width it equals ratio*REF_PATCH_WIDTH
// (unchanged, so the compound's base meaning is preserved), but a WIDER tyre gets a proportionally
// FLATTER crown. That holds the contact patch at ~the same fraction of the tread across every size --
// with linear (geometrically-similar) scaling the patch width grew only as sqrt(width) while the tread
// grew as width, so a fat tyre laid a thin contact strip. width^2 makes the crown chord grow WITH the
// tread. (REF_PATCH_WIDTH is defined below; inlined here as PATCH_WIDTH_FRAC*BASE_WIDTH to avoid a TDZ.)
const crownRadiusFromRatio = (treadCrownRatio, width) => {
  const contactWidth = PATCH_WIDTH_FRAC * width;
  return (treadCrownRatio * contactWidth * contactWidth) / (PATCH_WIDTH_FRAC * BASE_WIDTH);
};

// --- Width strips: normal-load distribution across the patch under camber ---------
// ACTIVE: drives the camber capacity ratio (camberCapacityRatio -> the common force
// capacity), which REPLACED the old camberGripGain shortcut. The patch cross-section is a
// Winkler bed of K vertical springs across the width: a cambered rim tilts, so strip k's
// compression is delta0 - y_k*tan(camber) and its load is k_k*max(0, compression) -- a
// shoulder LIFTS where the compression goes non-positive. delta0 is solved (active set) so
// the strip loads sum to the per-tyre load. Uniform at zero camber, mirrored for +/-camber,
// load conserved exactly, shoulder-lift emergent -- and NO camber-pressure-gain knob.
const STRIP_COUNT = 7; // odd, so there is a centre strip
// Default carcass STRUCTURAL vertical rate (N/m): the stiffness that resists DIFFERENTIAL
// (camber) compression across the tread width -- the belt/sidewall, NOT the air spring
// (~65-80% of the whole vertical rate, which holds a near-uniform pressure and barely
// resists a width tilt). An EXPLICIT construction property -- deliberately NOT a fraction
// of the vehicle's vertical tyre rate hidden in the solver, and NOT derivable from the size
// + pressure the model has. This default is a placeholder pending a per-construction
// pressure-sweep intercept; it only drives the width-strip camber gradient (normalStrips).
const DEFAULT_CARCASS_RATE = 120e3;
// Belt bending default, identified from DEFAULT_CARCASS_RATE at the same legacy reference as the
// compounds (tools/identify-belt.mjs). Only reached by a construction that authors neither.
const DEFAULT_BELT_RATE = 166.6e3;
// Sidewall default: the leg that, in series with DEFAULT_BELT_RATE, gives the DEFAULT_CARCASS_RATE
// zero-pressure pair. Authored as a leg (not derived from a pair) so the pair is always valid.
const DEFAULT_SIDEWALL_RATE = (DEFAULT_CARCASS_RATE * DEFAULT_BELT_RATE) / (DEFAULT_BELT_RATE - DEFAULT_CARCASS_RATE);
// Authored construction ranges for the two vertical legs -- the panel's declared valid span, AND the
// physical-validity bound the save migration reuses. A leg outside this range is not a construction the
// model supports: it is corruption, or a reserialized artifact of the RETIRED near-singular clamp (whose
// sidewall reached ~3e11 N/m, ~1e5x this max). Single source of truth for the controls and restore().
export const BELT_RATE_RANGE = { min: 30e3, max: 1500e3 };
export const SIDEWALL_RATE_RANGE = { min: 50e3, max: 2000e3 };
// A vertical construction the model SUPPORTS: two finite legs, each inside its authored range. Their
// series pair is then automatically a valid zero-pressure intercept strictly below both -- no pole.
export function verticalLegsSupported(beltRate, sidewallRate) {
  return Number.isFinite(beltRate) && Number.isFinite(sidewallRate) &&
    beltRate >= BELT_RATE_RANGE.min && beltRate <= BELT_RATE_RANGE.max &&
    sidewallRate >= SIDEWALL_RATE_RANGE.min && sidewallRate <= SIDEWALL_RATE_RANGE.max;
}
// Rim/road contact stiffness once the tyre bottoms (the wheel flange reaches the road). Steel-on-
// asphalt is far stiffer than the pneumatic tyre, so this is near-rigid; it is held FINITE (not a
// hard constraint) so the quarter-car keeps a finite kt and stays inside its explicit-spring bound.
// PLACEHOLDER pending a real Hertzian rim/road contact figure -- set ~10x a typical tyre rate. It
// only engages on extreme overload (a hard landing on a flat), never in normal driving.
const RIM_CONTACT_RATE = 2.5e6; // N/m per tyre

// --- Stage 12 acknowledged ESTIMATES (not first-principles-derived; documented, non-blocking) ------
// The vertical/patch/rim model is otherwise anchored to measurables (the reference secant, the
// zero-pressure intercept, the material k_t) and derivations. These four are engineering estimates,
// refinable with real data, and are flagged at their use sites too:
//   1. RIM_CONTACT_RATE (above) -- steel-on-asphalt contact stiffness, pending a Hertzian figure.
//   2. The rim-contact damper cRim (chassis.js) -- borrows STOP_ZETA + whole-corner mass as a
//      lossy-contact stand-in; physical but unmeasured, and not load-bearing for stability.
//   3. The authored per-compound crown radii (0.20-0.30 m in TYRE_TYPES) -- geometric estimates
//      pending tread-profile measurement; a flatter crown widens the contact patch.
//   4. k_belt/k_sidewall are identified at the BASE size and applied at every width (no structural
//      width-scaling law yet), so the width-length spread magnitude (~15% at 33 psi, the direction is
//      correct at every pressure) is not yet quantitatively calibrated -- pending a pressure/width sweep.

// --- Vertical constitutive law: belt flattening and sidewall compression IN SERIES ----------
// The wheel-centre drop is NOT the belt's flattening, and conflating them was this model's central
// error. A loaded tyre carries its load through two compliances in SERIES:
//
//   delta_b  the belt flattens against the road. This is the ONLY thing that MAKES contact patch.
//            Air pressure and the belt's own bending stiffness resist it IN PARALLEL:
//                F = p_patch * A(delta_b) + k_belt * delta_b
//   delta_c  the sidewall/carcass compresses, carrying the belt bodily toward the hub WITHOUT
//            flattening it further:
//                F = k_sidewall * delta_c
//   delta = delta_b + delta_c                                        [wheel-centre drop]
//
// ONE force passes through both, so solving the split gives F(delta) with NO authored stiffness
// law: the vertical rate is dF/ddelta, an OUTPUT. Width enters where it physically must -- a
// narrower tyre makes less area per mm of flattening, so it must flatten FURTHER to carry the same
// load, giving a LONGER patch. That is the behaviour the old model could not express.
//
// This replaces the ring law Kz = n*(K_radial + c_p*p*D), whose dimensionless c_p had absorbed
// width and the sqrt(delta) shape into one constant identified at a single reference: right at
// placard pressure, width-blind everywhere else. It also repairs the patch geometry, which fed the
// TOTAL drop into the chord L = 2*sqrt(2*R*d - d^2) as though sidewall squash flattened the belt.
// That over-read the chord ~5x, collided with the pressure membrane's independently requested
// area (F/p), and clamped to the chord -- and the clamp is exactly where width dependence died.
//
// PARAMETERIZATION -- the two authored constants per construction are the two INDEPENDENT series legs:
//   `beltBendingRate`    the belt's own bending stiffness against flattening (N/m).
//   `sidewallRate`       the sidewall's radial compression stiffness (N/m).
//   `carcassRadialRate`  the zero-pressure radial intercept, a DERIVED read-only getter = their series
//                        pair k_belt*k_sidewall/(k_belt + k_sidewall). At p = 0 the air term vanishes
//                        and only the two legs carry the load, so their series pair IS the zero-pressure
//                        rate. Deriving it (rather than authoring it beside a leg) means any two
//                        positive legs are valid -- no leg/pair pole, no invalid state.
// OFFLINE, both legs are identified from the SAME anchors the old c_p used (see identifyStructure /
// tools/identify-belt.mjs): the compound's zero-pressure intercept, its reference secant, and its
// authored crown. beltBendingRate REPLACES the dimensionless inflationVerticalFactor (c_p) one-for-one.
//
// The authored beltBendingRate values were identified ONCE, offline, against the same legacy
// reference the old c_p used (each construction's own placard size/pressure/rated load and its
// legacy total corner rate) -- see tools/identify-belt.mjs, which recomputes them from scratch and
// is the provenance for every number below. That keeps today's cars unmoved at the reference while
// pressure, width and load now MOVE the rate as physics rather than holding a fitted slope.
// Identifying offline (rather than re-solving at runtime against a reference operating point) also
// avoids a subtle trap: re-identifying at the LIVE pressure would pin the rate to its reference at
// every pressure and silently destroy the pressure sensitivity this whole stage exists to model.
//
// KNOWN GAP (deliberate, not a hack): k_belt/k_sidewall are construction constants and do not
// themselves scale with section width. Width enters through A(delta_b), which is what the patch
// physics needs; a width-scaling law for the structure awaits a per-construction pressure sweep,
// exactly as c_p's did.
const BELT_EPS = 1e-10;       // m -- belt-flattening solve tolerance (sub-nanometre)
const RATE_PROBE = 1e-6;      // m -- central-difference step for the emergent tangent rate

// Chord of a circle of radius r flattened by d. Pure geometry, no tyre in it.
function flatChord(d, r) { return 2 * Math.sqrt(Math.max(0, 2 * r * d - d * d)); }

// Contact area of ONE tyre at belt flattening delta_b. Length = belt chord; width = the tread crown
// arc's intersection with the road, ceilinged by the effective tread width. Both are the same
// flattened-circle chord, on different radii.
function beltContactArea(deltaB, g) {
  if (!(deltaB > 0)) return { area: 0, width: 0, length: 0, widthCapped: false };
  const length = flatChord(Math.min(deltaB, g.radius), g.radius);
  const crown = flatChord(Math.min(deltaB, g.treadCrownRadius), g.treadCrownRadius);
  const widthCapped = crown >= g.contactWidth;
  const width = Math.min(g.contactWidth, crown);
  return { area: width * length, width, length, widthCapped };
}

// Force ONE tyre's belt resists delta_b with: the air over the patch it makes, plus belt bending.
function beltForce(deltaB, g) {
  return g.pressurePatch * beltContactArea(deltaB, g).area + g.beltRate * deltaB;
}

// Split a wheel-centre drop into (belt, sidewall, rim) at ONE tyre. Two regimes, continuous at the
// sidewall clearance H (= radius - rimRadius, where the wheel flange reaches the road):
//   delta <= H  belt/sidewall SERIES: one force through both, so beltForce(delta_b) equals the
//               sidewall's k*(delta - delta_b). beltForce rises in delta_b and the sidewall term
//               falls, so the balance is a unique bisection root.
//   delta >  H  the tyre is bottomed. Its belt/sidewall are frozen at their delta=H state (the belt
//               cannot flatten past the rim), and the rigid-ish rim carries the excess drop in
//               PARALLEL: rimForce = RIM_CONTACT_RATE*(delta - H). This is the fix for rim contact
//               engaging at the RIGHT displacement -- previously delta_b was capped at H while the
//               total drop ran to ~2H with zero rim force, sinking the hub below the rim.
function seriesSplit(delta, g) {
  if (!(delta > 0)) return { deltaBelt: 0, deltaSidewall: 0, force: 0, tyreForce: 0, rimForce: 0, rimBottomed: false };
  const H = g.sidewallHeight;
  const tyreDrop = Math.min(delta, H); // the belt+sidewall carry at most the full clearance
  const excess = (d) => beltForce(d, g) - g.sidewallRate * (tyreDrop - d);
  let deltaBelt;
  if (excess(tyreDrop) < 0) deltaBelt = tyreDrop; // belt reaches the rim before balancing (delta >= H)
  else {
    let lo = 0, hi = tyreDrop;
    while (hi - lo > BELT_EPS) { const mid = (lo + hi) / 2; if (excess(mid) < 0) lo = mid; else hi = mid; }
    deltaBelt = (lo + hi) / 2;
  }
  const tyreForce = g.sidewallRate * (tyreDrop - deltaBelt);
  const rimForce = delta > H ? g.rimContactRate * (delta - H) : 0;
  return {
    deltaBelt,
    deltaSidewall: tyreDrop - deltaBelt,
    tyreForce, rimForce,
    force: tyreForce + rimForce,
    rimBottomed: delta >= H - BELT_EPS,
  };
}

// The zero-pressure radial intercept IS the belt/sidewall series pair. This is a DERIVED readout of
// the two independent leg stiffnesses (belt bending, sidewall) -- not an authored third constant. Any
// two positive legs give a valid pair strictly below both, so there is no singularity and no invalid
// state to guard (unlike parameterising by the pair + one leg, where pair -> leg is a pole).
function pairRate(beltRate, sidewallRate) { return (beltRate * sidewallRate) / (beltRate + sidewallRate); }

// Sidewall that, in series with a given belt, produces a target zero-pressure pair rate. Used ONLY by
// the offline identification (belt is derived there from the anchors; the sidewall follows). k_belt
// must exceed K0 -- two springs in series are always softer than either leg.
function sidewallFromBelt(zeroPressureRate, beltRate) {
  if (!Number.isFinite(zeroPressureRate) || !(zeroPressureRate > 0)) {
    throw new RangeError(`zero-pressure radial rate must be finite and > 0, got ${zeroPressureRate}`);
  }
  if (!Number.isFinite(beltRate) || !(beltRate > zeroPressureRate)) {
    throw new RangeError(`belt bending rate must be finite and > the zero-pressure intercept ${zeroPressureRate} (series is softer than either leg), got ${beltRate}`);
  }
  return (zeroPressureRate * beltRate) / (beltRate - zeroPressureRate);
}

// OFFLINE identification -- the provenance of every authored beltBendingRate AND treadCrownRatio.
//
// The authored construction target is a CONTACT FRACTION: the fraction of the tread that touches at the
// reference (placard, rated load). Crown geometry is DERIVED to hit it -- an authored crown radius is
// not independently measured here, and picking it directly gave patches that were too narrow and, with
// the old linear width scaling, thinned further on wide tyres. Targeting the fraction (+ the width^2
// crown scaling) instead holds the footprint at that fraction of the tread across every size.
//
// Three physical anchors, exactly determined -- nothing free to fit:
//   * `zeroPressureRate` (K0)   the p=0 series pair: k_b*k_s/(k_b+k_s).
//   * `totalRate` (secant)      the emergent corner rate at the reference.
//   * `contactFraction`         the reference patch WIDTH = fraction * tread width.
// Sidewall follows from the belt via K0; the secant fixes delta_b (delta_total - delta_c); the belt's
// own equilibrium F = p*A + k_b*delta_b -- with A the TARGET area (fraction*treadWidth * free-radius
// chord) -- is the residual, strictly decreasing in k_belt, so the bracketed bisection root is unique.
// The crown radius that makes the crown chord equal that target width at delta_b is then explicit, and
// treadCrownRatio is it expressed in the width^2 scaling (crownRadiusFromRatio).
export function identifyStructure({ zeroPressureRate, totalRate, ratedLoad, radius, width, aspectRatio, contactFraction, pressurePa, tyreCount = 1 }) {
  const K0 = zeroPressureRate, F = ratedLoad / tyreCount, S = totalRate / tyreCount;
  if (!(K0 < S)) throw new RangeError(`zero-pressure rate ${K0} must be below the reference total ${S}: inflating cannot soften`);
  if (!(contactFraction > 0) || !(contactFraction < 1)) throw new RangeError(`contact fraction must be in (0,1), got ${contactFraction}`);
  const contactWidth = PATCH_WIDTH_FRAC * width, targetWidth = contactFraction * contactWidth;
  // Given k_belt: sidewall from the zero-pressure pair, then delta_b = delta_total - F/k_sidewall.
  const deltaBeltFrom = (kb) => F * (1 / S - 1 / sidewallFromBelt(K0, kb));
  // Belt equilibrium at the TARGET area (target width x free-radius chord): p*A + k_b*delta_b == F.
  const residual = (kb) => {
    const db = deltaBeltFrom(kb);
    if (!(db > 0)) return -Infinity; // this k_belt leaves no belt flattening at the reference secant
    return pressurePa * targetWidth * flatChord(db, radius) + kb * db - F;
  };
  const lo0 = K0 * (1 + 1e-9), hi0 = (S * K0) / (S - K0);
  if (!(residual(lo0) > 0)) throw new RangeError(`cannot identify a belt rate for K0=${K0} at total ${S}: belt too soft at the reference`);
  let lo = lo0, hi = hi0;
  for (let i = 0; i < 200; i++) { const mid = (lo + hi) / 2; if (residual(mid) > 0) lo = mid; else hi = mid; }
  const beltRate = (lo + hi) / 2;
  const sidewallRate = sidewallFromBelt(K0, beltRate);
  const deltaBelt = deltaBeltFrom(beltRate);
  // Crown radius making the crown chord == targetWidth at delta_b, then the dimensionless ratio via the
  // width^2 scaling (invert crownRadiusFromRatio at this width).
  const crownRadius = ((targetWidth / 2) ** 2 + deltaBelt * deltaBelt) / (2 * deltaBelt);
  const treadCrownRatio = (crownRadius * (PATCH_WIDTH_FRAC * BASE_WIDTH)) / (contactWidth * contactWidth);
  const length = flatChord(deltaBelt, radius);
  return {
    beltRate, sidewallRate, treadCrownRatio, deltaBelt,
    deltaSidewall: F / sidewallRate, deltaTotal: F / S,
    referenceWidth: targetWidth, referenceLength: length, referenceArea: targetWidth * length,
    structuralShare: (beltRate * deltaBelt) / F, contactFraction,
  };
}

// --- Rated load from the tyre's load index (ISO metric) -----------------------
// A tyre's grip (mu) is quoted at its RATED load, and load sensitivity is measured
// relative to it -- so rated load is a TYRE property (fixed by construction/size),
// NOT the car's static corner load. Real placards encode it as the LOAD INDEX
// (e.g. "255/35R19 96Y" -> 96): a standardized code for the max load in kg. This is
// the EXACT standardized ISO/ETRTO metric load-index table (not a fitted curve) --
// LI 100 = 800 kg, LI 148 = 3150 kg -- indexed directly by the integer index.
const LOAD_INDEX_KG = {
  60: 250, 61: 257, 62: 265, 63: 272, 64: 280, 65: 290, 66: 300, 67: 307, 68: 315, 69: 325,
  70: 335, 71: 345, 72: 355, 73: 365, 74: 375, 75: 387, 76: 400, 77: 412, 78: 425, 79: 437,
  80: 450, 81: 462, 82: 475, 83: 487, 84: 500, 85: 515, 86: 530, 87: 545, 88: 560, 89: 580,
  90: 600, 91: 615, 92: 630, 93: 650, 94: 670, 95: 690, 96: 710, 97: 730, 98: 750, 99: 775,
  100: 800, 101: 825, 102: 850, 103: 875, 104: 900, 105: 925, 106: 950, 107: 975, 108: 1000, 109: 1030,
  110: 1060, 111: 1090, 112: 1120, 113: 1150, 114: 1180, 115: 1215, 116: 1250, 117: 1285, 118: 1320, 119: 1360,
  120: 1400, 121: 1450, 122: 1500, 123: 1550, 124: 1600, 125: 1650, 126: 1700, 127: 1750, 128: 1800, 129: 1850,
  130: 1900, 131: 1950, 132: 2000, 133: 2060, 134: 2120, 135: 2180, 136: 2240, 137: 2300, 138: 2360, 139: 2430,
  140: 2500, 141: 2575, 142: 2650, 143: 2725, 144: 2800, 145: 2900, 146: 3000, 147: 3075, 148: 3150, 149: 3250,
  150: 3350, 151: 3450, 152: 3550, 153: 3650, 154: 3750, 155: 3875, 156: 4000, 157: 4125, 158: 4250, 159: 4375, 160: 4500,
};
const LOAD_INDEX_MIN = 60, LOAD_INDEX_MAX = 160;
export function loadIndexToKg(li) { return LOAD_INDEX_KG[clamp(Math.round(li), LOAD_INDEX_MIN, LOAD_INDEX_MAX)]; }
// Nearest standard index for a target load in kg (inverse of the table, for the size fallback).
export function kgToLoadIndex(kg) {
  let best = LOAD_INDEX_MIN, bestErr = Infinity;
  for (let li = LOAD_INDEX_MIN; li <= LOAD_INDEX_MAX; li++) {
    const e = Math.abs(LOAD_INDEX_KG[li] - kg);
    if (e < bestErr) { bestErr = e; best = li; }
  }
  return best;
}

// Size -> a load-appropriate index, for any tyre that carries NO authored index
// (the default car; a user-set custom size). The load a pneumatic tyre carries at a
// given inflation scales with its air-chamber size, and the ETRTO-style volume proxy
// Vp = Sw^2 * aspect * (Drim + 2*Sh) (Sw section width, Sh = Sw*aspect sidewall,
// Drim = 2*rimRadius rim diameter, all metres) tracks the published load index right
// across the passenger range (calibrated so a 205/55R16 lands at 615 kg -> LI 91).
// Trucks run far higher pressure than this constant assumes, so a commercial tyre's
// AUTHORED index sits above this passenger-pressure proxy.
export function sizeLoadIndex({ width, aspectRatio, radius }) {
  const sh = width * aspectRatio; // sidewall height (m)
  const drim = 2 * (radius - sh); // rim diameter (m)
  const vp = width * width * aspectRatio * (drim + 2 * sh);
  return clamp(kgToLoadIndex(42115 * vp), 60, 130);
}

// The RAW trailing numeric token after the size ("255/35R19 96Y" -> "96"; a bare
// "255/35R19" -> null). Returns the whole digit run as a STRING (not parsed/validated)
// so applySize can tell a real 2-3 digit index from a typo -- a 1- or 4+-digit run
// ("...R17 5", "...R17 9999") or an out-of-table value -- and FLAG the typo rather than
// silently treating it as "no index". Kept separate so an authored index stays optional.
function parseLoadIndex(spec) {
  const m = /[rR]\s*\d{1,2}(?:\.\d)?\s+(\d+)(?![.\d])/.exec(spec || "");
  return m ? m[1] : null;
}

// Parse a real-world tyre placard ("245/35R19") into the metric carcass fields
// the Tyre stores. This is the authoring unit for per-car sizing: you copy the
// number off a spec sheet and the sim derives everything from it.
//   section = tread/section width (mm)      -> width  = section/1000  (m)
//   aspect  = sidewall height, % of section -> aspectRatio = aspect/100
//   rim     = wheel (rim) diameter (inches) -> rim radius = rim*25.4/2 (mm->m)
// Overall tyre radius = rim radius + one sidewall = (rim*25.4/2)/1000 + width*aspectRatio.
// (By construction this is IDENTICAL to the Tyre's `rimRadius` getter run in
// reverse -- rimRadius = radius - width*aspectRatio = rim*25.4/2/1000 -- so the
// three stored fields stay self-consistent with the rim the placard names.)
// Returns null on an unparseable string so callers can fall back to the default.
export function parseTyreSize(spec) {
  // Trailing (?!\d) anchors the rim: "245/35R210" (a fat-fingered rim) fails to
  // parse rather than silently swallowing the 0 and reading rim 21.
  const m = /^\s*(\d{2,3})\s*\/\s*(\d{2,3})\s*[rR]?\s*(\d{1,2}(?:\.\d)?)(?!\d)/.exec(spec || "");
  if (!m) return null;
  const section = +m[1], aspect = +m[2], rim = +m[3];
  const width = section / 1000;
  const aspectRatio = aspect / 100;
  const radius = (rim * MM_PER_IN) / 2 / 1000 + width * aspectRatio;
  return { section, aspect, rim, width, aspectRatio, radius, loadIndexToken: parseLoadIndex(spec) };
}

// The old Magic-Formula slope survives only as provenance for identifying the
// carcass construction at the documented reference point. Live peak slips use
// the analytic brush integral's own slope (see `get curve`).
const LEGACY_CURVE_SLOPE = 1.83 * 1.46;

// Tyre types: a preset bundle of the rubber/construction character. Peak slips and
// small-slip stiffness are now derived by Stage 5 from measurable geometry/material inputs.
//   `grip`      = peak lateral coefficient (μ): touring all-season ~0.9, summer
//                 performance ~1.05-1.15, race slick ~1.4-1.6, A/T on tarmac ~0.7.
// `loadSens` is the LOAD SENSITIVITY: the fraction of grip lost per unit of
// relative overload (Fz/Fz_static - 1). Real rubber makes less grip-per-kg the
// harder you press it, and that concavity is what makes lateral load transfer
// (and its front/rear split) actually move the handling balance. Slicks are the
// most load-sensitive (peaky); off-road/all-terrain the least.
// `lockGrip` is the SLIDING/PEAK friction ratio (kinetic/static of the compound):
// it sets the force curve's full-slide plateau per tyre (see `get curve`), so a
// LOCKED wheel -- handbrake, service brake, ESC, any -- falls to sliding grip
// through one mechanism. Dry rubber slides at ~0.7-0.8 of peak; slicks lower
// (peakier compounds shed more), hard drift rubber higher (flatter curve).

// --- Relaxation length from force stiffness / carcass shear stiffness ----------
// Relaxation length is the distance-domain time constant of the translational carcass
// spring: sigma = C_force/k_carcass. Lateral uses yaw-softened C_Falpha and its lateral
// carcass rate; longitudinal uses tread-only C_Fkappa and the stiffer fore-aft rate.
// These N/m rates affect TRANSIENT buildup only, never steady-state force.
// LOAD_EPSILON: below this the patch has physically vanished -> release the stored
// shear (handled in the force loop). SIGMA_MIN: a pure NUMERICAL/domain guard so the
// breakaway deflections bx = srPeak*sigma, by = saPeak*sigma never hit zero (it is
// NOT a physical "free" relaxation length -- there is no rolling contact to define one).
export const LOAD_EPSILON = 1; // N -- below this the tyre is treated as unloaded (no patch)
const SIGMA_MIN = 0.02; // m -- numerical floor on sigma (guards divisions by bx/by), not physical
const REF_PATCH_LENGTH =
  (loadIndexToKg(sizeLoadIndex({ width: BASE_WIDTH, aspectRatio: BASE_ASPECT, radius: BASE_RADIUS })) * GRAVITY)
  / DEFAULT_PRESSURE_PA / (PATCH_WIDTH_FRAC * BASE_WIDTH); // ~0.146 m

// Stage 5 tread-brush calibration reference. k_t is the distributed tread shear stiffness
// [N/m^3]: shear force per contact area per metre of bristle deflection. For a rectangular
// pressure-membrane footprint of width w and half-length a, integrating the linear bristle
// displacement from the leading edge gives, for either in-plane direction,
//
//   C = 2 k_t w a^2                 [N per unit slip]
//
// (radians and slip ratio are dimensionless). The ONE k_t per compound is the physical
// material anchor (sport = G/d ~= 125 MN/m^3); the brush model carries it to every other
// load/pressure/size. No longitudinal calibration factor is introduced.
const REF_PATCH_WIDTH = PATCH_WIDTH_FRAC * BASE_WIDTH;
const REF_RATED_LOAD = loadIndexToKg(sizeLoadIndex({ width: BASE_WIDTH, aspectRatio: BASE_ASPECT, radius: BASE_RADIUS })) * GRAVITY;
const REF_CORNER_VERTICAL_RATE = 250e3; // default car reference used only to identify k_t
const REF_TOTAL_RATE = 250e3; // the legacy reference corner secant every base compound reproduces

// A BASE-size construction identified from its zero-pressure intercept + authored CONTACT FRACTION,
// whose reference secant is EXACTLY REF_TOTAL_RATE. All three (belt, sidewall, crown ratio) are DERIVED
// at load (not rounded literals), so the anchors are exact to float precision and re-derive if the
// intercept or fraction are edited. Each compound exposes the three via the accessors below.
const structureForBaseCompound = (zeroPressureRate, contactFraction) =>
  identifyStructure({
    zeroPressureRate, totalRate: REF_TOTAL_RATE, ratedLoad: REF_RATED_LOAD,
    radius: BASE_RADIUS, width: BASE_WIDTH, aspectRatio: BASE_ASPECT, contactFraction, pressurePa: DEFAULT_PRESSURE_PA,
  });
const beltRateForBaseCompound = (zeroPressureRate, contactFraction) => structureForBaseCompound(zeroPressureRate, contactFraction).beltRate;
const sidewallRateForBaseCompound = (zeroPressureRate, contactFraction) => structureForBaseCompound(zeroPressureRate, contactFraction).sidewallRate;
const crownRatioForBaseCompound = (zeroPressureRate, contactFraction) => structureForBaseCompound(zeroPressureRate, contactFraction).treadCrownRatio;

// Allocate the pressure-requested area using a geometric transverse intersection width, then
// apply the independent longitudinal chord as a validity ceiling.
//
// STAGE 12: that structure is GONE, and with it the bug it caused. There is no longer an
// independently "requested" F/p area to reconcile against a chord, because the two were never
// independent: the belt's flattening makes the patch, and the air's share of the load is whatever
// pressure over THAT area comes to. Asking for F/p and then clamping it to a chord driven by the
// wrong deflection is what erased width dependence at low pressure.
//
// The footprint is now pure geometry at the BELT flattening the vertical law solved for. Load
// conservation is automatic and exact: the belt, the air and (once bottomed) the rim carry the load
// between them by construction, so nothing has to be reconciled after the fact.
function beltBrushFootprint({ load, tyreCount, rollingGeometry }) {
  const perTyreLoad = load / tyreCount;
  if (!(perTyreLoad > LOAD_EPSILON)) {
    return { area: 0, width: 0, length: 0, pressure: 0, rimBottomed: false, widthCapped: false, deltaBelt: 0 };
  }
  if (!rollingGeometry || !Number.isFinite(rollingGeometry.deltaBelt) || !Number.isFinite(rollingGeometry.rollingContactHalfChord)) {
    throw new RangeError("rolling geometry with finite deltaBelt and rollingContactHalfChord is required");
  }
  const p = rollingGeometry.patch;
  if (!p || !(p.area > 0)) {
    return { area: 0, width: 0, length: 0, pressure: 0, rimBottomed: !!rollingGeometry.rimBottomed, widthCapped: false, deltaBelt: rollingGeometry.deltaBelt };
  }
  return {
    area: p.area, width: p.width, length: p.length,
    pressure: perTyreLoad / p.area, // MEAN contact pressure -- above gauge by the belt/rim share
    widthCapped: p.widthCapped,     // the crown arc has reached the effective tread-width ceiling
    rimBottomed: !!rollingGeometry.rimBottomed, // the belt has flattened onto the rim
    deltaBelt: rollingGeometry.deltaBelt,
    treadCrownRadius: rollingGeometry.treadCrownRadius,
  };
}
const REF_PNEUMATIC_TRAIL = REF_PATCH_LENGTH / 6; // a/3, where a is patch half-length
// STAGE 12 provenance note: these construction constants (k_yaw, carcass shear rates) were identified
// against the NOMINAL reference patch (REF_PATCH_WIDTH x REF_PATCH_LENGTH). The Stage-12 belt-model
// LIVE reference patch differs (it carries part of the load structurally), so the live cornering
// stiffness and relaxation lengths are EMERGENT and ACCEPTED -- they no longer reproduce the legacy
// targets exactly (owner decision: trust k_t + the corrected geometry rather than re-fit the
// construction to hold a legacy number; the slick has no positive re-fit anyway). The identified
// values below are kept as reproducible construction anchors, not as a claim of preserved handling.
const stage11InputsFromPhysicalTread = (grip, legacyCornering, treadShearStiffness, legacySigmaLat, legacySigmaLong) => {
  const peakTan = 2.2 / legacyCornering;
  const lateralTarget = grip * REF_RATED_LOAD * LEGACY_CURVE_SLOPE / peakTan;
  const treadTarget = 2 * treadShearStiffness * REF_PATCH_WIDTH * (REF_PATCH_LENGTH / 2) ** 2;
  // k_t is the physical material anchor (sport ~G/d). k_yaw is identified from the NOMINAL lateral
  // derivative: 1/C_eff = 1/C_t + trail/k_yaw. A finite positive solution requires C_t>C_eff.
  if (!(treadTarget > lateralTarget)) throw new RangeError("physical tread stiffness must exceed the reference lateral stiffness");
  const beltYawStiffness = (lateralTarget * treadTarget * REF_PNEUMATIC_TRAIL) / (treadTarget - lateralTarget);
  return {
    beltYawStiffness,
    treadShearStiffness,
    carcassShearStiffnessLat: lateralTarget / legacySigmaLat,
    carcassShearStiffnessLong: treadTarget / legacySigmaLong,
  };
};

// `treadCrownRatio = R_c / treadWidth` is the dimensionless transverse profile of the
// unloaded tread face. Unlike the former absolute radius, it scales with fitted width:
// a geometrically similar 335 mm tyre cannot silently retain a 225 tyre's 0.22 m crown.
// Values preserve the former estimates exactly on the 225 mm reference tyre and remain
// explicit (UI/persistence-visible) pending measured per-construction mould profiles.
// `beltYawStiffness` (N*m/rad) is the belt/carcass rotational stiffness about the vertical
// axis. It is identified from the old lateral reference derivative after k_t and derived
// reference trail are fixed; it awaits direct construction measurement rather than further
// force-curve tuning.
//
// `carcassVerticalRate` (N/m) is the belt/sidewall STRUCTURAL vertical stiffness that
// resists differential (camber) compression across the tread -- the width-strip camber
// gradient (normalStrips) reads it. It is a CONSTRUCTION property; the sim has no separate
// construction axis, so it defaults per COMPOUND here as a construction-class proxy (a stiff
// race slick vs a compliant all-season vs a soft A/T carcass differ substantially) and is
// OVERRIDDEN per preset where construction diverges from compound (the bus's high-ply truck
// carcass). These are engineering estimates of the ~30-45% structural share of a road tyre's
// total vertical rate, on the same footing as the other TYRE_TYPES parameters -- exact
// per-construction values await a pressure-sweep intercept measurement.
// `carcassRadialRate` is the separate zero-pressure RADIAL-compression intercept.
// It must not be conflated with the width-tilt rate above: both are carcass modes,
// but a radial pressure sweep and a camber footprint test measure different DOFs.
export const TYRE_TYPES = [ // final two helper args are legacy sigma_lat/sigma_long provenance (m)
  { name: "sport",   label: "Sport",    grip: 1.12, lockGrip: 0.70, ...stage11InputsFromPhysicalTread(1.12, 17, 125e6, 0.55, 0.35), treadCrownRatio: crownRatioForBaseCompound(135e3, 0.88), damp: 0.4, loadSens: 0.15, carcassVerticalRate: 135e3, beltBendingRate: beltRateForBaseCompound(135e3, 0.88), sidewallRate: sidewallRateForBaseCompound(135e3, 0.88) }, // crown authored (R_c/refW); belt derived by tools/identify-belt.mjs; summer performance
  { name: "touring", label: "Touring",  grip: 0.95, lockGrip: 0.75, ...stage11InputsFromPhysicalTread(0.95, 14, 87.5e6, 0.65, 0.42), treadCrownRatio: crownRatioForBaseCompound(95e3, 0.88), damp: 0.4, loadSens: 0.12, carcassVerticalRate: 95e3, beltBendingRate: beltRateForBaseCompound(95e3, 0.88), sidewallRate: sidewallRateForBaseCompound(95e3, 0.88) }, // crown authored (R_c/refW); belt derived by tools/identify-belt.mjs; all-season road
  { name: "slick",   label: "Slick",    grip: 1.50, lockGrip: 0.60, ...stage11InputsFromPhysicalTread(1.50, 22, 209.3e6, 0.42, 0.28), treadCrownRatio: crownRatioForBaseCompound(180e3, 0.98), damp: 0.4, loadSens: 0.22, carcassVerticalRate: 180e3, beltBendingRate: beltRateForBaseCompound(180e3, 0.98), sidewallRate: sidewallRateForBaseCompound(180e3, 0.98) }, // crown authored (R_c/refW); belt derived by tools/identify-belt.mjs; race slick
  { name: "drift",   label: "Drift",    grip: 0.95, lockGrip: 0.80, ...stage11InputsFromPhysicalTread(0.95, 12, 84.3e6, 0.60, 0.40), treadCrownRatio: crownRatioForBaseCompound(140e3, 0.90), damp: 0.4, loadSens: 0.10, carcassVerticalRate: 140e3, beltBendingRate: beltRateForBaseCompound(140e3, 0.90), sidewallRate: sidewallRateForBaseCompound(140e3, 0.90) }, // crown authored (R_c/refW); belt derived by tools/identify-belt.mjs; hard drift construction
  { name: "offroad", label: "Off-road", grip: 0.75, lockGrip: 0.75, ...stage11InputsFromPhysicalTread(0.75, 10, 51.9e6, 0.75, 0.50), treadCrownRatio: crownRatioForBaseCompound(80e3, 0.80), damp: 0.4, loadSens: 0.08, carcassVerticalRate: 80e3, beltBendingRate: beltRateForBaseCompound(80e3, 0.80), sidewallRate: sidewallRateForBaseCompound(80e3, 0.80) }, // crown authored (R_c/refW); belt derived by tools/identify-belt.mjs; flexible A/T
];

// The sliders a tyre presents to the tuning panel (they target the tyre instance,
// not the global config). Diameter is shown; radius is the stored value.
const TYRE_CONTROLS = [
  { key: "grip", label: "Grip (μ)", min: 0.6, max: 2.5, step: 0.05, fmt: (v) => v.toFixed(2) },
  { key: "treadShearStiffness", label: "Tread shear stiff.", min: 2e7, max: 3e8, step: 5e6, fmt: (v) => `${(v / 1e6).toFixed(0)} MN/m³` },
  { key: "treadCrownRatio", label: "Crown radius / tread", min: 0.5, max: 4, step: 0.05, fmt: (v) => v.toFixed(2) },
  { key: "beltYawStiffness", label: "Belt yaw stiff.", min: 1000, max: 40000, step: 500, fmt: (v) => `${(v / 1000).toFixed(1)} kNm/rad` },
  { key: "carcassShearStiffnessLat", label: "Carcass lateral shear", min: 50e3, max: 500e3, step: 10e3, fmt: (v) => `${(v / 1000).toFixed(0)} kN/m` },
  { key: "carcassShearStiffnessLong", label: "Carcass long. shear", min: 150e3, max: 1500e3, step: 25e3, fmt: (v) => `${(v / 1000).toFixed(0)} kN/m` },
  { key: "lockGrip", label: "Sliding grip", min: 0.2, max: 0.95, step: 0.05, fmt: (v) => v.toFixed(2) },
  { key: "loadSens", label: "Load sens.", min: 0, max: 0.4, step: 0.01, fmt: (v) => v.toFixed(2) },
  { key: "loadIndex", label: "Load index", min: 60, max: 160, step: 1, fmt: (v) => `${Math.round(v)} (${loadIndexToKg(v)} kg)` }, // ISO load index -> rated load; range spans a city car (LI 60) to a truck (LI 160), so no fitted tyre pins the control
  // min 0 = fully flat: the ring law keeps a finite rate on the structural intercept and the patch goes
  // geometry-limited (see verticalRate/boundedBrushFootprint), so a deflated tyre is a state you can drive
  // on, not a divide-by-zero. Step stays 5 kPa, which keeps the bar readout round.
  { key: "pressureColdPa", label: "Tyre pressure", min: 0, max: 900000, step: 5000, geom: true, fmt: (v) => `${PSI(v).toFixed(1)} psi (${(v / 1e5).toFixed(2)} bar)` },
  // The two INDEPENDENT vertical legs. Any positive pair is valid (their series pair is strictly below
  // both), so both sliders span their full range with no cross-constraint. The zero-pressure rate is a
  // read-only derived readout of the two.
  { key: "beltBendingRate", label: "Belt bending rate", min: BELT_RATE_RANGE.min, max: BELT_RATE_RANGE.max, step: 5e3, geom: true, resyncsDerived: true, fmt: (v) => `${(v / 1000).toFixed(0)} kN/m` },
  { key: "sidewallRate", label: "Sidewall rate", min: SIDEWALL_RATE_RANGE.min, max: SIDEWALL_RATE_RANGE.max, step: 10e3, geom: true, resyncsDerived: true, fmt: (v) => `${(v / 1000).toFixed(0)} kN/m` },
  { key: "carcassRadialRate", label: "Zero-pressure rate", readOnly: true, geom: true, fmt: (v) => `${(v / 1000).toFixed(0)} kN/m (derived)` },
  { key: "camberGain", label: "Camber gain", min: 0, max: 1.2, step: 0.05, fmt: (v) => v.toFixed(2) },
  { key: "staticCamber", label: "Static camber", min: -0.06, max: 0.06, step: 0.005, fmt: (v) => `${(v * 57.3).toFixed(1)}°` },
  { key: "radius", label: "Diameter", min: 0.22, max: 0.50, step: 0.005, geom: true, fmt: (v) => `${Math.round(v * 200)} cm` }, // spans a Fiat 126 (~0.25) to a city bus (~0.48). geom -> relayout() so a live radius edit syncs into layout.wheels + the QuarterCar chassis snapshot (gearing already reads the live tyre, but the chassis is rebuilt only on relayout)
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
    this.width = BASE_WIDTH; // section width (m)
    this.aspectRatio = BASE_ASPECT; // sidewall height / section width
    // Rim (wheel) width in inches -- RESERVED, cosmetic-only. Nothing reads it
    // yet; it's carried so the real wheel spec is captured in one pass. The
    // renderer will later use it for the tyre cylinder's axial thickness; there
    // is no first-order physics in rim width (only a small second-order effect on
    // effective section width, out of scope). 0 = unset (renderer uses `width`).
    this.rimWidth = 0;
    this.badSize = null; // set by applySize when an authored size string won't parse (lint flag)
    this.badLoadIndex = null; // set by applySize when an authored load index is off the standard table (lint flag)
    // Authored OVERRIDES (null = derive live from the fitted size). Keeping these as
    // the stored state -- and deriving ratedLoad / component masses / inertia through
    // GETTERS off them -- means a size edit (radius/width/aspect slider) refreshes the
    // derived ratings automatically, while an authored value stays put. `_loadIndex`
    // is the placard's load index (rated load); `_tyreMass/_rimMass/_hubMass` are the
    // per-axle rotating-component masses (kg) a preset overrides on a truck/steel wheel.
    this._loadIndex = null;
    this._tyreMass = null;
    this._rimMass = null;
    this._hubMass = null;
    // Inflation setup (a per-axle SPEC property, like size/compound). `pressureColdPa`
    // is the COLD gauge pressure (Pa); "cold" leaves room for the later gas-law rise
    // with temperature. `carcassFactor` (>= 1) is the load share the carcass carries
    // in parallel with the air -- 1.0 = pure membrane (see contactPatch). Nothing reads
    // these for FORCE yet; they feed only the nominal contact-patch geometry.
    this.pressureColdPa = DEFAULT_PRESSURE_PA;
    this.carcassFactor = 1.0;
    // Tyres AT this corner sharing the load (a truck's dual rear = 2). One per corner
    // for a car; the corner's vertical load is split across them, so contactPatch()
    // returns ONE tyre's patch. Patch-geometry only for now (grip-neutral); folding it
    // into rated-load capacity / grip is a later, force-changing step.
    this.tyreCount = 1;
    // Carcass STRUCTURAL vertical rate (N/m): the stiffness that resists DIFFERENTIAL
    // (camber) compression across the tread width -- the belt/sidewall, NOT the air spring
    // (which holds a near-uniform pressure and doesn't resist a width tilt). An explicit
    // construction property, not derivable from the size + pressure the model currently has;
    // this default is a placeholder pending a per-construction pressure-sweep intercept.
    // It drives the width-strip camber gradient (normalStrips), nothing else. Set by
    // applyType (per-compound construction default), so it is NOT initialised here.
    // Camber ALIGNMENT setup (the thrust itself is now derived -- see camberSlip, wired via an
    // equivalent lateral slip; the old linear camberStiff coefficient is gone). Body roll tilts
    // the wheel by camberGain*roll; staticCamber is a constant alignment lean (rad). Per-corner.
    this.camberGain = 0.8;
    this.staticCamber = 0;
    // (camberGripGain removed: the crude "into-turn camber widens grip" shortcut is
    // replaced by the physical width-strip capacity ratio, see camberCapacityRatio.)
  }

  // Apply a type preset -- sets the rubber character but LEAVES the radius alone
  // (diameter is a free axis, independent of the compound).
  applyType(name) {
    const t = TYRE_TYPES.find((x) => x.name === name) || TYRE_TYPES[0];
    this.type = t.name;
    this.grip = t.grip;
    this.lockGrip = t.lockGrip;
    this.treadShearStiffness = t.treadShearStiffness;
    this.treadCrownRatio = t.treadCrownRatio;
    this.beltYawStiffness = t.beltYawStiffness;
    this.carcassShearStiffnessLat = t.carcassShearStiffnessLat;
    this.carcassShearStiffnessLong = t.carcassShearStiffnessLong;
    this.damp = t.damp;
    this.loadSens = t.loadSens;
    // Construction default (a compound proxy); a preset overrides it where its construction
    // differs from the compound (the bus). applyType is the sole owner -> every compound swap
    // resets it, so it cannot leak across a preset load (no separate resetSize entry needed).
    this.carcassVerticalRate = t.carcassVerticalRate ?? DEFAULT_CARCASS_RATE;
    // The vertical construction is the two INDEPENDENT series legs: belt bending (resists flattening)
    // and sidewall (radial compression). Both authored per construction, identified offline
    // (tools/identify-belt.mjs). The zero-pressure radial intercept is their series pair -- a DERIVED
    // getter (carcassRadialRate), never an authored third constant, so no leg/pair singularity exists.
    this.beltBendingRate = t.beltBendingRate ?? DEFAULT_BELT_RATE;
    this.sidewallRate = t.sidewallRate ?? DEFAULT_SIDEWALL_RATE;
  }

  // Restore the baseline size (the shared default-size operation). Called on a
  // car swap for an axle the new preset doesn't size, and by the tuning-panel
  // Reset -- so an unsized load never inherits the previous car's fitted radius/
  // width/aspect/rim (which would silently change gearing + inertia). Leaves the
  // COMPOUND untouched (size and rubber are independent axes).
  resetSize() {
    this.radius = BASE_RADIUS;
    this.width = BASE_WIDTH;
    this.aspectRatio = BASE_ASPECT;
    this.rimWidth = 0;
    this.badSize = null;
    this.badLoadIndex = null;
    // Drop every authored override -> rated load + component masses all derive from
    // the baseline size again (a car swap must not inherit the last car's index/masses).
    this._loadIndex = this._tyreMass = this._rimMass = this._hubMass = null;
    // Reset the inflation SETUP too -- a preset that doesn't author pressure/count/carcass
    // must land on car defaults, not inherit the previous car's (e.g. the bus's 8 bar +
    // dual rear leaking onto the next car loaded). Same "clean slate on swap" contract.
    this.pressureColdPa = DEFAULT_PRESSURE_PA;
    this.carcassFactor = 1.0;
    this.tyreCount = 1;
    // (carcassVerticalRate is NOT reset here -- it is a compound/construction property owned
    // by applyType, not a size property; resetSize is size-only. Each preset's setTyre() call
    // re-applies the compound value, so it can't leak.)
    return this;
  }

  // Fit a real-world tyre size ("245/35R19"): sets radius / width / aspectRatio
  // from the placard (leaves the compound alone -- size is a free axis, like
  // applyType leaves the size alone). No-op returning false on a bad string so
  // the caller keeps the current (default) size. `rimWidth` (inches, reserved)
  // is the wheel it's mounted on; carried but unused by physics.
  applySize(spec, rimWidth) {
    const p = parseTyreSize(spec);
    if (typeof rimWidth === "number") this.rimWidth = rimWidth;
    // Record an authored-but-unparseable size so lintPreset can fail loudly instead
    // of the typo silently falling back to the baseline radius (see presets.js).
    this.badSize = spec && !p ? spec : null;
    if (!p) return false;
    this.radius = p.radius;
    this.width = p.width;
    this.aspectRatio = p.aspectRatio;
    // Validate any trailing load-index token. A VALID index is a 2-3 digit run whose
    // value sits in the standard table [60, 160]. Anything else present -- a 1- or
    // 4+-digit run ("...R17 5"/"...R17 9999"), "00", or an out-of-table value like 999
    // -- is an authoring typo: FLAG it (the raw token) for lintPreset and fall back to
    // size-derived, rather than silently clamping preset data or reading it as absent.
    // (The getter's clamp is for the UI slider only, not authored placards.)
    const tok = p.loadIndexToken; // raw digit run after the size, or null if none
    const li = tok != null ? +tok : null;
    const valid = tok != null && tok.length >= 2 && tok.length <= 3 && li >= LOAD_INDEX_MIN && li <= LOAD_INDEX_MAX;
    this.badLoadIndex = tok != null && !valid ? tok : null; // the offending token (string), or null
    this._loadIndex = valid ? li : null;
    return true;
  }

  // Override the rotating-component masses (kg) for this axle -- a preset's authored
  // truck tyre / steel rim / drum. Any left undefined keeps deriving from the size.
  setComponentMasses({ tyre, rim, hub } = {}) {
    if (typeof tyre === "number") this._tyreMass = tyre;
    if (typeof rim === "number") this._rimMass = rim;
    if (typeof hub === "number") this._hubMass = hub;
    return this;
  }

  // Load index: the AUTHORED placard index when set, else a size-appropriate one.
  // (getter always yields a concrete index so the tuning slider has a value; the
  // setter PINS an explicit index -- e.g. a user dragging the load-index control.)
  get loadIndex() { return this._loadIndex ?? sizeLoadIndex(this); }
  set loadIndex(v) { this._loadIndex = v == null ? null : clamp(Math.round(v), LOAD_INDEX_MIN, LOAD_INDEX_MAX); }

  // Rotating-component masses (kg): authored override, else the size-derived default.
  get tyreMass() { return this._tyreMass ?? defaultTyreMass(this); }
  get rimMass() { return this._rimMass ?? defaultRimMass(this); }
  get hubMass() { return this._hubMass ?? defaultHubMass(this); }

  // Rotating inertia of the wheel assembly (kg.m^2) = SUM m_i * k_i^2 over the tyre,
  // rim and hub, each at its own radius of gyration (see the component model up top).
  // Reads the component-mass getters, so it tracks an authored override OR a live size
  // edit -- and never touches cfg.unsprungMass (that is vertical dynamics only). A dual
  // (tyreCount > 1) spins tyreCount tyres and rims but shares ONE hub/brake, so the
  // tyre + rim terms scale with the count and the hub term does not.
  get inertia() {
    const rrim = this.rimRadius;
    return this.tyreCount * (this.tyreMass * (K_TYRE * this.radius) ** 2 + this.rimMass * (K_RIM * rrim) ** 2)
      + this.hubMass * (K_HUB * rrim) ** 2;
  }

  // Rated load (N): the vertical load this tyre's grip (mu) is quoted at -- the
  // EXACT ISO table load for the (authored or size-derived) index, times g. A derived
  // getter, so it is fixed for an authored index yet refreshes live for a size edit,
  // and is decoupled from the car's mass/CG entirely.
  get ratedLoad() { return loadIndexToKg(this.loadIndex) * GRAVITY; }

  // Absolute inflation pressure (Pa): the cold gauge pressure plus one atmosphere.
  get pressureAbs() { return this.pressureColdPa + P_ATM; }

  // Zero-pressure radial rate: the DERIVED series pair of the two authored legs (belt, sidewall). Any
  // two positive legs give a pair strictly below both, so this is always valid -- no invalid state to
  // normalize, no epsilon. Kept as the historical name the setter/serialize/UI read.
  get carcassRadialRate() { return pairRate(this.beltBendingRate, this.sidewallRate); }

  // This tyre's structure: the two authored series legs, straight through. No clamp, no derivation --
  // the parameterisation itself guarantees validity.
  get _structure() {
    return { beltRate: this.beltBendingRate, sidewallRate: this.sidewallRate };
  }

  // The geometry + constitutive constants ONE tyre presents to the vertical law.
  // ZERO gauge is a legitimate state -- a flat tyre, whose belt bending and sidewall still carry it.
  // Only a NEGATIVE gauge is unphysical (the carcass would be sucked in; not this model's domain).
  get _vertical() {
    if (!Number.isFinite(this.beltBendingRate) || !(this.beltBendingRate > 0)) {
      throw new RangeError(`belt bending rate must be finite and > 0, got ${this.beltBendingRate}`);
    }
    if (!Number.isFinite(this.sidewallRate) || !(this.sidewallRate > 0)) {
      throw new RangeError(`sidewall rate must be finite and > 0, got ${this.sidewallRate}`);
    }
    if (!Number.isFinite(this.pressureColdPa) || !(this.pressureColdPa >= 0)) {
      throw new RangeError(`cold gauge pressure must be finite and >= 0, got ${this.pressureColdPa}`);
    }
    const { beltRate, sidewallRate } = this._structure;
    return {
      radius: this.radius,
      sidewallHeight: Math.max(0, this.radius - this.rimRadius),
      contactWidth: PATCH_WIDTH_FRAC * this.width,
      treadCrownRadius: crownRadiusFromRatio(this.treadCrownRatio, this.width),
      // Air acts at GAUGE pressure. carcassFactor is NOT applied here: it was the old membrane's
      // surrogate for the carcass load share (mean contact pressure > gauge), and that share is now
      // an EXPLICIT belt-bending term. Multiplying here too would double-count it (Codex P3).
      pressurePatch: this.pressureColdPa,
      beltRate, sidewallRate, rimContactRate: RIM_CONTACT_RATE,
    };
  }

  // The whole-corner reference load a rate/deflection query defaults to. ratedLoad is ONE tyre's
  // rating; a dual corner carries tyreCount of them, so the corner default is tyreCount*ratedLoad --
  // otherwise verticalRate would evaluate a dual at half its intended per-tyre load (Codex P2).
  get cornerRatedLoad() { return this.tyreCount * this.ratedLoad; }

  // CORNER vertical force [N] at a wheel-centre drop. THE constitutive law -- everything vertical is
  // downstream of it. Matched duals act in parallel exactly (each carries the same drop).
  verticalForce(delta) {
    if (!Number.isFinite(delta) || delta < 0) throw new RangeError(`tyre deflection must be finite and >= 0, got ${delta}`);
    return this.tyreCount * seriesSplit(delta, this._vertical).force;
  }

  // Wheel-centre drop at which the rim reaches the road (loaded radius = rim radius). Past this the
  // rim carries load; a dynamic chassis consumes this + cornerRimRate to model that unilateral stop.
  get sidewallClearance() { return Math.max(0, this.radius - this.rimRadius); }
  // Whole-corner rim/road contact stiffness (a dual presents tyreCount rims in parallel).
  get cornerRimRate() { return this.tyreCount * RIM_CONTACT_RATE; }

  // Full vertical state at a wheel-centre drop: how the drop splits, and who carries the load. The
  // three shares (air over the belt patch, belt bending, rim contact) sum to the total by construction.
  verticalState(delta) {
    const g = this._vertical;
    const s = seriesSplit(Math.max(0, delta), g);
    const patch = beltContactArea(s.deltaBelt, g);
    const airForce = g.pressurePatch * patch.area;
    return {
      ...s,
      force: this.tyreCount * s.force,
      airForce: this.tyreCount * airForce,
      beltForce: this.tyreCount * g.beltRate * s.deltaBelt,
      rimForce: this.tyreCount * s.rimForce,
      patch,
    };
  }

  // Wheel-centre drop that carries `load` -- the INVERSE of verticalForce, by bisection so the two can
  // NEVER disagree (a separate closed-form inverse would drift from the forward law across the belt/rim
  // regime boundary). verticalForce is monotone in delta, so the root is unique.
  verticalDeflection(load) {
    if (!Number.isFinite(load)) throw new RangeError(`tyre load must be finite, got ${load}`);
    if (!(load > 0)) return 0;
    let lo = 0, hi = this._vertical.sidewallHeight || this.radius;
    while (this.verticalForce(hi) < load) { hi *= 2; if (hi > 100) throw new RangeError(`load ${load} N unreachable`); }
    for (let i = 0; i < 80; i++) { const mid = (lo + hi) / 2; if (this.verticalForce(mid) < load) lo = mid; else hi = mid; }
    return (lo + hi) / 2;
  }

  // CORNER vertical stiffness [N/m]. EMERGENT -- the slope of verticalForce, not an authored law, so
  // its pressure/width/load dependence is a PREDICTION. `secant` gives load/delta, which is what a
  // linear-spring consumer needs to reproduce this exact deflection at this load; the default is the
  // true tangent dF/ddelta, which is what a small-oscillation (ride/hop) frequency needs. Default load
  // is the whole-corner rating (see cornerRatedLoad) so a dual is evaluated at its true per-tyre load.
  verticalRate(load = this.cornerRatedLoad, { secant = false } = {}) {
    if (!Number.isFinite(load) || !(load > 0)) throw new RangeError(`rate reference load must be finite and > 0, got ${load}`);
    const delta = this.verticalDeflection(load);
    if (!(delta > 0)) throw new RangeError(`tyre carries ${load} N at zero deflection`);
    if (secant) return load / delta;
    const lo = Math.max(0, delta - RATE_PROBE);
    return (this.verticalForce(delta + RATE_PROBE) - this.verticalForce(lo)) / (delta + RATE_PROBE - lo);
  }

  // LEGACY membrane contact-patch geometry for ONE tyre at this corner, given the corner's
  // contact-NORMAL load (N -- the force pressing the patch; on a slope this is the
  // vertical load times cos(tilt), not the raw vertical load). The tyre supports the
  // load through the pressure DIFFERENTIAL
  // across the carcass -- the atmosphere pushes back everywhere except the patch -- so
  // the load-bearing pressure is the GAUGE pressure, not the absolute (using absolute
  // would undersize the patch by ~p_gauge/p_abs, ~30% at 2.3 bar). Per-tyre AREA =
  // (load / tyreCount) / (carcassFactor * p_gauge); the effective WIDTH is a reduced
  // fraction of the section width (the tread is narrower than the nominal section);
  // LENGTH is area / width. Pure geometry -- no force, no tuning -- and exact under
  // conservation: area * (carcassFactor * p_gauge) * tyreCount == load. Returns zeros
  // for a non-positive load (an airborne / unloaded wheel has no patch).
  //   - patch area grows with load, shrinks with pressure
  //   - a WIDER tyre gives a SHORTER, wider patch at the same load + pressure
  // (pressureAbs is NOT used here -- it is reserved for the future gas-law temperature
  // model, where absolute pressure and temperature scale together.)
  // INTERNAL membrane request used only by brushContactPatch (plus its direct geometry test).
  // Every live force consumer reads the bounded patch returned by brushResponse.
  contactPatch(load) {
    if (!(load > 0)) return { area: 0, width: 0, length: 0 };
    const area = load / this.tyreCount / (this.carcassFactor * this.pressureColdPa);
    const width = PATCH_WIDTH_FRAC * this.width;
    return { area, width, length: area / width };
  }

  // Stage 12 (ACTIVE for brush stiffness/peak slips): the footprint IS the belt's flattened geometry.
  // No requested-area/clamp reconciliation -- see beltBrushFootprint.
  brushContactPatch(load, rollingGeometry) {
    if (!Number.isFinite(load)) throw new RangeError(`tyre load must be finite, got ${load}`);
    return beltBrushFootprint({ load, tyreCount: this.tyreCount, rollingGeometry });
  }

  // Named reference-only helper for calibration/UI reporting. The live force path must
  // pass its Stage-4 per-wheel geometry explicitly; this 250 kN/m reference must never become a
  // silent fallback (it is especially invalid for a commercial tyre).
  referenceBrushGeometry(load) { return this.radiusGeometry(load); }

  // One coupled brush evaluation: the bounded patch owns BOTH its force centroid (trail)
  // and stiffness, so the yaw-series law and aligning-moment consumer cannot accidentally
  // recompute different descriptions. Base trail = a/3 = patch.length/6 for the triangular
  // linear-bristle force distribution; saturation collapse remains in vehicle.js.
  brushResponse(load, rollingGeometry) {
    if (!Number.isFinite(load)) throw new RangeError(`tyre load must be finite, got ${load}`);
    if (!Number.isFinite(this.treadShearStiffness) || !(this.treadShearStiffness > 0)) {
      throw new RangeError(`tread shear stiffness must be finite and > 0, got ${this.treadShearStiffness}`);
    }
    if (!Number.isFinite(this.beltYawStiffness) || !(this.beltYawStiffness > 0)) {
      throw new RangeError(`belt yaw stiffness must be finite and > 0, got ${this.beltYawStiffness}`);
    }
    if (!Number.isFinite(this.carcassShearStiffnessLat) || !(this.carcassShearStiffnessLat > 0)) {
      throw new RangeError(`lateral carcass shear stiffness must be finite and > 0, got ${this.carcassShearStiffnessLat}`);
    }
    if (!Number.isFinite(this.carcassShearStiffnessLong) || !(this.carcassShearStiffnessLong > 0)) {
      throw new RangeError(`longitudinal carcass shear stiffness must be finite and > 0, got ${this.carcassShearStiffnessLong}`);
    }
    const empty = { patch: null, pneumaticTrail: 0, tread: 0, longitudinal: 0, lateral: 0,
      longitudinalPeak: 0, lateralPeak: 0, relaxationLongitudinal: SIGMA_MIN, relaxationLateral: SIGMA_MIN };
    if (!(load > LOAD_EPSILON)) return empty;
    const patch = this.brushContactPatch(load, rollingGeometry);
    if (!(patch.area > 0)) return { ...empty, patch };
    const a = patch.length / 2;
    const tread = this.tyreCount * 2 * this.treadShearStiffness * patch.width * a * a;
    const pneumaticTrail = a / 3;
    const cornerYawStiffness = this.tyreCount * this.beltYawStiffness;
    const lateral = tread / (1 + tread * pneumaticTrail / cornerYawStiffness);
    // Each physical carcass acts in parallel at a dual corner, just like force stiffness.
    // This preserves sigma for a dual at 2N: C_corner/(count*k) = C_per-tyre/k.
    const kLongCorner = this.tyreCount * this.carcassShearStiffnessLong;
    const kLatCorner = this.tyreCount * this.carcassShearStiffnessLat;
    const relaxationLongitudinal = Math.max(SIGMA_MIN, tread / kLongCorner);
    const relaxationLateral = Math.max(SIGMA_MIN, lateral / kLatCorner);
    const capacity = this.capacityAt(load);
    const longitudinalPeak = capacity * this.curve.slope / tread;
    const lateralPeak = capacity * this.curve.slope / lateral;
    return { patch, pneumaticTrail, tread, longitudinal: tread, lateral,
      longitudinalPeak, lateralPeak, relaxationLongitudinal, relaxationLateral };
  }

  // Compatibility/readability views over the single coupled response.
  treadBrushStiffness(load, rollingGeometry) { return this.brushResponse(load, rollingGeometry).tread; }
  brushStiffnesses(load, rollingGeometry) {
    const { pneumaticTrail, tread, longitudinal, lateral, relaxationLongitudinal, relaxationLateral } = this.brushResponse(load, rollingGeometry);
    return { pneumaticTrail, tread, longitudinal, lateral, relaxationLongitudinal, relaxationLateral };
  }

  // Peak coordinates implied by the derived initial stiffness and the LIVE force capacity.
  // curve.f has its brush-derived slope at zero, hence F ~= capacity*S*(slip/peak): preserving the
  // brush derivative C requires peak = capacity*S/C (capacity/C alone would be inconsistent
  // with the shipped curve shape). `lateralTan` is tan(alpha_peak), matching vehicle.js's
  // normalized lateral coordinate; no empirical clamps or peak-slip load gain are applied.
  brushPeakSlips(load, rollingGeometry) {
    const response = this.brushResponse(load, rollingGeometry);
    if (!(response.lateral > 0)) return { longitudinalRatio: 0, lateralTan: 0, pneumaticTrail: 0 };
    return {
      longitudinalRatio: response.longitudinalPeak,
      lateralTan: response.lateralPeak,
      pneumaticTrail: response.pneumaticTrail,
    };
  }

  relaxationLengths(load, rollingGeometry) {
    const response = this.brushResponse(load, rollingGeometry);
    return { longitudinal: response.relaxationLongitudinal, lateral: response.relaxationLateral };
  }

  // ONE meaning for the loaded radius: the rim-floored value radiusGeometry reports. Subtracting the
  // raw deflection here would drive it below (even through) the rim under overload -- radiusGeometry
  // floors at the rim, and both APIs must agree (Codex P2).
  staticLoadedRadius(load) {
    return this.radiusGeometry(load).staticLoadedRadius;
  }

  // Keep STATIC loaded radius and EFFECTIVE rolling radius separate. In this explicit IDEAL
  // inextensible-belt/chord model, flattening a circular belt of free radius R by delta makes a
  // chord with half-length a = sqrt(2*R*delta - delta^2). Its half belt angle is
  // theta = asin(a/R), so rolling that belt angle through the chord gives the coefficient-
  // free candidate effective radius R_e = a/theta = R*sin(theta)/theta (~R - delta/3).
  // Real radial tyres also depend on tread thickness/coherence, belt compression, speed and
  // pressure (Pacejka, Tyre and Vehicle Dynamics, sec. 8.3.1); this is the declared reduced
  // construction model, not a claim that R and delta uniquely determine measured R_e.
  //
  // STAGE 12 -- the chord is driven by the BELT's flattening, not the wheel-centre drop. Only the belt
  // flattening presses tread against road; the sidewall compression in series with it carries the belt
  // bodily toward the hub without making any contact length. Feeding the total drop here (as this did)
  // over-read the chord ~5x and forced the old requested-area clamp that erased width dependence.
  //
  // Active assignment map: R_e -> rolling kinematics (Vsx/Vref, gearing/speedo,
  // camber wind and camberSlip denominator) AND the longitudinal-force torque transformer
  // arm, so angular/translational power is conserved; R_loaded -> wheel-centre height only;
  // R_free -> component inertia and undeformed rendering geometry. Using R_loaded for Fx torque
  // while using R_e for slip would create/lose power (Pacejka sec. 9.4 uses R_e for both).
  radiusGeometry(load) {
    return this.radiusGeometryFromDeflection(this.verticalDeflection(load));
  }

  // Dynamic chassis models that own a real tyre spring must pass their actual spring
  // compression here; deriving it back from contact force would fold tyre damping into N/k.
  radiusGeometryFromDeflection(deflection, rawDeflection = deflection) {
    if (!Number.isFinite(deflection) || deflection < 0) throw new RangeError(`tyre deflection must be finite and >= 0, got ${deflection}`);
    if (!Number.isFinite(rawDeflection) || rawDeflection < 0) throw new RangeError(`raw tyre deflection must be finite and >= 0, got ${rawDeflection}`);
    const g = this._vertical;
    const freeRadius = this.radius;
    const sidewallHeight = g.sidewallHeight;
    // The hub drops by the TOTAL; the belt flattens by its share. Both are real, and they are not the
    // same number -- that distinction is the whole point of this stage.
    const split = seriesSplit(deflection, g);
    const deltaBelt = split.deltaBelt;
    const patch = beltContactArea(deltaBelt, g);
    const staticLoadedRadius = freeRadius - Math.min(deflection, sidewallHeight);
    const rollingContactHalfChord = patch.length / 2;
    const chordRatio = freeRadius > 0 ? clamp(rollingContactHalfChord / freeRadius, 0, 1) : 0;
    const rollingContactArcHalfAngle = Math.asin(chordRatio);
    const effectiveRollingRadius = rollingContactArcHalfAngle > 1e-12
      ? rollingContactHalfChord / rollingContactArcHalfAngle : freeRadius;
    return {
      freeRadius,
      staticLoadedRadius,
      effectiveRollingRadius,
      effectiveRollingRadiusModel: "belt-flattening-chord",
      effectiveRollingRadiusBounds: { min: staticLoadedRadius, max: freeRadius },
      rollingContactHalfChord,
      rollingContactArcHalfAngle,
      deflection,
      deltaBelt,
      deltaSidewall: split.deltaSidewall,
      patch,
      treadCrownRadius: g.treadCrownRadius,
      rawDeflection,
      sidewallHeight,
      // The RIM reaches the road when the TOTAL drop uses up the sidewall clearance -- not when belt
      // flattening alone equals it: the sidewall has already eaten part of that clearance.
      rimBottomed: split.rimBottomed,
      bottomed: split.rimBottomed,
    };
  }

  // Normal-load distribution across the patch WIDTH under camber -- the Winkler strip
  // solver documented above. `load` is the corner contact-normal load, `camber` the
  // wheel's inclination (rad); the DIFFERENTIAL (camber) stiffness is the tyre's explicit
  // `carcassVerticalRate` (N/m, a construction property -- NOT the whole vertical tyre
  // rate, whose air-spring share doesn't resist differential compression). Returns
  // per-strip {y, load, pressure, area} plus totals; a dual (tyreCount>1) solves ONE tyre
  // at its share of the load. `stiffnessScale` (default 1) scales the differential stiffness
  // for the sensitivity sweep only; it re-solves the active set, so lift is handled at every
  // fraction (not a blend). `rate` overrides carcassVerticalRate (also for the sweep).
  normalStrips({ load, patch, camber = 0, stiffnessScale = 1, rate = this.carcassVerticalRate }) {
    const K = STRIP_COUNT;
    if (load > LOAD_EPSILON && !patch) throw new RangeError("bounded brush patch is required for loaded width strips");
    const p = patch || { width: 0, length: 0 };
    const w = p.width, dy = w / K, nominalArea = dy * p.length; // cell geometry (NOT real contact area for a lifted strip)
    const y = Array.from({ length: K }, (_, k) => (k - (K - 1) / 2) * dy); // strip centres
    const perTyreLoad = load / this.tyreCount;
    if (!(perTyreLoad > LOAD_EPSILON) || !(w > 0) || !(rate > 0)) {
      return { strips: y.map((yc) => ({ y: yc, load: 0, pressure: 0, area: 0, nominalArea })), totalLoad: 0, loadedWidth: 0, centreOfPressure: 0, loadVariance: 0 };
    }
    const kStiff = (stiffnessScale * rate) / K; // per-strip carcass structural stiffness (per single tyre)
    const c = y.map((yc) => yc * Math.tan(camber)); // per-strip lift threshold
    // Active set: solve delta0 over the loaded strips, drop any that come out non-positive,
    // repeat (<= K passes; exact ΣFz = perTyreLoad; deterministic with fixed strip order).
    let active = y.map((_, k) => k), delta0 = 0;
    for (let it = 0; it < K; it++) {
      let sumC = 0; for (const k of active) sumC += c[k];
      delta0 = (perTyreLoad / kStiff + sumC) / active.length;
      const next = active.filter((k) => delta0 - c[k] > 0);
      if (next.length === active.length) break;
      active = next;
    }
    const strips = y.map((yc, k) => {
      const fz = Math.max(0, kStiff * (delta0 - c[k]));
      const loaded = fz > 0; // a lifted strip carries no load and touches nothing -> zero CONTACT area
      return { y: yc, load: fz, pressure: loaded ? fz / nominalArea : 0, area: loaded ? nominalArea : 0, nominalArea };
    });
    let total = 0, copNum = 0, loMin = Infinity, loMax = -Infinity;
    for (const s of strips) { total += s.load; copNum += s.y * s.load; if (s.load > 0) { loMin = Math.min(loMin, s.y - dy / 2); loMax = Math.max(loMax, s.y + dy / 2); } }
    const mean = total / K; let variance = 0; for (const s of strips) variance += (s.load - mean) ** 2; variance /= K;
    return { strips, totalLoad: total, loadedWidth: loMax > loMin ? loMax - loMin : 0, centreOfPressure: total > 0 ? copNum / total : 0, loadVariance: variance };
  }

  // Rim (alloy) radius: the outer radius less the sidewall (width * aspect).
  // Floored so a fat/low-profile combination can't invert the rim. Baseline
  // geometry for rendering; the eventual sidewall-stiffness / pressure model
  // will read the same numbers.
  get rimRadius() {
    return Math.max(0.05, this.radius - this.width * this.aspectRatio);
  }

  // Analytic combined-slip BRUSH curve. Along normalized patch coordinate x=0..1,
  // parabolic normal pressure is p=6x(1-x) (unit integral), while an adhered
  // bristle's shear grows linearly from the leading edge. At demand y the adhered
  // interval ends at x_b=1-y; behind it rubber slides at its LOCAL kinetic/static
  // ratio lambda. Integrating both regions gives, for 0<=y<=1:
  //   F_raw = 3y(1-y)^2 + lambda(3y^2-2y^3).
  // Beyond y=1 the whole print slides and F_raw=lambda. `lockGrip` is the measurable
  // WHOLE-PATCH sliding/peak ratio, so lambda is uniquely inverted from
  // lambda/max(F_raw)=lockGrip -- it is not another authored constant.
  // Demand is scaled so rho=1 is the force peak; initial slope, full-slide point,
  // post-peak falloff and pneumatic-trail collapse emerge from this same integral.
  get curve() {
    if (this._curve && this._curve.lockGrip === this.lockGrip) return this._curve;
    const Lk = clamp(this.lockGrip, 0.2, 0.95);
    const peakForLambda = (lambda) => {
      const A = 9 - 6 * lambda, B = -12 + 6 * lambda;
      const yPeak = (-B - Math.sqrt(B * B - 12 * A)) / (2 * A);
      const x = 1 - yPeak;
      const peak = 3 * yPeak * x * x + lambda * (3 * yPeak * yPeak - 2 * yPeak ** 3);
      return { yPeak, peak };
    };
    let lo = 0, hi = 1;
    for (let i = 0; i < 60; i++) {
      const mid = (lo + hi) / 2;
      if (mid / peakForLambda(mid).peak < Lk) lo = mid; else hi = mid;
    }
    const localSlideRatio = (lo + hi) / 2;
    const { yPeak, peak } = peakForLambda(localSlideRatio);
    const fullSlideRho = 1 / yPeak; // diagnostic boundary consumed by the curve oracle, not the runtime force path
    const response = (rho) => {
      const y = Math.min(1, Math.max(0, rho) * yPeak);
      if (!(y < 1)) return { force: Lk, trailScale: 0, adhesionFraction: 0 };
      const x = 1 - y;
      const raw = 3 * y * x * x + localSlideRatio * (3 * y * y - 2 * y ** 3);
      if (!(raw > 0)) return { force: 0, trailScale: 1, adhesionFraction: 1 };
      const firstMoment = 2 * y * x ** 3
        + localSlideRatio * (0.5 - 2 * x ** 3 + 1.5 * x ** 4);
      return {
        force: raw / peak,
        trailScale: 6 * (firstMoment / raw - 0.5), // relative to base L/6=a/3
        adhesionFraction: x,
      };
    };
    const f = (rho) => response(rho).force;
    const slope = 3 * yPeak / peak;
    this._curve = { lockGrip: this.lockGrip, localSlideRatio, yPeak, fullSlideRho, slope, response, f };
    return this._curve;
  }

  // Lateral force CAPACITY (N) a load Fz can carry, referenced to a rated load `rated`.
  // A globally-concave POWER LAW: C(Fz) = grip*rated*(Fz/rated)^(1-loadSens). This is the
  // single kernel behind BOTH the ordinary tyre force and the width-strip integration.
  // Properties: C(0)=0; positive and increasing; globally concave for Fz>0 (so uniform
  // loading is the MAXIMUM -- no clamp needed, no non-concave region a player could reach);
  // C(rated)=grip*rated exactly; and its value AND slope at rated match the old clamped
  // LINEAR law (slope grip*(1-loadSens)), so near-operating behaviour barely moves. It
  // replaces the arbitrary 0.35/1.6 mu clamps entirely. (mu = C/Fz blows up at Fz->0, so
  // callers use the CAPACITY directly and never evaluate mu at zero load.)
  _capAt(Fz, rated) {
    return Fz > 0 ? this.grip * rated * (Fz / rated) ** (1 - this.loadSens) : 0;
  }
  // Whole-corner force scale (N): tyreCount tyres each carrying their share of the corner
  // load N, referenced to one tyre's rated load. Replaces the old gripAt(N)*N in the force
  // model -- dual-aware (each tyre at N/tyreCount) by construction.
  capacityAt(N) {
    if (!(this.ratedLoad > 0)) return this.grip * N; // no rated load -> flat coefficient
    return this.tyreCount * this._capAt(N / this.tyreCount, this.ratedLoad);
  }

  // Camber capacity ratio: the width-strip-integrated capacity over the SAME strips at
  // uniform load, using the identical concave kernel _capAt. 1.0 at zero camber AND at
  // loadSens 0 (exact no-op); < 1 as camber overloads a shoulder -- and, because _capAt is
  // globally concave, provably <= 1 for EVERY load/camber (Jensen), with no domain caveat.
  // A pure dimensionless redistribution factor applied to the common force capacity. The
  // strip stiffness is the tyre's explicit carcass structural rate (see carcassVerticalRate).
  camberCapacityRatio(load, camber, patch, stripState = null) {
    if (camber === 0) return 1; // exact no-op (and skips the solve) when the tyre is upright
    if (!(this.ratedLoad > 0) || !(load > LOAD_EPSILON) || !(this.carcassVerticalRate > 0)) return 1;
    const { strips } = stripState || this.normalStrips({ load, patch, camber });
    const K = strips.length, ratedStrip = this.ratedLoad / K, uniform = load / this.tyreCount / K;
    let cap = 0;
    for (const s of strips) cap += this._capAt(s.load, ratedStrip);
    const baseline = K * this._capAt(uniform, ratedStrip); // same strips at uniform load
    return baseline > 0 ? cap / baseline : 1;
  }

  // Camber-equivalent lateral SLIP ANGLE (rad): the slip that, injected into the LIVE lateral
  // force path, reproduces the brush-model camber thrust (WIRED -- vehicle.js adds
  // Vref*tan(this) to the lateral slip before the relaxation predictor). Brush model:
  //   slip angle -> LINEAR bristle deflection -> cornering stiffness C_Fα = 2·k_t·w·a²
  //   camber     -> PARABOLIC deflection (contact path curves at κ = sinγ/R_e)
  //              -> camber thrust F_γ = (4/3)·k_t·w·a³·sinγ/R_e = (2/3)·C_Fα·(a/R_e)·sinγ.
  // Since a slip-angle force is ≈ C_Fα·α, that thrust is the force of an EQUIVALENT slip
  //              α_γ = (2/3)·(a/R_e)·sinγ.
  // Returning α_γ (pure geometry -- NO stiffness/capacity here) and adding it to the lateral
  // slip means camber thrust EMERGES from the same curve as slip-angle force: it automatically
  // carries the LIVE capacity (terrain + Stage-2 camber-reduced), the load-dependent
  // saPeak, the relaxation transient, and combined-slip/ellipse saturation -- with no separate
  // force, no gain, and no speed gate. `a` = half contact length and R_e is the live effective
  // rolling radius and `patch` is the bounded footprint from the SAME live brushResponse.
  camberSlip(load, camber, effectiveRollingRadius, patch) {
    if (camber === 0 || !(load > LOAD_EPSILON)) return 0;
    if (!(effectiveRollingRadius > 0) || !Number.isFinite(effectiveRollingRadius)) throw new RangeError(`effective rolling radius must be finite and > 0, got ${effectiveRollingRadius}`);
    if (!patch) throw new RangeError("bounded brush patch is required for camber slip");
    const a = patch.length / 2; // half contact length (m)
    return (2 / 3) * (a / effectiveRollingRadius) * Math.sin(camber); // camber-equivalent slip angle (rad), signed
  }

  get controls() { return TYRE_CONTROLS; }

  // Persist / restore the full tuned state (type + any slider overrides + size).
  // ratedLoad / inertia are DERIVED (getters), so they aren't stored -- only the
  // authored overrides they read from (_loadIndex, _tyreMass/_rimMass/_hubMass) are.
  serialize() {
    return {
      type: this.type, radius: this.radius, width: this.width, aspectRatio: this.aspectRatio, rimWidth: this.rimWidth,
      grip: this.grip, lockGrip: this.lockGrip,
      treadShearStiffness: this.treadShearStiffness, treadCrownRatio: this.treadCrownRatio, beltYawStiffness: this.beltYawStiffness,
      carcassShearStiffnessLat: this.carcassShearStiffnessLat, carcassShearStiffnessLong: this.carcassShearStiffnessLong, damp: this.damp,
      loadSens: this.loadSens,
      loadIndex: this._loadIndex, tyreMass: this._tyreMass, rimMass: this._rimMass, hubMass: this._hubMass,
      pressureColdPa: this.pressureColdPa, carcassFactor: this.carcassFactor, tyreCount: this.tyreCount, carcassVerticalRate: this.carcassVerticalRate,
      beltBendingRate: this.beltBendingRate, sidewallRate: this.sidewallRate, carcassRadialRate: this.carcassRadialRate, // radial is a DERIVED readout (not restored)
      camberGain: this.camberGain, staticCamber: this.staticCamber,
    };
  }
  restore(o) {
    if (!o) return;
    if (o.type) this.applyType(o.type); // seeds the compound's Stage-12 belt/crown defaults
    // A save WITHOUT beltBendingRate predates the Stage-12 series law: its vertical construction was
    // the ring law (inflationVerticalFactor + a differently-fitted treadCrownRatio). Those don't map
    // onto the belt/sidewall pair, so DON'T restore the stale crown -- keep the compound default that
    // applyType just set, so an old save migrates to a consistent construction instead of a mixed one.
    const preStage12 = !("beltBendingRate" in o);
    const keys = ["radius", "width", "aspectRatio", "rimWidth", "grip", "lockGrip", "treadShearStiffness", "beltYawStiffness", "carcassShearStiffnessLat", "carcassShearStiffnessLong", "damp", "loadSens", "pressureColdPa", "carcassFactor", "tyreCount", "camberGain", "staticCamber"];
    // The Stage-12 vertical construction is (crown, belt leg, sidewall leg). A pre-Stage-12 save has
    // neither leg and a differently-fitted crown, so restoring its old rates alongside the new default
    // legs would MIX two unrelated constructions. Take the whole vertical set from the compound default
    // that applyType set; only a Stage-12 save restores them. carcassRadialRate is DERIVED (a getter),
    // so it is never restored -- it follows from the two legs, which cannot be an invalid pair.
    if (!preStage12) keys.push("treadCrownRatio", "carcassVerticalRate", "beltBendingRate", "sidewallRate");
    for (const k of keys) {
      if (typeof o[k] === "number") this[k] = o[k];
    }
    // MID-Stage-12 migration: an earlier Stage-12 schema authored (beltBendingRate, carcassRadialRate)
    // and DERIVED the sidewall. This schema authors both legs, so a save with a belt but no sidewallRate
    // must have its sidewall RECONSTRUCTED from the save's own (belt, K0) pair -- the construction it ran
    // -- not left beside the compound default (a mixed construction). Reconstruct only when belt > K0
    // (a valid pair); otherwise mark BOTH legs unsupported so the physical gate resets them, rather than
    // keep the restored belt beside a default sidewall (a mixed K0). The gate below then judges the RESULT.
    if (!preStage12 && !("sidewallRate" in o)) {
      const k0 = o.carcassRadialRate;
      if (typeof k0 === "number" && this.beltBendingRate > k0) {
        this.sidewallRate = sidewallFromBelt(k0, this.beltBendingRate);
      } else {
        this.sidewallRate = NaN; // no faithful pair -> fail the gate -> reset to compound default
      }
    }
    // PHYSICAL VALIDITY GATE -- applied to the FINAL legs of EVERY schema (reconstructed above, or a
    // both-legs "current" save). A construction whose legs fall outside the authored range is not one
    // the model supports: a raw invalid/mixed pair, a near-pole reconstruction (belt just above K0 gives
    // a sidewall far past its max), OR a reserialized artifact of the retired clamp -- a both-legs save
    // carrying the ~3e11 N/m near-singular sidewall, which the no-sidewall branch never sees. Any of
    // these resets to the compound default. The bound is the panel's declared authoring range (the same
    // one verticalLegsSupported and the sliders use), not a hand-picked tolerance.
    if (!verticalLegsSupported(this.beltBendingRate, this.sidewallRate)) {
      const comp = TYRE_TYPES.find((x) => x.name === this.type) || TYRE_TYPES[0];
      this.beltBendingRate = comp.beltBendingRate ?? DEFAULT_BELT_RATE;
      this.sidewallRate = comp.sidewallRate ?? DEFAULT_SIDEWALL_RATE;
    }
    // One-way migration for pre-RATIO saves (older still): preserve the old effective crown at the
    // saved fitted width. Only applies to a Stage-12-era save that stored an absolute radius.
    if (!preStage12 && !("treadCrownRatio" in o) && typeof o.treadCrownRadius === "number") {
      this.treadCrownRatio = o.treadCrownRadius / (PATCH_WIDTH_FRAC * this.width);
    }
    // Authored overrides: null (derive from size) is a legitimate saved value, so copy
    // through when present. loadIndex goes via its setter (clamps); masses are raw.
    if ("loadIndex" in o) this.loadIndex = o.loadIndex;
    for (const k of ["_tyreMass", "_rimMass", "_hubMass"]) {
      const src = { _tyreMass: "tyreMass", _rimMass: "rimMass", _hubMass: "hubMass" }[k];
      if (src in o) this[k] = typeof o[src] === "number" ? o[src] : null;
    }
  }
}

export function makeTyre(typeName, radius) {
  return new Tyre(typeName, radius);
}
