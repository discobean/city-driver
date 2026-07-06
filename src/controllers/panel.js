// In-game "Controllers" modal: opened from the overlay-bar button. Shows the three device profiles
// (Keyboard / PS5 / G29) with their connected + active state, lets you pick which one drives (or Auto),
// and summarises each device's default settings. It reads everything from the ControllerManager, so it
// always reflects the live device list, and links to the /controller page for raw-axis confirmation.

import { settingsSummary, hasCustomMapping, clearCustom } from "./defaults.js";
import { createMappingWizard } from "./wizard.js";

const ACCENT = "#ffcc44";

// One-time styles (scoped to .cd-ctrl-*), injected on first open.
function injectStyles() {
  if (document.getElementById("cd-ctrl-style")) return;
  const s = document.createElement("style");
  s.id = "cd-ctrl-style";
  s.textContent = `
    .cd-ctrl-backdrop { position: fixed; inset: 0; background: rgba(6,8,12,0.72);
      display: flex; align-items: center; justify-content: center; z-index: 60; }
    .cd-ctrl-modal { width: min(680px, 94vw); max-height: 88vh; overflow: auto;
      background: #12151b; border: 1px solid #262a33; border-radius: 12px;
      box-shadow: 0 24px 70px rgba(0,0,0,0.6); color: #e8eaed;
      font: 13px/1.5 ui-sans-serif, system-ui, sans-serif; }
    .cd-ctrl-modal header { display: flex; align-items: center; gap: 10px;
      padding: 16px 18px; border-bottom: 1px solid #22262e; }
    .cd-ctrl-modal header h2 { margin: 0; font-size: 16px; color: ${ACCENT}; flex: 1; letter-spacing: .3px; }
    .cd-ctrl-x { background: none; border: 0; color: #8a8f98; font-size: 22px; line-height: 1;
      cursor: pointer; padding: 0 4px; }
    .cd-ctrl-x:hover { color: #fff; }
    .cd-ctrl-body { padding: 14px 18px 18px; }
    .cd-ctrl-auto { display: flex; align-items: center; gap: 10px; width: 100%; text-align: left;
      padding: 10px 12px; margin-bottom: 12px; border: 1px solid #262a33; border-radius: 8px;
      background: #161a21; color: #cdd2da; cursor: pointer; }
    .cd-ctrl-auto.on { border-color: ${ACCENT}; background: #211d0f; color: #fff; }
    .cd-ctrl-auto small { color: #8a8f98; }
    .cd-ctrl-cards { display: grid; gap: 10px; }
    .cd-card { text-align: left; padding: 12px 14px; border: 1px solid #262a33; border-radius: 10px;
      background: #161a21; color: #e8eaed; cursor: pointer; display: grid;
      grid-template-columns: 34px 1fr auto; gap: 4px 12px; align-items: start; }
    .cd-card:hover { border-color: #3a4150; }
    .cd-card.selected { border-color: ${ACCENT}; box-shadow: inset 0 0 0 1px ${ACCENT}; }
    .cd-card .cd-ico { font-size: 24px; grid-row: span 2; align-self: center; }
    .cd-card .cd-name { font-weight: 600; font-size: 14px; }
    .cd-card .cd-desc { grid-column: 2 / 4; color: #9aa0a8; font-size: 12px; }
    .cd-card .cd-dev { grid-column: 2 / 4; color: #6f7078; font-size: 11px;
      font-family: ui-monospace, Menlo, monospace; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .cd-pill { justify-self: end; font-size: 10px; text-transform: uppercase; letter-spacing: .08em;
      padding: 3px 7px; border-radius: 20px; border: 1px solid #333842; color: #8a8f98; white-space: nowrap; }
    .cd-pill.active { border-color: #2e6b3e; background: #12241a; color: #7fd99a; }
    .cd-pill.conn { border-color: #3a4150; color: #aeb4bd; }
    .cd-pill.off { color: #6a6f78; }
    .cd-card-acts { grid-column: 1 / 4; display: flex; gap: 8px; margin-top: 4px; }
    .cd-mini { padding: 6px 12px; border-radius: 7px; border: 1px solid #3a4150; background: #1b1f27;
      color: #e8eaed; font: 600 12px ui-sans-serif, system-ui; cursor: pointer; }
    .cd-mini:hover { border-color: #4a5163; }
    .cd-mini.primary { background: ${ACCENT}; color: #1a1500; border-color: ${ACCENT}; }
    .cd-mini.primary:hover { filter: brightness(1.08); }
    .cd-mini.danger { color: #ff8a7a; }
    .cd-setup { display: block; margin-top: 12px; padding: 11px 14px; border-radius: 8px;
      background: ${ACCENT}; color: #1a1500; font-weight: 700; text-align: center; text-decoration: none; }
    .cd-setup:hover { filter: brightness(1.08); }
    .cd-ctrl-detail { margin-top: 14px; border-top: 1px solid #22262e; padding-top: 12px; }
    .cd-ctrl-detail h3 { margin: 0 0 8px; font-size: 11px; text-transform: uppercase;
      letter-spacing: .12em; color: #8a8f98; }
    .cd-kv { display: grid; grid-template-columns: 150px 1fr; gap: 3px 12px; font-size: 12px; }
    .cd-kv .k { color: #9aa0a8; }
    .cd-kv .v { color: #e8eaed; font-family: ui-monospace, Menlo, monospace; }
    .cd-ctrl-foot { margin-top: 14px; display: flex; justify-content: space-between; align-items: center;
      font-size: 12px; color: #8a8f98; }
    .cd-ctrl-foot a { color: ${ACCENT}; text-decoration: none; }
    .cd-ctrl-foot a:hover { text-decoration: underline; }
  `;
  document.head.append(s);
}

