# Tyre Physics De-Hack Roadmap

Goal: replace empirical shortcuts in the tyre/wheel model with behaviour that
**emerges** from measurable physical inputs (size placard, load index, inflation
pressure, component masses, tread shear stiffness, dimensionless tread-crown profile and carcass/belt stiffness). Everything builds on the tyre's
physical identity; camber, grip and radius effects then fall out of the
contact-patch model instead of being tuned in.

The standard for what stays and what goes:

1. Use conservation laws and geometry for structure.
2. Use measurable physical inputs where available.
3. Use established reduced-order models for complex components.
4. Keep empirical coefficients attached to the component they describe.
5. Never tune an unrelated parameter merely to force a desired outcome.

An empirical constant is acceptable when it is a *component-level material
property* (e.g. a compound's `loadSens` exponent, `carcassVerticalRate`). It is
a hack when it is an *outcome knob* (e.g. the old `camberGripGain`) or when one
reference value is stretched across a Fiat and a bus (the old shared wheel
inertia).

Legend: ✅ shipped · 🟡 partially shipped · ⬜ not started

---

## Stage 1 — Physical tyre identity ✅

Every wheel gets real, per-car geometry instead of the shared 0.32 m reference.

- Parse the real-world placard (`"245/35R19"`) into width / aspect ratio /
  radius (`parseTyreSize` in `src/tyre.js`).
- Rim offset (ET) drives track width (`dTrack = -2·dET`).
- `resetSize()` on every car load so the previous car's tyres never leak.

## Stage 2 — Rated load & wheel inertia from components ✅

Replaced the two most structurally misleading shortcuts.

- `ratedLoad` from the authored **load index** via the exact ISO table
  (`loadIndexToKg`) — no longer seeded from the car's static corner load, so
  the tyre is an independent object the car merely sits on.
- Wheel rotational inertia = Σ mᵢ·kᵢ² over authored/size-derived **tyre, rim
  and hub masses** — replaced `1.8 × (radius/0.32)²`.
- All values are derived getters: they refresh when the size is edited and
  stay put when explicitly authored. Load index is the tuning control.
- All presets author `unsprungMass` + load index (no shared default).
- Veyron final-drive hack removed — its 393 km/h top speed is now emergent.

Tests: wheel-sizing / inertia test scripts.

## Stage 3 — Inflation pressure & contact patch ✅

The membrane law gives the patch from first principles.

- `contactPatch(load)`: area `A = (Fz / tyreCount) / (carcassFactor · p_gauge)`;
  length and effective width follow from the tyre's section width.
- Commercial duals handled via `tyreCount` (load split per tyre).
- `carcassFactor ≥ 1` is the one honest fudge, made **explicit**: the share of
  load the carcass carries in parallel with the air.

Tests: `patch` test suite.

The original fixed-width membrane calculation now supplies only the requested
pressure area inside `brushContactPatch()`. Every live consumer reads the
resulting bounded patch from the single `brushResponse()` evaluation.

## Stage 4 — Relaxation lengths from the patch ✅

- First replaced fixed authored `relaxLat` / `relaxLong` constants with a
  load- and pressure-responsive patch model, retaining `SIGMA_MIN` as the
  zero-division guard.
- Stage 11 subsequently completed the mechanism: relaxation is now derived as
  force stiffness over measurable carcass shear stiffness, and the temporary
  patch-length factors have been retired.

Tests: `relax` test suite.

## Stage 5 — Power-law load capacity ✅

- `capacityAt(Fz)`: globally concave power law
  `C(Fz) = grip · rated · (Fz/rated)^(1−loadSens)` — replaced the
  clamped-linear `gripAt` (the `0.35–1.6` clamps are gone).
- `loadSens` survives as a legitimate compound material exponent, no longer a
  linear slope with safety clamps.

## Stage 6 — Camber capacity via width strips ✅

*(internal name: camber Stage 2)*

- Camber tilts the pressure distribution across width **strips** of the patch;
  overloading one shoulder and unloading the other reduces total capacity via
  the concave load law — grip loss at excessive lean is emergent.
- Removed `camberGripGain` (the "into-turn camber widens the grip ceiling"
  outcome knob).

Tests: `strip`, `camber-geom` suites.

## Stage 7 — Camber thrust from the brush model ✅

*(internal name: camber Stage 3)*

- `camberSlip()`: camber thrust enters as an **equivalent lateral slip**
  `(2/3)·(a/R_e)·sin(γ)` wound through the same relaxation/deflection state as
  ordinary slip — replaced the linear `camberStiff × load × camber` term.
- Camber is measured contact-relative (body roll tilts the wheel with it).
- An optimal camber angle now emerges from thrust vs. shoulder-overload
  trade-off instead of being tuned.

Tests: `camber`, `thrust`, `camber-wire` suites.

## Stage 8 — Loaded & effective rolling radius ✅

*(internal name: Stage 4 radius geometry — now live, no longer dormant)*

- `radiusGeometry()`: free radius, static loaded radius (wheel-centre height)
  and effective rolling radius from tyre-spring deflection, using the
  ideal-inextensible-belt chord model.
- When the quarter-car chassis owns a real tyre spring its **live** compression
  drives the geometry; other chassis use the quasi-static `N/k` fallback.
- `R_e` is the rolling-kinematics and force/torque transformer radius;
  `staticLoadedRadius` is the wheel-centre height; the mesh keeps the free
  radius. Wired in `src/vehicle.js` ("Stage 4 radius assignment").

Tests: `radius-test.mjs`, `radius-wire-test.mjs`.

## Stage 9 — Pressure-derived vertical rate ✅

- Each fitted corner derives its total tangent rate from the reduced ring law
  `Kz = tyreCount·(K_radial + c_p·p_gauge·diameter)`.
- `K_radial` is the measurable zero-pressure radial carcass intercept;
  `c_p=(dK/dp)/(tyreCount·diameter)` is the dimensionless pressure-sweep slope.
  It remains separate from `carcassVerticalRate`, which measures differential
  width-tilt stiffness for the camber strip solver.
- The original construction estimates are identified at the existing reference
  rate; touring's 216→264 kPa sweep predicts +13.4%, inside the measured 12–14%
  passenger-radial band.
- The shared authored `cfg.tyreRate` and its chassis slider are retired. The
  quarter-car consumes four live rates, so staggered constructions work and a
  matched dual rear is exactly twice the corresponding single tyre in parallel.
- Pressure now moves patch area, brush response, ride/wheel-hop rate, loaded
  radius and effective rolling radius consistently from the same tyre state.

## Stage 10 — Derived tyre stiffness & peak slips ✅

- `brushContactPatch(N, radiusGeom)` combines pressure-requested area with a
  geometric crown-width law and an independent Stage-4 chord length bound.
  It consumes the exact per-wheel live spring geometry; there is no second
  `N/k` reconstruction in the force path.
- Crown construction is stored as `R_c / treadWidth`, not one absolute radius
  shared by every size. The fitted width therefore scales the crown geometry;
  the former radii are preserved exactly on the 225 mm reference tyre.
- Raw tread stiffness is `C_t = 2·k_t·w·a²`. Sport `k_t` is physically anchored
  at `G/d ≈ 125 MN/m³`; the other compound anchors remain plausible
  construction estimates pending explicit modulus/tread-depth measurements.
- Belt yaw compliance acts only laterally:
  `1/C_Fα = 1/C_t + trail/k_yaw`; longitudinal stiffness remains `C_Fκ=C_t`,
  so directional stiffness anisotropy emerges without a tread fudge factor.
- Peak slips follow from live capacity and stiffness, including the force
  curve's normalized initial slope. Authored `cornering`, `longitudinal` and
  `peakSlipLoadGain` are removed from physics, controls and persistence.
- A positive damper load with zero spring compression is explicitly treated
  as no geometric shear patch: stored shear releases before any peak division.

Tests: `brush-stiffness-test.mjs`, `brush-wire-test.mjs`.

## Stage 11 — Patch-consumer unification ✅

### Pneumatic trail ✅

- Base trail is derived from the same bounded patch response as stiffness:
  `trail = a/3 = patch.length/6` for the linear-bristle force centroid.
- One `brushResponse()` returns patch, trail and stiffness, structurally
  preventing the yaw-series law and aligning moment from drifting apart.
- Physical `k_t` is the identification anchor; `k_yaw` is identified from the
  legacy lateral reference derivative (sport ≈ 8.1 kNm/rad).
- The existing saturation-collapse rule for aligning torque stays unchanged.
  Authored `trail` is removed from tyre types, controls and persistence.
- The lower physical trail makes steering/FFB lighter. Any presentation
  adjustment belongs in FFB gain, never back in a tyre-physics constant.

### Relaxation lengths ✅

- Separate measurable translational carcass shear rates `k_lat` and
  `k_long` [N/m], acting only on transient deformation.
- `σ_lat=C_Fα/k_lat` and `σ_long=C_Fκ/k_long` derive from the same live brush
  response while retaining the unconditionally-stable backward-Euler update.
- Both rates are identified at one documented reference point; sport lands at
  `k_lat≈254 kN/m`, `k_long≈683 kN/m` (2.69×, the measured ordering).
- `brushResponse()` now supplies patch, trail, stiffness, peak slips and both
  relaxation lengths in one per-wheel/per-substep evaluation.
- `relaxLatFactor`, `relaxLongFactor` and their conversion helper are retired.
- The breakaway identity `peak·σ=capacity·curveSlope/k_carcass` is oracle-pinned
  directly; the force stiffness cancels as an elastoplastic bound should.

### Camber and width-strip consumers ✅

- `camberSlip()` and width-strip redistribution consume the same bounded live
  patch as stiffness, peak slips, trail and relaxation.
- `contactPatch()` is internal membrane-area geometry only; it has no direct
  live force consumer.
- One per-wheel/per-substep `brushResponse()` is therefore the structural
  geometry source for every steady, transient and camber patch effect.

## Stage 12 — Brush adhesion/sliding force curve ✅

Built last because it consumes the unified patch outputs from everything above.

- The fitted Magic Formula (`B`, `C`, `E` and preserved `1.83 × 1.46` live
  slope) is replaced by an analytic parabolic-pressure brush integral. Leading
  bristles adhere elastically while the rear region slides; peak, falloff,
  full-slide point and normalized initial slope emerge from that partition.
- Authored `lockGrip` remains the measurable whole-patch kinetic/peak ratio;
  the local bristle kinetic ratio is uniquely derived from it.
- The same force integral's first moment supplies live pneumatic-trail collapse,
  replacing `trail × max(0,1−|sy|)`.
- `muLongScale` / `muLatScale` and their tunable friction ellipse are retired.
  Combined grip is a circular rubber capacity; directional response differences
  emerge from the derived longitudinal and yaw-softened lateral stiffnesses.
- Compound identity reduces to measurable rubber/construction properties:
  μ, tread shear stiffness, tread crown profile, belt yaw stiffness,
  translational carcass rates and `loadSens`.

---

## Audit scorecard

The "highest-priority removals" from the original audit:

| Shortcut | Status |
|---|---|
| Rated load seeded from static corner load | ✅ removed (Stage 2) |
| Reference wheel inertia `1.8 × (r/0.32)²` | ✅ removed (Stage 2) |
| Veyron gearing compensation | ✅ removed (Stage 2) |
| Direct `camberGripGain` modifier | ✅ removed (Stage 6) |
| Vehicle-independent relaxation lengths | ✅ removed (Stage 4) |
| Vehicle-independent tyre stiffness (`cornering`) | ✅ removed (Stage 10) |
| Authored pneumatic trail | ✅ removed (Stage 11) |
| Fitted Magic-Formula force shape | ✅ removed (Stage 12) |
| Authored longitudinal/lateral grip scales | ✅ removed (Stage 12) |
| Shared authored vertical `tyreRate` | ✅ removed (Stage 9) |

## Backlog — non-tyre empirical shortcuts

Catalogued for later rounds (several are tracked in the 154-item no-hacks
audit with prescribed mechanism fixes; each is its own staged round). These
are *not* part of the tyre roadmap above.

**Chassis / suspension**
- `dynamicIndex` yaw inertia (reduced model; calibrated, not computed from
  component locations)
- Authored roll/pitch natural frequencies & damping ratios (vs. explicit
  spring / ARB / damper data)
- `rollStiffFrac` front/rear transfer split; authored roll gradient
- Bump-stop engagement gap & progressive-rate constants
- Floor clearance `0.35 × cgHeight`; tip threshold `× 1.05` margin
- Unsprung mass authored per car (✅ no longer a shared default) but not yet a
  component sum; 80 % safety cap stays (boundary, not physics)

**Powertrain**
- `CLUTCH_STIFF = 600` global compliance constant
- Torque-converter stall/ratio/coupling/lock-up reduced model
- Authored shift points & shift times (vs. controller logic)
- Constant driveline efficiency
- LSD lock fractions & preload (vs. clutch ramps / helical thrust)
- Torque curves fitted from headline points; linear engine braking per
  1000 rpm; flywheel inertia from mass without radius distribution

**Vehicle level**
- Speed-sensitive steering reduction (driver-behaviour model, not force-based)
- Steering gyro / aid gains (controller tuning — necessarily empirical)
- Two-term rolling resistance; single `airResist` drag coefficient
- Total brake torque capacity (vs. hydraulics × pad μ × disc radius × thermal
  state)
