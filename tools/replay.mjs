// Replay-trace golden oracle. Drives a fresh Vehicle through a FIXED input
// sequence that exercises every physics seam (launch + wheelspin, hard brake to
// stop, left corner, right corner, handbrake flick) and dumps the full state
// trace. The integrator is deterministic (fixed 1/120 step, 4 substeps, no
// Math.random / Date), so the trace reproduces itself bit-for-bit -- that is what
// makes it a byte-identity oracle for refactors.
//
//   node tools/replay.mjs           write any missing golden, else compare (===)
//   node tools/replay.mjs --write   force re-baseline ALL scenarios (INTENTIONAL change)
//   node tools/replay.mjs --check   run physics invariants only (no golden I/O)
//
// The DEFAULT scenario is the primary gate -> golden.json. The goldens are a DETERMINISTIC byte
// oracle (the current implementation reproduces them exactly); they are RE-BASELINED on an intended
// physics change (last: the Stage 12 belt/sidewall tyre law), not frozen since the project's start.
// The other scenarios cover the high-risk paths the default trace never touches --
// the compliant 6-DOF chassis (wheel-lift), slope + ice terrain, and the FWD / AWD
// drivelines -- each with its own golden file. On TOP of byte-identity, every run
// checks physics invariants (finite, non-negative, bounded loads; sane vertical
// sum) that hold for ANY correct run, so a blow-up on a never-baselined path fails
// loudly instead of being silently written into a golden.
//
// Comparison is strict string equality on round-trip-exact JSON (a single-ULP drift
// shows up). On mismatch it prints the first differing frame/field. Exit 1 on FAIL.

import { Vehicle } from "../src/vehicle.js";
import { PHYSICS_DT } from "../src/config.js";
import { applyPreset, lintPreset, PRESETS, ARCHIVED_PRESETS } from "../src/presets.js";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const DIR = dirname(fileURLToPath(import.meta.url));
const FRAMES = 600;
const GRAVITY = 9.81;

const C = (o = {}) => ({ throttle: 0, brake: 0, steer: 0, ebrake: false, clutch: false, shiftUp: false, shiftDown: false, ...o });

// Fixed control script -- a pure function of the frame index. Each phase drives a
// distinct regime so the trace covers longitudinal slip, lockup, lateral slip,
// weight transfer / chassis roll, and rear grip loss.
function controlsAt(f) {
  if (f < 200) return C({ throttle: 1 });                  // launch + wheelspin, auto-upshifts
  if (f < 280) return C({ brake: 1 });                     // hard brake to a stop
  if (f < 400) return C({ throttle: 0.55, steer: 0.6 });   // left corner
  if (f < 520) return C({ throttle: 0.55, steer: -0.6 });  // right corner (transition)
  return C({ throttle: 0.4, steer: 0.5, ebrake: true });   // handbrake flick / drift
}

// Slush-box script. The generic script's 1.67 s of WOT never reaches cruise, so it would never
// close the lock-up clutch or even upshift a slush box. This one: launch (converter torque
// multiplication) -> climb the gears (engine-rpm upshift) -> settle to a steady cruise (the
// converter catches up, SR->1, the lock-up clutch RIGIDLY engages) -> lift off (free-wheeling
// coast, lock-up releases) -> re-accelerate into a bend. It bakes every converter/lock-up path.
function slushScript(f) {
  if (f < 180) return C({ throttle: 1 });           // launch + upshift (converter multiply -> engine-rpm shift)
  if (f < 470) return C({ throttle: 0.25 });        // cruise -> converter catches the engine, LOCK-UP closes rigidly
  if (f < 520) return C({});                         // lift off -> free-wheeling coast, lock-up releases
  return C({ throttle: 0.7, steer: 0.3 });           // re-accelerate into a bend
}

// Heavy converter vehicle (the bus) sitting IN GEAR AT IDLE, then pulling away. Guards the converter
// idle-stall regression: a fluid coupling loads the engine at a standstill but must NEVER stall it (the
// idle controller holds idle and the car creeps). The shared script never fully stops, so this is the
// only trace that bakes a sustained idle -- a stalled engine would coast, not creep, and diverge here.
function slushIdleScript(f) {
  if (f < 320) return C({});            // sit at idle in D: must not stall; should creep forward
  return C({ throttle: 1 });           // then floor it and pull away cleanly
}

