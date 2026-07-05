// Global tuning constants. World units are METERS; rendering multiplies by
// PX_PER_M.

export const PX_PER_M = 9;

// Fixed physics timestep (seconds). The sim runs at this rate regardless of the
// display refresh rate for stable, deterministic handling.
export const PHYSICS_DT = 1 / 120;
