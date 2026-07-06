// /controller -- gamepad debug screen. Reads the W3C Gamepad API and shows the LIVE state of any
// connected controller (PS5 DualSense, Xbox, etc.): every axis + every button, plus the game mapping
// so you can watch the controller produce throttle / brake / steer / etc. The "Proposed game mapping"
// panel reads the SAME shared bindings (gamepad.js) the live game uses (src/controllers/), so what you
// see here is exactly what drives the car.

import { firstGamepad, readGamepad, MAPPING, isWheel } from "./gamepad.js";
import { PROFILES, settingsSummary, CONTROLLER_DEFAULTS } from "./controllers/defaults.js";
import { WheelController } from "./controllers/wheel.js";

const SELECT_KEY = "cd_controller"; // shared with the in-game ControllerManager

// The "game mapping" panel must reflect the CONNECTED device: a standard pad reads via readGamepad
// (R2/L2/sticks), a G29 reads via the wheel module (its pedals/axes/shifter). Pick by device id so the
// panel always shows what THIS controller actually produces in-game.
const wheelCtrl = new WheelController();
const G29 = CONTROLLER_DEFAULTS.g29;
const G29_MAPPING = [
  { key: "throttle", name: "Throttle", src: `Axis ${G29.pedals.throttle.axis} (pedal)`, kind: "uni" },
  { key: "brake", name: "Brake", src: `Axis ${G29.pedals.brake.axis} (pedal)`, kind: "uni" },
  { key: "steerDeg", name: "Steer", src: `Axis ${G29.steerAxis} · ${G29.wheelRangeDeg}° range`, kind: "deg", range: G29.wheelRangeDeg / 2 },
  { key: "clutch", name: "Clutch", src: `Axis ${G29.pedals.clutch.axis} (pedal)`, kind: "uni" },
  { key: "shiftUp", name: "Shift up", src: `Btn ${G29.paddles.up} (paddle)`, kind: "bool" },
  { key: "shiftDown", name: "Shift down", src: `Btn ${G29.paddles.down} (paddle)`, kind: "bool" },
  { key: "gear", name: "Gear (H-gate)", src: `Btn ${G29.shifter.gears.join(",")} · R ${G29.shifter.reverse}`, kind: "gear" },
  { key: "ebrake", name: "Handbrake", src: `Btn ${G29.buttons.ebrake}`, kind: "bool" },
  { key: "reset", name: "Reset", src: `Btn ${G29.buttons.reset}`, kind: "bool" },
];
// { rows, read } for the live device: rows describe each control's label/source/bar-kind; read() returns
// the normalized values the game would receive.
function activeMapping(gp) {
  return isWheel(gp)
    ? { rows: G29_MAPPING, read: () => wheelCtrl.sample() }
    : { rows: MAPPING, read: () => readGamepad(gp) };
}
const gearLabel = (g) => (g == null ? "—" : g === -1 ? "R" : g === 0 ? "N" : String(g));

const ACCENT = "#ffcc44";

// W3C "standard gamepad" button order. Labels show the DualSense (PS) name then the Xbox name.
const BUTTON_LABELS = [
  "Cross ✕  (A)", "Circle ○  (B)", "Square □  (X)", "Triangle △  (Y)",
  "L1  (LB)", "R1  (RB)", "L2  (LT)", "R2  (RT)",
  "Create / Share  (View)", "Options  (Menu)", "L3  (LS click)", "R3  (RS click)",
  "D-pad Up", "D-pad Down", "D-pad Left", "D-pad Right",
  "PS  (Guide)", "Touchpad",
];
const AXIS_LABELS = ["Left stick X", "Left stick Y", "Right stick X", "Right stick Y"];

