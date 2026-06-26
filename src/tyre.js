// Pluggable tyres. Same modular pattern as transmission / driveline / powerplant,
// but fitted PER AXLE -- the car has a front tyre and a rear tyre, each a Tyre
// instance you can pick a TYPE for (a preset bundle of grip + carcass) and set a
// DIAMETER on independently (a free axis). The vehicle's per-wheel force model
// reads `grip`/`cornering`/`relaxLat`/... straight off the relevant axle's tyre.
//
// Diameter isn't cosmetic: `radius` feeds the gearing (axle rad/s -> road speed),
// so a taller tyre is taller gearing -- higher top speed, lazier acceleration,
// and the speedo reads accordingly -- plus more rotating inertia.

import { clamp } from "./utils.js";

const BASE_RADIUS = 0.32; // m -- the reference radius the inertia is quoted at
const BASE_INERTIA = 1.8; // kg.m^2 per wheel at BASE_RADIUS (incl. driveline reflection)

// Tyre types: a preset bundle of the rubber's character. `sport` matches the old
// global defaults so the car feels identical until you change anything.
// `loadSens` is the LOAD SENSITIVITY: the fraction of grip lost per unit of
// relative overload (Fz/Fz_static - 1). Real rubber makes less grip-per-kg the
// harder you press it, and that concavity is what makes lateral load transfer
// (and its front/rear split) actually move the handling balance. Slicks are the
// most load-sensitive (peaky); off-road/all-terrain the least.
// `trail` is the base PNEUMATIC TRAIL (m): how far behind the contact centre the
// lateral force acts. It sets the self-aligning torque -- the wheel's tendency to
// steer back toward its travel (straight-line stability + self-straightening). It
// shrinks toward 0 as the tyre saturates, so the aligning torque (and steering
// feel) peaks before peak grip then collapses -- the "going light" cue.
export const TYRE_TYPES = [
  { name: "sport",   label: "Sport",    grip: 1.3,  lockGrip: 0.6,  cornering: 11, longitudinal: 18, relaxLat: 0.55, relaxLong: 0.35, damp: 3.0, loadSens: 0.15, trail: 0.032 },
  { name: "touring", label: "Touring",  grip: 1.1,  lockGrip: 0.65, cornering: 9,  longitudinal: 15, relaxLat: 0.65, relaxLong: 0.42, damp: 3.0, loadSens: 0.12, trail: 0.030 },
  { name: "slick",   label: "Slick",    grip: 1.6,  lockGrip: 0.5,  cornering: 15, longitudinal: 23, relaxLat: 0.42, relaxLong: 0.28, damp: 3.0, loadSens: 0.22, trail: 0.036 },
  { name: "drift",   label: "Drift",    grip: 0.95, lockGrip: 0.75, cornering: 9,  longitudinal: 14, relaxLat: 0.6,  relaxLong: 0.4,  damp: 2.5, loadSens: 0.10, trail: 0.030 },
  { name: "offroad", label: "Off-road", grip: 0.85, lockGrip: 0.7,  cornering: 7,  longitudinal: 11, relaxLat: 0.75, relaxLong: 0.5,  damp: 3.5, loadSens: 0.08, trail: 0.026 },
];

// The sliders a tyre presents to the tuning panel (they target the tyre instance,
// not the global config). Diameter is shown; radius is the stored value.
const TYRE_CONTROLS = [
  { key: "grip", label: "Grip (μ)", min: 0.6, max: 2.5, step: 0.05, fmt: (v) => v.toFixed(2) },
  { key: "cornering", label: "Cornering stiff.", min: 4, max: 20, step: 0.5, fmt: (v) => v.toFixed(1) },
  { key: "longitudinal", label: "Long. stiff.", min: 6, max: 30, step: 0.5, fmt: (v) => v.toFixed(1) },
  { key: "lockGrip", label: "Handbrake grip", min: 0.2, max: 1.0, step: 0.05, fmt: (v) => v.toFixed(2) },
  { key: "loadSens", label: "Load sens.", min: 0, max: 0.4, step: 0.01, fmt: (v) => v.toFixed(2) },
  { key: "ratedLoad", label: "Rated load", min: 1500, max: 7000, step: 100, fmt: (v) => `${Math.round(v)} N` },
  { key: "trail", label: "Pneumatic trail", min: 0, max: 0.08, step: 0.005, fmt: (v) => `${(v * 100).toFixed(1)} cm` },
  { key: "camberStiff", label: "Camber stiff.", min: 0, max: 5, step: 0.1, fmt: (v) => (v === 0 ? "off" : v.toFixed(1)) },
  { key: "camberGain", label: "Camber gain", min: 0, max: 1.2, step: 0.05, fmt: (v) => v.toFixed(2) },
  { key: "staticCamber", label: "Static camber", min: -0.06, max: 0.06, step: 0.005, fmt: (v) => `${(v * 57.3).toFixed(1)}°` },
  { key: "camberGripGain", label: "Camber grip", min: 0, max: 5, step: 0.1, fmt: (v) => v.toFixed(1) },
  { key: "muLongScale", label: "Long grip ×", min: 0.7, max: 1.3, step: 0.01, fmt: (v) => v.toFixed(2) },
  { key: "muLatScale", label: "Lat grip ×", min: 0.7, max: 1.3, step: 0.01, fmt: (v) => v.toFixed(2) },
  { key: "peakSlipLoadGain", label: "Peak-slip load gain", min: 0, max: 0.6, step: 0.05, fmt: (v) => (v === 0 ? "off" : v.toFixed(2)) },
  { key: "radius", label: "Diameter", min: 0.26, max: 0.42, step: 0.005, fmt: (v) => `${Math.round(v * 200)} cm` },
];

