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
Choose `gearbox: "amt" | "dct" | "manual" | "reduction" | "slushbox"`. The **slush box** is the real
torque-converter automatic (use it for autos that should creep, freewheel-coast, and never lug the
engine — buses, big autos); the **amt** is an automated *manual* (a robot working a friction clutch);
the **dct** is a dual-clutch (use it for cars that really have one — S tronic / DSG / PDK): it shifts
through a two-clutch crossover with **no torque gap** (the AMT has a real hole during its shift), creeps
at idle like an auto, and offers a paddle SPORT mode (an Auto button / `N` flips back to full auto).
- [ ] `gearRatios` (amt/dct/manual/slushbox) — the forward-gear ratios as an array, with the car's **real
      gear count** (a Fiat is a 4-speed `[3.25, 2.07, 1.30, 0.87]`; a G63 a 9-speed). Must be **strictly
      descending** (1st is numerically largest). Engine→wheel ratio in gear g = `gearRatios[g]·finalDrive`.
- [ ] `reverseRatio` (amt/dct/manual/slushbox) — reverse gear ratio.
- [ ] `finalDrive` (amt/dct/manual/slushbox) — tune it so the car reaches its real (drag-limited) top speed
      without being **gear-limited**: top speed ≈ `redlineRpm` in top gear, `v = ω_wheel · r` with
      `ω_wheel = ω_engine / (topGear·finalDrive)`. If the car tops out well below redline-in-top, it's
      drag-limited (fine); if it hits redline in top below its real top speed, lengthen the gearing.
- [ ] `reductionRatio` (reduction/EV only) — the single fixed motor→wheel ratio.
- [ ] `clutchMaxTorque` (manual + amt + dct) — sized to the engine, ~1.5–2× `peakTorque`. The default 650
      Nm on a 39 Nm engine grabs so hard it stalls the engine on launch. (Clutchless/reduction **and the
      slush box** ignore it — a converter has no friction clutch. The DCT uses it for both clutches.)
- [ ] `upshiftRpm`, `downshiftRpm` (amt + dct + slushbox) — where the auto box shifts. If left at the
      default 6500/2700, an engine that redlines below 6500 (a bus, a diesel) **never upshifts.** Set even
      on manual presets so they still behave if the user switches them to AMT. (All shift on road speed;
      the slush box's lock-up clutch carries it through the converter's coupling point.)
- [ ] **DCT** (dct only): `dctShiftTime` (s, ~0.09–0.15 — PDK ~0.09, DSG/S tronic ~0.11–0.13) — the
      clutch-handoff duration; shorter is snappier, and the rev-match still finishes on the locked clutch
      if the handoff outruns the flywheel. `dctCreep` (0–0.15, ~0.06) — idle-creep clutch bite in gear
      (0 = no creep). Both default sensibly; set `dctShiftTime` to the car's real shift speed.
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

### 10. Tyres *(every preset sets this)*
Pass a `tyre:` in the modes object (4th arg of `set`): `set(v, {...}, { powerplant, gearbox, drive, tyre: "touring" })`.
It defaults to `"sport"` (summer performance) when omitted, and — like the aids — is RE-FITTED on every load
so a heavy bus loaded after a supercar never inherits its sticky rubber. Match the real compound:
performance road car → `"sport"` (~1.0 g); economy car / bus → `"touring"` (~0.9 g); race build → `"slick"`;
A/T → `"offroad"`. (For a staggered fitment you can still call `v.setTyre("front"|"rear", type)` afterwards.)

### 11. Handling: suspension, diffs, steering  *(every preset should set these)*
- [ ] **Suspension** — `rideFreq`/`rollFreq`/`pitchFreq` (Hz) + their `*Zeta` damping ratios, and
      `rollGradient` (rad/g body lean), `rollStiffFrac` (front share of the roll couple). A focused
      sports/super car runs STIFFER (~2.0–2.6 Hz, ~2°/g = 0.035 rad); a tall SUV/bus runs SOFTER
      (~1.0–1.5 Hz) with much more lean (G63 ~4°/g, bus ~6°/g = 0.105 rad). `rollStiffFrac` < 0.5 for a
      rear-biased car (rear-engine/mid-engine), > 0.5 for a front-heavy one.
- [ ] **Diffs / LSD** — `rearDiffLock`/`rearDiffPreload` (RWD/AWD), `frontDiffLock`/`frontDiffPreload`
      (FWD/AWD). Default 0.3/60 is open-ish; a real LSD ~0.45/90; an open economy-car or EV (brake
      vectoring) diff is 0/0; a 3-locker off-roader is high on all.
- [ ] **AWD split** — `centerBias` (static FRONT torque fraction), `centerLock`, `centerPreload`. Set the
      car's REAL split: rear-biased quattro/ATTESA is a LOW front fraction (R8 0.18, R34 0.12); a locked
      SUV ~0.4–0.5 + high lock.
- [ ] **Steering** — `maxSteer`/`steerSpeed`: quick rack for a sports car (~0.55/4.0), slow for a bus (~0.42/1.6).
      `steeringRatio` (steering-wheel° per road-wheel°, ~12–18:1) is **HUD/feel only** — it scales the on-screen
      steering wheel and (later) a real wheel's input, but NEVER the road-wheel angle, so it's golden-neutral.
      Quick sports rack ~13, road car ~14–15, unassisted economy ~18, SUV/bus ~19–22. Road-wheel lock fades
      with speed automatically (a built-in speed-sensitive ratio, `STEER_VREF`/`STEER_FLOOR` in vehicle.js).

### 12. Driver aids  *(factory-fit, era-correct — the preset OWNS these)*
The preset sets the electronics the **real car shipped with** (they reset on every load; the user can still
toggle in the panel → "Custom"). Set only what was actually fitted, by era:
- [ ] `absAmount` — ABS: near-universal on performance/luxury from the mid-1990s.
- [ ] `tcAmount` — traction control: early-mid 1990s on luxury, common by the 2000s (many 1990s sports cars lacked it).
- [ ] `escAmount` — stability control: introduced 1995, spread through the 2000s, mandated ~2011–2014.
- Fitted systems take a moderate amount (~0.4–0.6; sports-mode less intrusive, SUV/bus more); not-fitted = 0.
  A 1973–2000 economy car (Fiat 126) has NONE; a 1995 RX-7 / 1999 R34 = ABS only; anything 2005+ = all three.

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
- One tyre compound per car (front/rear share the type unless a preset calls `setTyre` per axle); no
  thermal/wear model, so the compound is a fixed grip bundle.
