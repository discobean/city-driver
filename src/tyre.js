// Pluggable tyres. Same modular pattern as transmission / driveline / powerplant,
// but fitted PER AXLE -- the car has a front tyre and a rear tyre, each a Tyre
// instance you can pick a TYPE for (a preset bundle of grip + carcass) and set a
// DIAMETER on independently (a free axis). The vehicle's per-wheel force model
// reads `grip`/`cornering`/`relaxationLengths(load)`/... off the relevant axle's tyre.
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
// tuning -- the physical foundation the later transient (relaxation length) and
// camber (pressure-across-the-patch) models consume. It changes NO force yet.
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
const DEFAULT_PRESSURE_PA = 230000; // Pa gauge (~2.3 bar): a sane car cold placard pressure
// Effective contact WIDTH as a fraction of section width. The tread that actually
// touches is narrower than the nominal section (rounded crown + shoulders). This is a
// REDUCED construction model held constant for now -- it is NOT tuned per vehicle, and
// load/pressure-dependent widening + camber-driven narrowing arrive with the strip model.
const PATCH_WIDTH_FRAC = 0.8;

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

// --- Relaxation length from the contact patch ---------------------------------
// Relaxation length sigma is the rolling distance over which the contact force
// responds to a slip change. It is derived (NOT a fixed per-car constant) from the
// live contact-patch LENGTH times a per-COMPOUND construction factor -- how much
// carcass outside the footprint participates in the deformation. A REDUCED model on
// purpose: patch length already carries load, pressure and width, so those are NOT
// multiplied in again (no invented load^-0.5 / pressure exponents / sidewall term --
// their real coupling to cornering vs carcass stiffness isn't known from geometry
// alone; put construction differences in the factors, and add measured dependence
// later). Longitudinal < lateral (the belt is stiffer fore-aft than the sidewall).
//   sigma_lat  = max(SIGMA_MIN, patch.length * relaxLatFactor)
//   sigma_long = max(SIGMA_MIN, patch.length * relaxLongFactor)
// LOAD_EPSILON: below this the patch has physically vanished -> release the stored
// shear (handled in the force loop). SIGMA_MIN: a pure NUMERICAL/domain guard so the
// breakaway deflections bx = srPeak*sigma, by = saPeak*sigma never hit zero (it is
// NOT a physical "free" relaxation length -- there is no rolling contact to define one).
export const LOAD_EPSILON = 1; // N -- below this the tyre is treated as unloaded (no patch)
const SIGMA_MIN = 0.02; // m -- numerical floor on sigma (guards divisions by bx/by), not physical
// The factors are calibrated at ONE documented reference so sigma reproduces the
// legacy fixed relaxation lengths there: a 225/45R17 at its rated load, 230 kPa gauge,
// carcassFactor 1 (=> this contact-patch length). Everywhere else sigma scales with
// the live patch length. factor = legacy_sigma / REF_PATCH_LENGTH (dimensionless).
const REF_PATCH_LENGTH =
  (loadIndexToKg(sizeLoadIndex({ width: BASE_WIDTH, aspectRatio: BASE_ASPECT, radius: BASE_RADIUS })) * GRAVITY)
  / DEFAULT_PRESSURE_PA / (PATCH_WIDTH_FRAC * BASE_WIDTH); // ~0.146 m
const rf = (legacySigma) => legacySigma / REF_PATCH_LENGTH; // legacy sigma (m) -> construction factor

