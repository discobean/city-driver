// Global tuning constants. World units are METERS; rendering multiplies by
// PX_PER_M.

export const PX_PER_M = 9;

// Fixed physics timestep (seconds). The sim runs at this rate regardless of the
// display refresh rate for stable, deterministic handling.
export const PHYSICS_DT = 1 / 120;

// Reference grid spacing on the ground (meters).
export const GRID = {
  minor: 5, // light grid lines
  major: 25, // emphasized every Nth line
};

// Oblique-projection slant for the pseudo-3D view: a point at world height z
// draws displaced by this many metres (per metre of height) toward the top-left
// of the SCREEN -- the fixed "camera slant" that lets a near-top-down view read
// height. Shared so there's one source of truth: the renderer uses it as the
// straight-down default, and the camera rotates/tilts it into the live view
// (see Camera._updateProjection). The shadow's "sun" falls the opposite way.
export const OBLIQUE_SKEW = { x: -0.32, y: -0.32 };
