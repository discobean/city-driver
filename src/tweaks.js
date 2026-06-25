// Live tuning panel. Sliders mutate either the vehicle config (physics) or the
// engine-audio params, in place, so changes take effect immediately. Values
// persist to localStorage; Reset restores defaults; Copy dumps the physics
// numbers as a snippet you can paste into vehicle.js.

import { DEFAULTS } from "./vehicle.js";
import { AUDIO_DEFAULTS } from "./engineAudio.js";

const RAD2DEG = 180 / Math.PI;

// Slider schema, grouped. Items default to the vehicle config; `src: "audio"`
// items target the engine-audio params instead.
const GROUPS = [
  {
    title: "Engine & gearbox",
    items: [
      { key: "peakTorque", label: "Peak torque", min: 150, max: 900, step: 10, fmt: (v) => `${v} Nm` },
      { key: "finalDrive", label: "Final drive", min: 2.5, max: 5.0, step: 0.05, fmt: (v) => `${v.toFixed(2)}:1` },
      { key: "redlineRpm", label: "Redline", min: 5000, max: 9000, step: 100, fmt: (v) => `${v} rpm` },
      { key: "flywheelMass", label: "Flywheel", min: 3, max: 28, step: 0.5, fmt: (v) => `${v.toFixed(1)} kg` },
    ],
  },
  {
    title: "Clutch",
    items: [
      { key: "clutchMaxTorque", label: "Clutch torque", min: 200, max: 1200, step: 25, fmt: (v) => `${v} Nm` },
      { key: "clutchBite", label: "Bite point", min: 0.1, max: 1, step: 0.05, fmt: (v) => `${Math.round(v * 100)}%` },
      { key: "clutchSlip", label: "Clutch slip", min: 0, max: 1, step: 0.05, fmt: (v) => (v === 0 ? "off" : `${Math.round(v * 100)}%`) },
    ],
  },
  {
    title: "Differential (LSD)",
    items: [
      { key: "diffLock", label: "Axle LSD lock", min: 0, max: 1, step: 0.05, fmt: (v) => `${(v * 100).toFixed(0)}%` },
      { key: "diffPreload", label: "Axle preload", min: 0, max: 400, step: 10, fmt: (v) => `${v} Nm` },
      { key: "centerBias", label: "AWD front bias", min: 0, max: 1, step: 0.05, fmt: (v) => `${(v * 100).toFixed(0)}% F` },
      { key: "centerLock", label: "AWD centre lock", min: 0, max: 1, step: 0.05, fmt: (v) => `${(v * 100).toFixed(0)}%` },
      { key: "centerPreload", label: "AWD centre preload", min: 0, max: 400, step: 10, fmt: (v) => `${v} Nm` },
    ],
  },
  {
    title: "Tires",
    items: [
      { key: "tireGrip", label: "Grip (μ)", min: 0.6, max: 2.5, step: 0.05, fmt: (v) => v.toFixed(2) },
      { key: "corneringStiffness", label: "Cornering stiff.", min: 4, max: 20, step: 0.5, fmt: (v) => v.toFixed(1) },
      { key: "longStiffness", label: "Long. stiff.", min: 6, max: 30, step: 0.5, fmt: (v) => v.toFixed(1) },
      { key: "lockGrip", label: "Handbrake grip", min: 0.2, max: 1.0, step: 0.05, fmt: (v) => v.toFixed(2) },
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

const STORAGE_KEY = "city-driver-tweaks";

function loadSaved() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const obj = JSON.parse(raw);
    return obj && typeof obj === "object" ? obj : null;
  } catch {
    return null;
  }
}

export function createTweakPanel(vehicle, audio) {
  const cfg = vehicle.cfg;
  const objFor = (it) => (it.src === "audio" ? audio.params : cfg);
  const defFor = (it) => (it.src === "audio" ? AUDIO_DEFAULTS : DEFAULTS);

  // Drop the audio group entirely if there's no audio engine.
  const groups = GROUPS.filter((g) => audio || g.items.every((i) => i.src !== "audio"));
  const items = groups.flatMap((g) => g.items);

  function save() {
    const subset = {};
    for (const it of items) subset[it.key] = objFor(it)[it.key];
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(subset));
    } catch {
      /* ignore quota / private mode */
    }
  }

  // Apply any previously-saved tuning before building the UI.
  const saved = loadSaved();
  if (saved) {
    for (const it of items) if (it.key in saved) objFor(it)[it.key] = saved[it.key];
    vehicle.recompute();
  }

  const panel = document.createElement("div");
  panel.id = "tweaks";
  panel.innerHTML = `
    <div class="tw-head">
      <span class="tw-title">⚙ Physics</span>
      <span class="tw-actions">
        <button data-act="copy" title="Copy physics values to clipboard">Copy</button>
        <button data-act="reset" title="Reset to defaults">Reset</button>
        <button data-act="toggle" title="Collapse (T)">–</button>
      </span>
    </div>
    <div class="tw-body"></div>
  `;
  const body = panel.querySelector(".tw-body");

  // Keep slider keyboard interaction from leaking to the driving controls.
  panel.addEventListener("keydown", (e) => e.stopPropagation());

  const rows = new Map(); // key -> { input, value, item }

  for (const group of groups) {
    const g = document.createElement("div");
    g.className = "tw-group";
    g.innerHTML = `<div class="tw-group-title">${group.title}</div>`;
    for (const item of group.items) {
      const row = document.createElement("div");
      row.className = "tw-row";

      const head = document.createElement("div");
      head.className = "tw-row-head";
      const label = document.createElement("span");
      label.textContent = item.label;
      const value = document.createElement("span");
      value.className = "tw-val";
      value.textContent = item.fmt(objFor(item)[item.key]);
      head.append(label, value);

      const input = document.createElement("input");
      input.type = "range";
      input.min = item.min;
      input.max = item.max;
      input.step = item.step;
      input.value = objFor(item)[item.key];

      input.addEventListener("input", () => {
        const v = parseFloat(input.value);
        objFor(item)[item.key] = v;
        if (item.src !== "audio") vehicle.recompute();
        value.textContent = item.fmt(v);
        save();
      });

      row.append(head, input);
      g.append(row);
      rows.set(item.key, { input, value, item });
    }
    body.append(g);
  }

  function refreshAll() {
    for (const r of rows.values()) {
      const cur = objFor(r.item)[r.item.key];
      r.input.value = cur;
      r.value.textContent = r.item.fmt(cur);
    }
  }

  panel.querySelector('[data-act="reset"]').addEventListener("click", () => {
    for (const it of items) objFor(it)[it.key] = defFor(it)[it.key];
    vehicle.recompute();
    refreshAll();
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {}
  });

  panel.querySelector('[data-act="copy"]').addEventListener("click", async (e) => {
    // Physics values only (the ones that live in vehicle.js DEFAULTS).
    const lines = items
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

  // 'T' toggles the panel (handled here so it also works while driving).
  window.addEventListener("keydown", (e) => {
    if (e.code === "KeyT") setCollapsed(!panel.classList.contains("collapsed"));
  });

  document.getElementById("game").append(panel);
  return { panel, refreshAll, setCollapsed };
}
