# Adding a vehicle preset

A preset is a one-tap "sane defaults" package for a real car (see `src/presets.js`). It sets a
**complete** set of cfg scalars and swaps the powerplant / gearbox / drive layout, then `relayout()`s.

The cardinal rule: **a preset must set EVERY parameter that is coupled to the engine or the vehicle's
scale.** Many cfg values default to figures sized for the reference car (a ~1300 kg, ~170 kW sedan).
If you change `mass` or `peakTorque` but leave a coupled value at its default, you get physically wrong
— sometimes broken — behaviour. The canonical failure: the Fiat 126p (39 Nm engine) inherited the
default `engineBraking: 22` Nm/1000rpm, which exceeded its whole output, so it made **negative torque
at full throttle and would not move.** Every item below has a failure mode like that.

The `lintPreset()` check in `src/presets.js` (run by `node tools/replay.mjs --check`) catches the worst
of these automatically — but understanding *why* each value matters keeps quality high.

---

## The checklist

Work top to bottom. Formulas and typical ranges are in the next section.

### 1. Identity
- [ ] `name` (kebab, unique), `label` (display string).

### 2. Mass & geometry  *(geom — drives static loads, weight transfer, yaw inertia, the schematic)*
- [ ] `mass` — kerb mass (kg).
- [ ] `cgToFrontAxle`, `cgToRearAxle` — CG→axle distances. **Derive from wheelbase + front weight share**
      (see formulas). Their sum IS the wheelbase; the front static load share = `cgToRearAxle / wheelbase`.
- [ ] `frontTrack`, `rearTrack` — per-axle L/R wheel spacing (m).
- [ ] `cgHeight` — CG height (m). Drives weight transfer and (future) rollover. A tall SUV/bus MUST set
      this high or it will corner like a sports car.