// Heavy converter vehicle SHIFTED into reverse (two down-detents D->N->R at a standstill), then throttle
// to back up. Guards the reverse runaway: a short reverse gear must NOT pump itself past redline -- the
// converter slips, capping the engine and the speed.
function slushReverseScript(f) {
  if (f === 0 || f === 4) return C({ shiftDown: true }); // step the gate D->N->R (fresh edges, released between)
  if (f < 8) return C();                                  // settle in R
  return C({ throttle: 1 });                              // gas backs it up (converter caps engine + speed)
}

// DCT script. Bakes every dual-clutch path: idle creep in gear (must not stall) -> WOT launch with
// auto-upshift CROSSOVERS (two clutches handing off, no torque gap) -> ease off -> a single paddle-DOWN
// (drops AUTO -> SPORT and runs a downshift crossover) -> power into a bend (sport holds the gear). Shift
// points are dropped (like the slush scenario) so the long-geared reference car climbs through several
// gears inside the 5 s window instead of redlining 1st.
function dctScript(f) {
  if (f < 60) return C({});                                       // idle in gear: creep, must not stall
  if (f < 280) return C({ throttle: 1 });                         // launch + auto-upshift crossovers
  if (f < 340) return C({ throttle: 0.15 });                      // ease off toward a settled cruise
  if (f === 340) return C({ throttle: 0.4, shiftDown: true });    // paddle DOWN -> SPORT + downshift crossover
  if (f < 470) return C({ throttle: 0.6, steer: 0.4 });           // power into a bend (sport holds the gear)
  return C({ throttle: 0.6, steer: -0.4 });                       // transition
}

