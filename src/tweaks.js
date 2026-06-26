// Live tuning panel.
//
// Gearbox and Driveline get their own sections, each with a mode dropdown. The
// selected module *presents* the controls it can tune (clutch + shift points
// for a gearbox, diffs for a driveline) and the panel just renders them -- so a
// new gearbox/driveline automatically gets the right sliders, no UI changes.
// The remaining groups tune the shared physics. Everything mutates the live
// config in place and persists to localStorage.

import { DEFAULTS } from "./vehicle.js";
import { AUDIO_DEFAULTS } from "./engineAudio.js";
import { GEARBOXES } from "./transmission.js";
import { DRIVELINES } from "./driveline.js";
import { CHASSIS } from "./chassis.js";
import { TYRE_TYPES } from "./tyre.js";

const RAD2DEG = 180 / Math.PI;

// Shared-physics groups (the gearbox/driveline-owned controls live on the
// modules themselves). Items target the vehicle config unless `src: "audio"`.
const GROUPS = [
  {
    title: "Engine",
    items: [
      { key: "peakTorque", label: "Peak torque", min: 150, max: 900, step: 10, fmt: (v) => `${v} Nm` },
      { key: "redlineRpm", label: "Redline", min: 5000, max: 9000, step: 100, fmt: (v) => `${v} rpm` },
      { key: "revBounce", label: "Limiter bounce", min: 0, max: 800, step: 25, fmt: (v) => (v === 0 ? "soft" : `${v} rpm`) },
      { key: "flywheelMass", label: "Flywheel", min: 3, max: 28, step: 0.5, fmt: (v) => `${v.toFixed(1)} kg` },
    ],
  },
  {
    title: "Brakes",
    items: [
      { key: "brakeTorque", label: "Brake torque", min: 1000, max: 8000, step: 100, fmt: (v) => `${v} Nm` },
      { key: "brakeBias", label: "Brake bias", min: 0.4, max: 0.8, step: 0.02, fmt: (v) => `${(v * 100).toFixed(0)}% F` },
    ],
  },
  {
    title: "Driver aids",
    items: [
      { key: "tcAmount", label: "Traction control", min: 0, max: 1, step: 0.05, fmt: (v) => (v === 0 ? "off" : `${Math.round(v * 100)}%`) },
      { key: "absAmount", label: "ABS", min: 0, max: 1, step: 0.05, fmt: (v) => (v === 0 ? "off" : `${Math.round(v * 100)}%`) },
    ],
  },
  {
    title: "Resistance",
    items: [
      { key: "rollResist", label: "Rolling resist", min: 2, max: 22, step: 0.5, fmt: (v) => v.toFixed(1) },
      { key: "rollStatic", label: "Static roll", min: 0, max: 800, step: 10, fmt: (v) => `${v} N` },
      { key: "airResist", label: "Aero drag", min: 0.2, max: 6, step: 0.1, fmt: (v) => v.toFixed(2) },
    ],
  },
  {
    title: "Steering",
    items: [
      { key: "maxSteer", label: "Max steer", min: 0.2, max: 0.9, step: 0.01, fmt: (v) => `${(v * RAD2DEG).toFixed(0)}°` },
      { key: "steerSpeed", label: "Steer speed", min: 1, max: 8, step: 0.1, fmt: (v) => v.toFixed(1) },
    ],
  },
  {
    title: "Body",
    items: [
      { key: "mass", label: "Mass", min: 700, max: 2500, step: 25, fmt: (v) => `${v} kg` },
      { key: "cgHeight", label: "CG height", min: 0.2, max: 0.9, step: 0.01, fmt: (v) => `${v.toFixed(2)} m` },
    ],
  },
  {
    title: "Engine sound",
    items: [
      { src: "audio", key: "volume", label: "Volume", min: 0, max: 1, step: 0.05, fmt: (v) => `${Math.round(v * 100)}%` },
      { src: "audio", key: "pitch", label: "Pitch", min: 0.5, max: 2, step: 0.05, fmt: (v) => `${v.toFixed(2)}×` },
      { src: "audio", key: "cylinders", label: "Cylinders", min: 2, max: 12, step: 1, fmt: (v) => `${v}` },
      { src: "audio", key: "brightness", label: "Brightness", min: 0.4, max: 2, step: 0.05, fmt: (v) => v.toFixed(2) },
      { src: "audio", key: "rasp", label: "Rasp", min: 0, max: 2, step: 0.05, fmt: (v) => v.toFixed(2) },
    ],
  },
];

const STORAGE_KEY = "city-driver-tweaks"; // slider values
const MODES_KEY = "city-driver-modes"; // selected gearbox / driveline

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
  for (const it of list) if (!seen.has(it.key)) { seen.add(it.key); out.push(it); }
  return out;
}

