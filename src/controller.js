// /controller -- gamepad debug screen. Reads the W3C Gamepad API and shows the LIVE state of any
// connected controller (PS5 DualSense, Xbox, etc.): every axis + every button, plus the game mapping
// so you can watch the controller produce throttle / brake / steer / etc. The "Proposed game mapping"
// panel reads the SAME shared bindings (gamepad.js) the live game uses (src/input.js), so what you see
// here is exactly what drives the car.

import { firstGamepad, readGamepad, MAPPING } from "./gamepad.js";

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

    <div id="status" class="status"></div>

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

      <h2>Proposed game mapping <span class="muted">(standard mapping — what we'd wire into the game)</span></h2>
      <div id="map"></div>

      <h2>Raw state</h2>
      <pre id="raw"></pre>
    </div>
  </div>`;

const el = (id) => document.getElementById(id);
const statusEl = el("status"), bodyEl = el("body");
const axesEl = el("axes"), buttonsEl = el("buttons"), mapEl = el("map"), rawEl = el("raw");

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
  // Mapping rows (labels from the SHARED binding table)
  mapEl.innerHTML = "";
  MAPPING.forEach((m, i) => {
    mapEl.insertAdjacentHTML("beforeend",
      `<div class="map"><div class="mname">${m.name}</div><div class="msrc">${m.src}</div>
       <div class="bar ${m.kind === "bi" ? "bi" : ""}"><i data-mapbar="${i}"></i></div>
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
  // Mapping (values from the SHARED readGamepad -- exactly what the game receives)
  const ctrl = readGamepad(gp);
  MAPPING.forEach((m, i) => {
    const raw = ctrl[m.key];
    const num = typeof raw === "boolean" ? (raw ? 1 : 0) : raw;
    const bar = mapEl.querySelector(`[data-mapbar="${i}"]`);
    const valEl = mapEl.querySelector(`[data-mapval="${i}"]`);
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

function tick() {
  const gp = firstGamepad();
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