export function createControllerPanel(manager) {
  let backdrop = null;
  // The mapping wizard lives here so the panel can refresh once it saves (new mapping + auto-select).
  const wizard = createMappingWizard(manager, () => render());

  function render() {
    if (!backdrop) return;
    const list = manager.list();
    const activeId = manager.activeId;
    const autoOn = manager.selectedId === "auto";
    const hasCustom = hasCustomMapping();
    const cards = list.map((p) => {
      const pill = p.active
        ? `<span class="cd-pill active">Active</span>`
        : p.connected ? `<span class="cd-pill conn">Connected</span>`
        : `<span class="cd-pill off">Not connected</span>`;
      const dev = p.deviceName ? `<div class="cd-dev">${p.deviceName}</div>` : "";
      // The custom card carries its own wizard actions, so it's a div (a button can't nest buttons).
      if (p.id === "custom") {
        const acts = `<div class="cd-card-acts">
          <button class="cd-mini primary" data-cfg="1">${hasCustom ? "Reconfigure…" : "Start wizard"}</button>
          ${hasCustom ? `<button class="cd-mini danger" data-reset="1">Reset</button>` : ""}
        </div>`;
        return `<div class="cd-card ${p.selected ? "selected" : ""}" data-id="${p.id}" role="button" tabindex="0">
          <div class="cd-ico">${p.icon}</div>
          <div class="cd-name">${p.label}</div>
          ${pill}
          <div class="cd-desc">${p.description}</div>
          ${dev}
          ${acts}
        </div>`;
      }
      return `<button class="cd-card ${p.selected ? "selected" : ""}" data-id="${p.id}">
        <div class="cd-ico">${p.icon}</div>
        <div class="cd-name">${p.label}</div>
        ${pill}
        <div class="cd-desc">${p.description}</div>
        ${dev}
      </button>`;
    }).join("");

    const rows = settingsSummary(activeId)
      .map(([k, v]) => `<div class="k">${k}</div><div class="v">${v}</div>`).join("");
    const activeLabel = list.find((p) => p.id === activeId)?.label ?? activeId;

    backdrop.querySelector(".cd-ctrl-body").innerHTML = `
      <button class="cd-ctrl-auto ${autoOn ? "on" : ""}" data-id="auto">
        <span>⚙️</span><div><b>Auto-detect</b><br><small>Prefer a wheel, then a pad, else keyboard</small></div>
      </button>
      <div class="cd-ctrl-cards">${cards}</div>
      <a class="cd-setup" href="/controller">🎚 Controller setup &amp; wheel calibration ↗</a>
      <div class="cd-ctrl-detail">
        <h3>${activeLabel} — settings</h3>
        <div class="cd-kv">${rows}</div>
      </div>
      <div class="cd-ctrl-foot">
        <span>Selecting a device is exclusive — the ECU &amp; aids still sit downstream.</span>
      </div>`;

    backdrop.querySelectorAll("[data-id]").forEach((btn) => {
      btn.addEventListener("click", () => { manager.select(btn.dataset.id); render(); });
    });
    // Custom-card wizard actions -- stop the click from also selecting the card.
    backdrop.querySelectorAll("[data-cfg]").forEach((btn) => {
      btn.addEventListener("click", (e) => { e.stopPropagation(); wizard.open(); });
    });
    backdrop.querySelectorAll("[data-reset]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        clearCustom();
        manager.custom?.reload();
        if (manager.selectedId === "custom") manager.select("keyboard");
        render();
      });
    });
  }

  function open() {
    injectStyles();
    if (backdrop) { backdrop.style.display = "flex"; render(); return; }
    backdrop = document.createElement("div");
    backdrop.className = "cd-ctrl-backdrop";
    backdrop.innerHTML = `
      <div class="cd-ctrl-modal">
        <header><h2>🎮 Controllers</h2><button class="cd-ctrl-x" title="Close">×</button></header>
        <div class="cd-ctrl-body"></div>
      </div>`;
    backdrop.addEventListener("click", (e) => { if (e.target === backdrop) close(); });
    backdrop.querySelector(".cd-ctrl-x").addEventListener("click", close);
    document.getElementById("game").appendChild(backdrop);
    // Keep the panel live as devices connect / the selection changes (subscribe once, on creation).
    manager.subscribe(render);
    render();
  }

  function close() { if (backdrop) backdrop.style.display = "none"; }
  function isOpen() { return !!backdrop && backdrop.style.display !== "none"; }
  function toggle() { isOpen() ? close() : open(); }

  return { open, close, toggle, isOpen };
}
