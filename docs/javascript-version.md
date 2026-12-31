# The JavaScript version

**Deprecated, and kept only for history.** This is the old version of City Driver, which runs in a browser. The game is
now the Godot one, described in the [main README](../README.md).

Paths and commands here are from the top of the repository.

A top-down city driving game (GTA 1 style), built with vanilla JavaScript,
[three.js] and [Vite]. Right now it's a **vehicle-physics sandbox**: you drive
on a real circuit (Monza, baked from OpenStreetMap) with a detailed,
physically grounded car model, a live tuning "garage", and optional
multiplayer. The city itself comes later.

## Run it

```bash
make local        # or: npm install && npm run dev
```

Then open the URL Vite prints (usually http://localhost:5173). Run `make` on
its own to list every task.

| Task                | What it does                                                   |
| ------------------- | -------------------------------------------------------------- |
| `make local`        | Vite dev server with hot reload                                |
| `make build`        | Static production bundle into `dist/`                          |
| `make preview`      | Serve the production build locally                             |
| `make share`        | Deploy `dist/` to Cloudflare Pages (`npx wrangler`)            |
| `make server`       | Run the multiplayer server (Go, `:8080`), see `server/README.md` |
| `make wheel-helper` | Logitech G29 bridge for macOS, see `wheel-helper/README.md`    |
| `make test`         | Golden replays + physics oracles + regression tests            |
| `make check`        | Physics invariants + preset lint over every scenario           |
| `make baseline`     | Rewrite the golden traces (only after an *intended* physics change) |

## Controls

Keyboard defaults are below. Every binding can be changed in the in-game
controller panel.

| Key            | Action                          |
| -------------- | ------------------------------- |
| `W` / `↑`      | Throttle                        |
| `S` / `↓`      | Brake / reverse                 |
| `A` `D` / `← →`| Steer                           |
| `Space`        | Handbrake (in the garage: drop the car) |
| `C`            | Clutch                          |
| `E` / `Q`      | Shift up / down                 |
| `1`–`8`, `0`, `` ` `` | H-gate: gear, neutral, reverse (full manual) |
| `R`            | Reset the car                   |
| `I` / `K`      | Start engine / toggle ignition  |
| `N`            | DCT auto ↔ sport                |
| `G` / `L`      | Cycle gearbox / drive layout    |
| `B`            | Cycle camera                    |
| `F` `V`        | Force-vector / velocity overlays |
| `M`            | Sound on/off                    |
| `O`            | Track map                       |

**Gamepads** (DualSense, Xbox, anything that reports the standard mapping) and
the **Logitech G29** wheel (analog pedals, H-shifter, paddles) are supported.
Open `/controller` to see a live readout of any connected device and the exact
game mapping it produces.

## The physics

Simulated at a fixed 120 Hz (`src/config.js`) with 4 internal substeps. Every
subsystem is a pluggable module with its own registry and its own tuning
controls:

- **Tyres** (`src/tyre.js`): an analytic **brush model** with parabolic
  contact pressure, carried as an elastoplastic carcass-deflection state with
  relaxation lengths and **one combined-slip ellipse** (no per-axis friction
  circle). Grip, stiffness, contact patch, rolling radius, camber thrust and
  wheel inertia are derived from physical inputs (size placard, load index,
  inflation pressure, component masses, carcass/belt stiffness) instead of
  tuned. Holds a parked car at standstill without jitter. See
  `docs/tyre-physics-roadmap.md`.
- **Chassis** (`src/chassis.js`): a quarter-car model per corner (sprung and
  unsprung mass, tyre vertical stiffness, rim contact) producing weight
  transfer, roll and pitch. Older rigid/sprung/compliant models are kept but
  deprecated.
- **Powerplant** (`src/powerplant.js`): combustion engine with a fitted torque
  curve, stall and ignition, or an electric motor.
- **Transmission** (`src/transmission.js`): full manual with a modelled clutch
  (bite point, take-up, capacity), automated manual, torque-converter
  automatic, and dual-clutch.
- **Driveline** (`src/driveline.js`): RWD / FWD / AWD with limited-slip diffs
  (lock + preload). Drive torque and the brakes are solved implicitly across
  the coupled wheels, so an open diff behaves like one and the brakes never add
  energy.
- **Steering** (in `src/vehicle.js`): rate-limited, speed-sensitive ratio,
  Ackermann geometry, and an optional steering-gyro aid.
- **Driver aids** (`src/aids.js`): traction control, ABS and stability control
  as a sensor → actuator pipeline. All are off by default and exact no-ops when off.
- **Terrain** (`src/terrain.js`): height, surface normal and friction per
  point, so slopes, banking, bumps and low-grip surfaces feed the model.
- **Resistance**: aero drag (CdA) and rolling resistance, set per car.

## Cars

`src/presets.js` holds real-car presets (Fiat 126p up to Veyron, plus a bus).
`src/lpc-presets.js` loads the DRIVE Low Poly Cars roster from per-car JSON +
GLB in `src/assets/`. To add one, follow `docs/adding-a-vehicle.md`: a preset
must set every value coupled to its engine or scale, and `make check` lints
this.

## Project layout

```
index.html            game entry (loads src/main.js)
controller.html       /controller: live gamepad / wheel debug page
src/
  main.js             game loop (fixed-step physics + render), HUD, garage, shortcuts
  config.js           timestep + world scale
  vehicle.js          vehicle integration: steering, clutch, per-wheel forces
  tyre.js             brush tyre model + physical tyre identity
  chassis.js          suspension / load-transfer models
  powerplant.js       engines and electric motor
  transmission.js     gearboxes
  driveline.js        diffs + coupled drive/brake solve
  aids.js             TC / ABS / ESC
  terrain.js          ground height / normal / friction
  layout.js           data-driven axle + wheel layout
  presets.js          real-car presets + preset lint
  lpc-presets.js      Low Poly Cars roster
  tweaks.js           live tuning "garage" panel
  camera.js           follow / chase camera (view intent only)
  gl/                 three.js renderer + model modifications
  renderer.js         2D debug overlay (force vectors, loads)
  skids.js            skid marks from the tyre contact strips
  engineAudio.js      procedural engine sound (Web Audio)
  controllers/        keyboard, gamepad, G29 (WebHID + helper), rebind wizard
  gamepad.js          shared standard-gamepad mapping
  mp/                 multiplayer client (WebRTC)
  tracks/             Monza track + scenery data
  assets/             car meshes (GLB) + per-car configs
server/               Go WebRTC relay hub for multiplayer (no physics)
wheel-helper/         node-hid bridge for the G29 on macOS
tools/                replay harness, golden traces, physics oracles and tests
docs/                 adding a vehicle, tyre physics roadmap
```

## What the Godot version does differently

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

`godot/Sim.Tests/Reference` holds data recorded from this version by `record-reference.mjs`.

## Path to Steam

The game is plain static web tech, so the usual route is:

1. `make build` produces a static bundle in `dist/`.
2. Wrap `dist/` in a desktop shell, **Electron** or **Tauri** (Tauri gives a
   much smaller binary), to get a native `.exe` / `.app`.
3. Ship that build through Steamworks (optionally integrate the Steamworks SDK
   via `steamworks.js` for achievements, etc.).

[Vite]: https://vitejs.dev
[three.js]: https://threejs.org
