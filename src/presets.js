// HOW TO ADD A CAR: see docs/adding-a-vehicle.md. A preset MUST set every parameter
// coupled to the engine or the vehicle's scale (engineBraking, clutchMaxTorque, AMT
// shift points, drag CdA/Crr, dynamicIndex, ...) -- leaving one at its reference-car
// default causes physically wrong or broken behaviour (e.g. negative torque -> won't
// drive). lintPreset() below is the automated guard; `node tools/replay.mjs --check`
// runs it over every preset.
//
import { DEFAULTS } from "./vehicle.js";
import { GEARBOXES } from "./transmission.js"; // registry, for default option labels
import { LPC_CARS } from "./lpc-presets.js"; // DRIVE Low Poly Cars roster, loaded from per-GLB JSON configs
// GLB body mesh. The whole roster is currently HIDDEN except the Ford Mustang GT (S550) -- see
// ACTIVE_NAMES below. The 11 detailed real-car GLBs below (2.9-31.6 MiB each, ~124 MiB total) belonged to
// the INLINE presets; the DRIVE Low Poly Cars roster (lpc-presets.js) carries its own small meshes.
// Shipping the detailed meshes was dead weight and two exceed Cloudflare Pages' 25 MiB per-file limit, so
// we no longer bundle them: each inline preset sets `bodyModelUrl: null` (renderer falls back to the
// procedural box) and the `.glb` files stay in src/assets/ for future use.
// TO RESTORE a car's mesh: add its name to ACTIVE_NAMES AND set its bodyModelUrl back to
// `new URL("./assets/<file>.glb", import.meta.url).href` (plain `new URL(..., import.meta.url)`, not a
// `?url` import, so this module stays loadable under plain Node for the preset lint; Vite emits +
// fingerprints the asset in the browser build). The per-car .glb filename + strip regex are kept inline
// at each archived preset below.
//
// Vehicle presets: one-tap "sane defaults" for real cars, on the same module/
// registry pattern as everything else. Each entry's apply(vehicle) sets the cfg
// scalars (dimensions, mass, yaw inertia, engine/motor spec, ratios) AND swaps the
// powerplant / gearbox / drive layout, then relayout()s so the geometry + inertia +
// loads all follow. "Custom" is a no-op (keeps whatever you currently have) and is
// listed LAST. Figures are real-world (kerb mass, wheelbase, front/rear track,
// length); CG height and the front/rear weight split are best-estimate.
//
// Geometry key meanings (see vehicle.js DEFAULTS):
//   cgToFrontAxle / cgToRearAxle  CG -> axle distances; sum = wheelbase. The FRONT
//                                 static load share = cgToRearAxle / wheelbase.
//   cgToFront / cgToRear          CG -> bumper distances (visual); sum = body length.
//   frontTrack / rearTrack        per-axle L/R wheel spacing.
//   dynamicIndex                  yaw inertia: Izz = mass * cgToFrontAxle * cgToRearAxle * DI.
//
// A preset sets a COMPLETE set of the keys it cares about, so switching between
// presets never leaves a stale value from the previous one.

// Apply a flat override object + the module selections, then rebuild geometry.
// CLEAN SLATE: reset to DEFAULTS first, THEN apply the preset's overrides -- so a key
// this preset doesn't set lands on the default, never on a leftover from the previously
// loaded preset (load a 9-speed then an EV and the EV must not keep the 9-speed's ratios).
// The driver aids (tcAmount/absAmount/escAmount) are part of the car's SPEC: each preset sets the
// electronics the real car shipped with (a 1990s sports car may have ABS only; a modern car all three;
// an old economy car none), so they reset on every load. The user can still toggle them in the panel
// afterwards -- that switches the selector to "Custom".
// The gearboxes a car was FACTORY-offered with, normalized to a list of options. A preset declares them
// in its modes as EITHER `gearboxes: [{ gearbox, label?, cfg? }, ...]` (e.g. a car sold as manual OR
// automatic) or a single `gearbox: "manual"` string (one option). The FIRST option is the default the
// preset loads. Each option's optional `cfg` overlays the base cfg (for a box that needs its own numbers);
// options that share the base cfg (the common case -- the base carries both a clutch torque AND converter
// stall figures) list none. `key` is a stable id for the UI switcher + persistence (defaults to the
// gearbox name; give an explicit key only if a car ever lists two options of the same box type).
export function gearboxOptions(modes) {
  const raw = modes.gearboxes ?? [{ gearbox: modes.gearbox }];
  return raw.map((o) => ({
    key: o.key ?? o.gearbox,
    gearbox: o.gearbox,
    label: o.label ?? GEARBOXES.find((g) => g.name === o.gearbox)?.label ?? o.gearbox,
    cfg: o.cfg ?? null,
  }));
}

function set(v, over, modes, gbKey) {
  Object.assign(v.cfg, DEFAULTS, over);
  v.cfg.gearRatios = [...v.cfg.gearRatios]; // fresh array -- never alias DEFAULTS' (when `over` omits it)
  const opts = gearboxOptions(modes);
  const opt = opts.find((o) => o.key === gbKey) || opts[0]; // gbKey selects a factory option; default = first
  if (opt.cfg) Object.assign(v.cfg, opt.cfg); // this box's own settings overlay the base cfg
  v.setPowerplant(modes.powerplant);
  v.setGearbox(opt.gearbox);
  v.setLayout(modes.drive);
  // Fit the car's tyre COMPOUND + SIZE + offset -- part of the SPEC, applied on EVERY
  // load (default the "sport" compound + baseline 225/45R17) so a heavy bus loaded
  // after a sports car keeps neither its sticky rubber nor its fitted size. ALWAYS
  // reset to the baseline size first, THEN overlay any per-axle `modes.wheels` override,
  // so an unsized car lands on the default rather than inheriting the previous car's
  // radius/width (which relayout does NOT rebuild). This runs BEFORE relayout() so the
  // fitted RADIUS flows into the recompiled layout -> the driveline + chassis (which
  // SNAPSHOT layout.wheels) build with the real size, not the spec's 0.32 -- else e.g.
  // the bus's suspension geometry (sprung-CG height, unsprung load-transfer couples)
  // would use 0.32 m under its live 0.478 m tyre. Offset is stored as the reference the
  // authored track is quoted at; it doesn't move track at load, only the slider does.
  const ty = modes.tyre || "sport";
  v.setTyre("front", ty);
  v.setTyre("rear", ty);
  v.resetTyreSize("front");
  v.resetTyreSize("rear");
  const wh = modes.wheels;
  if (wh) {
    if (wh.front) { v.setTyreSize("front", wh.front.size, wh.front.rimWidth); if (wh.front.offset != null) v.cfg.frontOffset = wh.front.offset; if (wh.front.masses) v.setTyreComponentMasses("front", wh.front.masses); if (wh.front.pressure != null) v.setTyrePressure("front", wh.front.pressure); if (wh.front.count != null) v.setTyreCount("front", wh.front.count); if (wh.front.carcassRate != null) v.setTyreCarcassRate("front", wh.front.carcassRate); if (wh.front.beltRate != null) v.setTyreBeltRate("front", wh.front.beltRate); if (wh.front.sidewallRate != null) v.setTyreSidewallRate("front", wh.front.sidewallRate); if (wh.front.crownRatio != null) v.setTyreCrownRatio("front", wh.front.crownRatio); }
    if (wh.rear)  { v.setTyreSize("rear",  wh.rear.size,  wh.rear.rimWidth);  if (wh.rear.offset  != null) v.cfg.rearOffset  = wh.rear.offset;  if (wh.rear.masses)  v.setTyreComponentMasses("rear",  wh.rear.masses);  if (wh.rear.pressure  != null) v.setTyrePressure("rear",  wh.rear.pressure);  if (wh.rear.count  != null) v.setTyreCount("rear",  wh.rear.count); if (wh.rear.carcassRate != null) v.setTyreCarcassRate("rear", wh.rear.carcassRate); if (wh.rear.beltRate != null) v.setTyreBeltRate("rear", wh.rear.beltRate); if (wh.rear.sidewallRate != null) v.setTyreSidewallRate("rear", wh.rear.sidewallRate); if (wh.rear.crownRatio != null) v.setTyreCrownRatio("rear", wh.rear.crownRatio); }
  }
  v.relayout(); // recompile layout (now carrying the fitted radii) + driveline + chassis + inertia + static loads
}

