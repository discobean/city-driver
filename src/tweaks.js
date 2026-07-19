// Live tuning as an interactive "garage": a top-down car schematic whose parts
// (4 tyres, the diffs, the chassis) you CLICK to load just that part's controls,
// plus a chip row for the non-spatial systems (engine, gearbox, brakes, ...).
//
// Every part is already a module that presents its own `controls`, so the detail
// pane just renders whatever the selected part exposes -- the schematic is purely
// a visual selector. Tyres are clicked PER CORNER, so this also exposes the four
// independent corner tyres directly (with a "copy to axle / all" convenience).

import { DEFAULTS } from "./vehicle.js";
import { AUDIO_DEFAULTS } from "./engineAudio.js";
import { GEARBOXES } from "./transmission.js";
import { POWERPLANTS } from "./powerplant.js";
import { DRIVELINES } from "./driveline.js";
import { CHASSIS, CHASSIS_MENU } from "./chassis.js";
import { TERRAINS } from "./terrain.js";
import { TYRE_TYPES } from "./tyre.js";
import { PRESETS, presetBodyModel, DEFAULT_PRESET } from "./presets.js";

const RAD2DEG = 180 / Math.PI;

// Non-spatial subsystems, reached from the chip row. (Spatial parts -- tyres,
// diffs, chassis -- are clicked on the schematic instead.)
const SYSTEMS = [
  { id: "engine", label: "Engine", dyno: true, items: [
    { key: "peakTorque", label: "Peak torque", min: 150, max: 900, step: 10, fmt: (v) => `${v} Nm` },
    { key: "peakTorqueRpm", label: "Peak torque @", min: 2500, max: 6500, step: 100, fmt: (v) => `${v} rpm` },
    { key: "peakPowerKw", label: "Peak power", min: 50, max: 600, step: 5, fmt: (v) => `${v} kW` },
    { key: "peakPowerRpm", label: "Peak power @", min: 4000, max: 8500, step: 100, fmt: (v) => `${v} rpm` },
    { key: "redlineRpm", label: "Redline", min: 5000, max: 9000, step: 100, fmt: (v) => `${v} rpm` },
    { key: "revBounce", label: "Limiter bounce", min: 0, max: 800, step: 25, fmt: (v) => (v === 0 ? "soft" : `${v} rpm`) },
    { key: "flywheelMass", label: "Flywheel", min: 3, max: 28, step: 0.5, fmt: (v) => `${v.toFixed(1)} kg` },
  ] },
  { id: "brakes", label: "Brakes", items: [
    { key: "brakeTorque", label: "Brake torque", min: 1000, max: 8000, step: 100, fmt: (v) => `${v} Nm` },
    { key: "brakeBias", label: "Brake bias", min: 0.4, max: 0.8, step: 0.02, fmt: (v) => `${(v * 100).toFixed(0)}% F` },
  ] },
  { id: "aids", label: "Aids", items: [
    { key: "tcAmount", label: "Traction control", min: 0, max: 1, step: 0.05, fmt: (v) => (v === 0 ? "off" : `${Math.round(v * 100)}%`) },
    { key: "absAmount", label: "ABS", min: 0, max: 1, step: 0.05, fmt: (v) => (v === 0 ? "off" : `${Math.round(v * 100)}%`) },
    { key: "escAmount", label: "Stability ctrl", min: 0, max: 1, step: 0.05, fmt: (v) => (v === 0 ? "off" : `${Math.round(v * 100)}%`) },
  ] },
  { id: "steering", label: "Steering", items: [
    { key: "maxSteer", label: "Max steer", min: 0.2, max: 0.9, step: 0.01, fmt: (v) => `${(v * RAD2DEG).toFixed(0)}°` },
    { key: "steerSpeed", label: "Steer speed", min: 1, max: 8, step: 0.1, fmt: (v) => v.toFixed(1) },
  ] },
  { id: "body", label: "Body", items: [
    { key: "mass", label: "Mass", min: 400, max: 20000, step: 25, fmt: (v) => `${v} kg` },
    { key: "cgHeight", label: "CG height", min: 0.2, max: 1.4, step: 0.01, fmt: (v) => `${v.toFixed(2)} m` },
    { key: "dynamicIndex", label: "Yaw inertia", min: 0.6, max: 1.2, step: 0.01, fmt: (v) => `${v.toFixed(2)} DI` },
  ] },
  // Geometry: items flagged geom:true rebuild the compiled layout (relayout) on edit,
  // so the wheel positions / inertia / loads follow live -- in the sim and the schematic.
  // VISUAL items (visual:true) only resize the drawn body box (renderer + schematic),
  // touching no physics. Wheelbase + balance are VIEWS of the stored axle pair
  // (cgToFrontAxle / cgToRearAxle): wheelbase moves both axles keeping the balance,
  // balance slides the CG between them keeping the wheelbase. They store the PAIR (not
  // a derived wheelbase/fraction) so an untouched default never round-trips a lossy
  // formula -- that's what keeps the goldens byte-identical.
  { id: "dims", label: "Dimensions", items: [
    { key: "frontTrack", label: "Front track", min: 1.0, max: 2.6, step: 0.01, geom: true, fmt: (v) => `${v.toFixed(2)} m` },
    { key: "rearTrack", label: "Rear track", min: 1.0, max: 2.6, step: 0.01, geom: true, fmt: (v) => `${v.toFixed(2)} m` },
    // Wheel OFFSET (ET, mm). The hub mounting-flange spacing is fixed, so moving the
    // offset moves the TRACK: a higher ET tucks the wheel in (dTrack = -2*dET, both
    // wheels), a lower/negative ET pokes it out. Persists BOTH offset and the track
    // it drove, so the pair (flange = track + 2*ET) stays consistent on reload. At a
    // preset's authored ET this never fired, so the authored track is untouched.
    { key: "frontOffset", label: "Front offset", min: -30, max: 140, step: 1, geom: true, fmt: (v) => `ET${Math.round(v)}`,
      persist: ["frontOffset", "frontTrack"],
      get: (c) => c.frontOffset,
      set: (c, v) => { c.frontTrack += (-2 * (v - c.frontOffset)) / 1000; c.frontOffset = v; } },
    { key: "rearOffset", label: "Rear offset", min: -30, max: 140, step: 1, geom: true, fmt: (v) => `ET${Math.round(v)}`,
      persist: ["rearOffset", "rearTrack"],
      get: (c) => c.rearOffset,
      set: (c, v) => { c.rearTrack += (-2 * (v - c.rearOffset)) / 1000; c.rearOffset = v; } },
    { label: "Wheelbase", min: 1.6, max: 7.0, step: 0.01, geom: true, fmt: (v) => `${v.toFixed(2)} m`,
      persist: ["cgToFrontAxle", "cgToRearAxle"],
      get: (c) => c.cgToFrontAxle + c.cgToRearAxle,
      set: (c, v) => { const fr = c.cgToRearAxle / (c.cgToFrontAxle + c.cgToRearAxle); c.cgToRearAxle = v * fr; c.cgToFrontAxle = v * (1 - fr); } },
    { label: "Weight bal", min: 0.35, max: 0.65, step: 0.005, geom: true, fmt: (v) => `${(v * 100).toFixed(0)}% F`,
      persist: ["cgToFrontAxle", "cgToRearAxle"],
      get: (c) => c.cgToRearAxle / (c.cgToFrontAxle + c.cgToRearAxle), // FRONT weight share (front axle carries the rear lever arm)
      set: (c, v) => { const L = c.cgToFrontAxle + c.cgToRearAxle; c.cgToRearAxle = v * L; c.cgToFrontAxle = (1 - v) * L; } },
    { label: "Length", min: 2.8, max: 13.0, step: 0.05, visual: true, fmt: (v) => `${v.toFixed(2)} m`,
      persist: ["cgToFront", "cgToRear"],
      get: (c) => c.cgToFront + c.cgToRear,
      set: (c, v) => { const s = v / (c.cgToFront + c.cgToRear); c.cgToFront *= s; c.cgToRear *= s; } },
    { key: "halfWidth", label: "Body width", min: 0.6, max: 1.35, step: 0.01, visual: true, fmt: (v) => `${(v * 2).toFixed(2)} m` },
    // Cosmetic 3D-body fit (only bite when a preset has a bodyModelUrl mesh; inert on the box).
    // They slide/scale the MESH to line its wheel arches up with the physics wheels -- no dynamics.
    // `ghostBody`: while the slider is held, overlay the physics body box at 50% opacity so you can line the
    // mesh up against the real body envelope -- fore/aft POSITION as well as the width/length/height SIZE.
    { key: "bodyModelDX", label: "Model fore/aft", min: -2, max: 2, step: 0.02, visual: true, ghostBody: true, fmt: (v) => `${v >= 0 ? "+" : ""}${v.toFixed(2)} m` },
    { key: "bodyModelDZ", label: "Model height", min: -1, max: 1, step: 0.02, visual: true, ghostBody: true, fmt: (v) => `${v >= 0 ? "+" : ""}${v.toFixed(2)} m` },
    { key: "bodyModelScale", label: "Model scale", min: 0.7, max: 1.3, step: 0.01, visual: true, ghostBody: true, fmt: (v) => `${v.toFixed(2)}×` },
    { key: "bodyModelWidth", label: "Model width", min: 0.7, max: 1.5, step: 0.01, visual: true, ghostBody: true, fmt: (v) => `${v.toFixed(2)}×` }, // lateral-only mesh scale (mirrors etc.); separate from Body width (physics)
    { key: "bodyModelLength", label: "Model length", min: 0.7, max: 1.5, step: 0.01, visual: true, ghostBody: true, fmt: (v) => `${v.toFixed(2)}×` }, // fore/aft-only mesh scale; separate from Length (physics)
    { key: "skidOpacity", label: "Skid darkness", min: 0, max: 1, step: 0.05, visual: true, fmt: (v) => (v === 0 ? "off" : `${Math.round(v * 100)}%`) },
  ] },
  { id: "resist", label: "Drag", items: [
    { key: "rollResist", label: "Rolling resist", min: 2, max: 22, step: 0.5, fmt: (v) => v.toFixed(1) },
    { key: "rollStatic", label: "Static roll", min: 0, max: 800, step: 10, fmt: (v) => `${v} N` },
    { key: "airResist", label: "Aero drag", min: 0.2, max: 6, step: 0.1, fmt: (v) => v.toFixed(2) },
  ] },
  { id: "sound", label: "Sound", audio: true, items: [
    { src: "audio", key: "volume", label: "Volume", min: 0, max: 1, step: 0.05, fmt: (v) => `${Math.round(v * 100)}%` },
    { src: "audio", key: "pitch", label: "Pitch", min: 0.5, max: 2, step: 0.05, fmt: (v) => `${v.toFixed(2)}×` },
    { src: "audio", key: "cylinders", label: "Cylinders", min: 2, max: 12, step: 1, fmt: (v) => `${v}` },
    { src: "audio", key: "brightness", label: "Brightness", min: 0.4, max: 2, step: 0.05, fmt: (v) => v.toFixed(2) },
    { src: "audio", key: "rasp", label: "Rasp", min: 0, max: 2, step: 0.05, fmt: (v) => v.toFixed(2) },
  ] },
];