// ---- styles --------------------------------------------------------------
const style = document.createElement("style");
style.textContent = `
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; background: #0c0e12; color: #e8eaed;
    font: 14px/1.5 ui-monospace, "SF Mono", Menlo, Consolas, monospace; }
  a { color: ${ACCENT}; text-decoration: none; }
  a:hover { text-decoration: underline; }
  .wrap { max-width: 1040px; margin: 0 auto; padding: 24px 20px 64px; }
  header { display: flex; align-items: baseline; gap: 16px; margin-bottom: 4px; }
  h1 { font-size: 20px; margin: 0; color: ${ACCENT}; letter-spacing: .3px; }
  .status { margin: 14px 0 24px; padding: 12px 14px; border: 1px solid #23262e; border-radius: 8px;
    background: #14171d; }
  .status.live { border-color: #2e6b3e; }
  .status .id { color: #fff; font-weight: 600; }
  .muted { color: #8a8f98; }
  .hint { color: #cdd2da; }
  h2 { font-size: 12px; text-transform: uppercase; letter-spacing: .12em; color: #8a8f98;
    margin: 24px 0 10px; }
  .cols { display: grid; grid-template-columns: 1fr 1fr; gap: 28px; }
  @media (max-width: 760px) { .cols { grid-template-columns: 1fr; } }
  .row { display: grid; grid-template-columns: 130px 56px 1fr; align-items: center; gap: 10px;
    padding: 3px 0; }
  .row .lab { color: #cdd2da; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .row .val { text-align: right; color: #fff; font-variant-numeric: tabular-nums; }
  .bar { height: 10px; background: #1b1f27; border-radius: 5px; position: relative; overflow: hidden; }
  .bar > i { position: absolute; top: 0; bottom: 0; background: ${ACCENT}; display: block; }
  .bar.bi::before { content: ""; position: absolute; left: 50%; top: -2px; bottom: -2px; width: 1px;
    background: #3a3f49; }
  .btns { display: grid; grid-template-columns: repeat(2, 1fr); gap: 6px; }
  .btn { display: grid; grid-template-columns: 1fr auto; align-items: center; gap: 8px;
    padding: 6px 9px; border: 1px solid #23262e; border-radius: 6px; background: #14171d; }
  .btn.on { border-color: ${ACCENT}; background: #2a2410; color: #fff; }
  .btn .bi-name { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: #cdd2da; }
  .btn.on .bi-name { color: #fff; }
  .btn .bv { font-variant-numeric: tabular-nums; color: #8a8f98; }
  .btn.on .bv { color: ${ACCENT}; }
  .map { display: grid; grid-template-columns: 110px 150px 1fr 48px; align-items: center; gap: 10px;
    padding: 4px 0; }
  .map .mname { color: #fff; }
  .map .msrc { color: #8a8f98; }
  pre { background: #14171d; border: 1px solid #23262e; border-radius: 8px; padding: 12px;
    overflow: auto; color: #9aa0a8; font-size: 12px; max-height: 200px; }
  .idx { color: #5a5f68; }
  .profiles { margin: 18px 0 6px; }
  .prof-row { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 12px; }
  .prof-chip { padding: 8px 12px; border: 1px solid #23262e; border-radius: 8px; background: #14171d;
    color: #cdd2da; cursor: pointer; font: inherit; }
  .prof-chip:hover { border-color: #3a4150; }
  .prof-chip.on { border-color: ${ACCENT}; background: #2a2410; color: #fff; }
  .prof-detail { border: 1px solid #23262e; border-radius: 8px; background: #14171d; padding: 12px 14px; }
  .prof-detail .pd-desc { color: #9aa0a8; margin-bottom: 10px; }
  .prof-kv { display: grid; grid-template-columns: 170px 1fr; gap: 3px 12px; font-size: 13px; }
  .prof-kv .k { color: #8a8f98; }
  .prof-kv .v { color: #e8eaed; font-variant-numeric: tabular-nums; }
  .calib { border: 1px solid #23262e; border-radius: 8px; background: #14171d; padding: 14px 16px; margin-top: 12px; }
  .calib-grid { display: grid; grid-template-columns: 160px 1fr; gap: 20px; align-items: center; }
  @media (max-width: 640px) { .calib-grid { grid-template-columns: 1fr; } }
  .calib-wheel { width: 150px; height: 150px; display: block; margin: 0 auto; }
  .calib-deg { font-size: 26px; color: #fff; font-variant-numeric: tabular-nums; margin-bottom: 8px; }
  .calib-deg b { color: ${ACCENT}; }
  .calib-ctl label { display: block; color: #8a8f98; font-size: 12px; margin: 8px 0 4px; }
  .calib-inputs { display: flex; align-items: center; gap: 10px; }
  .calib-inputs input[type=range] { flex: 1; accent-color: ${ACCENT}; }
  .calib-inputs input[type=number] { width: 72px; background: #0e1116; color: #fff; border: 1px solid #2a2f39;
    border-radius: 6px; padding: 5px 7px; font: inherit; text-align: right; }
  .calib-hint { color: #8a8f98; font-size: 12px; margin: 10px 0 0; }
  .calib-note { color: #e0a14a; font-size: 12px; margin-top: 6px; }
  .calib-hid { display: flex; align-items: center; gap: 10px; margin-top: 10px; flex-wrap: wrap; }
  .calib-hid button { background: ${ACCENT}; color: #1a1500; border: 0; border-radius: 6px;
    padding: 7px 12px; font: inherit; font-weight: 700; cursor: pointer; }
  .calib-hid button:hover:not(:disabled) { filter: brightness(1.08); }
  .calib-hid button:disabled { opacity: .6; cursor: default; }
  .calib-hid button.on { background: #2e6b3e; color: #eafff0; }
  .calib-hid .muted { font-size: 12px; }
`;
document.head.append(style);

