// Records reference data from the original JavaScript physics (../../../src) for the C# port.
//   node record-reference.mjs
// The source tree is only read. vehicle.js is loaded through a temporary copy with two changes:
//   1. the speed-sensitive steering assist is removed, because the port has no driver assists;
//   2. the gearbox reads the car's current speed instead of a value one substep old.
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(HERE, "../../../src");
const load = (f) => import(pathToFileURL(join(SRC, f)).href);

const temp = mkdtempSync(join(tmpdir(), "city-driver-ref-"));
let source = readFileSync(join(SRC, "vehicle.js"), "utf8");
const patch = (from, to) => {
  if (source.split(from).length !== 2) throw new Error(`expected exactly one: ${from}`);
  source = source.replace(from, to);
};
patch("clamp(1 - this.speed / STEER_VREF, STEER_FLOOR, 1)", "1");
patch("vLong: this.localVx,", "vLong: Math.cos(this.heading) * this.vx + Math.sin(this.heading) * this.vy,");
source = source.replace(/from "\.\/([\w.-]+)"/g, (_, f) => `from "${pathToFileURL(join(SRC, f)).href}"`);
writeFileSync(join(temp, "vehicle.mjs"), source);
const { Vehicle } = await import(pathToFileURL(join(temp, "vehicle.mjs")).href);
rmSync(temp, { recursive: true });

const { applyPreset } = await load("presets.js");
const { Tyre } = await load("tyre.js");
const { solveAxle } = await load("driveline.js");
const { CombustionEngine } = await load("powerplant.js");

const DT = 1 / 120, EVERY = 10; // keep every tenth tick
const mustang = () => {
  const v = new Vehicle(0, 0, 0);
  applyPreset("mustang_gt", v, "slushbox");
  v.cfg.tcAmount = v.cfg.absAmount = v.cfg.escAmount = v.cfg.gyroAmount = 0;
  v.reset(0, 0, 0); // otherwise the engine keeps the default car's idle speed
  return v;
};

// Each scenario is a list of [frames, throttle, brake, steer, handbrake, shiftUp, shiftDown].
const scenarios = {
  drive: { script: [[200, 1, 0, 0, 0], [80, 0, 1, 0, 0], [120, 0.55, 0, 0.6, 0], [120, 0.55, 0, -0.6, 0], [80, 0.4, 0, 0.5, 1]] },
  cruise: { script: [[180, 1, 0, 0, 0], [400, 0.25, 0, 0, 0], [120, 0, 0, 0, 0], [200, 0.7, 0, 0.05, 0]] },
  topgear: { script: [[2400, 1, 0, 0, 0], [240, 0, 0, 0, 0], [240, 0, 0.3, 0, 0]] },
  idle: { script: [[320, 0, 0, 0, 0], [120, 0, 1, 0, 0], [280, 1, 0, 0, 0]] },
  reverse: { script: [[1, 0, 1, 0, 0, 0, 1], [3, 0, 1, 0, 0], [1, 0, 1, 0, 0, 0, 1], [3, 0, 1, 0, 0], [300, 0.5, 0, 0.3, 0], [120, 0, 1, 0, 0]] },
  slope: { terrain: "slope", script: [[120, 0, 1, 0, 0], [240, 0.8, 0, 0.1, 0], [120, 0, 0.6, 0, 0]] },
  drop: { drop: 0.5, script: [[240, 0, 0, 0, 0]] },
};

const wheelFields = ["load", "omega", "slipAngle", "slipRatio", "fLong", "fLat", "mAlign", "loadedRadius", "effectiveRadius", "slidePower"];
const traces = {};
for (const [name, sc] of Object.entries(scenarios)) {
  const v = mustang();
  if (sc.terrain) v.setTerrain(sc.terrain);
  if (sc.drop) { v.chassis._reseat = false; v.chassis.z += sc.drop; v.chassis.zw.fill(sc.drop); }
  const frames = [];
  let tick = 0;
  for (const [n, throttle, brake, steer, ebrake, up = 0, down = 0] of sc.script) {
    const steerDeg = steer * ((v.cfg.maxSteer * 180) / Math.PI) * v.cfg.steeringRatio;
    for (let k = 0; k < n; k++) {
      v.update(DT, { throttle, brake, steer, steerDeg, ebrake, clutch: 0, shiftUp: !!up, shiftDown: !!down });
      const row = [v.x, v.y, v.heading, v.vx, v.vy, v.yawRate, v.engineOmega, v.gearIndex, v.chassis.z, v.chassis.phi, v.chassis.theta];
      for (const w of v.wheels) for (const f of wheelFields) row.push(w[f] ?? 0);
      if (!row.every(Number.isFinite)) throw new Error(`non-finite value in ${name} tick ${tick}`);
      if (tick++ % EVERY === 0) frames.push(row.map((x) => +x.toPrecision(8)));
    }
  }
  traces[name] = { terrain: sc.terrain ?? "flat", drop: sc.drop ?? 0, script: sc.script, frames };
}
writeFileSync(join(HERE, "vehicle-traces.json"), JSON.stringify({
  every: EVERY, bodyFields: ["x", "y", "heading", "vx", "vy", "yawRate", "engineOmega", "gearIndex", "heave", "roll", "pitch"], wheelFields, traces }));