export class Tyre {
  constructor(typeName = "sport", radius = BASE_RADIUS) {
    this.applyType(typeName);
    this.radius = radius;
    // Rated load (N): the vertical load this tyre's grip (mu) is quoted at. Load
    // sensitivity is measured RELATIVE to it. A tyre property -- independent of
    // the car's CG -- so the Vehicle seeds it per corner at build time, after
    // which it stays put (changing mass/CG no longer silently re-references grip).
    this.ratedLoad = 3500;
    // Camber: a leaned wheel makes a sideways "camber thrust". camberStiff is the
    // thrust per radian of camber (x load); 0 = OFF (default, byte-identical). Body
    // roll tilts the wheel by camberGain*roll; staticCamber is a constant alignment
    // lean (rad). Per-corner setup values, independent of the compound.
    this.camberStiff = 0;
    this.camberGain = 0.8;
    this.staticCamber = 0;
    this.camberGripGain = 2.0; // how much INTO-turn camber widens the lateral grip ceiling
    // Friction-envelope shape. muLongScale / muLatScale turn the friction CIRCLE
    // into an ellipse (e.g. 1.1 / 0.95 = more longitudinal than lateral grip).
    // peakSlipLoadGain grows the slip-at-peak with load (real tyres need more slip
    // to reach peak when heavily loaded). All defaults (1, 1, 0) reproduce the
    // isotropic, load-independent circle exactly.
    this.muLongScale = 1;
    this.muLatScale = 1;
    this.peakSlipLoadGain = 0;
  }

  // Apply a type preset -- sets the rubber character but LEAVES the radius alone
  // (diameter is a free axis, independent of the compound).
  applyType(name) {
    const t = TYRE_TYPES.find((x) => x.name === name) || TYRE_TYPES[0];
    this.type = t.name;
    this.grip = t.grip;
    this.lockGrip = t.lockGrip;
    this.cornering = t.cornering;
    this.longitudinal = t.longitudinal;
    this.relaxLat = t.relaxLat;
    this.relaxLong = t.relaxLong;
    this.damp = t.damp;
    this.loadSens = t.loadSens;
    this.trail = t.trail;
  }

  // Rotating inertia grows with size (~ m r^2). Bigger tyre = lazier to spin up.
  get inertia() {
    const k = this.radius / BASE_RADIUS;
    return BASE_INERTIA * k * k;
  }

  // Effective grip at a given vertical load. `grip` is the μ at the tyre's RATED
  // load; load sensitivity bends μ down as the tyre is pressed harder than that
  // and up as it goes light -- a linear falloff, floored/capped so μ stays sane
  // at extreme load. This concavity is the mechanism behind weight-transfer
  // handling: an overloaded outer tyre can't repay the grip its lightened inner
  // partner lost, so an axle (or the car) that piles on transfer makes less total
  // grip. Referencing the RATED load (a tyre constant) rather than the live
  // static corner load decouples this from where the CG sits.
  gripAt(load) {
    if (!(this.ratedLoad > 0)) return this.grip;
    const rel = load / this.ratedLoad - 1; // 0 at the rated load
    return this.grip * clamp(1 - this.loadSens * rel, 0.35, 1.6);
  }

  get controls() { return TYRE_CONTROLS; }

  // Persist / restore the full tuned state (type + any slider overrides + size).
  serialize() {
    return {
      type: this.type, radius: this.radius, grip: this.grip, lockGrip: this.lockGrip,
      cornering: this.cornering, longitudinal: this.longitudinal,
      relaxLat: this.relaxLat, relaxLong: this.relaxLong, damp: this.damp,
      loadSens: this.loadSens, trail: this.trail, ratedLoad: this.ratedLoad,
      camberStiff: this.camberStiff, camberGain: this.camberGain, staticCamber: this.staticCamber,
      camberGripGain: this.camberGripGain,
      muLongScale: this.muLongScale, muLatScale: this.muLatScale, peakSlipLoadGain: this.peakSlipLoadGain,
    };
  }
  restore(o) {
    if (!o) return;
    if (o.type) this.applyType(o.type);
    for (const k of ["radius", "grip", "lockGrip", "cornering", "longitudinal", "relaxLat", "relaxLong", "damp", "loadSens", "trail", "ratedLoad", "camberStiff", "camberGain", "staticCamber", "camberGripGain", "muLongScale", "muLatScale", "peakSlipLoadGain"]) {
      if (typeof o[k] === "number") this[k] = o[k];
    }
  }
}

export function makeTyre(typeName, radius) {
  return new Tyre(typeName, radius);
}
