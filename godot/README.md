# City Driver in Godot

The car physics from the JavaScript version, ported to C#, with a small Godot 4.8 (.NET) game around it.

```
Sim/         the physics. Plain C#, no Godot reference
Sim.Tests/   checks the physics on its own
Game/        the Godot project: input, car, tyres, skid marks, camera, sound
Native/      Revforge (C++): engine, gearbox, differentials and their sound, and our bridge to it
```

## Run

From a fresh checkout, build it and import the models once:

```bash
dotnet build godot/Game
godot-mono --headless --path godot/Game --import
```

Then play:

```bash
godot-mono --path godot/Game
```

Building needs the .NET SDK and `clang++` (macOS: Xcode command line tools); `Native/build.sh` runs by itself. It has
only been run on macOS. There is no Windows build yet, because that script does not make a DLL.

## Test

```bash
dotnet run --project godot/Sim.Tests -c Release
godot-mono --path godot/Game res://tests/drive_test.tscn
godot-mono --path godot/Game --audio-driver Dummy res://tests/cars_test.tscn -- folder     # pictures of each car
godot-mono --path godot/Game --audio-driver Dummy res://tests/hills_test.tscn -- folder    # pictures on hills and ramps
godot-mono --path godot/Game res://tests/sound_test.tscn     # silent, but needs an audio device
```

`--ours`, `--revforge`, `--ground` or `--crash` after `--` runs one part of `Sim.Tests`, so all four can run at once.

## Drive

Keys: W/S throttle and brake, A/D steer, Space handbrake, E/Q selector up and down (R N D), I start,
R reset. Arrow keys also work. Every key is all or nothing; the physics itself accepts anything between.
The selector changes direction only at a standstill. C and V switch to the next or previous car. T
switches between manual (E and Q then change gear) and automatic. There are no driver aids. At a standstill the gearbox
drops into neutral, so a car can roll back a little on a hill before it pulls away.

| Car | Driven wheels | Gears | Torque | 0-100 km/h | Top speed |
| --- | --- | --- | --- | --- | --- |
| Ford Mustang GT (S550) | rear | 6 | 542 Nm | 6.0 s | 267 km/h |
| Lamborghini Aventador LP700-4 | all | 7 | 690 Nm | 4.5 s | 318 km/h |
| Audi Sport Quattro S1 E2 | all | 5 | 490 Nm | 4.9 s | 305 km/h |
| Porsche 911 Turbo (930) | rear | 4 | 432 Nm | 5.9 s | 264 km/h |
| Nissan Skyline GT-R (R34) | all | 6 | 392 Nm | 5.4 s | 270 km/h |
| Mercedes-AMG G63 | all | 9 | 850 Nm | 5.8 s | 249 km/h |
| Jeep Wrangler Rubicon 392 | all | 8 | 637 Nm | 7.0 s | 225 km/h |
| Fiat 126p 650 | rear | 4 | 41 Nm | 36 s | 112 km/h |

These are what the simulation does, not the makers' figures. Full-throttle upshifts take about a second in the
automatics, which costs the G63 and the Wrangler the most.

The car starts on a level straight. Three jump ramps line its right side; humps and a one-sided ramp that rolls the
car over line its left. Kerbs and walls stand further out, a banked ring lies to the left, and rolling hills surround
it all. `Sim/Terrain/ProvingGround.cs` describes the ground, and the game draws
exactly that.

## How a car is put together

`Vehicle` passes forces and speeds between parts and contains no part's physics itself.

| Part | Interface | Fitted to the Mustang |
| --- | --- | --- |
| Everything that turns the wheels | `IDrivetrain` | `RevforgeDrivetrain` |
| The car as a solid, free to move and turn any way | | `Body` |
| Suspension | `ISuspension` | `Suspension`: two of `Axle`, each independent or solid |
| Roof, sides, floor and bumpers | | `Bodywork` |
| Road | `ITerrain` | `ProvingGround` |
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

**Models** of the G-Wagon, Wrangler and Fiat are built by the scripts in `tools/models`, which share `lowpoly.py`. Run
one with an output file, copy that to `Game/models`, then import it as above.

**Differentials** are `frontDifferential`, `centreDifferential` and `rearDifferential` in the `drivetrain` block. Their
`kind` is `open`, `locked`, `clutch` (limited slip), `torsen` or `viscous`. They cannot be switched while driving.

**Anti-roll bars** are optional: `frontAntiRoll` and `rearAntiRoll` in a car's `chassis` block, in N/m. They resist
lean without stiffening the ride. Leave one out, or set it to 0, for no bar at that end. The G-Wagon
and Wrangler have them, and the Fiat has a front one that stands for its leaf spring.

**Solid axles** are optional too: `frontSolidAxle` and `rearSolidAxle` in the `chassis` block, each with the beam's
`mass` in kg, `springSpacing` between its left and right springs in m, and optionally `rollCentre`, the height of its
links above the axle in m. Leave one out for independent suspension at that end. The G-Wagon has one at the rear, the Wrangler at both ends.

**Tyres** come in the compounds listed in `Sim/Tyres/TyreCompound.cs`. They take their sidewall stiffness from their size, `pressure` and `ratedPressure`, how strongly they are built:
250 kPa for a car tyre (the default), 290 for extra load, 350 for a light truck's.

**To add a kind of part**, implement its interface and register its name in `CarFactory`.

## Differences from the JavaScript version

The port first matched the original to about nine digits. These were then replaced on purpose:

| Original | Now |
| --- | --- |
| Steering reduced with speed, traction control, ABS, stability control, gyro | Removed |
| Rolling resistance faded out near standstill, and partly acted sideways | A friction torque on each wheel |
| Tyre self-centring faded out near standstill | Changes direction as rubber rolls through the patch |
| Engine held at idle speed so an automatic could not stall | An idle controller with limited throttle |
| Lock-up clutch snapped the engine to a new speed | A friction clutch with limited torque |
| Converter engine braking depended on the throttle pedal | Depends only on shaft speeds |
| Gear losses added energy when the wheels drove the engine | Losses always take energy |

Known simplifications of our own drivetrain: gear changes are an instant ratio change with a brief torque dip, and the
engine's stall and restart speeds are fixed shares of idle.

Revforge only models water cooling, so the air-cooled cars show a coolant temperature too.

Known simplifications of the body: it is rigid and does not dent, so a crash stops it at once. Hubs slide straight up
and down the body. Walls and kerbs do not move.

`Sim.Tests/Reference` holds data recorded from the original by `record-reference.mjs`.