// Stage 5 tread-brush calibration reference. k_t is the distributed tread shear stiffness
// [N/m^3]: shear force per contact area per metre of bristle deflection. For a rectangular
// pressure-membrane footprint of width w and half-length a, integrating the linear bristle
// displacement from the leading edge gives, for either in-plane direction,
//
//   C = 2 k_t w a^2                 [N per unit slip]
//
// (radians and slip ratio are dimensionless). The ONE k_t per compound below is initially
// identified from the old lateral small-slip stiffness at this documented reference point;
// it is now an explicit measurable material input and the dormant brush model carries it to
// every other load/pressure/size. No longitudinal calibration factor is introduced.
const REF_PATCH_WIDTH = PATCH_WIDTH_FRAC * BASE_WIDTH;
const REF_RATED_LOAD = loadIndexToKg(sizeLoadIndex({ width: BASE_WIDTH, aspectRatio: BASE_ASPECT, radius: BASE_RADIUS })) * GRAVITY;
const REF_CORNER_VERTICAL_RATE = 250e3; // default car reference used only to identify k_t

// Allocate the pressure-requested area using a geometric transverse intersection width, then
// apply the independent longitudinal chord as a validity ceiling. If that ceiling binds, area
// becomes geometry-limited and mean pressure rises so load conservation remains exact.
function boundedBrushFootprint({ load, tyreCount, membranePatch, rollingGeometry, treadCrownRadius }) {
  const perTyreLoad = load / tyreCount;
  if (!(perTyreLoad > LOAD_EPSILON)) {
    return { area: 0, width: 0, length: 0, pressure: 0, pressureRequestedArea: 0, geometryLimited: false, longitudinalBound: 0, transverseBound: 0 };
  }
  if (!rollingGeometry || !Number.isFinite(rollingGeometry.deflection) || !Number.isFinite(rollingGeometry.rollingContactHalfChord)) {
    throw new RangeError("rolling geometry with finite deflection and rollingContactHalfChord is required");
  }
  const longitudinalBound = Math.max(0, 2 * rollingGeometry.rollingContactHalfChord);
  if (!Number.isFinite(treadCrownRadius) || !(treadCrownRadius > 0)) {
    throw new RangeError(`tread crown radius must be finite and > 0, got ${treadCrownRadius}`);
  }
  const crownDeflection = clamp(rollingGeometry.deflection, 0, treadCrownRadius);
  const transverseBound = Math.min(membranePatch.width,
    2 * Math.sqrt(Math.max(0, 2 * treadCrownRadius * crownDeflection - crownDeflection ** 2)));
  if (!(longitudinalBound > 0) || !(transverseBound > 0)) {
    return { area: 0, width: 0, length: 0, pressure: 0, pressureRequestedArea: membranePatch.area, geometryLimited: true, longitudinalBound, transverseBound };
  }
  const requestedLength = membranePatch.area / transverseBound;
  const length = Math.min(requestedLength, longitudinalBound);
  const width = transverseBound;
  const area = width * length;
  return {
    area, width, length,
    pressure: perTyreLoad / area,
    pressureRequestedArea: membranePatch.area,
    geometryLimited: requestedLength > longitudinalBound,
    widthCapped: transverseBound === membranePatch.width,
    requestedLength,
    longitudinalBound, transverseBound,
  };
}
const stage5InputsFromLegacy = (grip, cornering, trail, beltYawStiffness) => {
  const peakTan = 2.2 / cornering;
  const lateralTarget = grip * REF_RATED_LOAD * CURVE_SLOPE / peakTan;
  // Invert C_eff = C_t/(1 + C_t*t/k_yaw) at the one reference point. k_yaw must
  // exceed C_eff*t or no finite positive tread stiffness can reproduce the target.
  if (!(beltYawStiffness > lateralTarget * trail)) throw new RangeError("belt yaw stiffness is too low for the reference lateral stiffness");
  const treadTarget = lateralTarget / (1 - lateralTarget * trail / beltYawStiffness);
  return {
    beltYawStiffness,
    treadShearStiffness: treadTarget / (2 * REF_PATCH_WIDTH * (REF_PATCH_LENGTH / 2) ** 2),
  };
};