// The detailed-GLB real cars (+ the bus + the no-op "custom") stay inline here; the DRIVE Low Poly Cars
// roster is loaded from JSON (LPC_PRESETS below) and prepended into ALL_PRESETS.
// Wheel-spec shorthand for the inline presets (the LPC cars carry the same shape as
// JSON `modes.wheels`). Args: front placard + rim width (in) + offset (ET, mm); the
// rear defaults to the front, so a SQUARE setup passes just the three front args.
const wheels = (fSize, fRim, fET, rSize = fSize, rRim = fRim, rET = fET) => ({
  front: { size: fSize, rimWidth: fRim, offset: fET },
  rear: { size: rSize, rimWidth: rRim, offset: rET },
});

const INLINE_PRESETS = [
  // Electric performance sedan: dual-motor AWD, single-speed reduction, low CG
  // (battery floor) and low yaw inertia (mass centred). ~3.1 s 0-100.
  { name: "model3", label: "Tesla Model 3 Performance", apply: (v) => set(v, {
      bodyModelUrl: null /* archived, not bundled: assets/tesla_model3.glb (wheels baked into generic Object_* meshes -- not name-strippable) */,
      mass: 1850, dynamicIndex: 0.80,
      unsprungMass: 48, // corner unsprung mass (vertical/quarter-car + wheel-hop; rotating inertia is separate component masses)
      cgToFrontAxle: 1.466, cgToRearAxle: 1.409, cgToFront: 2.306, cgToRear: 2.389,
      halfWidth: 0.925, frontTrack: 1.58, rearTrack: 1.58, cgHeight: 0.47,
      peakTorque: 660, peakPowerKw: 377, redlineRpm: 18000, evRegen: 60, flywheelMass: 8,
      reductionRatio: 9.0,
      airResist: 0.312, rollResist: 1.5, rollStatic: 153, // aero CdA 0.51 (very slippery), Crr 0.012
      // EV: clutchless single-speed, so engineBraking / clutchMaxTorque / shift points are
      // all unused (the motor regen-brakes via evRegen above).
      frontDiffLock: 0.0, frontDiffPreload: 0, rearDiffLock: 0.0, rearDiffPreload: 0, // OPEN diffs: brake torque-vectoring, no mechanical LSD
      centerBias: 0.35, centerLock: 0.5, centerPreload: 80, // dual-motor: rear-biased, firm electronic axle coupling (no mechanical centre)
      rideFreq: 1.95, rideZeta: 0.42, rollFreq: 2.4, rollZeta: 0.5, pitchFreq: 2.4, pitchZeta: 0.55,
      rollGradient: 0.0367, // firm sport-sedan + a very low battery-floor CG -> little lean
      brakeTorque: 8600, ebrakeTorque: 2600, brakeBias: 0.64, maxSteer: 0.56, steerSpeed: 4.0, steeringRatio: 14, // quick EV rack
      tcAmount: 0.45, absAmount: 0.55, escAmount: 0.55, // modern EV: all three (ESC is the primary yaw manager -- no LSD)
    }, { powerplant: "motor", gearbox: "reduction", drive: "AWD", wheels: wheels("235/35R20 87", 8.5, 40) }) },

  // Mid-engine V10 supercar: rear-biased AND mass-centred (V10 behind the cabin), so
  // the LOWEST yaw inertia of the set; wide tracks (front slightly wider), high-revving, quattro.
  { name: "r8", label: "Audi R8 V10 quattro", apply: (v) => set(v, {
      bodyModelUrl: null /* archived, not bundled: assets/audi_r8_v10.glb */, bodyModelStrip: "(?<!steering.{0,40})(wheel|rotor|caliper|calliper|brake|tire|tyre)",
      mass: 1660, dynamicIndex: 0.70,
      unsprungMass: 52, // corner unsprung mass (vertical/quarter-car + wheel-hop; rotating inertia is separate component masses)
      cgToFrontAxle: 1.511, cgToRearAxle: 1.140, cgToFront: 2.30, cgToRear: 2.13,
      halfWidth: 0.97, frontTrack: 1.638, rearTrack: 1.595, cgHeight: 0.49,
      peakTorque: 560, peakTorqueRpm: 6500, peakPowerKw: 419, peakPowerRpm: 8000, redlineRpm: 8700,
      idleRpm: 900, flywheelMass: 9, finalDrive: 3.59,
      gearRatios: [3.133, 2.588, 1.880, 1.140, 0.898, 0.884, 0.653], reverseRatio: 2.75, // real 7-speed S tronic
      engineBraking: 26, clutchMaxTorque: 850, upshiftRpm: 8400, downshiftRpm: 3900,
      dctShiftTime: 0.11, // 7-speed S tronic dual-clutch
      airResist: 0.441, rollResist: 1.5, rollStatic: 166, // CdA 0.72, Crr 0.013
      rearDiffLock: 0.45, rearDiffPreload: 90, frontDiffLock: 0.0, frontDiffPreload: 0, // rear mechanical LSD; front open
      centerBias: 0.18, centerLock: 0.35, centerPreload: 80, // rear-biased quattro (~18% front)
      rideFreq: 2.0, rideZeta: 0.45, rollFreq: 2.5, rollZeta: 0.5, pitchFreq: 2.55, pitchZeta: 0.55,
      rollGradient: 0.035, rollStiffFrac: 0.47, // stiff (magnetic ride), ~2 deg/g, rear-biased roll couple
      brakeTorque: 7600, ebrakeTorque: 2200, brakeBias: 0.62, maxSteer: 0.56, steerSpeed: 4.0, steeringRatio: 13, // fast mid-engine rack
      tcAmount: 0.4, absAmount: 0.5, escAmount: 0.45, // ASR + ABS + ESP
    }, { powerplant: "engine", gearbox: "dct", drive: "AWD", wheels: wheels("235/35R19 86", 8.5, 44, "295/30R19 97", 11, 50) }) },

  // Quad-turbo W16 hypercar: huge low-end torque, AWD, very wide.
  { name: "veyron", label: "Bugatti Veyron 16.4", apply: (v) => set(v, {
      bodyModelUrl: null /* archived, not bundled: assets/bugatti_veyron_ss.glb */, bodyModelStrip: "Wheel1A|_wheel|tyre|tire|brake|caliper|calliper|rotor",
      mass: 1888, dynamicIndex: 0.85,
      unsprungMass: 64, // corner unsprung mass (vertical/quarter-car + wheel-hop; rotating inertia is separate component masses)
      cgToFrontAxle: 1.490, cgToRearAxle: 1.220, cgToFront: 2.29, cgToRear: 2.17,
      halfWidth: 0.999, frontTrack: 1.715, rearTrack: 1.618, cgHeight: 0.50,
      peakTorque: 1250, peakTorqueRpm: 3000, peakPowerKw: 736, peakPowerRpm: 6000, redlineRpm: 6500,
      idleRpm: 900, flywheelMass: 14, finalDrive: 2.58,
      // Real 7-speed DSG. The Veyron is AWD with a 3.64 final drive behind a 0.71 transfer ratio; this
      // sim carries a single final drive, so we FOLD the two into 3.64*0.71 = 2.58 (the identical
      // engine->wheel ratio), exactly as the Golf GTI folds its two final drives below. With the real
      // 335/30R21 rear radius now driving the gearing, top speed EMERGES from engine power vs drag
      // (~407 km/h, reached in 7th below the 6500 redline) -- no longer reverse-tuned to the headline.
      gearRatios: [3.176, 2.263, 1.667, 1.290, 1.057, 0.878, 0.795], reverseRatio: 3.579,
      engineBraking: 40, clutchMaxTorque: 1900, upshiftRpm: 6200, downshiftRpm: 2900,
      dctShiftTime: 0.13, // 7-speed DSG dual-clutch
      airResist: 0.459, rollResist: 1.5, rollStatic: 179, // CdA 0.75, Crr 0.014
      frontDiffLock: 0.4, frontDiffPreload: 90, rearDiffLock: 0.5, rearDiffPreload: 120, // LSDs both axles
      centerBias: 0.33, centerLock: 0.4, centerPreload: 120, // Haldex-type AWD, ~1/3 front
      rideFreq: 2.0, rideZeta: 0.45, rollFreq: 2.5, rollZeta: 0.5, pitchFreq: 2.6, pitchZeta: 0.55,
      rollGradient: 0.035, rollStiffFrac: 0.52, // very stiff, low lean
      brakeTorque: 9000, ebrakeTorque: 2400, brakeBias: 0.62, maxSteer: 0.52, steerSpeed: 3.6, steeringRatio: 13, // huge carbon-ceramics
      tcAmount: 0.45, absAmount: 0.5, escAmount: 0.45, // ASR + ABS + ESP
    }, { powerplant: "engine", gearbox: "dct", drive: "AWD", wheels: wheels("265/40R20 103", 9, 40, "335/30R21 110", 12, 50) }) },

  // Hot hatch: front-heavy FWD, torquey turbo four, manual.
  { name: "golf_gti", label: "VW Golf GTI", apply: (v) => set(v, {
      bodyModelUrl: null /* archived, not bundled: assets/vw_golf_v_gti.glb (31.6 MiB, over Pages' 25 MiB cap) */, bodyModelStrip: "hubcap|_hub_|tyre|tire|brake|caliper|(?<!steering_)wheel|rotor|rim_",
      mass: 1376, dynamicIndex: 0.82,
      unsprungMass: 40, // corner unsprung mass (vertical/quarter-car + wheel-hop; rotating inertia is separate component masses)
      cgToFrontAxle: 1.026, cgToRearAxle: 1.605, cgToFront: 1.896, cgToRear: 2.375,
      halfWidth: 0.90, frontTrack: 1.539, rearTrack: 1.516, cgHeight: 0.55,
      peakTorque: 350, peakTorqueRpm: 1900, peakPowerKw: 169, peakPowerRpm: 5300, redlineRpm: 6500,
      idleRpm: 850, flywheelMass: 10, finalDrive: 3.235,
      // Real 6-speed manual. The Mk7 GTI uses TWO final drives (3.235 for gears 1-4, 2.619 for 5-6);
      // we fold that into a single final by scaling 5th/6th by 2.619/3.235 (so 5th 1.103->0.893,
      // 6th 0.912->0.738), which gives the same engine->wheel ratio per gear and stays descending.
      gearRatios: [3.769, 2.087, 1.469, 1.087, 0.893, 0.738], reverseRatio: 4.549,
      engineBraking: 22, clutchMaxTorque: 520, upshiftRpm: 5700, downshiftRpm: 2700,
      airResist: 0.404, rollResist: 1.5, rollStatic: 166, // CdA 0.66, Crr 0.013
      frontDiffLock: 0.5, frontDiffPreload: 100, // VAQ electronic front limited-slip diff
      rideFreq: 2.0, rideZeta: 0.43, rollFreq: 2.3, rollZeta: 0.47, pitchFreq: 2.4, pitchZeta: 0.55,
      rollGradient: 0.0436, rollStiffFrac: 0.58, // front-heavy roll couple
      brakeTorque: 6800, ebrakeTorque: 2000, brakeBias: 0.66, maxSteer: 0.58, steerSpeed: 3.8, steeringRatio: 14,
      tcAmount: 0.4, absAmount: 0.5, escAmount: 0.45, // XDS + ABS + ESC
    }, { powerplant: "engine", gearbox: "manual", drive: "FWD", wheels: wheels("225/45R17 91", 7.5, 51) }) },

  // Rear-engine city car: tiny, light, narrow, rear-biased, RWD manual.
  { name: "fiat126", label: "Fiat 126p", apply: (v) => set(v, {
      bodyModelUrl: null /* archived, not bundled: assets/fiat_126p.glb (25.9 MiB, over Pages' 25 MiB cap) */, bodyModelStrip: "Wheel|^Object_4$", // drop 4 baked wheels + the baked ground-plane disc (Object_4, a flat 3.7 m square that otherwise dominates the fit)
      mass: 600, dynamicIndex: 0.80,
      unsprungMass: 21, // tiny light corners on skinny soft 12in tyres
      cgToFrontAxle: 1.104, cgToRearAxle: 0.736, cgToFront: 1.604, cgToRear: 1.446,
      halfWidth: 0.689, frontTrack: 1.146, rearTrack: 1.198, cgHeight: 0.50,
      peakTorque: 39, peakTorqueRpm: 3000, peakPowerKw: 17, peakPowerRpm: 4500, redlineRpm: 5500,
      idleRpm: 850, flywheelMass: 6, finalDrive: 4.875,
      gearRatios: [3.250, 2.066, 1.300, 0.871], reverseRatio: 4.024, // real 4-speed (8/39 = 4.875 final)
      // Tiny engine -> tiny coupled values: a 22 Nm/krpm engine-braking debit (the default,
      // sized for a 254 kW car) would exceed this engine's whole output. The clutch is sized
      // to ~2x the engine, not the 650 Nm default.
      engineBraking: 5, clutchMaxTorque: 75, upshiftRpm: 4900, downshiftRpm: 2300,
      airResist: 0.386, rollResist: 1.0, rollStatic: 153, // CdA 0.63 (tiny frontal area), Crr 0.012.
      // The DEFAULT drag (airResist 0.5, rollResist 9) is sized for a 1300 kg car and would cap this
      // 17 kW car at ~80 km/h; with its real CdA it reaches its true ~105 km/h.
      rearDiffLock: 0.0, rearDiffPreload: 0, // OPEN diff (a 126 has no LSD)
      rideFreq: 1.3, rideZeta: 0.35, rollFreq: 1.5, rollZeta: 0.4, pitchFreq: 1.7, pitchZeta: 0.5,
      rollGradient: 0.061, rollStiffFrac: 0.46, // soft, lots of body lean (~3.5 deg/g)
      brakeTorque: 2200, ebrakeTorque: 900, brakeBias: 0.58, maxSteer: 0.66, steerSpeed: 2.6, steeringRatio: 18, // tiny drums, slow unassisted rack
      // No driver aids: a 1973-2000 economy car had NO ABS / TC / ESC (all stay 0).
    }, { powerplant: "engine", gearbox: "manual", drive: "RWD", tyre: "touring", wheels: { front: { size: "135/70R12 62", rimWidth: 4, offset: 30, carcassRate: 30e3, beltRate: 37249.489304422896, sidewallRate: 154146.6760218423, crownRatio: 26.911203489903787 }, rear: { size: "135/70R12 62", rimWidth: 4, offset: 30, carcassRate: 30e3, beltRate: 37249.489304422896, sidewallRate: 154146.6760218423, crownRatio: 26.911203489903787 } } }) }, // skinny economy tyres, not performance rubber

  // Body-on-frame off-roader: heavy, TALL CG (tip-prone), big V8, AWD.
  { name: "g63", label: "Mercedes-AMG G63", apply: (v) => set(v, {
      bodyModelUrl: null /* archived, not bundled: assets/mercedes_g63_amg.glb */, bodyModelStrip: "Wheel1A|Calliper|Caliper|_tyre|_tire|brakedisc|rotor|Wheel_",
      mass: 2560, dynamicIndex: 0.95,
      cgToFrontAxle: 1.358, cgToRearAxle: 1.532, cgToFront: 2.208, cgToRear: 2.612,
      halfWidth: 0.992, frontTrack: 1.654, rearTrack: 1.654, cgHeight: 0.80,
      peakTorque: 850, peakTorqueRpm: 2500, peakPowerKw: 430, peakPowerRpm: 6000, redlineRpm: 6500,
      idleRpm: 700, flywheelMass: 16, finalDrive: 3.45,
      gearRatios: [5.35, 3.24, 2.25, 1.64, 1.21, 1.00, 0.86, 0.72, 0.60], reverseRatio: 4.80, // real 9-speed 9G-TRONIC
      engineBraking: 34, clutchMaxTorque: 1300, upshiftRpm: 6000, downshiftRpm: 2700,
      airResist: 0.943, rollResist: 2.0, rollStatic: 191, // CdA 1.54 (a brick), Crr 0.015 (off-road tyres)
      // 9G-TRONIC torque-converter automatic -> slush box (the AMG variant uses a wet start clutch;
      // modelled here as a smooth auto with a moderate V8 stall speed).
      stallSpeedRpm: 2400, stallTorqueRatio: 1.9,
      centerBias: 0.4, centerLock: 0.45, centerPreload: 100, frontDiffLock: 0.4, frontDiffPreload: 80, rearDiffLock: 0.45, rearDiffPreload: 90, // three lockable diffs
      rideFreq: 1.2, rideZeta: 0.42, rollFreq: 1.5, rollZeta: 0.45, pitchFreq: 1.6, pitchZeta: 0.55,
      rollGradient: 0.07, rollStiffFrac: 0.5, // soft + TALL -> lots of lean (~4 deg/g)
      unsprungMass: 65, // live-axle off-roader: heavy corners (portal-ish hubs, big brakes, 20" wheels)
      brakeTorque: 11000, ebrakeTorque: 3400, brakeBias: 0.60, maxSteer: 0.62, steerSpeed: 2.8, steeringRatio: 19, // heavy SUV, slow recirculating-ball steering
      tcAmount: 0.5, absAmount: 0.5, escAmount: 0.6, // 4ETS/ESP + ABS (all fitted)
    }, { powerplant: "engine", gearbox: "slushbox", drive: "AWD", wheels: wheels("275/50R20 116", 9.5, 28) }) },

  // 12 m city bus: huge mass + wheelbase, very tall CG, low-revving diesel, RWD.
  { name: "volvo_bus", label: "Volvo City Bus (12 m)", apply: (v) => set(v, {
      mass: 13500, dynamicIndex: 1.0,
      cgToFrontAxle: 3.934, cgToRearAxle: 2.026, cgToFront: 6.634, cgToRear: 5.366,
      halfWidth: 1.275, frontTrack: 2.10, rearTrack: 1.85, cgHeight: 1.10,
      // Driver sits high, right at the nose -- ahead of the front axle, ~1.7 m back from the bumper.
      cockpitFwd: 4.9, cockpitUp: 2.45, cockpitSide: 0.85, cockpitSeats: "LR",
      peakTorque: 1200, peakTorqueRpm: 1200, peakPowerKw: 235, peakPowerRpm: 2200, redlineRpm: 2500,
      idleRpm: 600, engineBraking: 60, flywheelMass: 28, finalDrive: 4.8,
      // Real ZF EcoLife 6-speed (city-bus auto); the axle ratio lives in the bus, not the box. 4.8 (low
      // end of the typical 4.8-6.5 range) tops the bus near 100 km/h; a taller ratio gear-caps it lower
      // AND inflates the reflected flywheel inertia in low gears (it was destabilising the locked clutch
      // on the coast-down downshift).
      gearRatios: [3.36, 1.91, 1.42, 1.00, 0.72, 0.62], reverseRatio: 4.24, // box-side reverse (the ZF
      // datasheet's 9.84 includes the converter+axle; the forward gears are box-side, so reverse is too)
      clutchMaxTorque: 1900, upshiftRpm: 2300, downshiftRpm: 1200,
      // Brakes scale with mass: the default 5500/1700 Nm (for a 1.3 t car) is useless on 13.5 t. A bus
      // runs powerful air brakes -- strong enough to actually stop it and hold it on the handbrake.
      brakeTorque: 30000, ebrakeTorque: 18000,
      airResist: 2.940, rollResist: 3.0, rollStatic: 102, // CdA 4.8 (12 m slab), Crr 0.008 (truck tyres)
      // Real ZF EcoLife is a TORQUE-CONVERTER automatic -> the slush box. The fluid coupling is what
      // makes the heavy bus smooth on the coast-down (no rigid clutch lock to ring). Low diesel stall.
      stallSpeedRpm: 1600, stallTorqueRatio: 2.2,
      rearDiffLock: 0.1, rearDiffPreload: 30, // near-open drive-axle diff
      rideFreq: 1.0, rideZeta: 0.55, rollFreq: 1.1, rollZeta: 0.6, pitchFreq: 1.3, pitchZeta: 0.65,
      rollGradient: 0.105, rollStiffFrac: 0.55, // very soft air suspension + very TALL -> big lean (~6 deg/g)
      // Vertical stack scaled to the bus (quarter-car chassis): heavy commercial axle
      // corners (~300 kg: hub, drum, wheel, air-spring hardware) and stiff truck tyres
      // (duals rear) -- the car defaults would squash 13 cm into the tyres and hop at 30 Hz.
      unsprungMass: 300,
      brakeBias: 0.55, maxSteer: 0.42, steerSpeed: 1.6, steeringRatio: 22, // very slow bus steering (brakeTorque/ebrakeTorque set above)
      tcAmount: 0.6, absAmount: 0.55, escAmount: 0.6, // modern bus EBS: ABS + ASR + ESP
    }, { powerplant: "engine", gearbox: "slushbox", drive: "RWD", tyre: "touring",
        // Heavy commercial wheel: a ~55 kg truck tyre + ~45 kg steel rim + ~40 kg drum/hub per corner
        // (vs the ~20/15/10 kg a passenger-size default estimates) -- authored so the rotating inertia is
        // real; the size-derived defaults assume a car-pressure alloy assembly, which underreads a truck's.
        // Commercial tyres run ~8 bar cold vs a car's ~2.3 (small stiff patch under the axle load).
        // The rear is a DUAL (two tyres per corner sharing the drive-axle load) -> count 2. A high-ply
        // truck carcass is far stiffer than the touring-compound default -> carcassRate ~450 kN/m.
        wheels: { front: { size: "275/70R22.5 148", rimWidth: 9, offset: 120, masses: { tyre: 55, rim: 45, hub: 40 }, pressure: 800000, carcassRate: 450e3, beltRate: 768014.1212329494, sidewallRate: 1086764.1764299711, crownRatio: 16.162455892278675 },
                  rear:  { size: "275/70R22.5 148", rimWidth: 9, offset: 120, masses: { tyre: 55, rim: 45, hub: 40 }, pressure: 800000, count: 2, carcassRate: 450e3, beltRate: 768014.1212329494, sidewallRate: 1086764.1764299711, crownRatio: 16.162455892278675 } } }) }, // commercial bus tyres, low grip

  // 1995 Mazda RX-7 FD: 13B-REW twin-rotor sequential twin-turbo -- modest torque, revs to 8000, a
  // LIGHT flywheel (snappy rotary pickup), near 50/50 front-mid layout (low polar moment + low CG), RWD.
  { name: "rx7_fd", label: "Mazda RX-7 FD", apply: (v) => set(v, {
      bodyModelUrl: null /* archived, not bundled: assets/mazda_rx7_toon.glb (toon model: wheels baked into generic Object_* meshes -- not name-strippable) */,
      mass: 1300, dynamicIndex: 0.78,
      unsprungMass: 38, // corner unsprung mass (vertical/quarter-car + wheel-hop; rotating inertia is separate component masses)
      cgToFrontAxle: 1.200, cgToRearAxle: 1.225, cgToFront: 2.16, cgToRear: 2.135, // 50.5% front
      halfWidth: 0.88, frontTrack: 1.46, rearTrack: 1.46, cgHeight: 0.47,
      peakTorque: 294, peakTorqueRpm: 5000, peakPowerKw: 190, peakPowerRpm: 6500, redlineRpm: 8000,
      idleRpm: 850, flywheelMass: 7, finalDrive: 4.10, // light flywheel = fast-revving rotary
      gearRatios: [3.483, 2.015, 1.391, 1.000, 0.762], reverseRatio: 3.288, // real 5-speed M/T + 4.10 final
      engineBraking: 17, clutchMaxTorque: 520, upshiftRpm: 7200, downshiftRpm: 3400,
      rearDiffLock: 0.45, rearDiffPreload: 90, // Torsen-type LSD (tighter than the 0.3/60 default)
      rideFreq: 1.9, rideZeta: 0.42, rollFreq: 2.4, rollZeta: 0.45, pitchFreq: 2.5, pitchZeta: 0.55,
      rollGradient: 0.0367, // ~2.1 deg/g -- a stiff, low-roll coupe
      brakeTorque: 5800, ebrakeTorque: 1900, brakeBias: 0.63,
      airResist: 0.355, rollResist: 1.5, rollStatic: 166, // CdA 0.58, Crr 0.013
      maxSteer: 0.58, steerSpeed: 4.0, steeringRatio: 15, // quick ~15:1 rack
      absAmount: 0.5, // 1995: ABS only -- no factory traction or stability control yet (tc/esc stay 0)
    }, { powerplant: "engine", gearbox: "manual", drive: "RWD", wheels: wheels("225/50R16 94", 8, 50) }) },

  // 2011 Porsche 911 Carrera S (997.2): 3.8L flat-6, 7-speed PDK dual-clutch, RWD. REAR-engine, so
  // rear-biased ~39/61 and a forward brake bias to suit. Low CG, stiff, quick rack.
  { name: "carrera_s_997", label: "Porsche 911 Carrera S (997.2)", apply: (v) => set(v, {
      bodyModelUrl: null /* archived, not bundled: assets/porsche_996_turbo.glb */, bodyModelStrip: "^Object_(6|24|47)$", // strip baked ground-plane + 2 env/backdrop meshes; wheels are generic Object_* (baked, not name-strippable)
      mass: 1445, dynamicIndex: 0.78,
      unsprungMass: 52, // corner unsprung mass (vertical/quarter-car + wheel-hop; rotating inertia is separate component masses)
      cgToFrontAxle: 1.433, cgToRearAxle: 0.917, cgToFront: 2.393, cgToRear: 2.046, // 39% front (rear-engine)
      halfWidth: 0.881, frontTrack: 1.486, rearTrack: 1.534, cgHeight: 0.47,
      peakTorque: 420, peakTorqueRpm: 4400, peakPowerKw: 287, peakPowerRpm: 6500, redlineRpm: 7500,
      idleRpm: 700, flywheelMass: 9, finalDrive: 3.44,
      gearRatios: [3.91, 2.29, 1.58, 1.19, 0.97, 0.82, 0.62], reverseRatio: 3.55, // real 7-speed PDK
      engineBraking: 24, clutchMaxTorque: 700, upshiftRpm: 6750, downshiftRpm: 3150,
      dctShiftTime: 0.09, // 7-speed PDK -- very fast handoff
      rearDiffLock: 0.45, rearDiffPreload: 90, // PSD limited-slip
      rideFreq: 2.1, rideZeta: 0.45, rollFreq: 2.6, rollZeta: 0.5, pitchFreq: 2.6, pitchZeta: 0.55,
      rollGradient: 0.035, rollStiffFrac: 0.46, // rear-engine: more roll couple at the rear
      brakeTorque: 7200, ebrakeTorque: 2000, brakeBias: 0.66, // forward bias (rear weight)
      airResist: 0.38, rollResist: 1.8, rollStatic: 153, // CdA 0.62, Crr 0.012
      maxSteer: 0.55, steerSpeed: 4.0, steeringRatio: 14, // 997 hydraulic rack
      tcAmount: 0.4, absAmount: 0.5, escAmount: 0.45, // PSM: traction + ABS + stability (all standard)
    }, { powerplant: "engine", gearbox: "dct", drive: "RWD", wheels: wheels("235/35R19 86", 8, 57, "295/30R19 97", 11, 45) }) },

  // 2015 Ford Mustang GT (S550): 5.0L Coyote V8, 6-speed manual (MT82), RWD, front-engine ~53/47,
  // heavy V8 flywheel, big Brembos, less-slippery muscle-car body. First IRS Mustang. (Body mesh is a
  // 2013 GT500 GLB -- cosmetic only; the S550 physics numbers below are unchanged.)
  { name: "mustang_gt_s550", label: "Ford Mustang GT (S550)", apply: (v) => set(v, {
      bodyModelUrl: null /* archived, not bundled: assets/mustang_gt_2013.glb */, bodyModelStrip: "tire|brake|caliper|calliper|rotor|_rim|_hub|_disc", // 2013 GT500 mesh; strip baked wheels
      mass: 1720, dynamicIndex: 0.88,
      unsprungMass: 51, // corner unsprung mass (vertical/quarter-car + wheel-hop; rotating inertia is separate component masses)
      cgToFrontAxle: 1.278, cgToRearAxle: 1.442, cgToFront: 2.138, cgToRear: 2.645, // 53% front
      halfWidth: 0.965, frontTrack: 1.582, rearTrack: 1.648, cgHeight: 0.50,
      peakTorque: 542, peakTorqueRpm: 4250, peakPowerKw: 324, peakPowerRpm: 6500, redlineRpm: 7000,
      idleRpm: 750, flywheelMass: 13, finalDrive: 3.55,
      gearRatios: [3.66, 2.43, 1.69, 1.32, 1.00, 0.65], reverseRatio: 3.65, // real 6-speed MT82
      engineBraking: 32, clutchMaxTorque: 900, upshiftRpm: 6300, downshiftRpm: 2950,
      rearDiffLock: 0.45, rearDiffPreload: 90, // limited-slip
      rideFreq: 1.85, rideZeta: 0.42, rollFreq: 2.3, rollZeta: 0.5, pitchFreq: 2.3, pitchZeta: 0.55,
      rollGradient: 0.0436, rollStiffFrac: 0.52,
      brakeTorque: 8200, ebrakeTorque: 2400, brakeBias: 0.64,
      airResist: 0.507, rollResist: 2.0, rollStatic: 166, // CdA 0.83 (muscle car), Crr 0.013
      maxSteer: 0.56, steerSpeed: 3.6, steeringRatio: 15,
      tcAmount: 0.45, absAmount: 0.5, escAmount: 0.5, // AdvanceTrac: traction + ABS + stability
    }, { powerplant: "engine", gearbox: "manual", drive: "RWD", wheels: wheels("255/40R19 98", 9, 45, "275/40R19 104", 9.5, 40) }) },

  // 2017 Nissan GT-R (R35): 3.8L twin-turbo V6 (VR38DETT), 6-speed GR6 dual-clutch transaxle, AWD.
  // ATTESA E-TS is REAR-biased (normally RWD, up to ~50% front) -> low static front bias; heavy iron-
  // block V6 up front but a rear transaxle pulls it back to ~54/46. Body-mesh car (bodyModelUrl + strip).
  { name: "gtr_r35", label: "Nissan GT-R (R35)", apply: (v) => set(v, {
      bodyModelUrl: null /* archived, not bundled: assets/nissan_gtr_r35.glb */, bodyModelStrip: "^(wheel|Vert)", // drop baked wheel + caliper subtrees
      mass: 1740, dynamicIndex: 0.88,
      unsprungMass: 54, // corner unsprung mass (vertical/quarter-car + wheel-hop; rotating inertia is separate component masses)
      cgToFrontAxle: 1.279, cgToRearAxle: 1.501, cgToFront: 2.13, cgToRear: 2.58, // 54% front, 2.78 wb, 4.71 length
      halfWidth: 0.9475, frontTrack: 1.59, rearTrack: 1.60, cgHeight: 0.47,
      peakTorque: 637, peakTorqueRpm: 3300, peakPowerKw: 419, peakPowerRpm: 6800, redlineRpm: 7000,
      idleRpm: 800, flywheelMass: 11, finalDrive: 3.700,
      gearRatios: [4.056, 2.301, 1.595, 1.248, 1.001, 0.796], reverseRatio: 3.383, // real 6-speed GR6 transaxle
      engineBraking: 26, clutchMaxTorque: 950, upshiftRpm: 6800, downshiftRpm: 3200,
      dctShiftTime: 0.15, // GR6 dual-clutch -- fast but not PDK-quick
      // ATTESA E-TS: normally rear-drive, sends up to ~50% forward -> a low static FRONT bias.
      centerBias: 0.15, centerLock: 0.4, centerPreload: 100,
      frontDiffLock: 0.3, frontDiffPreload: 80, rearDiffLock: 0.5, rearDiffPreload: 120, // mechanical LSDs
      rideFreq: 2.0, rideZeta: 0.44, rollFreq: 2.5, rollZeta: 0.5, pitchFreq: 2.55, pitchZeta: 0.55,
      rollGradient: 0.038, rollStiffFrac: 0.5,
      brakeTorque: 8000, ebrakeTorque: 2200, brakeBias: 0.63, // big Brembos
      airResist: 0.343, rollResist: 1.8, rollStatic: 166, // CdA 0.56 (Cd 0.26), Crr 0.013
      maxSteer: 0.55, steerSpeed: 3.8, steeringRatio: 15,
      tcAmount: 0.5, absAmount: 0.5, escAmount: 0.5, // VDC: traction + ABS + stability (all standard)
    }, { powerplant: "engine", gearbox: "dct", drive: "AWD", wheels: wheels("255/40R20 100", 9.5, 45, "285/35R20 102", 10.5, 25) }) },

  // 2006 Audi S4 quattro (B7): 4.2L V8 (BHF), 6-speed manual (01E), Torsen-based quattro. Nose-heavy
  // (front-mounted V8) ~56/44, symmetric Torsen centre (50/50 static), high-revving V8 to ~7200.
  // FIRST preset to carry a 3D body mesh (bodyModelUrl) -- the renderer fits the GLB to these dims;
  // the numbers still own the physics (see vehicle.js DEFAULTS.bodyModelUrl).
  { name: "audi_s4_b7", label: "Audi S4 quattro (B7)", apply: (v) => set(v, {
      bodyModelUrl: null /* archived, not bundled: assets/audi_s4_b7.glb */, bodyModelStrip: "(Tire|Rim|BrakeDisc|Caliper)_High", // drop baked wheels

      mass: 1690, dynamicIndex: 0.88,
      unsprungMass: 43, // corner unsprung mass (vertical/quarter-car + wheel-hop; rotating inertia is separate component masses)
      cgToFrontAxle: 1.165, cgToRearAxle: 1.483, cgToFront: 2.20, cgToRear: 2.386, // 56% front (front V8), 2.648 wb, 4.586 length
      halfWidth: 0.891, frontTrack: 1.528, rearTrack: 1.529, cgHeight: 0.52,
      peakTorque: 410, peakTorqueRpm: 3500, peakPowerKw: 253, peakPowerRpm: 7000, redlineRpm: 7200,
      idleRpm: 700, flywheelMass: 13, finalDrive: 4.111,
      gearRatios: [3.500, 1.889, 1.320, 0.977, 0.809, 0.702], reverseRatio: 3.500, // real 01E 6-speed manual
      engineBraking: 26, clutchMaxTorque: 650, upshiftRpm: 6900, downshiftRpm: 3200,
      airResist: 0.408, rollResist: 1.5, rollStatic: 166, // CdA 0.667 (Cd 0.31), Crr 0.013
      centerBias: 0.5, centerLock: 0.5, centerPreload: 100, // Torsen centre: 50/50 static, torque-biasing lock
      frontDiffLock: 0.0, frontDiffPreload: 0, rearDiffLock: 0.0, rearDiffPreload: 0, // open axle diffs (EDL via brakes)
      rideFreq: 1.95, rideZeta: 0.44, rollFreq: 2.4, rollZeta: 0.5, pitchFreq: 2.45, pitchZeta: 0.55,
      rollGradient: 0.042, rollStiffFrac: 0.54, // stiff sport sedan, slightly front-biased roll couple
      brakeTorque: 7400, ebrakeTorque: 2100, brakeBias: 0.64, maxSteer: 0.56, steerSpeed: 3.8, steeringRatio: 16,
      tcAmount: 0.4, absAmount: 0.5, escAmount: 0.5, // ASR + ABS + ESP (all standard by 2006)
    }, { powerplant: "engine", gearbox: "manual", drive: "AWD", wheels: wheels("235/40R18 90", 8, 43) }) },

  // Keep whatever you have -- so you can start from the current setup and tweak.
  { name: "custom", label: "Custom", apply: () => {} },
];