const TYRE_CODE = { sport: "SPT", touring: "TUR", slick: "SLK", drift: "DRF", offroad: "ORD" };
// Indexed by WHEEL INDEX, named for the side that wheel is really on (+y = the car's right; see the sx()
// note in schematicSVG). Deliberately the mirror of the FL/FR/RL/RR constants in vehicle.js, which name
// the same indices by the opposite side -- those are internal labels, these are what the driver sees.
const CORNER = ["Front-right", "Front-left", "Rear-right", "Rear-left"];

const STORAGE_KEY = "city-driver-tweaks"; // scalar values
const MODES_KEY = "city-driver-modes"; // selected modules + per-corner tyres

function loadJSON(key) {
  try {
    const obj = JSON.parse(localStorage.getItem(key) || "null");
    return obj && typeof obj === "object" ? obj : null;
  } catch {
    return null;
  }
}

function uniqueByKey(list) {
  const seen = new Set();
  const out = [];
  for (const it of list) {
    if (!it.key) { out.push(it); continue; } // VIRTUAL items (get/set) have no single key
    if (!seen.has(it.key)) { seen.add(it.key); out.push(it); }
  }
  return out;
}

// The top-down car schematic is now DATA-DRIVEN (drawn procedurally each update
// from the live layout + body cfg), so it tracks dimensions. This is just the shell;
// schematicSVG() fills it. Body = chassis; circles = diffs; corners = tyres.
const SCHEM_VB = { w: 180, h: 232, cx: 90, cy: 116, margin: 18 };
const CAR_SVG = `<svg viewBox="0 0 ${SCHEM_VB.w} ${SCHEM_VB.h}" class="tw-car" xmlns="http://www.w3.org/2000/svg"></svg>`;