// ---- shell ---------------------------------------------------------------
document.body.innerHTML = `
  <div class="wrap">
    <header>
      <h1>🎮 Controller Debug</h1>
      <a href="/">&larr; back to the game</a>
    </header>
    <div class="muted">Live Gamepad-API view. Connect a controller (USB or Bluetooth) and
      <b>press any button</b> to wake it — browsers hide gamepads until they send input.</div>

    <div class="profiles">
      <h2>Active controller <span class="muted">(shared with the game — pick which device drives)</span></h2>
      <div class="prof-row" id="prof-row"></div>
      <div class="prof-detail" id="prof-detail"></div>
    </div>

    <div id="status" class="status"></div>

    <div id="calib" style="display:none">
      <h2>Wheel calibration <span class="muted">(match the on-screen wheel to your real one)</span></h2>
      <div class="calib">
        <div class="calib-grid">
          <svg class="calib-wheel" viewBox="-60 -60 120 120" aria-hidden="true">
            <g id="calib-rot">
              <circle cx="0" cy="0" r="52" fill="none" stroke="#3a4150" stroke-width="9"/>
              <circle cx="0" cy="0" r="12" fill="#3a4150"/>
              <line x1="0" y1="0" x2="0" y2="-48" stroke="#3a4150" stroke-width="7"/>
              <line x1="0" y1="0" x2="-42" y2="26" stroke="#3a4150" stroke-width="7"/>
              <line x1="0" y1="0" x2="42" y2="26" stroke="#3a4150" stroke-width="7"/>
              <path d="M0 -58 L-7 -47 L7 -47 Z" fill="${ACCENT}"/>
            </g>
          </svg>
          <div class="calib-ctl">
            <div class="calib-deg"><b id="calib-val">0</b>° <span class="muted" style="font-size:13px">steering-wheel angle</span></div>
            <label>Rotation range — lock-to-lock (°)</label>
            <div class="calib-inputs">
              <input type="range" id="calib-range" min="90" max="1080" step="10">
              <input type="number" id="calib-num" min="90" max="1080" step="10">
            </div>
            <p class="calib-hint">Turn your wheel and adjust the range until the on-screen wheel turns the
              <b>same amount</b>. Easiest: turn to a full physical lock and set the range so the on-screen
              wheel reaches that same position. Saved automatically — the game reuses it.</p>
            <p class="calib-note" id="calib-clamp"></p>
            <div class="calib-hid">
              <button id="calib-connect" type="button">🔌 Connect wheel (WebHID)</button>
              <button id="calib-helper" type="button">🔧 Use local wheel helper</button>
              <button id="calib-native" type="button" style="display:none">🔁 Switch to native mode</button>
              <span id="calib-hid-status" class="muted"></span>
            </div>
          </div>
        </div>
      </div>
    </div>

    <div id="body" style="display:none">
      <div class="cols">
        <div>
          <h2>Axes <span id="axn" class="muted"></span></h2>
          <div id="axes"></div>
        </div>
        <div>
          <h2>Buttons <span id="btn-n" class="muted"></span></h2>
          <div id="buttons" class="btns"></div>
        </div>
      </div>

      <h2>Game mapping <span class="muted">(what the game receives from the connected controller)</span></h2>
      <div id="map"></div>

      <h2>Raw state</h2>
      <pre id="raw"></pre>
    </div>
  </div>`;