// Each scenario applies a setup to a fresh Vehicle, then runs its script (the generic one by default).
const SCENARIOS = [
  { name: "default",   file: "golden.json",           setup: () => {} },
  { name: "compliant", file: "golden-compliant.json", setup: (v) => v.setChassis("compliant") },
  // The compliant chassis became the DEFAULT, so the sprung + rigid load models lost
  // all coverage from the default-scenario traces. Pin each explicitly -- refactors
  // to the shared chassis algebra (transferScalars / buildLoads) stay golden-gated.
  { name: "sprung",    file: "golden-sprung.json",    setup: (v) => v.setChassis("sprung") },
  { name: "rigid",     file: "golden-rigid.json",     setup: (v) => v.setChassis("rigid") },
  // Hard landing: slam the 6-DOF body down so the suspension drives ~4.5 cm into the progressive
  // BUMP-STOP, then drives the normal script. Guards that the bump-stop stays smooth + stable + bounded
  // (no discontinuous re-contact spike) -- the regime the normal scenarios never reach. (2.2 m/s keeps
  // the total load inside the vertical-equilibrium invariant; deeper slams are stable but legitimately
  // exceed it -- a hard landing IS several g.)
  { name: "landing",   file: "golden-landing.json",    setup: (v) => { v.setChassis("compliant"); v.chassis.vz = -2.2; } },
  { name: "slope",     file: "golden-slope.json",     setup: (v) => v.setTerrain("slope") },
  { name: "ice",       file: "golden-ice.json",       setup: (v) => v.setTerrain("ice") },
  // Quarter-car (7-DOF ride) chassis: unsprung mass + vertical tyre spring per corner.
  { name: "quarter",   file: "golden-quarter.json",   setup: (v) => v.setChassis("quarter") },
  // Hard landing on the quarter chassis: body AND wheels slammed down together (a real
  // drop arrives as one falling assembly), driving the suspension into the bump-stop's
  // linear (solid-rate) range -- the deep-penetration path the normal script never hits.
  { name: "quarter_landing", file: "golden-quarter-landing.json", setup: (v) => {
      v.setChassis("quarter"); v.chassis.vz = -2.2; v.chassis.vzw.fill(-2.2); } },
  // Slope on the quarter chassis: exercises the road-height feed AND the road-rate
  // (zrDot) finite-difference path in the tyre damper -- no other scenario touches it.
  { name: "quarter_slope", file: "golden-quarter-slope.json", setup: (v) => {
      v.setChassis("quarter"); v.setTerrain("slope"); } },
  // Speed bumps on the quarter chassis: the launch phase drives straight over the
  // row of escalating humps -- bakes the whole bump chain (terrain.sample -> per-
  // corner roadZ -> tyre-load spike + wheel-lift) into a byte-identical trace.
  { name: "quarter_bumps", file: "golden-quarter-bumps.json", setup: (v) => {
      v.setChassis("quarter"); v.setTerrain("bumps"); } },
  // The launch ramp: the WOT launch phase reaches the ramp at ~14 m/s and hops it
  // -- bakes launch, flight (rolling-resistance-free coast, spin conservation)
  // and the wheel landing into a byte-identical trace. The precise 20 m/s
  // canonical gates live in tools/jump-test.mjs.
  { name: "quarter_ramp", file: "golden-quarter-ramp.json", setup: (v) => {
      v.setChassis("quarter"); v.setTerrain("ramp"); } },
  // The bus on the quarter chassis, sitting at idle then pulling away: the heavy-preset
  // path (300 kg corners, 1.8 MN/m tyres -- where an explicit damper would diverge) plus
  // the idle/creep drive cycle on the new load model.
  { name: "quarter_bus", file: "golden-quarter-bus.json", setup: (v) => {
      applyPreset("volvo_bus", v); v.setChassis("quarter"); }, script: slushIdleScript },
  { name: "fwd",       file: "golden-fwd.json",        setup: (v) => v.setLayout("FWD") },
  { name: "awd",       file: "golden-awd.json",        setup: (v) => v.setLayout("AWD") },
  // Aids ON: the cornering + handbrake phases provoke ESC (and TC/ABS), so the
  // electronics path -- nothing else exercises it -- is itself golden-gated.
  { name: "esc",       file: "golden-esc.json",        setup: (v) => { v.cfg.tcAmount = 0.6; v.cfg.absAmount = 0.6; v.cfg.escAmount = 0.6; } },
  // EV driveline: electric motor + single-speed reduction box. Bakes the rigid
  // clutchless single-ratio path (motor torque from a standstill, regen off-throttle)
  // -- nothing else exercises the reduction gearbox.
  { name: "ev",        file: "golden-ev.json",         setup: (v) => { v.setPowerplant("motor"); v.setGearbox("reduction"); } },
  // Slush box: the default car on the torque-converter automatic. Bakes the converter path
  // (fluid coupling, torque multiplication at launch, creep, lock-up, free-wheeling coast).
  // Shift points dropped so the (long-geared reference) car climbs into a cruise gear within the
  // 5 s window -- otherwise it would redline 1st the whole script and never exercise the lock-up.
  { name: "slush",     file: "golden-slush.json",      setup: (v) => { v.setGearbox("slushbox"); v.cfg.upshiftRpm = 3500; v.cfg.downshiftRpm = 1500; }, script: slushScript },
  // DCT: the default car on the dual-clutch box. Bakes the two-clutch crossover (gap-less shift,
  // emergent rev-match), the AUTO/SPORT mode switch on a paddle, and the idle creep. Shift points
  // dropped so it climbs gears within the window (like the slush scenario).
  { name: "dct",       file: "golden-dct.json",        setup: (v) => { v.setGearbox("dct"); v.cfg.upshiftRpm = 3500; v.cfg.downshiftRpm = 1500; }, script: dctScript },
  // Vehicle PRESETS: each locks one real car's full dimension + inertia + drivetrain
  // package. The auto/EV boxes (model3/r8/veyron/g63/bus) drive the script; the manual
  // boxes (golf/fiat) start in neutral, so their trace mainly locks the dimension ->
  // static-load mapping (mass, wheelbase, balance, per-axle track). All deterministic.
  { name: "p_model3", file: "golden-p-model3.json",   setup: (v) => applyPreset("model3", v) },
  { name: "p_r8",     file: "golden-p-r8.json",       setup: (v) => applyPreset("r8", v) },
  { name: "p_veyron", file: "golden-p-veyron.json",   setup: (v) => applyPreset("veyron", v) },
  { name: "p_golf",   file: "golden-p-golf.json",     setup: (v) => applyPreset("golf_gti", v) },
  { name: "p_fiat",   file: "golden-p-fiat.json",     setup: (v) => applyPreset("fiat126", v) },
  { name: "p_g63",    file: "golden-p-g63.json",      setup: (v) => applyPreset("g63", v) },
  { name: "p_bus",    file: "golden-p-bus.json",      setup: (v) => applyPreset("volvo_bus", v) },
  { name: "p_rx7",    file: "golden-p-rx7.json",      setup: (v) => applyPreset("rx7_fd", v) },
  { name: "p_911",    file: "golden-p-911.json",      setup: (v) => applyPreset("carrera_s_997", v) },
  { name: "p_mustang", file: "golden-p-mustang.json", setup: (v) => applyPreset("mustang_gt_s550", v) },
  { name: "p_gtr",    file: "golden-p-gtr.json",     setup: (v) => applyPreset("gtr_r35", v) },
  { name: "slush_idle", file: "golden-slush-idle.json", setup: (v) => applyPreset("volvo_bus", v), script: slushIdleScript },
  { name: "slush_reverse", file: "golden-slush-reverse.json", setup: (v) => applyPreset("volvo_bus", v), script: slushReverseScript },
];

