// Data-driven vehicle layout. A declarative VehicleSpec (axles + dimensions)
// compiles to an immutable VehicleLayout: a flat list of wheels with body-frame
// positions and per-wheel roles. The physics and renderer iterate this list
// instead of hard-coding 4 wheels / 2 axles, so other vehicle types (3+ axles,
// longer, wider) drop in by adding a spec -- same module+registry pattern as
// chassis / driveline / tyre. PURE DATA: no physics here.
//
// The car's geometry still lives in the global config (cgToFrontAxle /
// cgToRearAxle / trackWidth), so the existing tuning sliders keep mutating the
// same numbers; the spec just reads them. Wheel order is axles front->rear, then
// left(+y) then right(-y) -- so the 2-axle car compiles to EXACTLY
// 0=FL, 1=FR, 2=RL, 3=RR, reproducing the old hard-coded positions bit-for-bit.

// The default car as a 2-axle spec, built from the live config.
export function carSpec(cfg) {
  return {
    id: "car",
    label: "Car",
    trackWidth: cfg.trackWidth,
    axles: [
      { name: "front", x: cfg.cgToFrontAxle, steer: true, ebrake: false, tyre: "sport", radius: 0.32 },
      { name: "rear", x: -cfg.cgToRearAxle, steer: false, ebrake: true, tyre: "sport", radius: 0.32 },
    ],
  };
}

// Compile a spec into the immutable layout the Vehicle/renderer consume.
export function compileLayout(spec) {
  const wheels = [];
  const axles = [];
  for (let a = 0; a < spec.axles.length; a++) {
    const ax = spec.axles[a];
    const wheelIndices = [];
    for (const side of [+1, -1]) { // +1 = left, -1 = right
      const index = wheels.length;
      wheelIndices.push(index);
      wheels.push({
        index,
        axle: a,
        axleName: ax.name,
        side, // +1 left, -1 right
        pos: [ax.x, side * (spec.trackWidth / 2)], // body frame: [forward, left]
        steer: ax.steer,
        ebrake: ax.ebrake,
        radius: ax.radius,
        tyre: ax.tyre,
      });
    }
    axles.push({ name: ax.name, x: ax.x, wheelIndices, steer: ax.steer, ebrake: ax.ebrake, driven: false });
  }
  const front = axles[0];
  const rear = axles[axles.length - 1];
  return {
    spec,
    wheels,
    axles,
    wheelCount: wheels.length,
    axleCount: axles.length,
    front,
    rear,
    wheelBase: front.x - rear.x,
  };
}

// Available vehicle types for the UI / future plug-in. (Only the car until the
// compliant-chassis step makes >2-axle static loads physically determinate.)
export const VEHICLE_SPECS = [
  { name: "car", label: "Car", make: (cfg) => carSpec(cfg) },
];

export function makeSpec(name, cfg) {
  const e = VEHICLE_SPECS.find((s) => s.name === name) || VEHICLE_SPECS[0];
  return e.make(cfg);
}
