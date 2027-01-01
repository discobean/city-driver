# City Driver

A driving game in 3D, built with Godot 4.8 and C#. Its cars are simulated in detail: engine, gearbox, differentials,
suspension and tyres, with sound made live by the same simulation. There are no driver aids and no recordings.

For now it is a proving ground with eight cars, hills, ramps, walls and kerbs. The city comes later.

## Run it

You need the .NET version of Godot 4.8 (`godot-mono`), the .NET 10 SDK, and `clang++` (macOS: Xcode command line
tools). Set it up once:

```bash
dotnet build godot/Game
godot-mono --headless --path godot/Game --import
```

Then play:

```bash
godot-mono --path godot/Game
```

It has only been run on macOS. There is no Windows build yet.

## Controls

Keyboard and controller both work at any time, with nothing to switch. For each control, whichever is pushed further wins.
The buttons are named as on a PS5 controller; its triggers and stick are analogue.

| Key | Controller | Action |
| --- | --- | --- |
| `W` / `↑` | R2 | Throttle |
| `S` / `↓` | L2 | Brake |
| `A` `D` / `←` `→` | Left stick | Steer |
| `Space` | Cross | Handbrake |
| `E` / `Q` | R1 / L1 | Selector up / down (R N D), or change gear in manual |
| | Right stick | Look around. Left alone, the view goes back behind the car as it drives |
| `T` | Create | Manual or automatic |
| `F` | D-pad down | ABS and traction control on or off, in the cars that have them |
| `C` / `V` | D-pad right / left | Next / previous car |
| `I` | Options | Start the engine |
| `R` | Triangle | Stand the car up where it crashed, or back on the track where it fell off |
| `1` / `2` / `3` | D-pad up, for the next one | Go to the start on the ground / on the stunt track / on the Little Ramp |

The selector changes direction only at a standstill. A stopped car drops into neutral, so on a hill it can roll back a
little before it pulls away.

## Cars

| Car | Driven wheels | Gears | Torque | 0-100 km/h | Top speed |
| --- | --- | --- | --- | --- | --- |
| Ford Mustang GT (S550) | rear | 6 | 542 Nm | 6.0 s | 267 km/h |
| Lamborghini Aventador LP700-4 | all | 7 | 690 Nm | 4.1 s | 319 km/h |
| Audi Sport Quattro S1 E2 | all | 5 | 490 Nm | 4.8 s | 305 km/h |
| Porsche 911 Turbo (930) | rear | 4 | 432 Nm | 6.2 s | 264 km/h |
| Nissan Skyline GT-R (R34) | all | 6 | 392 Nm | 5.4 s | 270 km/h |
| Mercedes-AMG G63 | all | 9 | 850 Nm | 5.2 s | 251 km/h |
| Jeep Wrangler Rubicon 392 | all | 8 | 637 Nm | 6.0 s | 227 km/h |
| Fiat 126p 650 | rear | 4 | 41 Nm | 36 s | 112 km/h |
| Ford Focus RS (Mk2) | front | 6 | 440 Nm | 7.7 s | 255 km/h |
| Mazda RX-7 Turbo (Series 3) | rear | 5 | 275 Nm | 6.4 s | 250 km/h |
| Stunt Car | rear | 4 | 666 Nm | 4.7 s | 257 km/h |

These are what the simulation does, not the makers' figures. Every car can change gear by itself, and each has its own
kind of gearbox: an automatic in the Mustang, the G63, the Wrangler and the Stunt Car, a paddle-shift one in the Aventador that
changes in under a tenth of a second, and ordinary manuals in the rest, slowest in the Porsche.

The RX-7 has a two-rotor rotary engine. Its turbo is an owner's addition, not Mazda's, so its power is an estimate.

## The ground

The car starts on a level straight. Three jump ramps line its right side; humps and a one-sided ramp that rolls the
car over line its left. Kerbs and walls stand further out, a banked ring lies to the left, and rolling hills surround
it all.

## The stunt tracks

**The stunt track** (`2`) is a raised loop in the spirit of Stunt Car Racer, 1.2 km round and 3 to 10 m up, with nothing
to stop you falling off. It has humps, a hill, banked corners both ways and a 12 m gap to jump. About 65 km/h is safe in
the corners and 75 km/h clears the gap.

**The Little Ramp** (`3`) is modelled on a picture of the first track in that game. It climbs to a crest 15 m up, drops
12 m to a low corner, and has a small ramp to jump off halfway along the back. It is 1.2 km round.

`R` puts you back where you fell off, or far enough before a gap to jump it. Changing cars brings you to the start line.

## What is where

```
godot/        the game: physics, tests, Godot project and the engine simulation. See godot/README.md
tools/models/ scripts that build the low-poly G-Wagon, Wrangler, Fiat, RX-7 and Stunt Car
docs/         other notes
```

[godot/README.md](godot/README.md) explains how a car is put together and how to add one, and how to run the tests.
The engine, gearbox and sound come from [Revforge](https://github.com/Wasabules/revforge) (MIT).

Everything else is the old browser version. It is deprecated and kept only for history:
[docs/javascript-version.md](docs/javascript-version.md).