// The scripts express steering as a fraction of lock (-1..1); the vehicle now takes a steering-WHEEL
// angle in degrees. Convert at the boundary exactly as a gamepad does (frac * car full-lock degrees) so
// the commanded road-wheel angle -- and thus the whole trace -- is byte-identical to the -1..1 era.
const withSteerDeg = (v, c) => ({ ...c, steerDeg: (c.steer ?? 0) * ((v.cfg.maxSteer * 180) / Math.PI) * v.cfg.steeringRatio });

function runTrace(setup, script = controlsAt) {
  const v = new Vehicle(0, 0, 0);
  setup(v);
  const trace = [];
  for (let f = 0; f < FRAMES; f++) {
    v.update(PHYSICS_DT, withSteerDeg(v, script(f)));
    // body state + every wheel's [load, omega, slipAngle, slipRatio]
    const wheels = v.wheels.map((w) => [w.load, w.omega, w.slipAngle, w.slipRatio]);
    trace.push([v.x, v.y, v.heading, v.yawRate, wheels]);
  }
  return { trace, mass: v.cfg.mass };
}

// Refuse to bake a non-finite value into a golden -- that would mean HEAD is broken.
function firstNonFinite(trace) {
  for (let f = 0; f < trace.length; f++) {
    for (let k = 0; k < 4; k++) if (!Number.isFinite(trace[f][k])) return `frame ${f} body[${k}]`;
    const ws = trace[f][4];
    for (let i = 0; i < ws.length; i++) for (let k = 0; k < 4; k++)
      if (!Number.isFinite(ws[i][k])) return `frame ${f} wheel ${i}[${k}]`;
  }
  return null;
}

// Physics invariants -- true for ANY correct run, baseline or not. Catch NaN, a load
// that went negative or exploded, or vertical equilibrium gone wild. Looser than
// byte-identity (transients legitimately move the sum), but they fail on a genuine
// blow-up the way a never-baselined golden can't.
function checkInvariants(trace, mass) {
  const mg = mass * GRAVITY;
  for (let f = 0; f < trace.length; f++) {
    const ws = trace[f][4];
    let sum = 0;
    for (let i = 0; i < ws.length; i++) {
      const load = ws[i][0];
      if (!Number.isFinite(load)) return `frame ${f} wheel ${i} load non-finite`;
      if (load < -1e-6) return `frame ${f} wheel ${i} load negative (${load.toFixed(1)})`;
      if (load > 20 * mg) return `frame ${f} wheel ${i} load exploded (${load.toFixed(0)} N)`;
      sum += load;
    }
    if (sum > 6 * mg) return `frame ${f} total vertical load ${sum.toFixed(0)} >> mg ${mg.toFixed(0)}`;
  }
  return null;
}

// First differing frame/field, for a useful FAIL message.
const bodyLabel = ["x", "y", "heading", "yawRate"];
const wheelLabel = ["load", "omega", "slipAngle", "slipRatio"];
function firstDiff(g, trace) {
  if (g.length !== trace.length) return `frame count ${trace.length} vs golden ${g.length}`;
  for (let f = 0; f < trace.length; f++) {
    for (let k = 0; k < 4; k++)
      if (g[f][k] !== trace[f][k]) return `frame ${f} body.${bodyLabel[k]}: golden=${g[f][k]} actual=${trace[f][k]}`;
    const gw = g[f][4], tw = trace[f][4];
    if (gw.length !== tw.length) return `frame ${f} wheel count ${tw.length} vs golden ${gw.length}`;
    for (let i = 0; i < gw.length; i++) for (let k = 0; k < 4; k++)
      if (gw[i][k] !== tw[i][k]) return `frame ${f} wheel ${i} ${wheelLabel[k]}: golden=${gw[i][k]} actual=${tw[i][k]}`;
  }
  return "traces differ but no scalar diff found (structure?)";
}

const forceWrite = process.argv.includes("--write");
const onlyInvariants = process.argv.includes("--check");
let failed = false;