- [ ] `cgToFront`, `cgToRear` — CG→bumper distances (visual only; sum = body length).
- [ ] `halfWidth` — half body width (visual; ≥ max(track)/2 so wheels don't poke out).

### 3. Yaw inertia
- [ ] `dynamicIndex` — `Izz = mass·cgToFrontAxle·cgToRearAxle·dynamicIndex`. Pick by layout (see table).

### 4. Powerplant
Choose `powerplant: "engine"` (ICE) or `"motor"` (EV).
- ICE: [ ] `peakTorque`, `peakTorqueRpm`, `peakPowerKw`, `peakPowerRpm`, `redlineRpm`, `idleRpm`,
      `flywheelMass`. These are the **NET crank figures at WOT** (engine braking is gated off at WOT, so
      peakTorque is delivered as-is — do NOT pad it).
- EV: [ ] `peakTorque`, `peakPowerKw`, `redlineRpm`, `evRegen`, `flywheelMass` (= rotor inertia).

### 5. Engine-coupled  *(ICE only — the most error-prone group)*
- [ ] `engineBraking` — off-throttle pumping drag (Nm/1000rpm). **MUST scale with the engine.** The
      default 22 is for a ~170 kW car; a tiny engine needs ~3–6 or it makes negative net torque.
      Sanity: `peakTorque − engineBraking·(redlineRpm/1000)` must stay comfortably positive.

### 6. Transmission
Choose `gearbox: "amt" | "manual" | "reduction" | "slushbox"`. The **slush box** is the real
torque-converter automatic (use it for autos that should creep, freewheel-coast, and never lug the
engine — buses, big autos); the **amt** is an automated *manual* (a robot working a friction clutch).
- [ ] `gearRatios` (amt/manual/slushbox) — the forward-gear ratios as an array, with the car's **real
      gear count** (a Fiat is a 4-speed `[3.25, 2.07, 1.30, 0.87]`; a G63 a 9-speed). Must be **strictly
      descending** (1st is numerically largest). Engine→wheel ratio in gear g = `gearRatios[g]·finalDrive`.
- [ ] `reverseRatio` (amt/manual/slushbox) — reverse gear ratio.
- [ ] `finalDrive` (amt/manual/slushbox) — tune it so the car reaches its real (drag-limited) top speed
      without being **gear-limited**: top speed ≈ `redlineRpm` in top gear, `v = ω_wheel · r` with
      `ω_wheel = ω_engine / (topGear·finalDrive)`. If the car tops out well below redline-in-top, it's
      drag-limited (fine); if it hits redline in top below its real top speed, lengthen the gearing.
- [ ] `reductionRatio` (reduction/EV only) — the single fixed motor→wheel ratio.
- [ ] `clutchMaxTorque` (manual + amt) — sized to the engine, ~1.5–2× `peakTorque`. The default 650 Nm
      on a 39 Nm engine grabs so hard it stalls the engine on launch. (Clutchless/reduction **and the
      slush box** ignore it — a converter has no friction clutch.)
- [ ] `upshiftRpm`, `downshiftRpm` (amt + slushbox) — where the auto box shifts. If left at the default
      6500/2700, an engine that redlines below 6500 (a bus, a diesel) **never upshifts.** Set even on
      manual presets so they still behave if the user switches them to AMT. (Both boxes shift on road
      speed; the slush box's lock-up clutch carries it through the converter's coupling point.)
- [ ] **Slush-box converter** (slushbox only): `stallSpeedRpm` — where the engine settles at WOT against
      a held turbine (launch punch; a low-revving diesel ~1600, a petrol V8 ~2200–2600; **must sit between
      idle and redline**). `stallTorqueRatio` — torque multiplication at stall, ~1.8–2.2:1 (**≥ 1**).
      `couplingSR` (~0.86) — speed ratio where multiplication fades to 1:1. `lockupMinGear` (~2),
      `lockupSpeed` (m/s) — the lock-up clutch only closes above these, in a cruise gear, once the
      converter has reached the coupling point (so it ties rigidly with no speed jump). `overrunBraking`
      (0–1, ~0.6) — lift-off engine braking through the converter (0 = free-wheel coast; the fluid slip
      keeps it below a manual's). Leaving these at the defaults is usually fine; set `stallSpeedRpm`/
      `stallTorqueRatio` to match the engine's character. NB a converter **cannot stall the engine** — it
      idles in gear and creeps (the engine is floored at idle on the fluid-coupled path).

### 7. Drive layout
- [ ] `drive: "RWD" | "FWD" | "AWD"`. Must match the real car AND the weight split (a FWD car is
      front-heavy; a rear-engine car is rear-heavy).

### 8. Brakes  *(scale with mass — default is sized for the reference car)*
- [ ] `brakeTorque` (service) and `ebrakeTorque` (handbrake) — the defaults (5500 / 1700 Nm) give a heavy
      vehicle almost no stopping or holding power (a 13.5 t bus on the 1700 Nm handbrake barely slows). Set
      them so the potential deceleration is sane: `brakeTorque/r/mass ≳ 3 m/s²`, `ebrakeTorque/r/mass ≳ 1 m/s²`
      (the lint enforces this). A bus runs ~30000 / 18000 Nm.

### 9. Drag  *(sets top speed — sized for the reference car by default)*
- [ ] `airResist` = `0.6125 · CdA` (CdA = drag coefficient × frontal area, m²).
- [ ] `rollStatic` = `Crr · 12753` (constant rolling resistance; the formula scales it by mass for you).
- [ ] `rollResist` — small speed-linear term (~1–3). The default 9 is high and will cap a small car's
      top speed (the Fiat was stuck at ~80 km/h on the default drag).

### 10. Tyres *(not currently set by presets)*
Presets leave tyres at "sport". If a vehicle needs a distinct tyre (a bus, an off-roader), call
`v.setTyre("front"|"rear", type)` inside the preset.

---

## Formulas & typical values

| Quantity | Formula / rule | Typical |
|---|---|---|
| `cgToRearAxle` | `wheelBase · frontWeightShare` | front share: FWD ~0.60, RWD/AWD ~0.50, mid/rear-engine ~0.40–0.45 |
| `cgToFrontAxle` | `wheelBase · (1 − frontWeightShare)` | |
| `cgToFront`/`cgToRear` | split `(length − wheelBase)` into front/rear overhang, add to the axle distance | sedans ~even; buses big front+rear overhang |
| `dynamicIndex` | yaw radius of gyration² / (a·b); ~1 = mass at the axles | mid-engine/EV (mass central) **0.70–0.80**; sedan/hatch **0.82–0.85**; SUV/bus **0.95–1.00** |
| `engineBraking` | scale to the engine; roughly `peakTorque/15…/20` | Fiat (39 Nm) **5**; hot hatch **22**; V8/V10 **26–40**; big diesel **60** |
| `clutchMaxTorque` | `≈ 1.5–2 · peakTorque` | Fiat **75**; GTI **520**; V10 **850**; hypercar/bus **1900** |
| `upshiftRpm` (amt) | `≈ 0.90 · redlineRpm` | |
| `downshiftRpm` (amt) | `≈ 0.42 · redlineRpm` | |
| `airResist` | `0.6125 · CdA` | slippery EV CdA ~0.5; sports ~0.7; hatch ~0.66; **brick SUV ~1.5**; **bus ~4.8** |
| `rollStatic` | `Crr · 12753` | car Crr ~0.012–0.013; off-road tyre ~0.015; truck/bus ~0.008 |

**Sign conventions (don't get these backwards):** body frame x = forward (+nose), y = LEFT (+). Front
static load ∝ `cgToRearAxle` (the front axle carries the rear lever arm), so a higher *front* weight
share means a *larger* `cgToRearAxle`. See `src/chassis.js` and `src/layout.js`.

---

## Verify a new preset

1. `node tools/replay.mjs --check` — runs `lintPreset()` (physical-sanity gate) + invariants. A preset
   that would make negative torque, stall on launch, never upshift, or has zero/absurd drag fails here.
2. Add a golden scenario in `tools/replay.mjs` (`applyPreset("yourcar", v)`) and `--write` it once.
3. Drive it: it should launch without stalling, shift sensibly, and reach a realistic top speed.
   (A drag-bound car that falls short of its real top is usually a CdA/`airResist` issue; a car that
   stops accelerating well below redline-in-top-gear is *gear-limited* — a `finalDrive`/ratio issue,
   not drag. The Veyron is the standing example of the latter.)

## Known limitations (today)
- Drag is `rollResist·v + airResist·v² + rollStatic·(m/1300)` — no per-car downforce or yaw-dependent
  aero yet.
- Tyres are not yet set per preset (all use "sport").