// DRIVE Low Poly Cars roster: each JSON config becomes a preset whose apply() runs the shared set()
// helper with that car's cfg + drivetrain modes (the cfg already carries its resolved bodyModelUrl /
// bodyModelStrip / bodyBrakeLights -- see src/lpc-presets.js).
const LPC_PRESETS = LPC_CARS.map((c) => ({
  name: c.name,
  label: c.label,
  apply: (v, gbKey) => set(v, c.cfg, c.modes, gbKey),
  gearboxes: gearboxOptions(c.modes), // the car's factory gearbox choices (for the garage switcher)
}));

// Every preset that exists: the LPC low-poly roster, then the inline real cars + bus + no-op "custom".
// applyPreset/presetBodyModel resolve against this WHOLE list, so a HIDDEN car still applies (persisted
// selections + the replay goldens keep working); only the exported PRESETS below is filtered to the menu.
const ALL_PRESETS = [...LPC_PRESETS, ...INLINE_PRESETS];

// ACTIVE roster: the names shown in the garage menu (+ "custom", the manual-tuning state -- kept so the
// dropdown always has that option to snap to). We're deliberately down to a SINGLE car, the Ford Mustang
// GT (S550), while the engine / breathing / bolt-on model is rebuilt; the rest of the roster is HIDDEN,
// not deleted. TO BRING A CAR BACK: add its name here (after refreshing its settings for the new model).
// Anything not listed stays fully resolvable via ALL_PRESETS -- it's only off the menu + the preset lint.
const ACTIVE_NAMES = new Set(["mustang_gt", "custom"]);
export const PRESETS = ALL_PRESETS.filter((p) => ACTIVE_NAMES.has(p.name));
export const ARCHIVED_PRESETS = ALL_PRESETS.filter((p) => !ACTIVE_NAMES.has(p.name));