export function createTweakPanel(vehicle, audio) {
  const cfg = vehicle.cfg;
  const objFor = (it) => (it.src === "audio" ? audio.params : cfg);
  const defFor = (it) => (it.src === "audio" ? AUDIO_DEFAULTS : DEFAULTS);
  // A control usually binds one cfg key. A VIRTUAL control (wheelbase, balance,
  // length) instead derives its displayed value from several keys via get/set, and
  // declares the real keys it writes via `persist` so save / reset / copy cover them.
  const getVal = (it, obj) => (it.get ? it.get(obj) : obj[it.key]);
  const setVal = (it, obj, v) => { if (it.set) it.set(obj, v); else obj[it.key] = v; };
  const persistKeys = (it) => it.persist || (it.key ? [it.key] : []);
  // Vehicle preset (the dropdown at the top). "custom" = no named preset; ANY manual
  // edit snaps back to it via markCustom(). presetSel is built once the shell exists.
  let currentPreset = "custom";
  // The REAL car being tuned. currentPreset flips to "custom" on any manual edit, but you're still working
  // on THIS car -- so Reset restores basePreset, not currentPreset (which would be the "custom" no-op).
  let basePreset = DEFAULT_PRESET;
  let presetSel = null;
  const markCustom = () => { if (currentPreset !== "custom") { currentPreset = "custom"; if (presetSel) presetSel.value = "custom"; } };

  const systems = SYSTEMS.filter((s) => audio || !s.audio);
  // Every cfg/audio scalar any control edits, so save/reset/copy cover them all.
  const moduleControls = uniqueByKey([
    ...POWERPLANTS.flatMap((p) => p.make(cfg).controls),
    ...GEARBOXES.flatMap((g) => g.make(cfg).controls),
    ...DRIVELINES.flatMap((d) => d.make(vehicle.layout).controls),
    ...CHASSIS.flatMap((ch) => ch.make(cfg, vehicle.layout).controls),
  ]);
  const allItems = uniqueByKey([...systems.flatMap((s) => s.items), ...moduleControls]);

  // ---- persistence ----
  function save() {
    const subset = {};
    for (const it of allItems) for (const k of persistKeys(it)) subset[k] = objFor(it)[k];
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(subset));
      localStorage.setItem(MODES_KEY, JSON.stringify({
        preset: currentPreset,
        basePreset, // the real car behind a "custom" -- so a returning user's Reset still finds their car
        powerplant: vehicle.powerplantName,
        gearbox: vehicle.gearboxName,
        drive: vehicle.driveLayout,
        chassis: vehicle.chassisName,
        terrain: vehicle.terrainName,
        tyres: vehicle.tyres.map((t) => t.serialize()),
      }));
    } catch {
      /* ignore quota / private mode */
    }
    updateSchematic();
  }

  // Restore saved modules + tuning before building the UI.
  const savedModes = loadJSON(MODES_KEY);
  if (!savedModes) {
    // Fresh user (nothing saved): default to DEFAULT_PRESET (declared in presets.js, the source of truth).
    const def = PRESETS.find((p) => p.name === DEFAULT_PRESET);
    if (def) {
      def.apply(vehicle); // loads cfg + swaps powerplant/gearbox/drive + relayout()
      currentPreset = DEFAULT_PRESET;
    }
  }
  if (savedModes) {
    if (savedModes.preset) currentPreset = savedModes.preset;
    // The car Reset restores: the persisted basePreset if present; else, if the saved preset is a real car
    // (not "custom"), that IS the base; else fall back to the default car (old save that was left on Custom).
    basePreset = savedModes.basePreset || (savedModes.preset && savedModes.preset !== "custom" ? savedModes.preset : DEFAULT_PRESET);
    if (savedModes.powerplant) vehicle.setPowerplant(savedModes.powerplant);
    if (savedModes.gearbox) vehicle.setGearbox(savedModes.gearbox);
    if (savedModes.drive) vehicle.setLayout(savedModes.drive);
    // Only restore a still-active chassis; a saved deprecated one (the old default was "compliant") is
    // migrated to the quarter-car default the constructor already set -- so nobody is stranded on a chassis
    // that's no longer in the dropdown.
    if (savedModes.chassis && CHASSIS_MENU.some((c) => c.name === savedModes.chassis)) vehicle.setChassis(savedModes.chassis);
    if (savedModes.terrain) vehicle.setTerrain(savedModes.terrain);
    if (Array.isArray(savedModes.tyres)) {
      savedModes.tyres.forEach((s, i) => vehicle.tyres[i] && vehicle.tyres[i].restore(s));
    } else { // back-compat with the old front/rear axle save
      vehicle.tyreFront.restore(savedModes.tyreFront);
      vehicle.tyreRear.restore(savedModes.tyreRear);
    }
  }
  const saved = loadJSON(STORAGE_KEY);
  if (saved) {
    for (const it of allItems) for (const k of persistKeys(it)) if (k in saved) objFor(it)[k] = saved[k];
    vehicle.relayout(); // restored values may include geometry -> recompile the layout
  }
  // The current preset's cosmetic body mesh (bodyModelUrl / bodyModelStrip / bodyBrakeLights) isn't a
  // persisted slider and the returning-user restore above skips apply(), so sync it from the preset --
  // else a saved car loads as the procedural box (and, with a null brake-light region, bare grey tail
  // lamps) until you switch cars. Pure cosmetic; leaves the restored physics untouched.
  Object.assign(vehicle.cfg, presetBodyModel(currentPreset));
  // Boot the car OFF (engine not running) so it just sits -- an automatic would otherwise idle-creep off
  // the start line while the intro is up. Press I / Start (which auto-enables the ignition) to fire it up.
  vehicle.shutOff();

  // ---- panel shell ----
  const panel = document.createElement("div");
  panel.id = "tweaks";
  panel.innerHTML = `
    <div class="tw-head">
      <span class="tw-title">⚙ Garage</span>
      <span class="tw-actions">
        <button data-act="copy" title="Copy physics values to clipboard">Copy</button>
        <button data-act="reset" title="Reset this car to its factory settings">Reset</button>
      </span>
    </div>
    <div class="tw-body">
      <div class="tw-preset"></div>
      <div class="tw-gearbox-top"></div>
      <div class="tw-advanced-head">
        <span class="tw-advanced-title">Advanced</span>
        <button data-act="toggle" title="Show advanced settings (T)">+</button>
      </div>
      <div class="tw-advanced">
        <div class="tw-layout"></div>
        <div class="tw-schematic">${CAR_SVG}</div>
        <div class="tw-chips"></div>
        <div class="tw-detail"></div>
      </div>
    </div>`;
  panel.addEventListener("keydown", (e) => e.stopPropagation());
  const layoutEl = panel.querySelector(".tw-layout");
  const gearboxTopEl = panel.querySelector(".tw-gearbox-top");
  const schemEl = panel.querySelector(".tw-schematic");
  const chipsEl = panel.querySelector(".tw-chips");
  const detailEl = panel.querySelector(".tw-detail");

  // ---- vehicle preset dropdown (top of the garage) ----
  presetSel = document.createElement("select");
  presetSel.className = "tw-select";
  presetSel.style.width = "100%";
  for (const p of PRESETS) {
    const o = document.createElement("option");
    o.value = p.name;
    o.textContent = p.label;
    presetSel.append(o);
  }
  presetSel.value = currentPreset;
  presetSel.addEventListener("change", () => {
    const p = PRESETS.find((x) => x.name === presetSel.value);
    if (p) p.apply(vehicle); // loads its cfg + swaps powerplant/gearbox/drive + relayout()
    // A real-car preset re-spawns the engine ON; park it so a just-applied torque-converter auto doesn't
    // idle-creep off in D the moment you pick it. ("custom" is a no-op -- leave whatever's running alone.)
    // Press I / Start to fire it up and drive.
    if (p && p.name !== "custom") vehicle.shutOff();
    currentPreset = presetSel.value;
    if (currentPreset !== "custom") basePreset = currentPreset; // picking a real car sets what Reset restores
    // A preset's drive layout may drop a diff that's currently selected (e.g. AWD->FWD
    // removes the centre/rear diff) -- don't strand the selection on a gone diff.
    if (selected.kind === "diff" && !diffAvailable(selected.which)) selected = { kind: "chassis" };
    save();
    renderTopGearbox(); // the new car may offer different factory boxes (or none)
    renderDetail();   // re-render the open pane (module dropdowns + sliders read the new state)
    updateSchematic(); // schematic + layout buttons + the in-world car follow the new geometry
  });
  const presetRow = document.createElement("label");
  presetRow.className = "tw-presetrow";
  const presetLbl = document.createElement("span");
  presetLbl.className = "tw-presetlabel";
  presetLbl.textContent = "Vehicle";
  presetRow.append(presetLbl, presetSel);
  panel.querySelector(".tw-preset").append(presetRow);

  // The live dyno redraws whenever any control in the open pane changes (the row's
  // own input handler runs first at the target, so cfg is already updated here).
  let dynoDraw = null;
  detailEl.addEventListener("input", () => { if (dynoDraw) dynoDraw(); });

  // ---- a single control row (edits target[key] live) ----
  function makeRow(item, target) {
    const obj = target || objFor(item);
    if (item.toggle) return makeToggleRow(item, obj);
    const row = document.createElement("div");
    row.className = "tw-row";
    const head = document.createElement("div");
    head.className = "tw-row-head";
    const label = document.createElement("span");
    label.textContent = item.label;
    const value = document.createElement("span");
    value.className = "tw-val";
    value.textContent = item.fmt(getVal(item, obj));
    head.append(label, value);

    // A read-only control (a DERIVED readout, e.g. the zero-pressure rate = series pair of the two
    // authored legs) shows its value with no slider -- there is nothing to edit.
    if (item.readOnly) { row.append(head); return row; }

    const input = document.createElement("input");
    input.type = "range";
    input.min = item.min;
    input.max = item.max;
    input.step = item.step;
    input.value = getVal(item, obj);
    input.addEventListener("input", () => {
      const v = parseFloat(input.value);
      setVal(item, obj, v);
      // geom items change the GEOMETRY -> recompile the layout (relayout); others just
      // re-derive the live scalars (recompute). relayout is a superset but re-makes the
      // chassis, so we don't want it on every non-geom drag.
      if (item.src !== "audio") (item.geom ? vehicle.relayout() : vehicle.recompute());
      value.textContent = item.fmt(v);
      if (item.geom || item.visual) updateSchematic(); // any dimension edit redraws the schematic
      markCustom(); // a manual edit means you've left the named preset
      save();
    });
    // A control that feeds a DERIVED readout in the same pane (e.g. a vertical leg feeding the
    // zero-pressure rate) re-renders the pane on release so the readout refreshes. On 'change' (not
    // 'input') to stay off the mid-drag path, and added once (not inside the input handler).
    if (item.resyncsDerived) input.addEventListener("change", () => renderDetail());
    // ghostBody: while this model-size slider is HELD, show the physics body box as a translucent ghost
    // (the renderer reads vehicle._ghostBody). Clear on release ANYWHERE via a one-shot window listener
    // (the pointer often leaves the slider mid-drag), which removes itself -- no per-row listener leak.
    if (item.ghostBody) {
      input.addEventListener("pointerdown", () => {
        vehicle._ghostBody = true;
        const off = () => { vehicle._ghostBody = false; window.removeEventListener("pointerup", off); window.removeEventListener("pointercancel", off); };
        window.addEventListener("pointerup", off);
        window.addEventListener("pointercancel", off);
      });
    }
    row.append(head, input);
    return row;
  }

  // A boolean control: an on/off pill. On change it re-renders the pane, so a
  // toggle can show/hide dependent controls (e.g. clutchless hides the clutch rows).
  function makeToggleRow(item, obj) {
    const row = document.createElement("div");
    row.className = "tw-row";
    const head = document.createElement("div");
    head.className = "tw-row-head";
    const label = document.createElement("span");
    label.textContent = item.label;
    const btn = document.createElement("button");
    btn.style.cssText = "margin-left:auto;min-width:52px;padding:2px 10px;border-radius:10px;border:0.5px solid var(--accent,#e0a83a);background:transparent;color:inherit;cursor:pointer;font:inherit;";
    const sync = () => {
      const on = !!obj[item.key];
      btn.textContent = on ? "On" : "Off";
      btn.style.background = on ? "var(--accent,#e0a83a)" : "transparent";
      btn.style.color = on ? "#000" : "inherit";
    };
    sync();
    btn.addEventListener("click", () => {
      obj[item.key] = !obj[item.key];
      if (item.src !== "audio") (item.geom ? vehicle.relayout() : vehicle.recompute());
      markCustom();
      save();
      renderDetail(); // dependent controls (clutch rows / capability) may change
    });
    head.append(label, btn);
    row.append(head);
    return row;
  }

  // ---- live dyno: torque (Nm) + power (kW) vs rpm, read off the engine's curve ----
  function makeDyno() {
    const wrap = document.createElement("div");
    wrap.className = "tw-dyno";
    wrap.style.cssText = "margin-top:10px;border:0.5px solid rgba(255,255,255,0.12);border-radius:6px;padding:6px 4px 2px;";
    const canvas = document.createElement("canvas");
    canvas.style.cssText = "display:block;width:100%;height:120px;";
    wrap.append(canvas);
    const RADPS = Math.PI / 30;
    const draw = () => {
      const curve = vehicle.powerplant.dynoCurve && vehicle.powerplant.dynoCurve();
      if (!curve) { wrap.style.display = "none"; return; }
      wrap.style.display = "";
      const W = canvas.clientWidth || 220, H = 120, dpr = window.devicePixelRatio || 1;
      canvas.width = W * dpr; canvas.height = H * dpr;
      const ctx = canvas.getContext("2d");
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);
      const lo = vehicle.powerplant.idleOmega / RADPS, redline = cfg.redlineRpm, pkT = cfg.peakTorque;
      const interp = (rpm) => {
        const c = curve;
        if (rpm <= c[0][0]) return c[0][1];
        if (rpm >= c[c.length - 1][0]) return c[c.length - 1][1];
        for (let i = 0; i < c.length - 1; i++) if (rpm <= c[i + 1][0]) { const [r0, t0] = c[i], [r1, t1] = c[i + 1]; return t0 + ((t1 - t0) * (rpm - r0)) / (r1 - r0); }
        return 1;
      };
      const N = 64, Ts = [], Ps = [];
      let maxT = 0, maxP = 0, rTp = lo, rPp = lo;
      for (let k = 0; k <= N; k++) {
        const rpm = lo + (redline - lo) * k / N, T = pkT * interp(rpm), P = T * rpm * RADPS / 1000;
        Ts.push(T); Ps.push(P);
        if (T > maxT) { maxT = T; rTp = rpm; }
        if (P > maxP) { maxP = P; rPp = rpm; }
      }
      const padL = 4, padR = 4, padT = 14, padB = 4, gw = W - padL - padR, gh = H - padT - padB;
      const x = (k) => padL + gw * k / N;
      const yOf = (v, m) => padT + gh * (1 - v / (m * 1.1));
      ctx.strokeStyle = "rgba(255,255,255,0.08)"; ctx.lineWidth = 1;
      for (let g = 0; g <= 2; g++) { const yy = padT + gh * g / 2; ctx.beginPath(); ctx.moveTo(padL, yy); ctx.lineTo(W - padR, yy); ctx.stroke(); }
      const line = (arr, m, color, dash) => {
        ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.setLineDash(dash || []); ctx.beginPath();
        arr.forEach((v, k) => { const xx = x(k), yy = yOf(v, m); k ? ctx.lineTo(xx, yy) : ctx.moveTo(xx, yy); });
        ctx.stroke(); ctx.setLineDash([]);
      };
      line(Ts, maxT, "#EF9F27");              // torque, amber
      line(Ps, maxP, "#1baf7a", [5, 3]);      // power, teal dashed
      ctx.font = "10px system-ui,sans-serif"; ctx.textBaseline = "alphabetic";
      ctx.fillStyle = "#EF9F27"; ctx.textAlign = "left";
      ctx.fillText(`${Math.round(maxT)} Nm @ ${Math.round(rTp)}`, padL + 1, 10);
      ctx.fillStyle = "#1baf7a"; ctx.textAlign = "right";
      ctx.fillText(`${Math.round(maxP)} kW @ ${Math.round(rPp)}`, W - padR - 1, 10);
    };
    return { el: wrap, draw };
  }

  function makeDropdown(registry, current, apply) {
    const sel = document.createElement("select");
    sel.className = "tw-select";
    for (const e of registry) {
      const o = document.createElement("option");
      o.value = e.name;
      o.textContent = e.label;
      sel.append(o);
    }
    sel.value = current();
    sel.addEventListener("change", () => {
      apply(sel.value);
      markCustom(); // swapping a module (gearbox / chassis / ...) leaves the preset
      save();
      renderDetail();
      updateSchematic();
    });
    return sel;
  }

  // The active car's FACTORY gearbox options (>=2), or null. A car sold as manual OR automatic lists
  // both in its preset; switching between them stays ON the preset (it's a spec choice, not a mod), so it
  // does NOT markCustom -- unlike the full-registry dropdown, which is for going off-menu.
  function currentGearboxOptions() {
    const p = PRESETS.find((x) => x.name === currentPreset);
    return p && p.gearboxes && p.gearboxes.length > 1 ? p.gearboxes : null;
  }

  // Fit one of the car's factory gearbox options live (light -- just swap the box + overlay any box-specific
  // cfg; NO full re-apply, so the user's other tuning survives). Options normally share the base cfg.
  function applyGearboxOption(opt) {
    if (opt.cfg) Object.assign(cfg, opt.cfg);
    vehicle.setGearbox(opt.gearbox);
  }

  // Segmented switcher for the factory gearbox options (e.g. [Automatic | Manual]). On-preset, no Custom.
  function makeGearboxSwitcher(options) {
    const wrap = document.createElement("div");
    wrap.className = "tw-seg";
    for (const opt of options) {
      const b = document.createElement("button");
      b.className = "tw-seg-btn" + (opt.gearbox === vehicle.gearboxName ? " on" : "");
      b.textContent = opt.label;
      b.addEventListener("click", () => {
        if (opt.gearbox === vehicle.gearboxName) return;
        applyGearboxOption(opt); // stays on the preset -- no markCustom
        save();
        renderTopGearbox(); // refresh the top-level switcher's active highlight
        renderDetail();
        updateSchematic();
      });
      wrap.append(b);
    }
    return wrap;
  }

  // The factory gearbox switcher (e-gear | Manual) also lives at the top level, beside the
  // drivetrain buttons -- shown only when the active car actually offers a choice of box.
  function renderTopGearbox() {
    gearboxTopEl.innerHTML = "";
    const opts = currentGearboxOptions();
    if (opts) gearboxTopEl.append(makeGearboxSwitcher(opts));
  }

  // ---- selection model ----
  let selected = { kind: "chassis" };
  const selEq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  // What a clicked part presents: a title, an optional module dropdown, the list
  // of control descriptors, and the object those controls edit.
  function resolve(sel) {
    if (sel.kind === "tyre") {
      const i = sel.i;
      return {
        title: `${CORNER[i]} tyre`,
        module: { registry: TYRE_TYPES, current: () => vehicle.tyres[i].type, apply: (n) => vehicle.tyres[i].applyType(n) },
        items: vehicle.tyres[i].controls, target: vehicle.tyres[i], tyreIndex: i,
      };
    }
    if (sel.kind === "diff") {
      const all = vehicle.driveline.controls;
      const pred = sel.which === "center" ? (k) => k.startsWith("center") : (k) => k.startsWith(sel.which + "Diff");
      const titles = { front: "Front diff", rear: "Rear diff", center: "Centre diff" };
      return { title: titles[sel.which], items: all.filter((c) => pred(c.key)), target: cfg };
    }
    if (sel.kind === "chassis") {
      return { title: "Chassis", module: { registry: CHASSIS_MENU, current: () => vehicle.chassisName, apply: (n) => vehicle.setChassis(n) }, items: vehicle.chassis.controls, target: cfg };
    }
    if (sel.kind === "gearbox") {
      const opts = currentGearboxOptions();
      // On a preset with real factory choices: a segmented [Automatic | Manual] switcher that stays on the
      // preset. Otherwise (Custom / single-option car): the full registry dropdown, which marks Custom.
      if (opts) return { title: "Gearbox", gearboxOptions: opts, items: vehicle.transmission.controls, target: cfg };
      return { title: "Gearbox", module: { registry: GEARBOXES, current: () => vehicle.gearboxName, apply: (n) => vehicle.setGearbox(n) }, items: vehicle.transmission.controls, target: cfg };
    }
    if (sel.kind === "terrain") {
      return { title: "Terrain", module: { registry: TERRAINS, current: () => vehicle.terrainName, apply: (n) => vehicle.setTerrain(n) }, items: [], note: "World surface — slope adds downhill gravity; ice is a low-grip patch at the origin." };
    }
    if (sel.id === "engine") {
      // The engine pane is powerplant-driven: a Petrol/Electric dropdown, and each
      // powerplant presents its OWN controls (ICE spec vs motor max-torque/power).
      return {
        title: "Engine",
        module: { registry: POWERPLANTS, current: () => vehicle.powerplantName, apply: (n) => vehicle.setPowerplant(n) },
        items: vehicle.powerplant.controls,
        target: cfg,
        dyno: true,
      };
    }
    const s = systems.find((x) => x.id === sel.id);
    return { title: s.label, items: s.items, dyno: s.dyno };
  }

  function renderDetail() {
    const r = resolve(selected);
    detailEl.innerHTML = "";
    const head = document.createElement("div");
    head.className = "tw-detail-head";
    const t = document.createElement("span");
    t.className = "tw-detail-title";
    t.textContent = r.title;
    head.append(t);
    if (r.module) head.append(makeDropdown(r.module.registry, r.module.current, r.module.apply));
    detailEl.append(head);
    if (r.gearboxOptions) detailEl.append(makeGearboxSwitcher(r.gearboxOptions));
    if (r.note) {
      const n = document.createElement("div");
      n.className = "tw-note";
      n.textContent = r.note;
      detailEl.append(n);
    }
    for (const item of r.items) {
      if (item.hide && item.hide(cfg)) continue; // e.g. clutch rows hidden when clutchless
      detailEl.append(makeRow(item, r.target));
    }
    if (r.tyreIndex !== undefined) detailEl.append(makeTyreCopyRow(r.tyreIndex));
    dynoDraw = null;
    if (r.dyno) {
      const dyno = makeDyno();
      detailEl.append(dyno.el);
      dynoDraw = dyno.draw;
      dyno.draw();
      requestAnimationFrame(dyno.draw); // redraw once the canvas has its laid-out width
    }
    updateSelectionHighlight();
  }

  // Fit this corner's setup to its axle pair, or to all four corners.
  function makeTyreCopyRow(i) {
    const row = document.createElement("div");
    row.className = "tw-copyrow";
    const copy = (idxs) => () => {
      const src = vehicle.tyres[i].serialize();
      for (const j of idxs) if (j !== i) vehicle.tyres[j].restore(src);
      save();
    };
    const axle = document.createElement("button");
    axle.textContent = "Copy to axle";
    axle.addEventListener("click", copy(i < 2 ? [0, 1] : [2, 3]));
    const all = document.createElement("button");
    all.textContent = "Copy to all";
    all.addEventListener("click", copy([0, 1, 2, 3]));
    row.append(axle, all);
    return row;
  }

  function select(sel) {
    selected = sel;
    renderDetail();
  }

  // ---- schematic interactivity ----
  const svg = schemEl.querySelector("svg");
  svg.addEventListener("click", (e) => {
    const el = e.target.closest("[data-sel]");
    if (el) select(JSON.parse(el.getAttribute("data-sel")));
  });

  const diffAvailable = (which) => {
    const d = vehicle.driveline.driven;
    if (which === "front") return d[0] && d[1];
    if (which === "rear") return d[2] && d[3];
    return d[0] && d[1] && d[2] && d[3]; // centre (AWD)
  };

  // Draw the schematic from the LIVE geometry: body box from the visual length/width,
  // wheels at their TRUE layout positions (so per-axle track shows as a trapezoid and
  // wheelbase/length scale), an axle line + (if that axle is driven) a diff node at each
  // axle, a driveshaft + centre diff when AWD, and a CG dot at the body origin. The whole
  // thing AUTO-FITS the largest dimension, so a 3 m Fiat and a 12 m bus are both legible.
  // Every data-sel / data-diff / data-wheel hook from the old static SVG is preserved, so
  // click-to-select and the selection highlight keep working unchanged.
  function schematicSVG() {
    const L = vehicle.layout, c = cfg, { cx: CX, cy: CY, margin: M, w: VW, h: VH } = SCHEM_VB;
    const driven = vehicle.driveline.driven;
    // Fit: half-extents in metres (fore-aft from bumpers/axles, lateral from body/track).
    const halfLen = Math.max(c.cgToFront, c.cgToRear, ...L.wheels.map((w) => Math.abs(w.pos[0]))) || 1;
    const halfWid = Math.max(c.halfWidth, ...L.wheels.map((w) => Math.abs(w.pos[1]))) || 1;
    const k = Math.min((VW / 2 - M) / halfWid, (VH / 2 - M) / halfLen); // px per metre
    // Body +y is the car's RIGHT as the world actually renders it: the game draws +y screen-DOWN (the
    // GL scene's y-mirror) and heading 0 faces screen-RIGHT, which puts +y on the car's right-hand side.
    // The physics agrees -- it loads the +y wheels on the outside of a LEFT-hand turn. So in this nose-up
    // schematic, +y belongs on the RIGHT. (The FL/FR/RL/RR names in vehicle.js/aids.js are mirrored
    // against this, which is what this diagram used to follow; the names are labels only -- every wheel
    // INDEX here is the corner you see.)
    const sx = (py) => CX + k * py; // +y body (the car's RIGHT) -> right on screen
    const sy = (px) => CY - k * px; // +x body (FORWARD) -> up on screen
    const n = (v) => v.toFixed(1);
    const parts = [];

    // Body box (rear bumper -> front bumper), the chassis hit-target.
    const bw = k * 2 * c.halfWidth, bh = k * (c.cgToFront + c.cgToRear);
    parts.push(`<rect data-sel='{"kind":"chassis"}' class="tw-chassis" x="${n(sx(-c.halfWidth))}" y="${n(sy(c.cgToFront))}" width="${n(bw)}" height="${n(bh)}" rx="${n(Math.min(16, bw * 0.22))}"/>`);
    // Nose marker at the front bumper.
    const ny = sy(c.cgToFront);
    parts.push(`<path class="tw-nose" d="M${n(CX - 9)} ${n(ny + 1)} L${n(CX + 9)} ${n(ny + 1)} L${n(CX)} ${n(ny - 11)} Z"/>`);

    // Driveshaft + centre diff (AWD: all four driven).
    const fy = sy(L.front.x), ry = sy(L.rear.x);
    let center = `<g data-diff="center"><line class="tw-shaft" x1="${n(CX)}" y1="${n(fy)}" x2="${n(CX)}" y2="${n(ry)}"/>`;
    if (driven[0] && driven[1] && driven[2] && driven[3]) {
      center += `<g data-sel='{"kind":"diff","which":"center"}' class="tw-diff"><circle class="tw-diffnode" cx="${n(CX)}" cy="${n(CY)}" r="12"/><text class="tw-difflabel" x="${n(CX)}" y="${n(CY + 3.5)}">${Math.round(c.centerLock * 100)}%</text></g>`;
    }
    parts.push(center + `</g>`);

    // Per axle: a line across its OWN track, plus a diff node if that axle is driven.
    const axleGroup = (axle, which, lockKey, y) => {
      const half = (k * axle.track) / 2;
      let s = `<g data-diff="${which}"><line class="tw-axle" x1="${n(CX - half)}" y1="${n(y)}" x2="${n(CX + half)}" y2="${n(y)}"/>`;
      if (axle.wheelIndices.every((i) => driven[i])) {
        s += `<g data-sel='{"kind":"diff","which":"${which}"}' class="tw-diff"><circle class="tw-diffnode" cx="${n(CX)}" cy="${n(y)}" r="10"/><text class="tw-difflabel" x="${n(CX)}" y="${n(y + 3.5)}">${Math.round(c[lockKey] * 100)}%</text></g>`;
      }
      return s + `</g>`;
    };
    parts.push(axleGroup(L.front, "front", "frontDiffLock", fy));
    parts.push(axleGroup(L.rear, "rear", "rearDiffLock", ry));

    // Wheels at their true positions; size scales with the fit + tyre radius.
    const ww = Math.max(5, k * 0.2);
    for (let i = 0; i < L.wheelCount; i++) {
      const w = L.wheels[i], wx = sx(w.pos[1]), wy = sy(w.pos[0]);
      const wl = Math.max(9, k * w.radius * 2);
      const code = TYRE_CODE[vehicle.tyres[i].type] || "?";
      parts.push(
        `<g data-wheel="${i}" data-sel='{"kind":"tyre","i":${i}}' class="tw-wheel${driven[i] ? " driven" : ""}">` +
        `<rect class="tw-tyre" x="${n(wx - ww / 2)}" y="${n(wy - wl / 2)}" width="${n(ww)}" height="${n(wl)}" rx="3"/>` +
        `<text class="tw-wlabel" x="${n(wx)}" y="${n(wy + 3.5)}">${code}</text></g>`
      );
    }

    // CG dot at the body origin.
    parts.push(`<circle class="tw-cg" cx="${n(CX)}" cy="${n(CY)}" r="3" fill="var(--accent,#e0a83a)" stroke="#000" stroke-width="0.6"/>`);
    return parts.join("");
  }

  function updateSchematic() {
    schemEl.querySelector("svg").innerHTML = schematicSVG();
    for (const b of layoutEl.querySelectorAll(".tw-laybtn")) {
      b.classList.toggle("on", b.getAttribute("data-layout") === vehicle.driveLayout);
    }
    updateSelectionHighlight();
  }

  function updateSelectionHighlight() {
    for (const el of panel.querySelectorAll("[data-sel]")) {
      let s = null;
      try { s = JSON.parse(el.getAttribute("data-sel")); } catch { /* */ }
      el.classList.toggle("sel", !!s && selEq(s, selected));
    }
  }

  // ---- chip row (non-spatial systems + gearbox / layout) ----
  const CHIPS = [
    { label: "Engine", sel: { kind: "system", id: "engine" } },
    { label: "Gearbox", sel: { kind: "gearbox" } },
    { label: "Terrain", sel: { kind: "terrain" } },
    { label: "Brakes", sel: { kind: "system", id: "brakes" } },
    { label: "Aids", sel: { kind: "system", id: "aids" } },
    { label: "Steer", sel: { kind: "system", id: "steering" } },
    { label: "Body", sel: { kind: "system", id: "body" } },
    { label: "Dimensions", sel: { kind: "system", id: "dims" } },
    { label: "Drag", sel: { kind: "system", id: "resist" } },
    ...(audio ? [{ label: "Sound", sel: { kind: "system", id: "sound" } }] : []),
  ];
  for (const c of CHIPS) {
    const b = document.createElement("button");
    b.className = "tw-chip";
    b.setAttribute("data-sel", JSON.stringify(c.sel));
    b.textContent = c.label;
    b.addEventListener("click", () => select(c.sel));
    chipsEl.append(b);
  }

  // ---- drive-layout selector (permanent, above the car) ----
  for (const d of DRIVELINES) {
    const b = document.createElement("button");
    b.className = "tw-laybtn";
    b.setAttribute("data-layout", d.name);
    b.textContent = d.name;
    b.addEventListener("click", () => {
      vehicle.setLayout(d.name);
      markCustom();
      // A diff that just disappeared with the layout can't stay selected.
      if (selected.kind === "diff" && !diffAvailable(selected.which)) selected = { kind: "chassis" };
      save();
      renderDetail();
      updateSchematic();
    });
    layoutEl.append(b);
  }

  // ---- module cycling (G / L keys, routed from main.js) ----
  function cycleGearbox() {
    const opts = currentGearboxOptions();
    if (opts) { // cycle the car's factory options, staying on the preset (no Custom)
      const names = opts.map((o) => o.gearbox);
      applyGearboxOption(opts[(names.indexOf(vehicle.gearboxName) + 1) % opts.length]);
    } else {
      const n = GEARBOXES.map((e) => e.name);
      vehicle.setGearbox(n[(n.indexOf(vehicle.gearboxName) + 1) % n.length]);
    }
    save();
    renderTopGearbox();
    renderDetail();
  }
  function cycleDriveline() {
    const n = DRIVELINES.map((e) => e.name);
    vehicle.setLayout(n[(n.indexOf(vehicle.driveLayout) + 1) % n.length]);
    // A diff that just disappeared can't stay selected.
    if (selected.kind === "diff" && !diffAvailable(selected.which)) selected = { kind: "chassis" };
    save();
    renderDetail();
    updateSchematic();
  }

  // ---- actions ----
  panel.querySelector('[data-act="reset"]').addEventListener("click", () => {
    // Reset restores the BASE car (basePreset), NOT currentPreset: any manual edit flips currentPreset to
    // "custom", and "custom" is itself a menu entry whose apply() is a no-op -- resetting to it did nothing
    // (the reported bug). basePreset is the real car you're tuning, so Reset re-runs ITS preset and clears
    // the Custom state.
    const preset = PRESETS.find((x) => x.name === basePreset);
    if (preset) {
      // Reset = restore the base car to its FACTORY configuration by re-running its preset. NOT the generic
      // reference-car DEFAULTS: the old code dumped every value to DEFAULTS. Preserve the active factory
      // gearbox option (e.g. stay on Manual) by feeding its key back into apply(), so a Reset can't silently
      // revert an on-preset box choice. apply() is a clean-slate set(): it restores cfg + modules + tyres
      // (compound AND size) + the body mesh, then relayout()s -- no manual per-key reset needed.
      const curOpt = (preset.gearboxes || []).find((o) => o.gearbox === vehicle.gearboxName);
      preset.apply(vehicle, curOpt?.key);
      currentPreset = basePreset; // back ON the car -- clears the "custom" state
      if (presetSel) presetSel.value = basePreset;
    } else {
      // "Custom" (no named preset to reset to): fall back to the generic DEFAULTS baseline + sport tyres.
      // resetSize() restores radius/width/aspect/rim together, so this can't leave an inconsistent carcass.
      for (const it of allItems) for (const k of persistKeys(it)) objFor(it)[k] = defFor(it)[k];
      for (const tyre of vehicle.tyres) { tyre.applyType("sport"); tyre.resetSize(); }
      vehicle.relayout();
    }
    // Park it: re-applying the preset (or the DEFAULTS fallback) leaves the engine ON, and we don't want a
    // torque-converter auto idle-creeping off the instant you hit Reset. Press I / Start to drive.
    vehicle.shutOff();
    // A restored layout may drop a diff the detail pane is showing (AWD->FWD) -- don't strand the selection.
    if (selected.kind === "diff" && !diffAvailable(selected.which)) selected = { kind: "chassis" };
    save(); // persist the clean restored state (replaces the old removeItem -- keeps you in the selected car)
    renderTopGearbox();
    renderDetail();
    updateSchematic();
  });

  // Robust clipboard write. The async Clipboard API needs a SECURE context (https / localhost) AND the
  // document focused, so it was silently failing on plain-http hosts (e.g. testing over a LAN IP, where
  // navigator.clipboard is undefined) and on focus loss. Fall back to a hidden-textarea + execCommand copy,
  // which works in those cases too. Returns whether the copy succeeded.
  const copyToClipboard = async (text) => {
    if (navigator.clipboard && window.isSecureContext) {
      try {
        // Race a timeout: in some embedded/unfocused views the writeText promise never settles, which would
        // wedge the button. If it doesn't resolve promptly, fall through to the legacy path instead.
        await Promise.race([
          navigator.clipboard.writeText(text),
          new Promise((_, rej) => setTimeout(() => rej(new Error("clipboard timeout")), 600)),
        ]);
        return true;
      } catch { /* fall through to legacy */ }
    }
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", ""); // no on-screen keyboard on mobile
      ta.style.cssText = "position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;";
      document.body.appendChild(ta);
      ta.select();
      ta.setSelectionRange(0, text.length); // iOS needs the explicit range
      const ok = document.execCommand("copy");
      ta.remove();
      return ok;
    } catch { return false; }
  };

  panel.querySelector('[data-act="copy"]').addEventListener("click", async (e) => {
    const lines = [];
    const emitted = new Set();
    for (const it of allItems) {
      if (it.src === "audio") continue;
      for (const k of persistKeys(it)) {
        if (emitted.has(k)) continue;
        emitted.add(k);
        const v = cfg[k];
        // Numbers: ints as-is, floats to 4dp. Non-numbers (a toggle's boolean, a string cfg key) pass
        // through as a JS literal via JSON.stringify -- previously `+v.toFixed(4)` on a boolean threw
        // `v.toFixed is not a function` INSIDE the async handler, so the whole button silently did nothing.
        const val = typeof v === "number" ? (Number.isInteger(v) ? v : +v.toFixed(4)) : JSON.stringify(v);
        lines.push(`  ${k}: ${val},`);
      }
    }
    const snippet = `// tuned physics values\n${lines.join("\n")}`;
    const btn = e.currentTarget;
    if (await copyToClipboard(snippet)) {
      btn.textContent = "Copied!";
    } else {
      // Last resort: some embedded/unfocused views block BOTH clipboard paths. Show the text in a prompt so
      // it can always be selected + copied by hand -- no more screenshotting the values.
      btn.textContent = "Copy failed";
      window.prompt("Copy failed — select all (Ctrl/Cmd+A) then copy:", snippet);
    }
    setTimeout(() => (btn.textContent = "Copy"), 1200);
  });

  // The +/- on the "Advanced" header collapses the advanced section: drivetrain (RWD/FWD/AWD) + schematic
  // + chips + detail. The vehicle dropdown and the gearbox (Automatic/Manual) switcher stay above it, always shown.
  function setCollapsed(c) {
    panel.classList.toggle("adv-collapsed", c);
    panel.querySelector('[data-act="toggle"]').textContent = c ? "+" : "–";
  }
  panel.querySelector('[data-act="toggle"]').addEventListener("click", () =>
    setCollapsed(!panel.classList.contains("adv-collapsed"))
  );
  window.addEventListener("keydown", (e) => {
    if (e.code === "KeyT") setCollapsed(!panel.classList.contains("adv-collapsed"));
  });

  document.getElementById("game").append(panel);
  renderTopGearbox();
  renderDetail();
  updateSchematic();
  setCollapsed(true); // advanced tuning starts collapsed -- expand with the + header toggle
  // currentPreset() lets per-car UI outside this panel (the cockpit view settings) key its own
  // persistence by the selected car ("custom" once any manual edit leaves the named preset).
  return { panel, refreshAll: () => { renderDetail(); updateSchematic(); }, setCollapsed, cycleGearbox, cycleDriveline, currentPreset: () => currentPreset };
}
