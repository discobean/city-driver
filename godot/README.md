# City Driver in Godot

The car physics from the JavaScript version, ported to C#, with a small Godot 4.8 (.NET) game around it.

**This branch, `sound-firing-order`, is an earlier version**, kept for its engine sound, which we simulate ourselves in
C#. It has only the Mustang, on flat ground, and no tyre or gearbox sounds. `master` has the current game: eight cars,
hills and ramps, and sound from Revforge.

```
Sim/         the physics. Plain C#, no Godot reference
Sim.Tests/   checks the physics on its own
Game/        the Godot project: input, car, tyres, skid marks, camera, sound
```

## Run

From a fresh checkout, build it and import the model once:

```bash
dotnet build godot/Game
godot-mono --headless --path godot/Game --import
```

Then play:

```bash
godot-mono --path godot/Game
```

To hear the engine, hold W up through the gears, then let go. Tests:

```bash
dotnet run --project godot/Sim.Tests -c Release
godot-mono --path godot/Game res://tests/drive_test.tscn
godot-mono --path godot/Game res://tests/sound_test.tscn
```

Keys: W/S throttle and brake, A/D steer, Space handbrake, E/Q selector up and down (R N D), I start,
R reset. Arrow keys also work. Every key is all or nothing; the physics itself accepts anything between.
The selector changes direction only at a standstill. On the move, Q and E limit the top gear.

## How a car is put together

`Vehicle` passes forces and speeds between parts and contains no part's physics itself.

| Part | Interface | Fitted to the Mustang |
| --- | --- | --- |
| Engine | `IPowerplant` | `CombustionEngine` |
| Gearbox and its coupling | `ITransmission` | `TorqueConverterAutomatic` |
| Driven wheels | `IDriveline` | `SingleAxleDriveline` with a limited-slip differential |
| Suspension | `IChassis` | `QuarterCarChassis` |
| Road | `ITerrain` | `FlatTerrain` |
| Tyres | | `Tyre` (shape and grip) and `TyreContact` (the moving patch) |
| The rest | | `Steering`, `Brakes`, `Aerodynamics`, `Body` |

The engine sound (`Sim/Sound`) is simulated live from the crank speed, throttle, rev limiter and ignition;
there are no recordings. Each car's `sound` block describes its engine: firing angles, banks, header and
exhaust pipe sizes, valve timing and so on. It is a C# port of
[firing-order](https://github.com/Meenic/firing-order) (MIT) and reproduces the original sample for sample.
It covers naturally aspirated four-stroke petrol engines so far, and has no starter motor sound.
`dotnet run --project godot/Sim.Tests -c Release -- --time-sound` shows what it costs.

**To add a car**, copy `Game/cars/mustang_gt.json` and set `CarFile` on the Car node.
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

Known simplifications: gear changes are an instant ratio change with a brief torque dip, and the
engine's stall and restart speeds are fixed shares of idle. Rolling over is detected, not simulated.

`Sim.Tests/Reference` holds data recorded from the original by `record-reference.mjs`,
and the engine sound data by `record-engine-sound.cpp`.