const el = (id) => document.getElementById(id);
const statusEl = el("status"), bodyEl = el("body");
const axesEl = el("axes"), buttonsEl = el("buttons"), mapEl = el("map"), rawEl = el("raw");

// ---- controller profile selector (persisted, shared with the in-game ControllerManager) ----------
const PROF_OPTS = [
  { id: "auto", label: "⚙️ Auto", description: "Prefer a wheel, then a pad, else the keyboard." },
  ...PROFILES.map((p) => ({ id: p.id, label: `${p.icon} ${p.label}`, description: p.description })),
];
const getSel = () => { try { return localStorage.getItem(SELECT_KEY) || "auto"; } catch { return "auto"; } };
const setSel = (id) => { try { localStorage.setItem(SELECT_KEY, id); } catch {} renderProfiles(); };

function renderProfiles() {
  const sel = getSel();
  el("prof-row").innerHTML = PROF_OPTS
    .map((o) => `<button class="prof-chip ${o.id === sel ? "on" : ""}" data-sel="${o.id}">${o.label}</button>`)
    .join("");
  el("prof-row").querySelectorAll("[data-sel]").forEach((b) =>
    b.addEventListener("click", () => setSel(b.dataset.sel)));

  const opt = PROF_OPTS.find((o) => o.id === sel);
  const rows = sel === "auto" ? []
    : settingsSummary(sel).map(([k, v]) => `<div class="k">${k}</div><div class="v">${v}</div>`).join("");
  el("prof-detail").innerHTML =
    `<div class="pd-desc">${opt.description}</div>` +
    (rows ? `<div class="prof-kv">${rows}</div>`
          : `<div class="muted">Auto-detect picks the device for you. Connect a wheel or pad and it takes over.</div>`);
}
renderProfiles();

let sig = ""; // (id + axis count + button count) -- rebuild the rows only when the shape changes

function buildRows(gp) {
  // Axes
  axesEl.innerHTML = "";
  el("axn").textContent = `(${gp.axes.length})`;
  gp.axes.forEach((_, i) => {
    const lab = AXIS_LABELS[i] || `Axis ${i}`;
    axesEl.insertAdjacentHTML("beforeend",
      `<div class="row"><div class="lab"><span class="idx">${i}</span> ${lab}</div>
       <div class="val" data-axval="${i}">0.00</div>
       <div class="bar bi"><i data-axbar="${i}"></i></div></div>`);
  });
  // Buttons
  buttonsEl.innerHTML = "";
  el("btn-n").textContent = `(${gp.buttons.length})`;
  gp.buttons.forEach((_, i) => {
    const lab = BUTTON_LABELS[i] || `Button ${i}`;
    buttonsEl.insertAdjacentHTML("beforeend",
      `<div class="btn" data-btn="${i}"><div class="bi-name"><span class="idx">${i}</span> ${lab}</div>
       <div class="bv" data-bv="${i}">0.00</div></div>`);
  });
  // Mapping rows -- for the CONNECTED device (standard pad vs G29 wheel)
  mapEl.innerHTML = "";
  activeMapping(gp).rows.forEach((m, i) => {
    mapEl.insertAdjacentHTML("beforeend",
      `<div class="map"><div class="mname">${m.name}</div><div class="msrc">${m.src}</div>
       <div class="bar ${m.kind === "bi" || m.kind === "deg" ? "bi" : ""}"><i data-mapbar="${i}"></i></div>
       <div class="val" data-mapval="${i}">0</div></div>`);
  });
}

