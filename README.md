# City Driver

A top-down city driving game (GTA 1 style), built with vanilla JavaScript +
HTML5 Canvas and bundled with [Vite]. Right now it's the **driving sandbox**:
a procedurally generated city you can freely drive around with reasonably
realistic car physics.

## Run it

```bash
npm install
npm run dev
```

Then open the URL Vite prints (usually http://localhost:5173).

## Controls

| Key            | Action               |
| -------------- | -------------------- |
| `W` / `↑`      | Accelerate           |
| `S` / `↓`      | Brake / reverse      |
| `A` `D` / `← →`| Steer                |
| `Space`        | Handbrake (drift)    |
| `R`            | Reset the car        |

## What's here

- **Realistic physics** (`src/vehicle.js`) — a slip-angle bicycle model with
  weight transfer and per-axle tire loads. The car understeers, oversteers,
  shifts weight under braking, and the handbrake breaks the rear loose for
  drifts. Simulated at a fixed 120 Hz timestep for stability.
- **Procedural city** (`src/city.js`) — a seeded grid of roads, intersections,
  buildings, and parks. Change `CITY.seed` / sizes in `src/config.js`.
- **Rendering** (`src/renderer.js`) — roads with lane markings and crosswalks,
  buildings with shadows and lit windows, trees, skid marks, a follow camera
  with speed-based zoom, a vignette, and a minimap.

## Project layout

```
index.html         entry; loads src/main.js as an ES module
src/
  main.js          game loop (fixed-step physics + render)
  config.js        tuning constants (city size, scale, timestep)
  vehicle.js       car physics
  city.js          procedural city generator
  camera.js        follow camera
  renderer.js      all drawing
  input.js         keyboard -> control values
  utils.js         math + seeded RNG
```

## Path to Steam

The game is plain static web tech, so the usual route is:

1. `npm run build` → produces a static bundle in `dist/`.
2. Wrap `dist/` in a desktop shell — **Electron** or **Tauri** (Tauri gives a
   much smaller binary) — to get a native `.exe` / `.app`.
3. Ship that build through Steamworks (optionally integrate the Steamworks SDK
   via `steamworks.js` for achievements, etc.).

[Vite]: https://vitejs.dev