// The car a fresh user (nothing saved) starts in. Declared HERE, in the preset file, so the source
// of truth for "which preset is the default" lives with the presets -- not hardcoded in the UI layer
// (tweaks.js imports this). Must name a preset present in PRESETS above.
export const DEFAULT_PRESET = "mustang_gt";

export function applyPreset(name, vehicle, gbKey) {
  const p = ALL_PRESETS.find((x) => x.name === name); // search all (archived still resolvable)
  if (p) p.apply(vehicle, gbKey);
}

// The car's factory gearbox options (for the garage switcher + the preset lint), or null for an
// archived/unknown preset. Each entry is { key, gearbox, label, cfg }; the first is the default.
export function presetGearboxes(name) {
  const p = ALL_PRESETS.find((x) => x.name === name);
  return p?.gearboxes ?? null;
}

// The cosmetic body-mesh fields (bodyModelUrl / bodyModelStrip / bodyBrakeLights) for a preset, WITHOUT
// running its full apply() on the real vehicle. They're set only inside apply() and aren't persisted UI
// sliders, so a returning user (whose restore path skips apply(), see tweaks.js) would otherwise load
// with a null URL -> procedural box, and a null brake-light region -> bare grey tail lamps, until they
// switch cars. This reads them off a throwaway stub so the caller can sync them onto the live cfg
// without disturbing the user's restored drive layout / tuning.
export function presetBodyModel(name) {
  const p = ALL_PRESETS.find((x) => x.name === name);
  // A throwaway that captures only the cfg an apply() writes. Any vehicle METHOD
  // apply()/set() calls (setPowerplant, relayout, setTyre, resetTyreSize, ...) is a
  // no-op -- via a Proxy so the stub can NEVER drift out of sync with the Vehicle
  // mutation interface again (this list silently missed setTyreSize, then
  // resetTyreSize -- each a startup TypeError). Unknown key -> a no-op function;
  // `cfg` (and anything real we seed) reads through.
  const stub = new Proxy({ cfg: { gearRatios: [] } }, { get: (t, k) => (k in t ? t[k] : () => {}) });
  if (p) p.apply(stub);
  return {
    bodyModelUrl: stub.cfg.bodyModelUrl ?? null,
    bodyModelStrip: stub.cfg.bodyModelStrip ?? null,
    bodyBrakeLights: stub.cfg.bodyBrakeLights ?? null,
    // The cockpit point rides the same restore path: it's per-car cosmetic cfg the cockpit camera
    // reads, not a persisted slider, so a returning user would otherwise sit in the DEFAULTS seat
    // of whatever car they saved. Unknown preset -> the generic DEFAULTS seat.
    cockpitFwd: stub.cfg.cockpitFwd ?? DEFAULTS.cockpitFwd,
    cockpitUp: stub.cfg.cockpitUp ?? DEFAULTS.cockpitUp,
    cockpitSide: stub.cfg.cockpitSide ?? DEFAULTS.cockpitSide,
    cockpitSeats: stub.cfg.cockpitSeats ?? DEFAULTS.cockpitSeats,
  };
}