function update(gp) {
  // Axes
  gp.axes.forEach((v, i) => {
    const valEl = axesEl.querySelector(`[data-axval="${i}"]`);
    const bar = axesEl.querySelector(`[data-axbar="${i}"]`);
    if (valEl) valEl.textContent = v.toFixed(2);
    if (bar) { // bipolar bar centred at 50%
      const half = Math.min(50, Math.abs(v) * 50);
      bar.style.left = v >= 0 ? "50%" : `${50 - half}%`;
      bar.style.width = `${half}%`;
    }
  });
  // Buttons
  gp.buttons.forEach((b, i) => {
    const cell = buttonsEl.querySelector(`[data-btn="${i}"]`);
    const bv = buttonsEl.querySelector(`[data-bv="${i}"]`);
    if (cell) cell.classList.toggle("on", b.pressed);
    if (bv) bv.textContent = b.value.toFixed(2);
  });
  // Mapping (values from the device's OWN module -- exactly what the game receives)
  const mapping = activeMapping(gp);
  const ctrl = mapping.read();
  mapping.rows.forEach((m, i) => {
    const raw = ctrl[m.key];
    const bar = mapEl.querySelector(`[data-mapbar="${i}"]`);
    const valEl = mapEl.querySelector(`[data-mapval="${i}"]`);
    if (m.kind === "gear") { // H-gate: show the selected gear (N/R/1..N), no bar
      if (valEl) valEl.textContent = gearLabel(raw);
      if (bar) { bar.style.left = "0"; bar.style.width = "0"; }
      return;
    }
    if (m.kind === "deg") { // steering-wheel angle in degrees: bipolar bar scaled to the wheel's range
      const frac = Math.max(-1, Math.min(1, (raw || 0) / m.range));
      if (valEl) valEl.textContent = `${(raw || 0).toFixed(0)}°`;
      if (bar) { const half = Math.abs(frac) * 50; bar.style.left = frac >= 0 ? "50%" : `${50 - half}%`; bar.style.width = `${half}%`; }
      return;
    }
    const num = typeof raw === "boolean" ? (raw ? 1 : 0) : raw;
    if (valEl) valEl.textContent = m.kind === "bool" ? (raw ? "ON" : "—") : num.toFixed(2);
    if (bar) {
      if (m.kind === "bi") { const half = Math.min(50, Math.abs(num) * 50);
        bar.style.left = num >= 0 ? "50%" : `${50 - half}%`; bar.style.width = `${half}%`; }
      else { bar.style.left = "0"; bar.style.width = `${Math.min(100, Math.abs(num) * 100)}%`; }
    }
  });
  // Raw
  rawEl.textContent = JSON.stringify({
    id: gp.id, index: gp.index, mapping: gp.mapping || "(non-standard)",
    axes: gp.axes.map((v) => +v.toFixed(3)),
    buttons: gp.buttons.map((b) => +b.value.toFixed(2)),
  }, null, 1);
}

// ---- G29 wheel calibration (persists wheelRangeDeg; the game reuses it) --------------------------
const calibEl = el("calib"), calibRot = el("calib-rot"), calibVal = el("calib-val"),
  calibRange = el("calib-range"), calibNum = el("calib-num"), calibClamp = el("calib-clamp");