// `treadCrownRadius` (m) is the measurable transverse curvature radius of the unloaded
// tread face. The initial compound values are construction-class engineering estimates;
// they are explicit (UI/persistence-visible) pending per-tyre profile measurements.
// `beltYawStiffness` (N*m/rad) is the belt/carcass rotational stiffness about the vertical
// axis. The initial values are explicit construction-class estimates. Together with the
// re-identified physical tread stiffness they preserve the old lateral reference derivative;
// both await measured footprint/shear/yaw data rather than further force-curve tuning.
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
export const TYRE_TYPES = [ // relaxLat/LongFactor derived from the legacy fixed sigmas (m) at the reference above
  { name: "sport",   label: "Sport",    grip: 1.12, lockGrip: 0.70, cornering: 17, longitudinal: 18, ...stage5InputsFromLegacy(1.12, 17, 0.032, 10.5e3), treadCrownRadius: 0.22, relaxLatFactor: rf(0.55), relaxLongFactor: rf(0.35), damp: 0.4, loadSens: 0.15, trail: 0.032, carcassVerticalRate: 135e3 }, // summer performance: stiff-ish carcass
  { name: "touring", label: "Touring",  grip: 0.95, lockGrip: 0.75, cornering: 14, longitudinal: 15, ...stage5InputsFromLegacy(0.95, 14, 0.030, 7.0e3), treadCrownRadius: 0.20, relaxLatFactor: rf(0.65), relaxLongFactor: rf(0.42), damp: 0.4, loadSens: 0.12, trail: 0.030, carcassVerticalRate: 95e3 }, // all-season road: compliant carcass
  { name: "slick",   label: "Slick",    grip: 1.50, lockGrip: 0.60, cornering: 22, longitudinal: 23, ...stage5InputsFromLegacy(1.50, 22, 0.036, 22e3), treadCrownRadius: 0.30, relaxLatFactor: rf(0.42), relaxLongFactor: rf(0.28), damp: 0.4, loadSens: 0.22, trail: 0.036, carcassVerticalRate: 180e3 }, // race slick: very stiff low-profile construction
  { name: "drift",   label: "Drift",    grip: 0.95, lockGrip: 0.80, cornering: 12, longitudinal: 14, ...stage5InputsFromLegacy(0.95, 12, 0.030, 5.2e3), treadCrownRadius: 0.24, relaxLatFactor: rf(0.6),  relaxLongFactor: rf(0.4),  damp: 0.4, loadSens: 0.10, trail: 0.030, carcassVerticalRate: 140e3 }, // hard drift construction: stiff sidewall
  { name: "offroad", label: "Off-road", grip: 0.75, lockGrip: 0.75, cornering: 10, longitudinal: 11, ...stage5InputsFromLegacy(0.75, 10, 0.026, 3.2e3), treadCrownRadius: 0.22, relaxLatFactor: rf(0.75), relaxLongFactor: rf(0.5),  damp: 0.4, loadSens: 0.08, trail: 0.026, carcassVerticalRate: 80e3 }, // tall flexible A/T sidewall: soft carcass
];

