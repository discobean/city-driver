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
  // Drawable height features for the renderer (world coords), or null if the
  // surface has nothing to show (flat height field, or grip-only like ice).
  get visualBumps() { return null; }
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

// A row of smooth speed bumps (raised-cosine humps) laid AHEAD of a placement
// pose -- so selecting this terrain drops a set of bumps just in front of the car,
// in the direction it faces. Each bump varies height ONLY along the travel
// direction (a full-width ridge across the road), so both wheels of an axle meet
// it together: clean heave + pitch, no roll. The profile is C1-smooth (no vertical
// wall) precisely because the tyre is a point-follower on the height field -- a
// SHARP kerb edge is the deferred contact-geometry stage, not this. The four
// heights escalate (3/6/9/12 cm: gentle speed hump -> aggressive) so one drive-
// through shows how the quarter-car chassis responds as the input grows.
export class BumpsTerrain extends Terrain {
  constructor(pose = {}) {
    super();
    const ox = pose.x ?? 0, oy = pose.y ?? 0, h = pose.heading ?? 0;
    this.dx = Math.cos(h); this.dy = Math.sin(h); // unit travel direction
    this.halfLen = 0.9;   // hump half-length along travel (full length 1.8 m -- a speed HUMP)
    this.halfWidth = 6;   // full-width band across the road (+-6 m); the car never reaches the edge
    const lead = 14;      // first bump this far ahead of the pose (room to reach speed)
    const spacing = 9;    // gap between crests (the car settles between them)
    const heights = [0.03, 0.06, 0.09, 0.12];
    this.bumps = heights.map((H, i) => {
      const s = lead + i * spacing;
      return { cx: ox + s * this.dx, cy: oy + s * this.dy, H };
    });
  }
  sample(x, y) {
    let height = 0, gAlong = 0; // gAlong = dh/d(along)
    for (const b of this.bumps) {
      const along = (x - b.cx) * this.dx + (y - b.cy) * this.dy;
      const perp = -(x - b.cx) * this.dy + (y - b.cy) * this.dx;
      if (Math.abs(along) >= this.halfLen || Math.abs(perp) >= this.halfWidth) continue;
      const k = Math.PI / this.halfLen;
      height += (b.H / 2) * (1 + Math.cos(k * along));
      gAlong += -(b.H / 2) * k * Math.sin(k * along);
    }
    if (gAlong === 0) return { height, normal: UP, mu: 1 };
    // Height varies only along d, so dh/dx = gAlong*dx, dh/dy = gAlong*dy; the
    // surface normal is (-dh/dx, -dh/dy, 1) normalised (tilts to face up the slope).
    const nx = -gAlong * this.dx, ny = -gAlong * this.dy, nz = 1;
    const inv = 1 / Math.hypot(nx, ny, nz);
    return { height, normal: [nx * inv, ny * inv, nz * inv], mu: 1 };
  }
  // The strips to shade, in world coords (renderer turns crest height into brightness).
  get visualBumps() {
    return this.bumps.map((b) => ({
      cx: b.cx, cy: b.cy, H: b.H, dx: this.dx, dy: this.dy,
      halfLen: this.halfLen, halfWidth: this.halfWidth,
    }));
  }
  get name() { return "bumps"; }
  get label() { return "Speed bumps"; }
}

export const TERRAINS = [
  { name: "flat", label: "Flat", make: () => new FlatTerrain() },
  { name: "slope", label: "Slope", make: () => new SlopeTerrain() },
  { name: "ice", label: "Ice patch", make: () => new IcePatchTerrain() },
  { name: "bumps", label: "Speed bumps", make: (pose) => new BumpsTerrain(pose) },
];

// pose = { x, y, heading } places pose-relative terrain (the bumps) ahead of the
// car; terrains that are position-independent (flat/slope/ice) ignore it.
export function makeTerrain(name, pose) {
  const e = TERRAINS.find((t) => t.name === name) || TERRAINS[0];
  return e.make(pose);
}
