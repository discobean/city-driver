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

// A LAUNCH RAMP laid ahead of the placement pose. Panel-derived geometry: the
// base transition is a circular arc sized by the design speed (R >= v^2/a_max,
// 2.5 g at 20 m/s -> 18 m -- a shorter base is a multi-g bump-stop strike that
// pitches the car into a front flip off the lip), then a straight face at a
// modest slope (0.14: launch pitch rate ~ slope*v/L must leave the car landing
// on its WHEELS at design speed), to H = 0.7 m. Past the lip the face drops at
// a steep FINITE 60% grade -- NOT a height step: at speed the tyres cannot
// track it (the launch is identical to a cliff) but crossed backwards at low
// speed it is just a steep climb, so there is no reachable step-UP detonation
// (a step up under a loaded wheel is a ~18x-mg physics bomb, probed).
export class RampTerrain extends Terrain {
  constructor(pose = {}) {
    super();
    const ox = pose.x ?? 0, oy = pose.y ?? 0, hdg = pose.heading ?? 0;
    this.dx = Math.cos(hdg); this.dy = Math.sin(hdg);
    this.halfWidth = 6;
    this.H = 0.7;        // lip height (m)
    this.slope = 0.14;   // face slope (launch angle ~8 deg)
    this.R = 18;         // base-arc radius (m) -- rated 20 m/s at 2.5 g
    this.lead = 14;      // flat approach before the base (m)
    const xArc = this.R * this.slope;              // arc length to reach the face slope
    const hArc = (xArc * xArc) / (2 * this.R);     // height gained by the arc
    const xFace = (this.H - hArc) / this.slope;    // straight face length
    this.sBase = this.lead;                        // arc starts here (along-track s)
    this.sFace = this.sBase + xArc;
    this.sLip = this.sFace + xFace;
    this.sBottom = this.sLip + this.H / 0.6;       // 60% down-face back to ground
    this.ox = ox; this.oy = oy;
  }
  _profile(s) {
    // height + slope along the travel axis (piecewise C1 up to the lip)
    if (s <= this.sBase || s >= this.sBottom) return [0, 0];
    if (s < this.sFace) {
      const x = s - this.sBase;
      return [(x * x) / (2 * this.R), x / this.R]; // parabolic ~ circular base arc
    }
    if (s < this.sLip) {
      const x = s - this.sFace;
      const hArc = ((this.sFace - this.sBase) ** 2) / (2 * this.R);
      return [hArc + this.slope * x, this.slope];
    }
    return [this.H - 0.6 * (s - this.sLip), -0.6]; // steep finite back face
  }
  sample(x, y) {
    const s = (x - this.ox) * this.dx + (y - this.oy) * this.dy;
    const perp = -(x - this.ox) * this.dy + (y - this.oy) * this.dx;
    if (Math.abs(perp) >= this.halfWidth) return { height: 0, normal: UP, mu: 1 };
    const [height, g] = this._profile(s);
    if (g === 0) return { height, normal: UP, mu: 1 };
    const nx = -g * this.dx, ny = -g * this.dy, nz = 1;
    const inv = 1 / Math.hypot(nx, ny, nz);
    return { height, normal: [nx * inv, ny * inv, nz * inv], mu: 1 };
  }
  // Rendered as sampled strips (reuses the bump renderer contract: a strip per
  // profile segment, crest brightness from height; the lip gets the yellow line).
  get visualBumps() {
    const strips = [];
    const step = 1.2;
    for (let s = this.sBase; s < this.sBottom; s += step) {
      const [h] = this._profile(s + step / 2);
      if (h <= 0.005) continue;
      strips.push({
        cx: this.ox + (s + step / 2) * this.dx, cy: this.oy + (s + step / 2) * this.dy,
        H: h, dx: this.dx, dy: this.dy, halfLen: step / 2 + 0.05, halfWidth: this.halfWidth,
      });
    }
    return strips;
  }
  get name() { return "ramp"; }
  get label() { return "Launch ramp"; }
}

export const TERRAINS = [
  { name: "flat", label: "Flat", make: () => new FlatTerrain() },
  { name: "slope", label: "Slope", make: () => new SlopeTerrain() },
  { name: "ice", label: "Ice patch", make: () => new IcePatchTerrain() },
  { name: "bumps", label: "Speed bumps", make: (pose) => new BumpsTerrain(pose) },
  { name: "ramp", label: "Launch ramp", make: (pose) => new RampTerrain(pose) },
];

// pose = { x, y, heading } places pose-relative terrain (the bumps) ahead of the
// car; terrains that are position-independent (flat/slope/ice) ignore it.
export function makeTerrain(name, pose) {
  const e = TERRAINS.find((t) => t.name === name) || TERRAINS[0];
  return e.make(pose);
}