// The sliders a tyre presents to the tuning panel (they target the tyre instance,
// not the global config). Diameter is shown; radius is the stored value.
const TYRE_CONTROLS = [
  { key: "grip", label: "Grip (μ)", min: 0.6, max: 2.5, step: 0.05, fmt: (v) => v.toFixed(2) },
  { key: "cornering", label: "Cornering stiff.", min: 4, max: 24, step: 0.5, fmt: (v) => v.toFixed(1) },
  { key: "longitudinal", label: "Long. stiff.", min: 6, max: 30, step: 0.5, fmt: (v) => v.toFixed(1) },
  { key: "treadShearStiffness", label: "Tread shear stiff.", min: 2e7, max: 3e8, step: 5e6, fmt: (v) => `${(v / 1e6).toFixed(0)} MN/m³` },
  { key: "treadCrownRadius", label: "Tread crown radius", min: 0.10, max: 0.60, step: 0.01, fmt: (v) => `${(v * 1000).toFixed(0)} mm` },
  { key: "beltYawStiffness", label: "Belt yaw stiff.", min: 1000, max: 40000, step: 500, fmt: (v) => `${(v / 1000).toFixed(1)} kNm/rad` },
  { key: "lockGrip", label: "Sliding grip", min: 0.2, max: 0.95, step: 0.05, fmt: (v) => v.toFixed(2) },
  { key: "loadSens", label: "Load sens.", min: 0, max: 0.4, step: 0.01, fmt: (v) => v.toFixed(2) },
  { key: "loadIndex", label: "Load index", min: 60, max: 160, step: 1, fmt: (v) => `${Math.round(v)} (${loadIndexToKg(v)} kg)` }, // ISO load index -> rated load; range spans a city car (LI 60) to a truck (LI 160), so no fitted tyre pins the control
  { key: "pressureColdPa", label: "Tyre pressure", min: 120000, max: 900000, step: 5000, fmt: (v) => `${(v / 1000).toFixed(0)} kPa (${(v / 1e5).toFixed(1)} bar)` }, // cold gauge pressure; range spans a city car (~1.5 bar) to a commercial truck (~8 bar). Feeds contact-patch geometry only (no force yet)
  { key: "trail", label: "Pneumatic trail", min: 0, max: 0.08, step: 0.005, fmt: (v) => `${(v * 100).toFixed(1)} cm` },
  { key: "camberGain", label: "Camber gain", min: 0, max: 1.2, step: 0.05, fmt: (v) => v.toFixed(2) },
  { key: "staticCamber", label: "Static camber", min: -0.06, max: 0.06, step: 0.005, fmt: (v) => `${(v * 57.3).toFixed(1)}°` },
  { key: "muLongScale", label: "Long grip ×", min: 0.7, max: 1.3, step: 0.01, fmt: (v) => v.toFixed(2) },
  { key: "muLatScale", label: "Lat grip ×", min: 0.7, max: 1.3, step: 0.01, fmt: (v) => v.toFixed(2) },
  { key: "peakSlipLoadGain", label: "Peak-slip load gain", min: 0, max: 0.6, step: 0.05, fmt: (v) => (v === 0 ? "off" : v.toFixed(2)) },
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
    this.treadShearStiffness = t.treadShearStiffness;
    this.treadCrownRadius = t.treadCrownRadius;
    this.beltYawStiffness = t.beltYawStiffness;
    this.relaxLatFactor = t.relaxLatFactor;
    this.relaxLongFactor = t.relaxLongFactor;
    this.damp = t.damp;
    this.loadSens = t.loadSens;
    this.trail = t.trail;
    // Construction default (a compound proxy); a preset overrides it where its construction
    // differs from the compound (the bus). applyType is the sole owner -> every compound swap
    // resets it, so it cannot leak across a preset load (no separate resetSize entry needed).
    this.carcassVerticalRate = t.carcassVerticalRate ?? DEFAULT_CARCASS_RATE;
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
  // Deprecated pending explicit consumer migration: relaxationLengths, normalStrips and
  // camberSlip still read this method. Moving those consumers to brushContactPatch is a
  // separate force-changing/re-baseline round; Stage 5A must not silently run two geometries.
  contactPatch(load) {
    if (!(load > 0)) return { area: 0, width: 0, length: 0 };
    const area = load / this.tyreCount / (this.carcassFactor * this.pressureColdPa);
    const width = PATCH_WIDTH_FRAC * this.width;
    return { area, width, length: area / width };
  }

  // Stage 5A (DORMANT): pressure area allocated inside independent geometry bounds. The Stage-4
  // rolling chord supplies only the longitudinal CEILING; the existing membrane patch supplies
  // requested area; an ideal circular tread crown supplies the transverse ceiling. This does not
  // modify contactPatch(), whose membrane geometry still owns relaxation/strips/camber.
  brushContactPatch(load, rollingGeometry) {
    if (!Number.isFinite(load)) throw new RangeError(`tyre load must be finite, got ${load}`);
    return boundedBrushFootprint({
      load,
      tyreCount: this.tyreCount,
      membranePatch: this.contactPatch(load),
      rollingGeometry,
      treadCrownRadius: this.treadCrownRadius,
    });
  }

  // Named reference-only helper for dormant calibration/UI reporting. The live force path must
  // pass its Stage-4 per-wheel geometry explicitly; this 250 kN/m reference must never become a
  // silent fallback (it is especially invalid for a commercial tyre).
  referenceBrushGeometry(load) { return this.radiusGeometry(load, REF_CORNER_VERTICAL_RATE); }

  // Raw isotropic TREAD stiffness at this corner, before carcass/belt compliance.
  treadBrushStiffness(load, rollingGeometry) {
    if (!Number.isFinite(load)) throw new RangeError(`tyre load must be finite, got ${load}`);
    if (!Number.isFinite(this.treadShearStiffness) || !(this.treadShearStiffness > 0)) {
      throw new RangeError(`tread shear stiffness must be finite and > 0, got ${this.treadShearStiffness}`);
    }
    if (!(load > LOAD_EPSILON)) return 0;
    const patch = this.brushContactPatch(load, rollingGeometry);
    if (!(patch.area > 0)) return 0;
    const a = patch.length / 2;
    return this.tyreCount * 2 * this.treadShearStiffness * patch.width * a * a;
  }

  // Stage 5B (DORMANT): belt YAW compliance acts in series with lateral tread shear:
  // C_Fa = C_t/(1 + C_t*trail/k_yaw). A steady longitudinal slip produces no trail yaw
  // moment, so C_Fk = C_t and C_Fk > C_Fa emerges without a directional tread multiplier.
  // COUPLING MARKER: `trail` is currently the authored base pneumatic trail. When trail is
  // derived from the live patch (approximately a/3), this stiffness law changes with load and
  // beltYawStiffness MUST be re-identified in that same force-changing round; the two parameters
  // must never drift into independently calibrated descriptions of the same yaw mechanism.
  // A translational carcass spring is deliberately absent: it changes relaxation/transients,
  // not steady-state stiffness. Units are N per dimensionless slip (N/rad laterally).
  brushStiffnesses(load, rollingGeometry) {
    if (!Number.isFinite(this.beltYawStiffness) || !(this.beltYawStiffness > 0)) {
      throw new RangeError(`belt yaw stiffness must be finite and > 0, got ${this.beltYawStiffness}`);
    }
    const tread = this.treadBrushStiffness(load, rollingGeometry);
    if (!(tread > 0)) return { tread: 0, longitudinal: 0, lateral: 0 };
    const cornerYawStiffness = this.tyreCount * this.beltYawStiffness;
    const lateral = tread / (1 + tread * this.trail / cornerYawStiffness);
    return { tread, longitudinal: tread, lateral };
  }

  // Peak coordinates implied by the derived initial stiffness and the LIVE force capacity.
  // curve.f has slope CURVE_SLOPE at zero, hence F ~= capacity*S*(slip/peak): preserving the
  // brush derivative C requires peak = capacity*S/C (capacity/C alone would be inconsistent
  // with the shipped curve shape). `lateralTan` is tan(alpha_peak), matching vehicle.js's
  // normalized lateral coordinate; no empirical clamps or peak-slip load gain are applied.
  brushPeakSlips(load, rollingGeometry) {
    const stiffness = this.brushStiffnesses(load, rollingGeometry);
    if (!(stiffness.lateral > 0)) return { longitudinalRatio: 0, lateralTan: 0 };
    const capacity = this.capacityAt(load);
    return {
      longitudinalRatio: capacity * CURVE_SLOPE / stiffness.longitudinal,
      lateralTan: capacity * CURVE_SLOPE / stiffness.lateral,
    };
  }

  // QUASI-STATIC vertical radius geometry at a CORNER contact-normal load. `cornerVerticalRate` is the
  // total spring rate supporting that corner (the exact semantics of cfg.tyreRate and the
  // QuarterCarChassis `_kt`), not a per-physical-tyre value. For a dual, both the load and
  // total rate are the sums of two matched tyres, so load/rate already gives the deflection
  // of either tyre -- dividing by tyreCount again would be wrong.
  //
  // Do not feed a spring+damper contact-force transient into N/k: the live QuarterCarChassis
  // exposes its actual spring compression state instead; simpler chassis use this quasi-static
  // path. Compression is bounded by the available sidewall height, so even an invalid overload
  // cannot put the hub below the rim. No unexplained numerical radius floor is involved.
  verticalDeflection(load, cornerVerticalRate) {
    if (!Number.isFinite(load)) throw new RangeError(`tyre load must be finite, got ${load}`);
    if (!Number.isFinite(cornerVerticalRate) || !(cornerVerticalRate > 0)) {
      throw new RangeError(`corner tyre rate must be finite and > 0, got ${cornerVerticalRate}`);
    }
    if (!(load > 0)) return 0;
    return Math.min(load / cornerVerticalRate, Math.max(0, this.radius - this.rimRadius));
  }

  staticLoadedRadius(load, cornerVerticalRate) {
    return this.radius - this.verticalDeflection(load, cornerVerticalRate);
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
  // IMPORTANT: this chord length belongs ONLY to rolling-circumference kinematics. It is not
  // the pressure-membrane footprint length from contactPatch(), which continues to own
  // relaxation, width strips and camberSlip. They are different reduced mechanisms.
  //
  // Active assignment map: R_e -> rolling kinematics (Vsx/Vref, gearing/speedo,
  // camber wind and camberSlip denominator) AND the longitudinal-force torque transformer
  // arm, so angular/translational power is conserved; R_loaded -> wheel-centre height only;
  // R_free -> component inertia and undeformed rendering geometry. Using R_loaded for Fx torque
  // while using R_e for slip would create/lose power (Pacejka sec. 9.4 uses R_e for both).
  radiusGeometry(load, cornerVerticalRate) {
    const deflection = this.verticalDeflection(load, cornerVerticalRate);
    const rawDeflection = load > 0 ? load / cornerVerticalRate : 0;
    return this.radiusGeometryFromDeflection(deflection, rawDeflection);
  }

  // Dynamic chassis models that own a real tyre spring must pass their actual spring
  // compression here; deriving it back from contact force would fold tyre damping into N/k.
  radiusGeometryFromDeflection(deflection, rawDeflection = deflection) {
    if (!Number.isFinite(deflection) || deflection < 0) throw new RangeError(`tyre deflection must be finite and >= 0, got ${deflection}`);
    if (!Number.isFinite(rawDeflection) || rawDeflection < 0) throw new RangeError(`raw tyre deflection must be finite and >= 0, got ${rawDeflection}`);
    const freeRadius = this.radius;
    const sidewallHeight = Math.max(0, freeRadius - this.rimRadius);
    deflection = Math.min(deflection, sidewallHeight);
    const staticLoadedRadius = freeRadius - deflection;
    const rollingContactHalfChord = Math.sqrt(Math.max(0, 2 * freeRadius * deflection - deflection * deflection));
    const chordRatio = freeRadius > 0 ? clamp(rollingContactHalfChord / freeRadius, 0, 1) : 0;
    const rollingContactArcHalfAngle = Math.asin(chordRatio);
    const effectiveRollingRadius = rollingContactArcHalfAngle > 1e-12
      ? rollingContactHalfChord / rollingContactArcHalfAngle : freeRadius;
    return {
      freeRadius,
      staticLoadedRadius,
      effectiveRollingRadius,
      effectiveRollingRadiusModel: "ideal-inextensible-belt-chord",
      effectiveRollingRadiusBounds: { min: staticLoadedRadius, max: freeRadius },
      rollingContactHalfChord,
      rollingContactArcHalfAngle,
      deflection,
      rawDeflection,
      sidewallHeight,
      bottomed: rawDeflection > 0 && rawDeflection >= sidewallHeight,
    };
  }

  // Relaxation lengths (m) at a given corner contact-normal load: the contact-patch LENGTH
  // (which already carries load, pressure, width and dual-share via contactPatch)
  // times each direction's per-compound construction factor, floored at SIGMA_MIN.
  // At/below LOAD_EPSILON the patch has vanished -> return the floor (the force loop
  // separately releases the stored shear). Longitudinal is shorter than lateral.
  relaxationLengths(load) {
    if (!(load > LOAD_EPSILON)) return { longitudinal: SIGMA_MIN, lateral: SIGMA_MIN };
    const { length } = this.contactPatch(load);
    return {
      longitudinal: Math.max(SIGMA_MIN, length * this.relaxLongFactor),
      lateral: Math.max(SIGMA_MIN, length * this.relaxLatFactor),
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
  normalStrips({ load, camber = 0, stiffnessScale = 1, rate = this.carcassVerticalRate }) {
    const K = STRIP_COUNT;
    const patch = this.contactPatch(load); // per-tyre width/length (load already per corner)
    const w = patch.width, dy = w / K, nominalArea = dy * patch.length; // cell geometry (NOT real contact area for a lifted strip)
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
  camberCapacityRatio(load, camber) {
    if (camber === 0) return 1; // exact no-op (and skips the solve) when the tyre is upright
    if (!(this.ratedLoad > 0) || !(load > LOAD_EPSILON) || !(this.carcassVerticalRate > 0)) return 1;
    const { strips } = this.normalStrips({ load, camber });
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
  // carries the LIVE capacity (terrain + Stage-2 camber-reduced), muLatScale, the load-dependent
  // saPeak, the relaxation transient, and combined-slip/ellipse saturation -- with no separate
  // force, no gain, and no speed gate. `a` = half contact length and R_e is the live effective
  // rolling radius supplied by the Stage-4 wheel geometry (free radius only as a standalone-call
  // default before a wheel has live state).
  camberSlip(load, camber, effectiveRollingRadius = this.radius) {
    if (camber === 0 || !(load > LOAD_EPSILON)) return 0;
    if (!(effectiveRollingRadius > 0) || !Number.isFinite(effectiveRollingRadius)) throw new RangeError(`effective rolling radius must be finite and > 0, got ${effectiveRollingRadius}`);
    const a = this.contactPatch(load).length / 2; // half contact length (m)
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
      cornering: this.cornering, longitudinal: this.longitudinal, treadShearStiffness: this.treadShearStiffness, treadCrownRadius: this.treadCrownRadius, beltYawStiffness: this.beltYawStiffness,
      relaxLatFactor: this.relaxLatFactor, relaxLongFactor: this.relaxLongFactor, damp: this.damp,
      loadSens: this.loadSens, trail: this.trail,
      loadIndex: this._loadIndex, tyreMass: this._tyreMass, rimMass: this._rimMass, hubMass: this._hubMass,
      pressureColdPa: this.pressureColdPa, carcassFactor: this.carcassFactor, tyreCount: this.tyreCount, carcassVerticalRate: this.carcassVerticalRate,
      camberGain: this.camberGain, staticCamber: this.staticCamber,
      muLongScale: this.muLongScale, muLatScale: this.muLatScale, peakSlipLoadGain: this.peakSlipLoadGain,
    };
  }
  restore(o) {
    if (!o) return;
    if (o.type) this.applyType(o.type);
    for (const k of ["radius", "width", "aspectRatio", "rimWidth", "grip", "lockGrip", "cornering", "longitudinal", "treadShearStiffness", "treadCrownRadius", "beltYawStiffness", "relaxLatFactor", "relaxLongFactor", "damp", "loadSens", "trail", "pressureColdPa", "carcassFactor", "tyreCount", "carcassVerticalRate", "camberGain", "staticCamber", "muLongScale", "muLatScale", "peakSlipLoadGain"]) {
      if (typeof o[k] === "number") this[k] = o[k];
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
