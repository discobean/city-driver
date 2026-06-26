// Pluggable terrain. The world under the car: a height field, a surface normal,
// and a friction multiplier, sampled per (x,y). FlatTerrain is the default no-op
// (height 0, normal up, mu 1), so terrain is byte-identical until a real surface
// is selected -- and the Vehicle skips all terrain work whenever `flat` is true.
// Same module+registry pattern as chassis / driveline / tyre.
//
//   sample(x, y) -> { height, normal:[nx,ny,nz], mu }
//   flat          true only for FlatTerrain (lets the Vehicle short-circuit)

const UP = [0, 0, 1];

class Terrain {
  sample() { return { height: 0, normal: UP, mu: 1 }; }
  get flat() { return false; }
  get name() { return ""; }
  get label() { return ""; }
}

// Perfectly flat tarmac -- the no-op default.
export class FlatTerrain extends Terrain {
  sample() { return { height: 0, normal: UP, mu: 1 }; }
  get flat() { return true; }
  get name() { return "flat"; }
  get label() { return "Flat"; }
}

// A constant grade (rise/run) along world direction `dir`. The plane is
// z = grade * (x*cos dir + y*sin dir); its normal tilts uphill, and gravity's
// in-plane component pulls the car downhill.
export class SlopeTerrain extends Terrain {
  constructor(grade = 0.15, dir = 0) {
    super();
    this.grade = grade;
    this.dx = Math.cos(dir);
    this.dy = Math.sin(dir);
    const nx = -grade * this.dx, ny = -grade * this.dy, nz = 1;
    const inv = 1 / Math.hypot(nx, ny, nz);
    this._normal = [nx * inv, ny * inv, nz * inv]; // constant over the plane
  }
  sample(x, y) {
    return { height: this.grade * (x * this.dx + y * this.dy), normal: this._normal, mu: 1 };
  }
  get name() { return "slope"; }
  get label() { return "Slope"; }
}

// A low-grip circular patch (ice) at the origin; tarmac elsewhere. Flat surface.
export class IcePatchTerrain extends Terrain {
  sample(x, y) {
    const mu = x * x + y * y < 30 * 30 ? 0.35 : 1; // 30 m radius ice patch
    return { height: 0, normal: UP, mu };
  }
  get name() { return "ice"; }
  get label() { return "Ice patch"; }
}

export const TERRAINS = [
  { name: "flat", label: "Flat", make: () => new FlatTerrain() },
  { name: "slope", label: "Slope", make: () => new SlopeTerrain() },
  { name: "ice", label: "Ice patch", make: () => new IcePatchTerrain() },
];

export function makeTerrain(name) {
  const e = TERRAINS.find((t) => t.name === name) || TERRAINS[0];
  return e.make();
}