// ---- component vectors ----
const tyres = [];
for (const [type, size] of [["sport", "255/40R19 98"], ["sport", "275/40R19 104"], ["touring", "205/55R16"], ["slick", "245/35R19 96"], ["drift", "225/45R17 94"], ["offroad", "265/70R17 115"]]) {
  const t = new Tyre(type); t.applySize(size);
  const points = [];
  for (const loadN of [50, 1500, 4000, 7000, 14000]) for (const camber of [0, 0.03, -0.08]) {
    const g = t.radiusGeometry(loadN), b = t.brushResponse(loadN, g);
    const s = t.normalStrips({ load: loadN, patch: b.patch, camber });
    points.push({ load: loadN, camber, out: [t.verticalDeflection(loadN), g.staticLoadedRadius, g.effectiveRollingRadius, b.patch.length, b.patch.width,
      b.pneumaticTrail, b.longitudinal, b.lateral, b.longitudinalPeak, b.lateralPeak, b.relaxationLongitudinal, b.relaxationLateral,
      t.capacityAt(loadN), t.verticalRate(loadN, { secant: true }), t.camberCapacityRatio(loadN, camber, b.patch), t.camberSlip(loadN, camber, g.effectiveRollingRadius, b.patch),
      ...s.strips.map((q) => q.load)] });
  }
  const curve = [0, 0.1, 0.5, 0.9, 1, 1.3, 2, 5, 1e9].map((rho) => { const r = t.curve.response(rho); return [rho, r.force, r.trailScale]; });
  tyres.push({ type, size, inertia: t.inertia, ratedLoad: t.ratedLoad, radius: t.radius, rimRadius: t.rimRadius, crownRatio: t.treadCrownRatio, belt: t.beltBendingRate, sidewall: t.sidewallRate, points, curve });
}
const axles = [];
let seed = 7; const rnd = (lo, hi) => { seed = (seed * 48271) % 2147483647; return lo + (hi - lo) * (seed / 2147483647); };
for (let i = 0; i < 300; i++) {
  const a = [rnd(-120, 120), rnd(-120, 120), rnd(0.8, 2.5), rnd(0.8, 2.5), i % 3 ? rnd(0, 40) : 0, rnd(-2500, 5000), rnd(-2000, 2000), rnd(-2000, 2000), i % 4 ? rnd(0, 1) : 0, i % 5 ? rnd(0, 300) : 0, i % 2 ? rnd(0, 3000) : 0, i % 2 ? rnd(0, 3000) : 0, 1 / 480];
  axles.push({ in: a, out: solveAxle(...a) });
}
const e = new CombustionEngine(mustang().cfg);
const curve = []; for (let rpm = 500; rpm <= 7500; rpm += 125) { const c = e.dynoCurve(); let k = 0; while (k < c.length - 2 && rpm > c[k + 1][0]) k++; const [r0, t0] = c[k], [r1, t1] = c[k + 1]; curve.push([rpm, t0 + (t1 - t0) * Math.min(1, Math.max(0, (rpm - r0) / (r1 - r0)))]); }
writeFileSync(join(HERE, "component-vectors.json"), JSON.stringify({ tyres, axles, torqueCurve: curve }));
for (const [n, t] of Object.entries(traces)) { const l = t.frames.at(-1); console.log(n.padEnd(8), t.frames.length, "x", l[0].toFixed(2), "v", Math.hypot(l[3], l[4]).toFixed(2), "rpm", (l[6] * 9.5493).toFixed(0), "gear", l[7] + 1); }