function setupCalibration() {
  const set = (v) => {
    v = Math.max(90, Math.min(1080, Math.round(v / 10) * 10));
    calibRange.value = v; calibNum.value = v;
    calibClamp.textContent = `Full lock sends ±${v / 2}° to the car (the car clamps to its own lock).`;
    wheelCtrl.setWheelRange(v);
    if (wheelCtrl.isHardwareConnected()) refreshHid(); // keep the HID status degree readout live
  };
  calibRange.value = calibNum.value = wheelCtrl.cfg.wheelRangeDeg;
  calibClamp.textContent = `Full lock sends ±${wheelCtrl.cfg.wheelRangeDeg / 2}° to the car (the car clamps to its own lock).`;
  calibRange.addEventListener("input", () => set(+calibRange.value));
  calibNum.addEventListener("change", () => set(+calibNum.value));

  // Command the wheel's real rotation from the slider above. Two transports: browser WebHID (Chromium,
  // works on Windows/ChromeOS) and the local node-hid helper (the macOS answer -- see wheel-helper/).
  const connectBtn = el("calib-connect"), helperBtn = el("calib-helper"),
    nativeBtn = el("calib-native"), hidStatus = el("calib-hid-status");
  function refreshHid() {
    const transport = wheelCtrl.hidTransport();     // "helper" | "webhid" | null
    const on = transport !== null;
    const helperUp = transport === "helper";

    // WebHID connect button: hidden when unsupported or when the helper is already driving the wheel.
    connectBtn.style.display = (wheelCtrl.supportsHid() && !helperUp) ? "" : "none";
    connectBtn.textContent = transport === "webhid" ? "✅ Wheel connected (WebHID)" : "🔌 Connect wheel (WebHID)";
    connectBtn.disabled = transport === "webhid";

    // Helper toggle: reflects the persisted opt-in, not the live socket (which may still be connecting).
    helperBtn.textContent = wheelCtrl.helperEnabled() ? "🔧 Wheel helper: on" : "🔧 Use local wheel helper";
    helperBtn.classList.toggle("on", wheelCtrl.helperEnabled());

    nativeBtn.style.display = on ? "" : "none"; // only offer the mode switch once we hold the wheel

    if (helperUp) {
      const name = wheelCtrl.hardwareName();
      hidStatus.textContent = `✅ Wheel helper connected${name ? " · " + name : ""}. Drag the slider — the wheel obeys. Try 360°.`;
    } else if (transport === "webhid") {
      const r = wheelCtrl.hidReport(), err = wheelCtrl.hidError();
      const tag = r ? `report id ${r.reportId}, ${r.length} B` : "report ?";
      hidStatus.textContent = err
        ? `⚠️ WebHID write failed: ${err} — ${tag}. On macOS run the wheel helper (wheel-helper/) instead.`
        : `Connected via WebHID (${tag}). Drag to 360°. No movement on macOS? Use the wheel helper.`;
    } else if (wheelCtrl.helperEnabled()) {
      hidStatus.textContent = "Wheel helper enabled — waiting for it. Run: cd wheel-helper && npm start.";
    } else {
      hidStatus.textContent = wheelCtrl.supportsHid()
        ? "Connect over WebHID, or use the local wheel helper (required on macOS)."
        : "Use the local wheel helper to command the wheel (WebHID unavailable in this browser).";
    }
  }
  connectBtn.addEventListener("click", async () => {
    connectBtn.disabled = true;
    try { await wheelCtrl.connectHardware(); }
    catch (e) { hidStatus.textContent = String(e.message || e); }
    refreshHid();
  });
  helperBtn.addEventListener("click", () => {
    wheelCtrl.helperEnabled() ? wheelCtrl.disableHelper() : wheelCtrl.enableHelper();
    refreshHid();
  });
  nativeBtn.addEventListener("click", async () => {
    hidStatus.textContent = "Switching to native mode — the wheel will re-plug and re-calibrate…";
    try { await wheelCtrl.forceNativeMode(); }
    catch { refreshHid(); } // shows the ⚠️ line with the report id/length on failure
    // on success, onHidChange fires refreshHid once the wheel re-enumerates and is re-adopted.
  });
  wheelCtrl.onHidChange = refreshHid; // fires when either transport's state changes
  refreshHid();
}
setupCalibration();

function updateCalibration() {
  const st = wheelCtrl.sample(); // live wheel -> steering-wheel degrees (this is what the car receives)
  calibRot.setAttribute("transform", `rotate(${st.steerDeg})`);
  calibVal.textContent = st.steerDeg.toFixed(0);
}

function tick() {
  const gp = firstGamepad();
  const wheel = gp && isWheel(gp);
  calibEl.style.display = wheel ? "" : "none";
  if (wheel) updateCalibration();
  if (!gp) {
    statusEl.className = "status";
    statusEl.innerHTML = `<span class="hint">No controller detected.</span>
      <span class="muted"> Plug it in / pair over Bluetooth, then press a button.</span>`;
    bodyEl.style.display = "none";
    sig = "";
  } else {
    const s = `${gp.id}|${gp.axes.length}|${gp.buttons.length}`;
    if (s !== sig) { sig = s; buildRows(gp); }
    const std = (gp.mapping === "standard");
    statusEl.className = "status live";
    statusEl.innerHTML = `<span class="id">${gp.id}</span>
      <span class="muted"> — index ${gp.index}, mapping: <b style="color:${std ? "#7fd99a" : "#e0a14a"}">${gp.mapping || "non-standard"}</b>
      ${std ? "(button/axis indices below match the proposed mapping)" : "(non-standard — the proposed mapping may be off; use the indices below)"}</span>`;
    bodyEl.style.display = "";
    update(gp);
  }
}

window.addEventListener("gamepadconnected", () => { sig = ""; });
window.addEventListener("gamepaddisconnected", () => { sig = ""; });
tick();                  // render the first frame immediately (no blank flash)
setInterval(tick, 40);   // ~25 Hz -- a debug readout doesn't need 60fps, and a timer keeps polling
                         // gamepad state even in a background/unfocused tab (where rAF would pause)