for (const sc of SCENARIOS) {
  const { trace, mass } = runTrace(sc.setup, sc.script);

  // 1) Invariants ALWAYS (the cheap blow-up guard, even on never-baselined paths).
  const inv = checkInvariants(trace, mass);
  if (inv) { console.error(`FAIL [${sc.name}] invariant: ${inv}`); failed = true; continue; }
  if (onlyInvariants) { console.log(`OK   [${sc.name}] invariants (${FRAMES} frames)`); continue; }

  // 2) Byte-identity golden compare / write.
  const json = JSON.stringify(trace);
  const path = join(DIR, sc.file);
  if (!existsSync(path) || forceWrite) {
    const bad = firstNonFinite(trace);
    if (bad) { console.error(`REFUSING to write [${sc.name}] golden: non-finite at ${bad}`); failed = true; continue; }
    writeFileSync(path, json);
    console.log(`WROTE [${sc.name}] ${sc.file} (${FRAMES} frames, ${json.length} bytes)`);
    continue;
  }
  if (readFileSync(path, "utf8") === json) {
    console.log(`PASS [${sc.name}] bit-identical (${FRAMES} frames)`);
    continue;
  }
  console.error(`FAIL [${sc.name}] ${firstDiff(JSON.parse(readFileSync(path, "utf8")), trace)}`);
  failed = true;
}

// Preset physical-sanity lint (always, alongside the invariants): a preset that forgot a
// scale-coupled value (engineBraking / clutch / shift points / drag) and would misbehave fails
// HERE, before it can be shipped. See src/presets.js lintPreset + docs/adding-a-vehicle.md.
for (const p of PRESETS) {
  if (p.name === "custom") continue; // no-op preset
  // Lint EVERY factory gearbox option (a car offered as manual OR automatic must be sane in BOTH), not
  // just the default -- else a broken alternate box ships unnoticed. Single-option presets loop once.
  const opts = p.gearboxes ?? [{ key: undefined, gearbox: "" }];
  for (const opt of opts) {
    const v = new Vehicle(0, 0, 0);
    applyPreset(p.name, v, opt.key);
    const issues = lintPreset(v);
    const tag = opts.length > 1 ? `${p.name}/${opt.gearbox}` : p.name;
    if (issues.length) {
      for (const m of issues) console.error(`FAIL [preset:${tag}] ${m}`);
      failed = true;
    } else {
      console.log(`OK   [preset:${tag}] sane`);
    }
  }
}

// Tyre-SIZE end-to-end check over EVERY preset, ACTIVE and ARCHIVED. The archived
// GLB cars have goldens but skip the sanity loop above, and the manual-gearbox cars
// never launch under the automated script (no clutch work) -- so their `modes.wheels`
// sizing is otherwise unexercised. This loads each, asserts every fitted tyre parsed
// to an in-bounds radius (a malformed placard would fall back to 0.32 via Tyre.badSize),
// and confirms the staggered (front != rear) path is actually taken by at least one car.
let anyStaggered = false;
for (const p of [...PRESETS, ...ARCHIVED_PRESETS]) {
  if (p.name === "custom") continue;
  const v = new Vehicle(0, 0, 0);
  applyPreset(p.name, v);
  for (const t of v.tyres) {
    if (t.badSize) { console.error(`FAIL [size:${p.name}] unparseable tyre size "${t.badSize}"`); failed = true; }
    if (!(t.radius >= 0.20 && t.radius <= 0.55)) { console.error(`FAIL [size:${p.name}] tyre radius ${t.radius.toFixed(3)} m out of [0.20, 0.55]`); failed = true; }
    if (t.badLoadIndex != null) { console.error(`FAIL [size:${p.name}] invalid load index "${t.badLoadIndex}" -- expected a 2-3 digit index in [60, 160]`); failed = true; }
    const rot = t.tyreCount * (t.tyreMass + t.rimMass) + t.hubMass;
    if (rot > v.cfg.unsprungMass + 1e-6) { console.error(`FAIL [size:${p.name}] rotating wheel mass ${rot.toFixed(1)} kg exceeds unsprungMass ${v.cfg.unsprungMass}`); failed = true; }
  }
  if (Math.abs(v.tyres[0].radius - v.tyres[2].radius) > 1e-4) anyStaggered = true;
}
if (!anyStaggered) { console.error(`FAIL [size] no preset is staggered -- the front/rear-different sizing path is unexercised`); failed = true; }
else console.log(`OK   [size] every preset parses to an in-bounds radius; staggered path exercised`);

process.exit(failed ? 1 : 0);