export function createTweakPanel(vehicle, audio) {
  const cfg = vehicle.cfg;
  const objFor = (it) => (it.src === "audio" ? audio.params : cfg);
  const defFor = (it) => (it.src === "audio" ? AUDIO_DEFAULTS : DEFAULTS);

  const groups = GROUPS.filter((g) => audio || g.items.every((i) => i.src !== "audio"));
  const physicsItems = groups.flatMap((g) => g.items);
  // Every cfg key any module *could* present (so save/reset/copy cover them all).
  const moduleItems = uniqueByKey([
    ...GEARBOXES.flatMap((g) => g.make(cfg).controls),
    ...DRIVELINES.flatMap((d) => d.make().controls),
    ...CHASSIS.flatMap((ch) => ch.make(cfg).controls),
  ]);
  const allItems = uniqueByKey([...physicsItems, ...moduleItems]);

  function save() {
    const subset = {};
    for (const it of allItems) subset[it.key] = objFor(it)[it.key];
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(subset));
      localStorage.setItem(MODES_KEY, JSON.stringify({
        gearbox: vehicle.gearboxName,
        drive: vehicle.driveLayout,
        chassis: vehicle.chassisName,
        tyreFront: vehicle.tyreFront.serialize(),
        tyreRear: vehicle.tyreRear.serialize(),
      }));
    } catch {
      /* ignore quota / private mode */
    }
  }

  // Restore the saved modes + tuning before building the UI.
  const savedModes = loadJSON(MODES_KEY);
  if (savedModes) {
    if (savedModes.gearbox) vehicle.setGearbox(savedModes.gearbox);
    if (savedModes.drive) vehicle.setLayout(savedModes.drive);
    if (savedModes.chassis) vehicle.setChassis(savedModes.chassis);
    vehicle.tyreFront.restore(savedModes.tyreFront);
    vehicle.tyreRear.restore(savedModes.tyreRear);
  }
  const saved = loadJSON(STORAGE_KEY);
  if (saved) {
    for (const it of allItems) if (it.key in saved) objFor(it)[it.key] = saved[it.key];
    vehicle.recompute();
  }

  const panel = document.createElement("div");
  panel.id = "tweaks";
  panel.innerHTML = `
    <div class="tw-head">
      <span class="tw-title">⚙ Setup</span>
      <span class="tw-actions">
        <button data-act="copy" title="Copy physics values to clipboard">Copy</button>
        <button data-act="reset" title="Reset tuning to defaults">Reset</button>
        <button data-act="toggle" title="Collapse (T)">–</button>
      </span>
    </div>
    <div class="tw-body"></div>
  `;
  const body = panel.querySelector(".tw-body");
  // Keep slider/select keyboard interaction from leaking to the driving controls.
  panel.addEventListener("keydown", (e) => e.stopPropagation());

  // Build one slider row. `target` is the object whose property it edits --
  // defaults to the config (or audio params); module sections pass an instance
  // (e.g. a Tyre) so the slider edits that object directly.
  function makeRow(item, target) {
    const obj = target || objFor(item);
    const row = document.createElement("div");
    row.className = "tw-row";
    const head = document.createElement("div");
    head.className = "tw-row-head";
    const label = document.createElement("span");
    label.textContent = item.label;
    const value = document.createElement("span");
    value.className = "tw-val";
    value.textContent = item.fmt(obj[item.key]);
    head.append(label, value);

    const input = document.createElement("input");
    input.type = "range";
    input.min = item.min;
    input.max = item.max;
    input.step = item.step;
    input.value = obj[item.key];
    input.addEventListener("input", () => {
      const v = parseFloat(input.value);
      obj[item.key] = v;
      if (item.src !== "audio") vehicle.recompute();
      value.textContent = item.fmt(v);
      save();
    });

    row.append(head, input);
    return {
      row,
      refresh: () => {
        input.value = obj[item.key];
        value.textContent = item.fmt(obj[item.key]);
      },
    };
  }

  // A module section: title + mode dropdown, then the selected module's
  // controls (re-rendered whenever the mode changes). `targetFor` (optional)
  // returns the object the sliders edit -- used by tyre sections to target the
  // Tyre instance instead of the global config.
  function moduleSection(title, registry, currentName, applyMode, controlsFor, targetFor) {
    const sec = document.createElement("div");
    sec.className = "tw-group tw-module";
    const head = document.createElement("div");
    head.className = "tw-module-head";
    const t = document.createElement("span");
    t.className = "tw-group-title";
    t.textContent = title;
    const select = document.createElement("select");
    select.className = "tw-select";
    for (const e of registry) {
      const o = document.createElement("option");
      o.value = e.name;
      o.textContent = e.label;
      select.append(o);
    }
    head.append(t, select);
    const sliders = document.createElement("div");

    const render = () => {
      select.value = currentName();
      sliders.innerHTML = "";
      const target = targetFor ? targetFor() : undefined;
      for (const item of controlsFor()) sliders.append(makeRow(item, target).row);
    };
    select.addEventListener("change", () => {
      applyMode(select.value);
      render();
      save();
    });
    sec.append(head, sliders);
    return { sec, render };
  }

  const gearboxSec = moduleSection(
    "Gearbox", GEARBOXES,
    () => vehicle.gearboxName, (n) => vehicle.setGearbox(n), () => vehicle.transmission.controls
  );
  const drivelineSec = moduleSection(
    "Driveline", DRIVELINES,
    () => vehicle.driveLayout, (n) => vehicle.setLayout(n), () => vehicle.driveline.controls
  );
  const chassisSec = moduleSection(
    "Chassis", CHASSIS,
    () => vehicle.chassisName, (n) => vehicle.setChassis(n), () => vehicle.chassis.controls
  );
  const frontTyreSec = moduleSection(
    "Front tyre", TYRE_TYPES,
    () => vehicle.tyreFront.type, (n) => vehicle.setTyre("front", n),
    () => vehicle.tyreFront.controls, () => vehicle.tyreFront
  );
  const rearTyreSec = moduleSection(
    "Rear tyre", TYRE_TYPES,
    () => vehicle.tyreRear.type, (n) => vehicle.setTyre("rear", n),
    () => vehicle.tyreRear.controls, () => vehicle.tyreRear
  );
  body.append(gearboxSec.sec, drivelineSec.sec, chassisSec.sec, frontTyreSec.sec, rearTyreSec.sec);
  gearboxSec.render();
  drivelineSec.render();
  chassisSec.render();
  frontTyreSec.render();
  rearTyreSec.render();

  // Shared-physics groups.
  const physicsRefreshers = [];
  for (const group of groups) {
    const g = document.createElement("div");
    g.className = "tw-group";
    g.innerHTML = `<div class="tw-group-title">${group.title}</div>`;
    for (const item of group.items) {
      const { row, refresh } = makeRow(item);
      g.append(row);
      physicsRefreshers.push(refresh);
    }
    body.append(g);
  }

  function refreshAll() {
    physicsRefreshers.forEach((r) => r());
    gearboxSec.render();
    drivelineSec.render();
    chassisSec.render();
    frontTyreSec.render();
    rearTyreSec.render();
  }

  // Cycle helpers (for the G / L keys), routed through the same logic.
  function cycle(registry, currentName, applyMode, section) {
    const names = registry.map((e) => e.name);
    applyMode(names[(names.indexOf(currentName()) + 1) % names.length]);
    section.render();
    save();
  }
  const cycleGearbox = () => cycle(GEARBOXES, () => vehicle.gearboxName, (n) => vehicle.setGearbox(n), gearboxSec);
  const cycleDriveline = () => cycle(DRIVELINES, () => vehicle.driveLayout, (n) => vehicle.setLayout(n), drivelineSec);

  panel.querySelector('[data-act="reset"]').addEventListener("click", () => {
    for (const it of allItems) objFor(it)[it.key] = defFor(it)[it.key];
    for (const tyre of [vehicle.tyreFront, vehicle.tyreRear]) {
      tyre.applyType("sport");
      tyre.radius = 0.32;
    }
    vehicle.recompute();
    refreshAll();
    try {
      localStorage.removeItem(STORAGE_KEY);
      localStorage.removeItem(MODES_KEY);
    } catch {}
  });

  panel.querySelector('[data-act="copy"]').addEventListener("click", async (e) => {
    const lines = allItems
      .filter((it) => it.src !== "audio")
      .map((it) => {
        const v = cfg[it.key];
        return `  ${it.key}: ${Number.isInteger(v) ? v : +v.toFixed(4)},`;
      });
    const snippet = `// tuned physics values\n${lines.join("\n")}`;
    const btn = e.currentTarget;
    try {
      await navigator.clipboard.writeText(snippet);
      btn.textContent = "Copied!";
    } catch {
      btn.textContent = "Copy failed";
    }
    setTimeout(() => (btn.textContent = "Copy"), 1200);
  });

  function setCollapsed(c) {
    panel.classList.toggle("collapsed", c);
    panel.querySelector('[data-act="toggle"]').textContent = c ? "+" : "–";
  }
  panel.querySelector('[data-act="toggle"]').addEventListener("click", () =>
    setCollapsed(!panel.classList.contains("collapsed"))
  );
  window.addEventListener("keydown", (e) => {
    if (e.code === "KeyT") setCollapsed(!panel.classList.contains("collapsed"));
  });

  document.getElementById("game").append(panel);
  return { panel, refreshAll, setCollapsed, cycleGearbox, cycleDriveline };
}
