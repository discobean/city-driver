# City Driver in Godot

How the game works inside. To install and play it, see the [main README](../README.md).

```
Sim/         the physics. Plain C#, no Godot reference
Sim.Tests/   checks the physics on its own
Game/        the Godot project: input, car, tyres, skid marks, camera, sound
Native/      Revforge (C++): engine, gearbox, differentials and their sound, and our bridge to it
```

## Test

```bash
dotnet run --project godot/Sim.Tests -c Release
godot-mono --path godot/Game res://tests/drive_test.tscn
godot-mono --path godot/Game --audio-driver Dummy res://tests/cars_test.tscn -- folder     # pictures of each car
godot-mono --path godot/Game --audio-driver Dummy res://tests/hills_test.tscn -- folder    # pictures on hills and ramps
godot-mono --path godot/Game --audio-driver Dummy res://tests/track_test.tscn -- folder    # and on the stunt tracks
godot-mono --path godot/Game --audio-driver Dummy res://tests/input_test.tscn    # keyboard and a pretend controller
godot-mono --path godot/Game res://tests/sound_test.tscn     # silent, but needs an audio device
```

`--ours`, `--revforge`, `--ground`, `--crash` or `--track` after `--` runs one part of `Sim.Tests`, so all five can run at once.

## How a car is put together

`Vehicle` passes forces and speeds between parts and contains no part's physics itself.

| Part | Interface | Fitted to the Mustang |
| --- | --- | --- |
| Everything that turns the wheels | `IDrivetrain` | `RevforgeDrivetrain` |
| The car as a solid, free to move and turn any way | | `Body` |
| Suspension | `ISuspension` | `Suspension`: two of `Axle`, each independent or solid |
| Roof, sides, floor and bumpers | | `Bodywork` |
| Road | `ITerrain` | `ProvingGround`, with two raised `StuntTrack`s |
| Tyres | | `Tyre` (shape and grip) and `TyreContact` (the moving patch) |
| The rest | | `Steering`, `Brakes`, `Aerodynamics` |

**Revforge** ([Wasabules/revforge](https://github.com/Wasabules/revforge), MIT) simulates the engine, clutch,
gearbox and differentials in 1 ms steps, so ticks must be whole milliseconds: the game runs at 125 Hz. Our tyres
and brakes tell it how hard each wheel resists, and it returns the wheel speeds. It also makes the sound of the
engine, gearbox and tyres, heard from the camera. A car's `drivetrain` block names one of its presets or
describes an engine in its format; `Native/revforge/README.md` lists what we changed in it.

**Our own drivetrain** is still there: `mustang_gt_simple.json` uses `AssembledDrivetrain`, made of an
`IPowerplant`, an `ITransmission` and an `IDriveline`. It has no sound.

**An earlier engine sound**, our C# port of [firing-order](https://github.com/Meenic/firing-order), is on the branch
`sound-firing-order`. It has only the Mustang, on flat ground.

**To add a car**, copy `Game/cars/mustang_gt.json` and add its name to `Cars` in
`Garage.cs`. `scale` and `forwardOffset` line the model's wheel arches up with the axles.

**Models** of the G-Wagon, Wrangler, Fiat, RX-7 and Stunt Car are built by the scripts in `tools/models`, which share `lowpoly.py`. Run
one with an output file, copy that to `Game/models`, then run `godot-mono --headless --path godot/Game --import`.
Lamps go in the `Emission` material. Those at the back turn dark red, and bright red on the brakes, so give reversing lamps another one.

**Flames** come out of each of a car's `tailpipes`, listed in its `visual` block as `at` (left, up and forward in the model's own
axes) and optionally `out`, the way the pipe points. They burn with the pops in the exhaust: the more a pop stands out of the
engine's noise, the likelier and bigger the flame. The engine's `pops` setting says how often it pops: `off`, `light` or `strong`.

**Differentials** are `frontDifferential`, `centreDifferential` and `rearDifferential` in the `drivetrain` block. Their
`kind` is `open`, `locked`, `clutch` (limited slip), `torsen` or `viscous`. They cannot be switched while driving.

**Anti-roll bars** are optional: `frontAntiRoll` and `rearAntiRoll` in a car's `chassis` block, in N/m. They resist
lean without stiffening the ride. Leave one out, or set it to 0, for no bar at that end. The Mustang, Skyline,
Focus, RX-7, G-Wagon, Wrangler and Stunt Car have them, and the Fiat has a front one that stands for its leaf spring.

**Independent wheels** lean as they move up and down, because each swings on its own arm. `frontCamberRecovery` and
`rearCamberRecovery` in the `chassis` block set how much: 0 keeps a wheel square to the body, 1 is a swing axle. They are
estimates from the kind of suspension each car has.

**ABS and traction control** are fitted with `"aids": { "abs": true, "tractionControl": true }`, to the cars that really
have them. `Vehicle.Aids.On` switches them; it starts off in the tests and on in the game.

**Steering** is shared between the driver and the front tyres, which pull it towards the way they travel. `Controls.Slack`
says how loosely the driver holds it. The keyboard holds it rigid, and the controller looser the less its stick is pushed.

**Solid axles** are optional too: `frontSolidAxle` and `rearSolidAxle` in the `chassis` block, each with the beam's
`mass` in kg, `springSpacing` between its left and right springs in m, and optionally `rollCentre`, the height of its
links above the axle in m. Leave one out for independent suspension at that end. The G-Wagon and RX-7
have one at the rear, the Wrangler at both ends.

**Tyres** come in the compounds listed in `Sim/Tyres/TyreCompound.cs`. Their
sidewall stiffness follows from their size, `pressure` and `ratedPressure`, which says how strongly they are built:
250 kPa for a car tyre (the default), 290 for extra load, 350 for a light truck's.

**To add a kind of part**, implement its interface and register its name in `CarFactory`.

## Known simplifications

Our own drivetrain: gear changes are an instant ratio change with a brief torque dip, and the
engine's stall and restart speeds are fixed shares of idle.

Revforge only models water cooling, so the air-cooled cars show a coolant temperature too.

The body: it is rigid and does not dent, so a crash stops it at once. Hubs slide straight up
and down the body. Walls and kerbs do not move.