const RPM = 60 / (2 * Math.PI);

// Physical-sanity gate for a single preset, applied to a fresh vehicle. Catches the
// failure modes that "forgot to set a coupled param" produces (see docs/adding-a-vehicle.md):
// negative net torque (engineBraking too big for the engine), a clutch that can't hold the
// engine, an AMT that never upshifts, or zero/absurd drag. Returns a list of problem strings
// (empty = healthy). No I/O; the engine probe saves+restores the crank speed, so it does not
// perturb the vehicle (safe to call on a throwaway or a live one).
export function lintPreset(v) {
  const c = v.cfg, problems = [];
  const isEV = v.powerplantName === "motor";

  if (!(c.dynamicIndex >= 0.5 && c.dynamicIndex <= 1.3)) problems.push(`dynamicIndex ${c.dynamicIndex} out of [0.5, 1.3]`);
  if (!(c.airResist > 0 && c.airResist < 6)) problems.push(`airResist ${c.airResist} implausible (set it from CdA: 0.6125*CdA)`);
  if (!(c.rollStatic > 0)) problems.push(`rollStatic ${c.rollStatic} <= 0 (set it from Crr: Crr*12753)`);
  if (!(c.rollResist >= 0 && c.rollResist < 12)) problems.push(`rollResist ${c.rollResist} implausible (small linear term, ~1-3; the default 9 caps a small car's top speed)`);

  // Brakes must scale with mass: the default 5500/1700 Nm (for a ~1.3 t car) gives a heavy vehicle
  // almost no stopping/holding power. Check the potential deceleration each can command.
  const wr = v.tyres[0].radius;
  const brakeDecel = c.brakeTorque / wr / c.mass; // m/s^2 (grip permitting)
  if (!(brakeDecel >= 3)) problems.push(`brakeTorque ${c.brakeTorque} too weak for ${c.mass} kg (only ~${brakeDecel.toFixed(1)} m/s^2 -- scale it with mass)`);
  const ebrakeDecel = c.ebrakeTorque / wr / c.mass;
  if (!(ebrakeDecel >= 1)) problems.push(`ebrakeTorque ${c.ebrakeTorque} too weak for ${c.mass} kg (handbrake only ~${ebrakeDecel.toFixed(1)} m/s^2)`);

  // Tyre SIZE sanity (per corner). A `modes.wheels` size string that won't parse
  // silently falls back to the baseline radius (applySize -> Tyre.badSize), which
  // would ship a mis-geared car unnoticed -- fail loudly here instead. The radius
  // bound spans a Fiat 126 (~0.25 m) to a city bus (~0.48 m); [0.20, 0.55] rejects
  // the absurd (a rim-digit typo that still parses, e.g. "245/35R210").
  for (const t of v.tyres) {
    if (t.badSize) problems.push(`tyre size "${t.badSize}" unparseable -- expected a placard like "245/35R19"`);
    if (!(t.radius >= 0.20 && t.radius <= 0.55)) problems.push(`tyre radius ${t.radius.toFixed(3)} m outside [0.20, 0.55] -- check the size spec`);
    // An authored load index off the standard ISO table (60-160) is a placard typo -- it would
    // otherwise fall back to size-derived silently (see Tyre.applySize). Fail loudly.
    if (t.badLoadIndex != null) problems.push(`invalid load index "${t.badLoadIndex}" -- expected a 2-3 digit index in the standard table [60, 160] (e.g. "245/35R19 93")`);
    // The rotating parts (tyre + rim + brake disc/hub) are a SUBSET of the corner's unsprung
    // mass, so their sum can never exceed it. A size-derived component estimate that overshoots
    // (a wide tyre on a light car with exotic wheels) is physically impossible -- author lighter
    // component masses (modes.wheels.*.masses) or raise unsprungMass.
    const rot = t.tyreCount * (t.tyreMass + t.rimMass) + t.hubMass; // a dual spins count tyres + rims, one shared hub
    if (rot > c.unsprungMass + 1e-6) problems.push(`rotating wheel mass ${rot.toFixed(1)} kg (${t.tyreCount}x(tyre+rim)+hub) exceeds unsprungMass ${c.unsprungMass} -- rotating parts are a subset of unsprung`);
  }

  // Quarter-car vertical stack: the tyre spring carries the corner weight and the
  // unsprung mass hops on it, so both must be sized to the VEHICLE, not left at car
  // defaults. A 13.5 t bus on 250 kN/m squats 13 cm into its tyres and hops at 30 Hz
  // (unstable-adjacent, absurd); the checks bound the two real observables.
  const L = c.cgToFrontAxle + c.cgToRearAxle;
  const wCornerF = (c.mass * 9.81 * c.cgToRearAxle / L) / 2;
  const wCornerR = (c.mass * 9.81 * c.cgToFrontAxle / L) / 2;
  for (const [axleLabel, w, t] of [["front", wCornerF, v.tyres[0]], ["rear", wCornerR, v.tyres[2]]]) {
    const rate = t.verticalRate(), defl = w / rate;
    if (!(defl >= 0.004 && defl <= 0.036)) {
      problems.push(`derived tyre rate ${rate}: static tyre deflection (${axleLabel}) ${(defl * 100).toFixed(1)} cm outside 0.4-3.6 cm -- check pressure/construction`);
    }
  }
  if (!(c.mass - 4 * c.unsprungMass >= 0.5 * c.mass)) {
    problems.push(`unsprungMass ${c.unsprungMass} x4 leaves less than half of ${c.mass} kg sprung`);
  }
  const kCorner = ((c.mass - 4 * c.unsprungMass) * (2 * Math.PI * c.rideFreq) ** 2) / 4;
  for (const [axleLabel, t] of [["front", v.tyres[0]], ["rear", v.tyres[2]]]) {
    const hopHz = Math.sqrt((t.verticalRate() + kCorner) / c.unsprungMass) / (2 * Math.PI);
    if (!(hopHz >= 6 && hopHz <= 16)) problems.push(`wheel-hop ${axleLabel} ${hopHz.toFixed(1)} Hz outside 6-16 -- check unsprung mass/tyre construction`);
  }

  if (isEV) {
    // EV: clutchless single-speed -> no engine braking / clutch / shift points, but it DOES need a reduction.
    if (!(c.reductionRatio > 0)) problems.push(`reductionRatio ${c.reductionRatio} <= 0 -- the EV needs a fixed reduction`);
    // Regen braking must OPPOSE the rotation in BOTH directions. If it has a fixed sign, a
    // backward-rolling EV (spun around while still in D) gets pushed faster backward -> runaway.
    if (c.evRegen > 0) {
      const saved = v.powerplant.engineOmega;
      v.powerplant.engineOmega = -100; // rolling backward
      v.powerplant.update({ throttle: 0, tcCut: 1 }, 1 / 480);
      const backRegen = v.powerplant.torque();
      v.powerplant.engineOmega = saved;
      if (!(backRegen > 0)) problems.push(`regen torque is ${backRegen.toFixed(0)} Nm when rolling backward -- it must be POSITIVE (oppose the rotation), else the EV runs away in reverse`);
    }
    return problems;
  }

  // The engine must make solidly positive net torque at WOT near its torque peak (catches a
  // zeroed / broken torque curve, or peakTorque ~0). Engine braking is gated off at WOT, so this
  // no longer reflects engineBraking -- that is checked separately below.
  if (!(c.peakTorqueRpm < c.redlineRpm)) problems.push(`peakTorqueRpm ${c.peakTorqueRpm} >= redline ${c.redlineRpm}`);
  // Probe BELOW the redline so the rev limiter (which latches at rpm >= redline and would zero the
  // torque) can't give a phantom "broken curve" reading for a healthy engine.
  const probeRpm = Math.min(c.peakTorqueRpm, c.redlineRpm - c.revBounce - 1);
  const savedOmega = v.powerplant.engineOmega;
  v.powerplant.engineOmega = probeRpm / RPM;
  v.powerplant.update({ throttle: 1, tcCut: 1 }, 1 / 480);
  const wotTq = v.powerplant.torque();
  v.powerplant.engineOmega = savedOmega; // restore -> non-mutating
  if (!(wotTq > 0.5 * c.peakTorque)) {
    problems.push(`net WOT torque ${wotTq.toFixed(0)} Nm at ${probeRpm} rpm is far below peakTorque ${c.peakTorque} -- broken torque curve`);
  }
  // engineBraking must be sized to the engine: the OFF-throttle overrun drag at redline must not
  // exceed peakTorque (else the engine brakes harder than it drives). This is the proportionality
  // guard for the Fiat class of bug -- a big-engine engineBraking default on a tiny engine.
  const overrunAtRedline = c.engineBraking * (c.redlineRpm / 1000);
  if (!(overrunAtRedline <= c.peakTorque)) {
    problems.push(`engineBraking ${c.engineBraking} too high: overrun drag at redline (${overrunAtRedline.toFixed(0)} Nm) exceeds peakTorque ${c.peakTorque}`);
  }
  // Geared boxes (manual + amt) need a sane forward-ratio set: non-empty, all positive, and
  // strictly descending (1st is the tallest-pulling = numerically largest). Reverse > 0.
  const gr = c.gearRatios;
  if (!Array.isArray(gr) || gr.length < 1) problems.push(`gearRatios must be a non-empty array`);
  else {
    if (gr.some((r) => !(r > 0))) problems.push(`gearRatios must all be > 0`);
    if (gr.some((r, i) => i > 0 && !(r < gr[i - 1]))) problems.push(`gearRatios must be strictly descending (1st highest): [${gr.join(", ")}]`);
  }
  if (!(c.reverseRatio > 0)) problems.push(`reverseRatio ${c.reverseRatio} must be > 0`);

  // The clutch must hold the engine's torque (manual + amt). Reduction is clutchless.
  if (v.transmission.hasClutch || v.gearboxName === "amt") {
    if (!(c.clutchMaxTorque >= c.peakTorque)) problems.push(`clutchMaxTorque ${c.clutchMaxTorque} < peakTorque ${c.peakTorque} -- the clutch will slip perpetually`);
  }
  // An auto box (AMT or slush) must upshift before the redline, and downshift below the upshift.
  if (v.gearboxName === "amt" || v.gearboxName === "slushbox") {
    if (!(c.upshiftRpm < c.redlineRpm)) problems.push(`upshiftRpm ${c.upshiftRpm} >= redline ${c.redlineRpm} -- never upshifts`);
    if (!(c.downshiftRpm < c.upshiftRpm)) problems.push(`downshiftRpm ${c.downshiftRpm} >= upshiftRpm ${c.upshiftRpm}`);
  }
  // Slush box: the torque converter needs a sane stall speed (between idle and redline -- it is where
  // the engine settles against a held turbine at WOT, so it sets launch punch) and >=1:1 stall mult.
  if (v.gearboxName === "slushbox") {
    if (!(c.stallSpeedRpm > c.idleRpm && c.stallSpeedRpm < c.redlineRpm))
      problems.push(`stallSpeedRpm ${c.stallSpeedRpm} must sit between idle ${c.idleRpm} and redline ${c.redlineRpm}`);
    if (!(c.stallTorqueRatio >= 1)) problems.push(`stallTorqueRatio ${c.stallTorqueRatio} < 1 -- a converter multiplies (>=1:1) at stall`);
    if (!(c.couplingSR > 0 && c.couplingSR <= 1)) problems.push(`couplingSR ${c.couplingSR} must be in (0, 1]`);
    if (!(c.overrunBraking >= 0 && c.overrunBraking <= 1)) problems.push(`overrunBraking ${c.overrunBraking} must be in [0, 1] (lift-off engine braking)`);
  }
  return problems;
}
