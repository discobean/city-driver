// Entry point: a minimal driving test bed (grid + box car + skids) for working
// on the vehicle physics.

import { PHYSICS_DT, PX_PER_M } from "./config.js";
import { Vehicle } from "./vehicle.js";
import { makeChassis } from "./chassis.js";
import { Camera } from "./camera.js";
import { ControllerManager } from "./controllers/manager.js";
import { createControllerPanel } from "./controllers/panel.js";
import { Renderer } from "./renderer.js";
import { createTweakPanel } from "./tweaks.js";
import { EngineAudio } from "./engineAudio.js";
import monzaTrack from "./tracks/monza.json";
import monzaScenery from "./tracks/monza-scenery.json";
import { Multiplayer } from "./mp/index.js";
import { GLRenderer } from "./gl/renderer.js";
import { skidContacts } from "./skids.js";
import { clamp, lerp } from "./utils.js";

const canvas = document.getElementById("canvas");
const ctx = canvas.getContext("2d");

// Real circuit baked from OpenStreetMap (world metres). The car spawns on it.
const track = monzaTrack;
const start = track?.start ?? { x: 0, y: 0, heading: 0 };

const speedEl = document.getElementById("speed");
const gearEl = document.getElementById("gear");
const groundEl = document.getElementById("ground");
const indTcEl = document.getElementById("ind-tc");
const indAbsEl = document.getElementById("ind-abs");
const indEscEl = document.getElementById("ind-esc");
const indGyroEl = document.getElementById("ind-gyro");
const indStallEl = document.getElementById("ind-stall");
const telemetryEl = document.getElementById("telemetry");
const helpEl = document.getElementById("help");

// ---- actors ---------------------------------------------------------------
const vehicle = new Vehicle(start.x, start.y, start.heading);

// Inherit live vehicle data and methods, overriding only the displayed pose.
// Keep the previous tick even on frames with no physics step.
const displayVehicle = Object.create(vehicle);
const previousPose = {};
function capturePose() {
  previousPose.x = vehicle.x;
  previousPose.y = vehicle.y;
  previousPose.heading = vehicle.heading;
}
capturePose();

function resetVehicle(x, y, heading) {
  vehicle.reset(x, y, heading);
  capturePose(); // never interpolate across a teleport
}

function interpolatePose(alpha) {
  displayVehicle.x = lerp(previousPose.x, vehicle.x, alpha);
  displayVehicle.y = lerp(previousPose.y, vehicle.y, alpha);
  // Vehicle integrates heading continuously without wrapping at ±π.
  displayVehicle.heading = lerp(previousPose.heading, vehicle.heading, alpha);
}
const camera = new Camera();
// Pluggable input: each device (keyboard / PS5 pad / G29 wheel) is a module that emits one normalized
// driver-intent state; the manager picks the active one. The ECU + aids in vehicle.update sit
// downstream and can still override this intent (rev limiter, TC/ABS/ESC, auto-clutch).
const controllers = new ControllerManager();
const controllerPanel = createControllerPanel(controllers);

// Crash banner + timer: shown for a beat when the chassis reports its domain
// exceeded (tipped / body into the ground), then the car resets like R.
let crashAt = null;
let airTime = 0; // seconds since all four tyres unloaded (the HUD's hang-time readout)
const crashEl = document.createElement("div");
crashEl.textContent = "CRASHED";
crashEl.style.cssText =
  "display:none;position:fixed;top:38%;left:50%;transform:translate(-50%,-50%);" +
  "font:700 42px/1 system-ui,sans-serif;letter-spacing:0.18em;color:#ff5a48;" +
  "text-shadow:0 2px 18px rgba(0,0,0,0.6);z-index:40;pointer-events:none;";
document.body.appendChild(crashEl);
const renderer = new Renderer();
const engineAudio = new EngineAudio();

// WebGL scene renderer (true 3D perspective, per-pixel z-buffer occlusion) -- the ONLY renderer. The 2D
// canvas stays on top purely as a transparent overlay (debug vectors, edge arrows, input surface).
let gl;
try {
  gl = new GLRenderer(document.getElementById("game"), canvas);
  gl.setScenery(monzaScenery); // cosmetic OSM surroundings (buildings/greenery/water/streets)
  gl.setTrack(track);
} catch (e) {
  console.error("WebGL is required and could not start", e);
  document.getElementById("game").innerHTML =
    `<div style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;` +
    `color:#e8eaed;font:16px system-ui,sans-serif;text-align:center;padding:24px">` +
    `This game needs WebGL, which your browser/device didn't provide.</div>`;
  throw e; // stop here -- there is no fallback renderer
}
// World->screen projector for the 2D overlay: the perspective ground mapping is projective (an affine
// can't express it), so project each point through the GL camera. Returns { x, y, visible }.
const glProject = (x, y, z = 0) => gl.project(x, y, z);

controllers.onFirstInput = () => {
  helpEl.classList.add("hidden");
  if (engineAudio.enabled) engineAudio.start(); // AudioContext needs a gesture
};

// ---- multiplayer ----------------------------------------------------------
// Self-contained overlay (src/mp). It connects to the Go server, draws the other
// cars + their skids, and shows a status prompt. The single-player car, physics
// and HUD below are untouched; mp is fed the local car each frame and nothing more.
const mp = new Multiplayer();
const mpStatusEl = document.createElement("div");
mpStatusEl.id = "mp-status";
document.getElementById("game").appendChild(mpStatusEl);

mp.start({
  onStatus: (s) => {
    // "connecting"/"disconnected" show the prompt; "connected" hides it.
    if (s === "connected") {
      mpStatusEl.classList.remove("show");
    } else {
      mpStatusEl.textContent =
        s === "connecting" ? "● connecting to server…" : "● server not running — offline";
      mpStatusEl.classList.toggle("warn", s !== "connecting");
      mpStatusEl.classList.add("show");
    }
  },
  onWelcome: (self) => {
    // Spread players out at spawn so they don't stack on the same grid point.
    const off = (self.slot || 0) * 4; // metres, lateral to the start heading
    const sx = start.x + Math.cos(start.heading + Math.PI / 2) * off;
    const sy = start.y + Math.sin(start.heading + Math.PI / 2) * off;
    controllers.discardShifts();
    resetVehicle(sx, sy, start.heading);
    skids.length = 0;
    prevWheel.fill(null);
  },
});

// ---- HUD toggles (overlays + sound + gearbox mode) ------------------------
const overlays = { forces: false, velocity: false, overview: false };
let overviewToggle = null; // the "Track map" toggle def, so wheel-zoom can drop out of overview
let syncCamBtn = () => {}; // set in setupToggles; also called after a right-drag grabs the view into top mode
let syncGarageBtn = () => {}; // set in setupToggles; flips the Go-to-garage / Return-to-track label

// "Car body" display toggle (Display group): show the body shell or just the wheels. Persisted, on by
// default. Read each frame and fed to gl.render (see the loop). Standalone like the gyro control.
let carBodyOn = true;
try { const s = localStorage.getItem("cd_carbody"); if (s !== null) carBodyOn = s === "1"; } catch {}

// Garage showroom screen: a separate mode (not a route) that swaps the track view for a static, spun-
// in-place car on the bare grid. inGarage gates the view + hidden HUD panels; garageDrag freezes the
// physics while the mouse is held to rotate/tilt (mirrors the crash-freeze), then it resumes on release.
let inGarage = false;
let garageDrag = false;
let garagePrevMode = "velocity"; // camera mode to restore on return to track
let garagePrevChassis = null; // saved chassis instance to restore on return to track (garage forces quarter-car)
const GARAGE_HEADING = 0; // default facing: car's forward (+x) across the fixed side-on camera -> side profile
const GARAGE_SPIN_SENS = 0.008; // rad of car yaw per pixel of horizontal drag
const GARAGE_DROP_HEIGHT = 0.3; // m -- how high SPACE lifts the car before it falls back onto its tyres
let startBtn; // engine-start button (momentary), updated each frame in updateHud
let ignBtn; // ignition toggle (key RUN/OFF), updated each frame in updateHud
let dctBtn; // DCT auto/sport toggle, shown only for the dual-clutch box (updated in updateHud)
setupToggles();

// ---- steering gyro control (bottom bar) -----------------------------------
// A self-contained RC-style stability aid: a toggle + a %-effectiveness slider
// that live in the bottom overlay bar. It writes vehicle.cfg.gyroAmount each frame
// (see the loop), so it's the single source of truth and survives preset swaps.
const gyroControl = createGyroControl();

function createGyroControl() {
  const KEY = "cd_gyro";
  let state = { on: false, pct: 0.5 };
  try {
    const s = JSON.parse(localStorage.getItem(KEY));
    if (s) state = { on: !!s.on, pct: Math.max(0, Math.min(1, s.pct ?? 0.5)) };
  } catch {}
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(state)); } catch {} };

  const el = document.createElement("div");
  el.className = "ov-btn ov-gyro";
  el.innerHTML =
    `<span class="ov-dot"></span><span>Gyro</span>` +
    `<input type="range" class="gyro-slider" min="0" max="100" step="5" title="Gyro effectiveness">` +
    `<span class="gyro-pct"></span>`;
  const slider = el.querySelector(".gyro-slider");
  const pctLbl = el.querySelector(".gyro-pct");

  const sync = () => {
    el.classList.toggle("on", state.on);
    slider.value = Math.round(state.pct * 100);
    pctLbl.textContent = state.on ? `${Math.round(state.pct * 100)}%` : "off";
  };

  // Click the pill to toggle -- but not when the click is on the slider itself.
  el.addEventListener("click", (e) => {
    if (e.target === slider) return;
    state.on = !state.on;
    sync(); save();
  });
  slider.addEventListener("input", () => {
    state.pct = parseInt(slider.value, 10) / 100;
    state.on = state.pct > 0; // dragging to 0 turns it off; up turns it on
    sync(); save();
  });
  // Don't let arrow keys on the slider leak through and steer the car.
  el.addEventListener("keydown", (e) => e.stopPropagation());

  (document.getElementById("ov-view") || document.getElementById("overlays")).appendChild(el);
  sync();

  return { amount: () => (state.on ? state.pct : 0) };
}

function setupToggles() {
  const bar = document.createElement("div");
  bar.id = "overlays";

  // The bar is organised into labelled column-groups so related controls sit
  // together: DISPLAY overlays, VIEW/aids, and the ENGINE key controls.
  const mkGroup = (id, label) => {
    const g = document.createElement("div");
    g.className = "ov-group";
    if (id) g.id = id;
    g.innerHTML = `<div class="ov-glabel">${label}</div>`;
    bar.appendChild(g);
    return g;
  };
  const gDisplay = mkGroup("ov-display", "Display");
  const gView = mkGroup("ov-view", "View");
  const gEngine = mkGroup("ov-engine", "Engine");

  // Gearbox + driveline selection now live in the Setup panel; these are the
  // remaining overlay toggles. `parent` places each in its column-group.
  const defs = [
    { code: "KeyF", label: "Force vectors", hint: "F", parent: gDisplay, get: () => overlays.forces, set: (v) => (overlays.forces = v) },
    { code: "KeyV", label: "Velocity", hint: "V", parent: gDisplay, get: () => overlays.velocity, set: (v) => (overlays.velocity = v) },
    { code: "KeyM", label: "Sound", hint: "M", parent: gDisplay, get: () => engineAudio.enabled, set: (v) => engineAudio.setEnabled(v) },
    { code: "KeyO", label: "Track map", hint: "O", parent: gView, get: () => overlays.overview, set: (v) => (overlays.overview = v) },
  ];
  for (const d of defs) {
    const btn = document.createElement("button");
    btn.className = "ov-btn";
    btn.innerHTML = `<span class="ov-dot"></span>${d.label}<kbd>${d.hint}</kbd>`;
    d.sync = () => btn.classList.toggle("on", d.get());
    btn.addEventListener("click", () => {
      d.set(!d.get());
      d.sync();
    });
    d.sync();
    d.parent.appendChild(btn);
  }
  overviewToggle = defs.find((x) => x.code === "KeyO"); // wheel-zoom uses this to exit overview

  // Camera: toggle between the overhead top view and a low follow (chase) cam. Sits by the DISPLAY
  // group; the label shows the current mode and the dot lights in follow.
  const camBtn = document.createElement("button");
  camBtn.className = "ov-btn ov-cam";
  camBtn.innerHTML = `<span class="ov-dot"></span><span class="ov-cam-lbl"></span><kbd>B</kbd>`;
  const CAM_LABELS = { top: "Top view", follow: "Follow cam", velocity: "Velocity cam", cockpit: "Cockpit" };
  syncCamBtn = () => {
    camBtn.classList.toggle("on", camera.mode !== "top");
    camBtn.querySelector(".ov-cam-lbl").textContent = CAM_LABELS[camera.mode];
  };
  camBtn.addEventListener("click", () => { camera.toggleMode(); syncCamBtn(); });
  syncCamBtn();
  gDisplay.appendChild(camBtn);

  // Car body on/off: hide the body shell and see just the wheels. Lives in the Display group on BOTH
  // screens (it survives the garage). Persisted, default on.
  const bodyBtn = document.createElement("button");
  bodyBtn.className = "ov-btn ov-body";
  bodyBtn.innerHTML = `<span class="ov-dot"></span>Car body`;
  const syncBodyBtn = () => bodyBtn.classList.toggle("on", carBodyOn);
  bodyBtn.addEventListener("click", () => {
    carBodyOn = !carBodyOn;
    syncBodyBtn();
    try { localStorage.setItem("cd_carbody", carBodyOn ? "1" : "0"); } catch {}
  });
  syncBodyBtn();
  gDisplay.appendChild(bodyBtn);

  // Garage / track switch: one button whose label flips with the mode. In the Display group, so it's
  // reachable on both screens ("Go to garage" on the track, "Return to track" in the garage).
  const garageBtn = document.createElement("button");
  garageBtn.className = "ov-btn ov-garage";
  garageBtn.innerHTML = `<span class="ov-dot"></span><span class="ov-garage-lbl"></span>`;
  syncGarageBtn = () => {
    garageBtn.classList.toggle("on", inGarage);
    garageBtn.querySelector(".ov-garage-lbl").textContent = inGarage ? "Return to track" : "Go to garage";
  };
  garageBtn.addEventListener("click", toggleGarage);
  syncGarageBtn();
  gDisplay.appendChild(garageBtn);

  // Controllers: opens the device picker (Keyboard / PS5 / G29). Shows a dot when a pad/wheel is the
  // active driver so you can see at a glance you're not on the keyboard.
  const ctrlBtn = document.createElement("button");
  ctrlBtn.className = "ov-btn ov-ctrl";
  ctrlBtn.innerHTML = `<span class="ov-dot"></span>Controllers`;
  ctrlBtn.addEventListener("click", () => controllerPanel.toggle());
  gView.appendChild(ctrlBtn);
  // Light the dot when the active device isn't the keyboard (a wheel/pad is driving).
  const syncCtrlBtn = () => ctrlBtn.classList.toggle("on", controllers.activeId !== "keyboard");
  syncCtrlBtn();
  controllers.subscribe(syncCtrlBtn);
  // Gyro (the aid) mounts itself into the VIEW group, next to Track map.

  // Ignition (toggle, key RUN/OFF) + engine-start (momentary). Two separate
  // controls like a real key: ignition enables fuel+spark; start cranks it.
  // Stacked Start-over-Ignition in the ENGINE group.
  startBtn = document.createElement("button");
  startBtn.className = "ov-btn ov-start";
  startBtn.innerHTML = `⚡ Start<kbd>I</kbd>`;
  startBtn.addEventListener("click", () => vehicle.startEngine());
  gEngine.appendChild(startBtn);

  ignBtn = document.createElement("button");
  ignBtn.className = "ov-btn ov-ign";
  ignBtn.innerHTML = `<span class="ov-dot"></span>Ignition<kbd>K</kbd>`;
  ignBtn.addEventListener("click", () => vehicle.toggleIgnition());
  gEngine.appendChild(ignBtn);

  // DCT auto/sport (shown only for the dual-clutch box, see updateHud). Lit = AUTO; pulling a
  // paddle (E/Q or R1/L1) drops it to SPORT, which unlights it; click to flip back to AUTO.
  dctBtn = document.createElement("button");
  dctBtn.className = "ov-btn ov-dct";
  dctBtn.innerHTML = `<span class="ov-dot"></span>Auto<kbd>N</kbd>`;
  dctBtn.addEventListener("click", () => vehicle.transmission.toggleAuto?.());
  gEngine.appendChild(dctBtn);

  document.getElementById("game").appendChild(bar);

  // OSM attribution -- ODbL requires crediting OpenStreetMap whenever we use their data.
  const credit = document.createElement("div");
  credit.id = "osm-credit";
  credit.textContent = `${track.label} · ${track.attribution}`;
  document.getElementById("game").appendChild(credit);

  // Keyboard shortcuts. G / L cycle the gearbox / driveline via the Setup panel
  // (which owns those dropdowns); `tweaks` is created later but only read here
  // when a key actually fires.
  window.addEventListener("keydown", (e) => {
    if (e.code === "Space" && inGarage) { e.preventDefault(); if (!e.repeat) garageDropCar(); return; } // drop the car
    if (e.code === "KeyI") return void vehicle.startEngine();
    if (e.code === "KeyK") return void vehicle.toggleIgnition();
    if (e.code === "KeyN") return void vehicle.transmission.toggleAuto?.(); // DCT auto/sport (no-op on other boxes)
    if (e.code === "KeyG") return void tweaks.cycleGearbox();
    if (e.code === "KeyL") return void tweaks.cycleDriveline();
    if (e.code === "KeyB") return void (inGarage || (camera.toggleMode(), syncCamBtn())); // cycle camera (not in the garage's fixed view)
    const d = defs.find((x) => x.code === e.code);
    if (d) {
      d.set(!d.get());
      d.sync();
    }
  });
}

// ---- RPM gauge (segmented linear tach, above the speedo) ------------------
const rpmGauge = createRpmGauge();

function createRpmGauge() {
  const wrap = document.createElement("div");
  wrap.id = "rpmgauge";
  wrap.innerHTML = `
    <div class="rpm-cap">RPM <span>×1000</span></div>
    <div class="rpm-bar"></div>
    <div class="rpm-ticks"></div>`;
  const bar = wrap.querySelector(".rpm-bar");
  const ticks = wrap.querySelector(".rpm-ticks");

  // Sit above the KM/H readout.
  const readout = document.querySelector("#hud .readout");
  readout.insertBefore(wrap, readout.firstChild);

  let segCount = 0;
  let fills = [];

  function build(n, redline) {
    bar.innerHTML = "";
    ticks.innerHTML = "";
    fills = [];
    for (let i = 0; i < n; i++) {
      const seg = document.createElement("div");
      seg.className = "rpm-seg";
      const fill = document.createElement("div");
      fill.className = "rpm-seg-fill";
      // Zone colour by where this band sits relative to redline.
      const frac = (i * 1000 + 500) / redline;
      seg.style.setProperty("--seg", frac > 0.85 ? "#ff4d4d" : frac > 0.66 ? "#ffd24a" : "#46d6ff");
      seg.appendChild(fill);
      bar.appendChild(seg);
      fills.push(fill);

      const tick = document.createElement("div");
      tick.className = "rpm-tick";
      tick.textContent = i + 1;
      ticks.appendChild(tick);
    }
    segCount = n;
  }

  return {
    update(rpm, redline) {
      const n = Math.max(1, Math.ceil(redline / 1000));
      if (n !== segCount) build(n, redline);
      for (let i = 0; i < fills.length; i++) {
        const f = Math.max(0, Math.min(1, (rpm - i * 1000) / 1000));
        fills[i].style.width = f * 100 + "%";
        fills[i].classList.toggle("lit", f > 0.02);
      }
    },
  };
}

// ---- input display (throttle / brake / steering bars) --------------------
const inputDisplay = createInputDisplay();

function createInputDisplay() {
  const wrap = document.createElement("div");
  wrap.id = "inputs";
  wrap.innerHTML = `
    <div class="in-pedals">
      <div class="in-col">
        <div class="in-track"><div class="in-fill thr" id="fill-thr"></div></div>
        <div class="in-cap">THR</div>
        <div class="in-val" id="val-thr">0%</div>
      </div>
      <div class="in-col">
        <div class="in-track"><div class="in-fill brk" id="fill-brk"></div></div>
        <div class="in-cap">BRK</div>
        <div class="in-val" id="val-brk">0%</div>
      </div>
      <div class="in-col">
        <div class="in-track"><div class="in-fill clu" id="fill-clu"></div></div>
        <div class="in-cap">CLU</div>
        <div class="in-val" id="val-clu">0%</div>
      </div>
      <div class="in-col">
        <div class="in-track"><div class="in-fill hbk" id="fill-hbk"></div></div>
        <div class="in-cap">HBK</div>
        <div class="in-val" id="val-hbk">0%</div>
      </div>
      <div class="in-wheel">
        <svg class="wheelg" viewBox="-50 -50 100 100" aria-hidden="true">
          <g id="wheelrot">
            <circle class="wg-rim" r="42"></circle>
            <line class="wg-spoke" x1="0" y1="0" x2="0" y2="40"></line>
            <line class="wg-spoke" x1="0" y1="0" x2="35" y2="-20"></line>
            <line class="wg-spoke" x1="0" y1="0" x2="-35" y2="-20"></line>
            <circle class="wg-hub" r="11"></circle>
            <rect class="wg-mark" x="-4.5" y="-50" width="9" height="13" rx="2"></rect>
          </g>
        </svg>
        <div class="in-cap">WHEEL <span class="in-val" id="val-wheeldeg">0°</span></div>
        <div class="in-ratio"><input type="range" id="ratio-slider" min="8" max="24" step="0.5" value="15"><span class="in-cap" id="ratio-lbl">15:1</span></div>
      </div>
      <div class="in-attitude">
        <canvas class="attg" id="attitude-cv"></canvas>
        <div class="in-cap">SLIP <span class="in-val" id="val-slip">0°</span></div>
      </div>
    </div>
    <div class="in-steerrow">
      <div class="in-strack"><span class="in-scenter"></span><div class="in-sfill" id="fill-str"></div></div>
      <div class="in-cap"><span id="cap-str">STEER</span> <span class="in-val" id="val-str">0°</span></div>
    </div>`;
  document.getElementById("hud").appendChild(wrap);

  const el = (id) => wrap.querySelector("#" + id);
  const fThr = el("fill-thr"), fBrk = el("fill-brk"), fClu = el("fill-clu"), fHbk = el("fill-hbk"), fStr = el("fill-str");
  const vThr = el("val-thr"), vBrk = el("val-brk"), vClu = el("val-clu"), vHbk = el("val-hbk"), vStr = el("val-str");
  const capStr = el("cap-str"); // "STEER ±NN°" -- shows the current car's max lock
  const cluCol = fClu.closest(".in-col"); // hidden only for a clutchless box (no clutch at all)
  const wheelRot = el("wheelrot"), vWheelDeg = el("val-wheeldeg");
  const ratioSlider = el("ratio-slider"), ratioLbl = el("ratio-lbl");
  let lastVehicle = null; // captured each update so the ratio slider writes to the LIVE car's cfg

  // Attitude box: a top-down mini of the car (outline + Ackermann wheels) drawn
  // with the VELOCITY vector pinned "up", so the body visibly yaws away from it
  // by the slip angle. Wheels are drawn cold-blue for now.
  const attCv = el("attitude-cv");
  const attCtx = attCv.getContext("2d");
  const vSlip = el("val-slip");
  const ATT_W = 74, ATT_H = 96; // css px
  const dpr = Math.max(1, Math.min(3, window.devicePixelRatio || 1));
  attCv.style.width = ATT_W + "px";
  attCv.style.height = ATT_H + "px";
  attCv.width = Math.round(ATT_W * dpr);
  attCv.height = Math.round(ATT_H * dpr);
  const WHEEL_COLD = "#4a90e2"; // cold-tyre blue (temperature model can drive this later)

  function roundRect(g, x, y, w, h, r) {
    const rr = Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2);
    g.beginPath();
    g.moveTo(x + rr, y);
    g.arcTo(x + w, y, x + w, y + h, rr);
    g.arcTo(x + w, y + h, x, y + h, rr);
    g.arcTo(x, y + h, x, y, rr);
    g.arcTo(x, y, x + w, y, rr);
    g.closePath();
  }

  function drawAttitude(vehicle) {
    const g = attCtx;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, ATT_W, ATT_H);
    const cfg = vehicle.cfg, L = vehicle.layout;

    // Fit: half-extents in metres (include the wheels).
    let halfLen = Math.max(cfg.cgToFront, cfg.cgToRear);
    let halfWid = cfg.halfWidth;
    for (const w of L.wheels) {
      halfLen = Math.max(halfLen, Math.abs(w.pos[0]) + w.radius);
      halfWid = Math.max(halfWid, Math.abs(w.pos[1]) + 0.25);
    }
    const margin = 9;
    const k = Math.min((ATT_W / 2 - margin) / halfWid, (ATT_H / 2 - margin) / halfLen);
    const cx = ATT_W / 2, cy = ATT_H / 2;

    // Slip angle: body-frame velocity direction. Below a small speed the vector
    // is meaningless, so hold the car upright (north == nose).
    const speed = Math.hypot(vehicle.localVx, vehicle.localVy);
    const beta = speed > 0.5 ? Math.atan2(vehicle.localVy, vehicle.localVx) : 0;

    // Fixed "north" = velocity, drawn straight up.
    if (speed > 0.5) {
      g.strokeStyle = "rgba(120,230,150,0.55)";
      g.fillStyle = "rgba(120,230,150,0.55)";
      g.lineWidth = 1.5;
      g.beginPath();
      g.moveTo(cx, cy);
      g.lineTo(cx, margin - 2);
      g.stroke();
      g.beginPath();
      g.moveTo(cx, margin - 5);
      g.lineTo(cx - 3, margin + 1);
      g.lineTo(cx + 3, margin + 1);
      g.closePath();
      g.fill();
    }

    // Car frame: rigidly rotate the whole car so its velocity vector points
    // straight up -- exactly as it looks in the main view, same chirality (so a
    // left-of-nose velocity shows the nose leaning left here too). Body coords
    // match the renderer/layout: +x forward, +y left. The global spin that puts
    // velocity up is -pi/2 - beta.
    g.save();
    g.translate(cx, cy);
    g.rotate(-Math.PI / 2 - beta);
    g.scale(k, k);

    // Body outline (rounded rect) + nose marker, like the Garage schematic.
    // Body coords match the renderer/layout: +x forward, +y left.
    g.lineWidth = 1.2 / k;
    g.strokeStyle = "rgba(255,255,255,0.7)";
    g.fillStyle = "rgba(255,255,255,0.06)";
    roundRect(g, -cfg.cgToRear, -cfg.halfWidth, cfg.cgToFront + cfg.cgToRear, cfg.halfWidth * 2, 0.5);
    g.fill();
    g.stroke();
    g.fillStyle = "rgba(240,227,160,0.85)"; // pale nose wedge at the front bumper
    g.beginPath();
    g.moveTo(cfg.cgToFront, 0);
    g.lineTo(cfg.cgToFront - 0.7, -cfg.halfWidth * 0.55);
    g.lineTo(cfg.cgToFront - 0.7, cfg.halfWidth * 0.55);
    g.closePath();
    g.fill();

    // Wheels at their true layout positions, each rotated by its own (Ackermann) steer.
    g.fillStyle = WHEEL_COLD;
    for (const lw of L.wheels) {
      const w = vehicle.wheels[lw.index];
      const wl = (w ? w.radius : 0.32) * 2; // length along rolling axis (forward)
      const ww = 0.42; // width
      g.save();
      g.translate(lw.pos[0], lw.pos[1]);
      g.rotate(w ? w.steer : 0); // same steer sign as the main-view renderer
      roundRect(g, -wl / 2, -ww / 2, wl, ww, 0.12);
      g.fill();
      g.restore();
    }
    g.restore();

    const slipDeg = beta * (180 / Math.PI);
    vSlip.textContent = Math.abs(slipDeg) < 0.5 ? "0°" : Math.abs(slipDeg).toFixed(0) + "°" + (slipDeg > 0 ? " L" : " R");
  }
  ratioSlider.addEventListener("input", () => {
    if (lastVehicle) lastVehicle.cfg.steeringRatio = parseFloat(ratioSlider.value);
    ratioLbl.textContent = `${parseFloat(ratioSlider.value).toFixed(0)}:1`;
  });

  return {
    update(controls, vehicle) {
      const t = Math.round(controls.throttle * 100);
      const b = Math.round(controls.brake * 100);
      // CLU: a driver-clutch box shows the pedal you press; the AMT shows the clutch
      // IT is working (1 - engagement), read-only; a clutchless box has none (hidden).
      const tx = vehicle.transmission;
      const cl = Math.round((tx.hasClutch ? vehicle.clutchPedal : 1 - vehicle.clutchEngagement) * 100);
      const hb = Math.round(vehicle.ebrakePedal * 100); // ramped handbrake (analogue)
      fThr.style.height = t + "%";
      vThr.textContent = t + "%";
      fBrk.style.height = b + "%";
      vBrk.textContent = b + "%";
      fClu.style.height = cl + "%";
      vClu.textContent = cl + "%";
      cluCol.style.display = tx.coupling === "clutch" || tx.coupling === "dct" ? "" : "none"; // friction-clutch boxes (manual/AMT/DCT); a converter or rigid EV reduction has none
      fHbk.style.height = hb + "%";
      vHbk.textContent = hb + "%";

      // Steering: the actual (smoothed) road-wheel angle in DEGREES (+ the car's max lock in the cap),
      // so a real wheel can be calibrated against the true lock-to-lock the sim turns. The bar fill stays
      // a fraction of lock (a visual of how close to full lock you are). + = right.
      const maxRad = vehicle.cfg.maxSteer;
      const s = Math.max(-1, Math.min(1, vehicle.steerAngle / maxRad));
      const mag = Math.abs(s) * 50;
      if (s >= 0) {
        fStr.style.left = "50%";
        fStr.style.width = mag + "%";
      } else {
        fStr.style.left = 50 - mag + "%";
        fStr.style.width = mag + "%";
      }
      const deg = vehicle.steerAngle * (180 / Math.PI);
      capStr.textContent = `STEER ±${Math.round(maxRad * (180 / Math.PI))}°`;
      vStr.textContent = Math.abs(deg) < 0.5 ? "0°" : (deg > 0 ? "R " : "L ") + Math.abs(deg).toFixed(0) + "°";

      // Steering-WHEEL graphic: rotate by the steering-wheel angle (road-wheel × ratio), so the wheel
      // spins far more than the road wheels turn -- and the ratio slider tunes that relationship live.
      lastVehicle = vehicle;
      const wheelDeg = vehicle.steerWheelAngle * (180 / Math.PI);
      wheelRot.setAttribute("transform", `rotate(${wheelDeg.toFixed(1)})`);
      vWheelDeg.textContent = Math.abs(wheelDeg) < 1 ? "0°" : (wheelDeg > 0 ? "R " : "L ") + Math.abs(wheelDeg).toFixed(0) + "°";
      if (document.activeElement !== ratioSlider) { // reflect the car's ratio, but don't fight a drag
        ratioSlider.value = vehicle.cfg.steeringRatio;
        ratioLbl.textContent = `${vehicle.cfg.steeringRatio.toFixed(0)}:1`;
      }

      drawAttitude(vehicle);
    },
  };
}

// Live physics tuning panel (sliders that edit the car's config in real time).
const tweaks = createTweakPanel(vehicle, engineAudio);

// ---- cockpit view settings (per-car, persisted) ----------------------------
// Shown only while the cockpit camera is active: a seat picker (offering only the seats THIS car
// has -- cfg.cockpitSeats, e.g. the McLaren F1's centre), strafe position offsets, aim angles and
// the lens FOV. Everything is applied ON TOP of the car's authored cockpit point and saved per car
// (cd_cockpit, keyed by preset name), so each car keeps its own view forever after. The panel writes
// camera.cockpit in place and the GL renderer reads it every frame, so every control is live.
const cockpitControl = createCockpitControl();

function createCockpitControl() {
  const KEY = "cd_cockpit";
  const DEF = { dx: 0, dy: 0, dz: 0, yaw: 0, pitch: 0, fov: camera.cockpit.fov };
  const LOOK_SENS = 0.004; // rad of aim per pixel of right-drag (mouse-look: drag right = look right)
  const YAW_MAX = (160 * Math.PI) / 180, PITCH_MAX = (75 * Math.PI) / 180;
  const FOV_MIN = 35, FOV_MAX = 110;
  let store = {}; // presetName -> saved { seat, dx, dy, dz, yaw, pitch, fov }
  try { store = JSON.parse(localStorage.getItem(KEY)) || {}; } catch {}
  let carName = null; // which car camera.cockpit currently reflects; a preset swap re-adopts
  let shown = false;
  let saveT = 0;

  const cp = () => camera.cockpit;
  // The car's seat API: which seats exist, from the preset's cockpitSeats letters. The UI offers
  // exactly these -- a car with no "C" simply never shows a centre option.
  const seatsOf = () => {
    const s = typeof vehicle.cfg.cockpitSeats === "string" ? vehicle.cfg.cockpitSeats : "LR";
    const list = [..."LCR"].filter((k) => s.includes(k));
    return list.length ? list : ["R"];
  };
  // Default seat = right-hand (drive on the left of the road), else centre, else whatever exists.
  const pickSeat = (pref) => {
    const seats = seatsOf();
    if (pref && seats.includes(pref)) return pref;
    return seats.includes("R") ? "R" : seats.includes("C") ? "C" : seats[0];
  };

  const el = document.createElement("div");
  el.id = "cockpit-panel";
  el.innerHTML = `
    <div class="ck-title">Cockpit view</div>
    <div class="ck-row ck-seats"><span class="ck-cap">Seat</span>
      <button data-seat="L">Left</button><button data-seat="C">Centre</button><button data-seat="R">Right</button>
    </div>
    <div class="ck-sec">Position</div>
    <div class="ck-sec ck-sec-aim">Aim</div>
    <div class="ck-sec ck-sec-lens">Perspective</div>
    <button class="ck-reset">Reset to car default</button>
    <div class="ck-hint">right-drag: look around · scroll: zoom</div>`;

  // Slider rows. Angles are edited in degrees but stored in radians (what the renderer consumes).
  const D = Math.PI / 180;
  const defs = [
    { sec: "", label: "Fwd / back", min: -2, max: 2, step: 0.02, unit: "m",
      get: () => cp().dx, set: (v) => (cp().dx = v), fmt: (v) => v.toFixed(2) },
    { sec: "", label: "Left / right", min: -1, max: 1, step: 0.02, unit: "m",
      get: () => cp().dy, set: (v) => (cp().dy = v), fmt: (v) => v.toFixed(2) },
    { sec: "", label: "Down / up", min: -1, max: 1, step: 0.02, unit: "m",
      get: () => cp().dz, set: (v) => (cp().dz = v), fmt: (v) => v.toFixed(2) },
    { sec: "-aim", label: "Left / right", min: -160, max: 160, step: 1, unit: "°",
      get: () => cp().yaw / D, set: (v) => (cp().yaw = v * D), fmt: (v) => v.toFixed(0) },
    { sec: "-aim", label: "Down / up", min: -75, max: 75, step: 1, unit: "°",
      get: () => cp().pitch / D, set: (v) => (cp().pitch = v * D), fmt: (v) => v.toFixed(0) },
    { sec: "-lens", label: "Field of view", min: FOV_MIN, max: FOV_MAX, step: 1, unit: "°",
      get: () => cp().fov, set: (v) => (cp().fov = v), fmt: (v) => v.toFixed(0) },
  ];
  // Each row lands after its section header; the cursor keeps rows of a section in defs order.
  const cursor = {
    "": el.querySelector(".ck-sec:not(.ck-sec-aim):not(.ck-sec-lens)"),
    "-aim": el.querySelector(".ck-sec-aim"),
    "-lens": el.querySelector(".ck-sec-lens"),
  };
  for (const d of defs) {
    const row = document.createElement("label");
    row.className = "ck-row";
    row.innerHTML = `<span class="ck-cap">${d.label}</span><input type="range" min="${d.min}" max="${d.max}" step="${d.step}"><span class="ck-val"></span>`;
    d.input = row.querySelector("input");
    d.val = row.querySelector(".ck-val");
    d.input.addEventListener("input", () => {
      d.set(parseFloat(d.input.value));
      syncVals();
      scheduleSave();
    });
    cursor[d.sec].after(row);
    cursor[d.sec] = row;
  }

  const seatBtns = [...el.querySelectorAll(".ck-seats button")];
  for (const b of seatBtns) {
    b.addEventListener("click", () => {
      cp().seat = b.dataset.seat;
      syncSeats();
      scheduleSave();
    });
  }
  el.querySelector(".ck-reset").addEventListener("click", () => {
    delete store[carName]; // back to the car's authored cockpit point
    persist();
    adopt(carName);
  });
  // Don't let arrow keys on the sliders leak through and steer the car.
  el.addEventListener("keydown", (e) => e.stopPropagation());
  document.getElementById("game").appendChild(el);

  function syncSeats() {
    const seats = seatsOf();
    for (const b of seatBtns) {
      b.style.display = seats.includes(b.dataset.seat) ? "" : "none";
      b.classList.toggle("on", cp().seat === b.dataset.seat);
    }
  }
  function syncVals() {
    for (const d of defs) {
      d.input.value = d.get();
      d.val.textContent = d.fmt(d.get()) + d.unit;
    }
  }

  // Persistence: debounced (drags fire per pixel), whole-store JSON keyed by preset name.
  function persist() {
    try { localStorage.setItem(KEY, JSON.stringify(store)); } catch {}
  }
  function scheduleSave() {
    clearTimeout(saveT);
    saveT = setTimeout(() => {
      const c = cp();
      store[carName] = { seat: c.seat, dx: c.dx, dy: c.dy, dz: c.dz, yaw: c.yaw, pitch: c.pitch, fov: c.fov };
      persist();
    }, 250);
  }

  // Load this car's saved cockpit view (or the car's defaults) into the live camera state.
  function adopt(name) {
    carName = name;
    const s = store[name];
    const c = cp();
    c.seat = pickSeat(s?.seat);
    c.dx = s?.dx ?? DEF.dx;
    c.dy = s?.dy ?? DEF.dy;
    c.dz = s?.dz ?? DEF.dz;
    c.yaw = s?.yaw ?? DEF.yaw;
    c.pitch = s?.pitch ?? DEF.pitch;
    c.fov = s?.fov ?? DEF.fov;
    syncSeats();
    syncVals();
  }

  return {
    // Per-frame: panel visibility follows the camera mode, and a preset swap re-adopts that car's
    // saved view (the seat roster can change with the car -- e.g. into or out of the McLaren F1).
    tick() {
      const name = tweaks.currentPreset();
      if (name !== carName) adopt(name);
      const show = camera.mode === "cockpit" && !inGarage;
      if (show !== shown) {
        shown = show;
        el.classList.toggle("show", show);
        if (show) syncSeats(); // cfg can change without a preset swap (garage edits) -- refresh on entry
      }
    },
    // Right-drag mouse-look: drag right = look right, drag down = look down. Clamped to the slider range.
    nudgeLook(dxPx, dyPx) {
      const c = cp();
      c.yaw = clamp(c.yaw + dxPx * LOOK_SENS, -YAW_MAX, YAW_MAX);
      c.pitch = clamp(c.pitch - dyPx * LOOK_SENS, -PITCH_MAX, PITCH_MAX);
      syncVals();
      scheduleSave();
    },
    // Mouse-wheel: zoom = lens FOV (scroll up = narrower = closer), the cockpit's take on zoomBy.
    nudgeFov(deltaY) {
      cp().fov = clamp(cp().fov + deltaY * 0.02, FOV_MIN, FOV_MAX);
      syncVals();
      scheduleSave();
    },
    // Double right-click: recentre the aim (position/seat/lens stay).
    resetAim() {
      cp().yaw = 0;
      cp().pitch = 0;
      syncVals();
      scheduleSave();
    },
    _debug: () => ({ carName, store }),
  };
}

// Exposed for debugging / tuning in the console.
window.__game = { vehicle, camera, controllers, tweaks, cockpitControl, inputDisplay, rpmGauge, engineAudio, ctx, renderer, mp, get skids() { return skids; } };

// Skid marks: ring buffer of oriented contact-cell stamps. The tyre model decides when rubber is
// laid: marks come from the frictional power a SLIDING contact patch dissipates
// (w.slidePower = |F|*Vs), normalised by the car's static corner load so the
// thresholds read as m/s-of-slide at nominal load in every car. A gripping
// (stick) patch or an unloaded (airborne) wheel dissipates nothing -> no mark.
// Footprint stamps are much shorter than the old swept ribbons, so retain an
// order of magnitude more of them to preserve a comparable stretch of road.
const SKID_MAX = 90000;
const SKID_MIN_SLIP = 2.0; // load-weighted slide m/s before a mark appears
const SKID_FULL_SLIP = 14; // load-weighted slide m/s for a full-darkness mark
const skids = [];
const prevWheel = [new Map(), new Map(), new Map(), new Map()];

// ---- canvas sizing (devicePixelRatio aware) -------------------------------
function resize() {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = window.innerWidth;
  const h = window.innerHeight;
  canvas.width = Math.floor(w * dpr);
  canvas.height = Math.floor(h * dpr);
  canvas.style.width = w + "px";
  canvas.style.height = h + "px";
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  camera.resize(w, h);
  if (gl) gl.resize(w, h);
}
window.addEventListener("resize", resize);

// Mouse-wheel zoom: a manual zoom multiplier on top of the speed-based auto-zoom.
// Scrolling also drops out of the track-map overview so the change is visible at once.
canvas.addEventListener(
  "wheel",
  (e) => {
    e.preventDefault();
    if (overlays.overview && overviewToggle) {
      overviewToggle.set(false);
      overviewToggle.sync();
    }
    // Cockpit: there's no eye distance to zoom, so the wheel drives the lens (FOV) instead.
    if (camera.mode === "cockpit") return void cockpitControl.nudgeFov(e.deltaY);
    camera.zoomBy(Math.exp(-e.deltaY * 0.0015)); // scroll up = in, down = out (exp handles wheel + trackpad)
  },
  { passive: false }
);

// ---- orbit camera (right-mouse drag) --------------------------------------
// Hold the right mouse button and drag to swing the view around the car, like
// the orbit control in a 3D modeller. Horizontal drag = yaw; vertical drag
// raises/lowers the camera between straight-down and a low, oblique angle.
// Grabbing the view from a follow/velocity cam switches to TOP mode in place
// (holding the current angle -- see Camera._grabToTop), so you can orbit freely
// and keep driving; the VIEW button cycles back. Double right-click snaps back
// to straight-down.
const ORBIT_SENS = 0.006; // rad of yaw per pixel of horizontal drag
const TILT_SENS = 0.006; // rad of tilt per pixel of vertical drag (~200 px = full range)
let orbiting = false;
let orbitX = 0, orbitY = 0;
let lastRightDown = 0;

canvas.addEventListener("contextmenu", (e) => e.preventDefault()); // no menu on right-click
canvas.addEventListener("mousedown", (e) => {
  if (inGarage) {
    // Garage: either button grabs the car. Horizontal drag spins it, vertical drag tilts the view.
    // Physics freezes for the duration (garageDrag) so the rotation isn't fought, then resumes on release.
    if (e.button !== 0 && e.button !== 2) return;
    e.preventDefault();
    controllers.discardShifts();
    garageDrag = true;
    orbitX = e.clientX;
    orbitY = e.clientY;
    return;
  }
  if (e.button !== 2) return; // right button only
  e.preventDefault();
  const t = performance.now();
  if (t - lastRightDown < 300) { // double right-click -> reset the view (cockpit: recentre the aim)
    if (camera.mode === "cockpit") cockpitControl.resetAim();
    else camera.resetView();
    orbiting = false;
    lastRightDown = 0;
    return;
  }
  lastRightDown = t;
  orbiting = true;
  orbitX = e.clientX;
  orbitY = e.clientY;
});
window.addEventListener("mousemove", (e) => {
  if (garageDrag) {
    const dx = e.clientX - orbitX;
    const dy = e.clientY - orbitY;
    orbitX = e.clientX;
    orbitY = e.clientY;
    vehicle.heading += dx * GARAGE_SPIN_SENS; // spin the CAR in place (camera stays put)
    vehicle.yawRate = 0; // no residual yaw when the physics resumes on release
    camera.garageTilt(dy * TILT_SENS); // vertical drag raises/lowers the eye
    return;
  }
  if (!orbiting) return;
  const dx = e.clientX - orbitX;
  const dy = e.clientY - orbitY;
  orbitX = e.clientX;
  orbitY = e.clientY;
  // Cockpit: a right-drag is mouse-LOOK (turn your head), not an orbit -- grabbing into top mode
  // would yank you out of the car.
  if (camera.mode === "cockpit") return void cockpitControl.nudgeLook(dx, dy);
  // Drag RIGHT and the scene swings LEFT on screen (drag left and it swings right) -- the negation is
  // the whole of that convention; dx>0 is rightward, and that sweep decreases the yaw.
  camera.orbitBy(-dx * ORBIT_SENS);
  // Drag DOWN to raise the camera (more overhead); drag UP to lower it into an oblique/chase angle.
  // (dy>0 is downward, and raising the camera increases the tilt.)
  camera.tiltBy(dy * TILT_SENS);
  syncCamBtn(); // the drag may have grabbed a chase cam into top mode -- keep the VIEW button label in step
});
const endOrbit = (e) => {
  if (garageDrag && (!e || e.button === 0 || e.button === 2)) {
    controllers.discardShifts();
    garageDrag = false;
  }
  if (!e || e.button === 2) orbiting = false;
};
window.addEventListener("mouseup", endOrbit);
window.addEventListener("blur", () => { orbiting = false; garageDrag = false; });

// ---- garage screen --------------------------------------------------------
// Enter/leave the showroom. The two views are independent: entering resets the car to the garage
// origin (a clean, centred pose), leaving resets it back to the track spawn. The renderer swaps to the
// bare grid (setGarage), the camera takes its fixed side-on pose, and CSS hides the driving HUD.
function enterGarage() {
  if (inGarage) return;
  inGarage = true;
  garageDrag = false;
  garagePrevMode = camera.mode;
  // Run the garage on the quarter-car ride model: it's the only chassis with a real vertical/airborne
  // DOF, so the SPACE drop (and any suspension motion) is genuine physics. Swap only the INSTANCE, not
  // vehicle.chassisName -- the configured chassis (what the tuning panel shows and persists) is left
  // untouched, so tuning in the garage can't silently overwrite the user's choice. Restored on exit.
  garagePrevChassis = null;
  if (vehicle.chassisName !== "quarter") {
    garagePrevChassis = vehicle.chassis;
    vehicle.chassis = makeChassis("quarter", vehicle.cfg, vehicle.layout);
  }
  controllers.discardShifts();
  resetVehicle(0, 0, GARAGE_HEADING);
  // Park it: shutOff() cuts the ignition AND stops the flywheel so the showroom car truly just sits (see
  // vehicle.shutOff -- ignition-off alone leaves a torque-converter auto creeping on the coasting crank).
  // Physics still run when not dragging; the car just sits. exitGarage's reset() re-spawns the engine on.
  vehicle.shutOff();
  skids.length = 0;
  prevWheel.fill(null);
  crashAt = null;
  crashEl.style.display = "none";
  camera.enterGarage();
  gl.setGarage(true);
  document.getElementById("game").classList.add("in-garage");
  syncGarageBtn();
}
function exitGarage() {
  if (!inGarage) return;
  inGarage = false;
  garageDrag = false;
  if (garagePrevChassis) vehicle.chassis = garagePrevChassis; // restore the configured chassis instance
  garagePrevChassis = null;
  controllers.discardShifts();
  resetVehicle(start.x, start.y, start.heading);
  vehicle.shutOff(); // leave the track car OFF too (off everywhere) -- press I / Start to drive
  skids.length = 0;
  prevWheel.fill(null);
  camera.setMode(garagePrevMode);
  gl.setGarage(false);
  document.getElementById("game").classList.remove("in-garage");
  syncCamBtn();
  syncGarageBtn();
}
function toggleGarage() { inGarage ? exitGarage() : enterGarage(); }

// SPACE in the garage: lift the whole car GARAGE_DROP_HEIGHT into the air at its static ride stroke,
// then let it fall. No animation -- the quarter-car heave DOF integrates the drop: the tyres leave the
// road (no patch force), gravity pulls it down, and the tyre + suspension springs compress and settle
// on landing. Raising body heave (z) and every wheel hub (zw) by the same amount keeps the suspension
// at its parked stroke at release, so the fall starts clean. Ignored mid-air (don't re-launch a jump).
function garageDropCar() {
  if (!inGarage) return;
  const ch = vehicle.chassis;
  if (!Array.isArray(ch.zw)) return; // quarter-car only (it owns the wheel-hub heave state)
  if ((ch.heightAboveGround || 0) > 0.03) return; // already airborne -- let it land first
  ch.z += GARAGE_DROP_HEIGHT;
  ch.vz = 0; ch.p = 0; ch.q = 0;
  for (let i = 0; i < ch.zw.length; i++) { ch.zw[i] += GARAGE_DROP_HEIGHT; ch.vzw[i] = 0; }
}

// ---- skid marks -----------------------------------------------------------
// Lay a mark under any wheel whose contact patch is actually sliding (spin,
// lockup, or lateral slide); darkness scales with the frictional power the
// slide dissipates, so light wheels fade the mark and airborne wheels lay none.
function updateSkids(dt) {
  const fresh = []; // stamps laid this frame (also handed to multiplayer to relay)
  const N0 = (vehicle.cfg.mass * 9.81) / 4; // static corner load (N)
  for (let i = 0; i < 4; i++) {
    const ss = vehicle.wheels[i].slidePower / N0; // load-weighted slide speed (m/s)
    const contacts = skidContacts(vehicle, i);
    const previous = prevWheel[i] instanceof Map ? prevWheel[i] : new Map();
    const next = new Map();
    if (ss > SKID_MIN_SLIP) {
      const baseAlpha = Math.max(
        0.12,
        Math.min(1, (ss - SKID_MIN_SLIP) / (SKID_FULL_SLIP - SKID_MIN_SLIP))
      );
      for (const contact of contacts) {
        const prev = previous.get(contact.key);
        const spacing = Math.max(0.008, 0.45 * Math.min(contact.width, contact.length));
        const emit = (t) => {
          const lerp = (a, b) => a + (b - a) * t;
          let fx = prev ? lerp(prev.fx, contact.fx) : contact.fx;
          let fy = prev ? lerp(prev.fy, contact.fy) : contact.fy;
          const fm = Math.hypot(fx, fy) || 1; fx /= fm; fy /= fm;
          const stamp = {
            x: prev ? lerp(prev.x, contact.x) : contact.x,
            y: prev ? lerp(prev.y, contact.y) : contact.y,
            fx, fy, lx: -fy, ly: fx,
            length: prev ? lerp(prev.length, contact.length) : contact.length,
            width: prev ? lerp(prev.width, contact.width) : contact.width,
            a: Math.min(1, baseAlpha * contact.loadScale),
          };
          skids.push(stamp); fresh.push(stamp);
        };
        let toNext = spacing, idle = 0;
        if (!prev) {
          emit(1);
        } else {
          const distance = Math.hypot(contact.x - prev.x, contact.y - prev.y);
          toNext = prev.toNext ?? spacing;
          let emitted = false;
          while (distance > 0 && toNext <= distance) {
            emit(toNext / distance);
            emitted = true;
            toNext += spacing;
          }
          toNext -= distance;
          // A locked-wheel burnout deposits rubber without translating its
          // footprint. Re-stamp at a physical-time cadence, not once per frame.
          idle = emitted ? 0 : (prev.idle || 0) + dt;
          if (idle >= 0.1) { emit(1); idle %= 0.1; }
        }
        next.set(contact.key, { ...contact, toNext, idle });
      }
    } else if (ss > SKID_MIN_SLIP * 0.7) {
      for (const contact of contacts) next.set(contact.key, contact);
    }
    // Per-strip continuity: a lifted shoulder disappears without bridging a
    // black ribbon across the part of the tread that is no longer touching.
    prevWheel[i] = next;
  }
  if (skids.length > SKID_MAX) skids.splice(0, skids.length - SKID_MAX);
  return fresh;
}

// ---- Shift feedback --------------------------------------------------------
// Red is state-driven (held + not in gear yet, see updateHud); a gear change
// gives a brief yellow confirm.
let gearFlashTimer = null;
function onShiftEvent(ev) {
  if (ev === "engaged") {
    engineAudio.playClash(0.12); // soft clunk as the dogs mesh
    gearEl.classList.add("shifted"); // brief yellow confirm
    clearTimeout(gearFlashTimer);
    gearFlashTimer = setTimeout(() => gearEl.classList.remove("shifted"), 320);
  }
}

// ---- HUD ------------------------------------------------------------------
const DEG = 180 / Math.PI;
// A damped + hysteresis km/h readout: smooths the (noisy) input like a real
// needle, then only repaints the digit once the smoothed value has clearly
// crossed into a new integer, so jitter can't flick it back and forth.
function makeSpeedReadout() {
  let display = 0;
  let shown = 0;
  return (targetKmh, dt) => {
    display += (targetKmh - display) * (1 - Math.exp(-dt / 0.28)); // ~0.28s
    if (targetKmh < 0.5 && display < 0.6) display = 0;
    if (display === 0) shown = 0;
    else if (Math.abs(display - shown) >= 0.75) shown = Math.round(display);
    return shown;
  };
}
const wheelReadout = makeSpeedReadout(); // driven-wheel speed (the big speedo)
const groundReadout = makeSpeedReadout(); // true over-ground speed
function updateHud(dt = 1 / 60) {
  speedEl.textContent = wheelReadout(vehicle.wheelSpeed * 3.6, dt);
  groundEl.textContent = groundReadout(vehicle.speed * 3.6, dt) + " km/h";
  gearEl.textContent = vehicle.gearLabel;
  // Red while a shift key is held and it hasn't slotted in yet; the yellow
  // post-shift confirm wins for its brief moment, so don't fight it here.
  gearEl.classList.toggle("shifting", vehicle.shifting);
  if (vehicle.shifting) gearEl.classList.remove("shifted");
  indTcEl.classList.toggle("on", vehicle.tcActive);
  indAbsEl.classList.toggle("on", vehicle.absActive);
  indEscEl.classList.toggle("on", vehicle.escActive);
  indTcEl.classList.toggle("armed", vehicle.cfg.tcAmount > 0);
  indAbsEl.classList.toggle("armed", vehicle.cfg.absAmount > 0);
  indEscEl.classList.toggle("armed", vehicle.cfg.escAmount > 0);
  indGyroEl.classList.toggle("on", vehicle.gyroActive);
  indGyroEl.classList.toggle("armed", vehicle.cfg.gyroAmount > 0);

  // Engine stall / ignition state -- capability-driven. The UI asks the powerplant
  // what it has: an EV motor has no starter and no ignition (and never stalls), so
  // those controls hide entirely. A petrol engine shows both; the STALL light tracks
  // the engine itself (dead with the key on -> needs a restart / bump).
  const pp = vehicle.powerplant;
  startBtn.style.display = pp.hasStarter ? "" : "none";
  ignBtn.style.display = pp.hasIgnition ? "" : "none";
  const ignOn = vehicle.ignitionOn;
  const stalled = pp.hasIgnition && ignOn && !vehicle.engineRunning;
  indStallEl.classList.toggle("on", stalled);
  ignBtn.classList.toggle("on", ignOn); // lit = key in RUN
  startBtn.classList.toggle("alert", stalled); // pulse the start button when dead but keyed on
  startBtn.classList.toggle("dim", !ignOn); // can't crank with the key off

  // DCT auto/sport: the button only exists for the dual-clutch box; lit = AUTO, dim = SPORT.
  const tx = vehicle.transmission;
  const isDct = tx.name === "dct";
  dctBtn.style.display = isDct ? "" : "none";
  if (isDct) {
    dctBtn.classList.toggle("on", tx.autoMode);
    dctBtn.childNodes[1].textContent = tx.autoMode ? "Auto" : "Sport"; // childNodes: [dot, label-text, kbd]
  }

  // Physics telemetry, handy while tuning. The air line (height + hang time)
  // appears while all four tyres are unloaded -- a live readout of the jump
  // that doubles as a manual oracle for the flight physics.
  const airborne = vehicle.wheels.every((w) => w.load === 0);
  airTime = airborne ? airTime + dt : 0;
  const airLine = airborne
    ? `<br>air <b>${Math.max(0, vehicle.chassis.heightAboveGround).toFixed(1)}</b> m  <b>${airTime.toFixed(1)}</b> s`
    : "";
  // Camera readout (bottom of the panel): live zoom + tilt so a preferred view can be dialled in by
  // eye (wheel-zoom / right-drag-tilt) and the numbers read off to set as per-cam defaults. Zoom is the
  // effective on-screen scale (× the PX_PER_M base, folds in the speed zoom-out); tilt is the camera
  // elevation (90° = straight down, low = chase). "cam" names the active mode.
  const camLine =
    `<br>cam <b>${camera.mode}</b><br>` +
    `zoom <b>${(camera.scale / PX_PER_M).toFixed(1)}×</b>  tilt <b>${(camera.viewTilt * DEG).toFixed(0)}°</b>`;
  telemetryEl.innerHTML =
    `gear <b>${vehicle.gearLabel}</b>  rpm <b>${Math.round(vehicle.rpm)}</b><br>` +
    `fwd <b>${vehicle.localVx.toFixed(1)}</b> m/s<br>` +
    `lat <b>${vehicle.localVy.toFixed(1)}</b> m/s<br>` +
    `slip F <b>${(vehicle.slipFront * DEG).toFixed(0)}°</b> R <b>${(vehicle.slipRear * DEG).toFixed(0)}°</b><br>` +
    `rear spin <b>${vehicle.rearSlipRatio.toFixed(2)}</b><br>` +
    `yaw <b>${(vehicle.yawRate * DEG).toFixed(0)}°/s</b>` + airLine + camLine;
}

// ---- fixed-timestep loop --------------------------------------------------
// Overview camera: centre on the circuit and zoom so the whole thing fits (with a margin).
function fitCameraToTrack() {
  const b = track.bounds;
  const spanX = Math.max(b.maxX - b.minX, 1);
  const spanY = Math.max(b.maxY - b.minY, 1);
  camera.x = (b.minX + b.maxX) / 2;
  camera.y = (b.minY + b.maxY) / 2;
  camera.scale = Math.min(camera.viewW / (spanX * 1.1), camera.viewH / (spanY * 1.1));
}

let last = performance.now();
let acc = 0;

function frame(now) {
  let dt = (now - last) / 1000;
  last = now;
  if (dt > 0.1) dt = 0.1;
  acc += dt;

  // Tell the controllers THIS car's full-lock steering-wheel degrees so relative devices (keyboard, stick)
  // scale full deflection to full lock (a real wheel ignores it -- it sends absolute degrees, car clamps).
  // maxSteer/ratio can change with a preset swap or garage tweak, so refresh it every frame (two multiplies).
  controllers.setSteeringReference(vehicle.cfg.maxSteer, vehicle.cfg.steeringRatio);
  const controls = controllers.sample(dt, crashAt !== null || garageDrag);
  vehicle.cfg.gyroAmount = gyroControl.amount(); // live steering-gyro effectiveness (0 = off)
  cockpitControl.tick(); // cockpit panel visibility + per-car (preset) view adoption
  if (controls.reset) {
    controllers.discardShifts();
    resetVehicle(start.x, start.y, start.heading);
    vehicle.shutOff(); // R spawns the car OFF -- press I / Start to drive (matches the garage + car-swap)
    skids.length = 0;
    prevWheel.fill(null);
    crashAt = null;
    crashEl.style.display = "none";
  }

  // Crash-reset: the chassis reports when the DRIVING model's domain ended --
  // body into the ground, or tipped past the static rollover angle while in
  // contact. Show the wreck for a beat (the player should see what happened),
  // then reset exactly like the R key.
  if (vehicle.chassis.domainExceeded && crashAt === null) {
    crashAt = now;
    crashEl.style.display = "block";
  }
  if (crashAt !== null && now - crashAt > 900) {
    controllers.discardShifts();
    resetVehicle(start.x, start.y, start.heading);
    vehicle.shutOff(); // recover from a crash OFF too (off everywhere) -- press I / Start to resume driving
    skids.length = 0;
    prevWheel.fill(null);
    crashAt = null;
    crashEl.style.display = "none";
  }

  // During the crash beat the physics is FROZEN: the chassis has declared its
  // own domain exceeded, so integrating further only produces garbage -- the
  // roll/heave runaway keeps running and the body visibly sails away from its
  // wheels. Freeze-frame the wreck at the moment the model stopped being true,
  // show it for the beat, then reset.
  // ...and likewise frozen while the car is being grabbed in the garage (see garageDrag): the drag
  // writes heading directly, so integrating would fight it; releasing the mouse resumes the physics.
  let steps = 0;
  while (acc >= PHYSICS_DT && steps < 8) {
    capturePose();
    if (crashAt === null && !garageDrag) vehicle.update(PHYSICS_DT, controllers.forStep(controls));
    acc -= PHYSICS_DT;
    steps++;
  }

  // The transmission runs inside update(); pick up its one-shot shift feedback.
  if (vehicle.shiftEvent) {
    onShiftEvent(vehicle.shiftEvent);
    vehicle.shiftEvent = null;
  }

  const newSkids = updateSkids(dt);
  mp.update(dt, vehicle, newSkids); // relay our state + skids, ease remote cars
  inputDisplay.update(controls, vehicle);
  rpmGauge.update(vehicle.rpm, vehicle.cfg.redlineRpm);

  // Engine sound: loudness + pitch follow crank speed; throttle adds load.
  engineAudio.update(vehicle.rpm, vehicle._throttleAmt, vehicle.engineRunning, vehicle.cranking);

  // Draw one tick behind real time. Snap when frozen or catching up after a slow frame.
  interpolatePose(crashAt !== null || garageDrag ? 1 : clamp(acc / PHYSICS_DT, 0, 1));
  camera.update(dt, displayVehicle);
  camera.overview = !!(overlays.overview && track); // the overview fit overrides even the cockpit eye
  if (camera.overview) fitCameraToTrack(); // "O" -- pull back to see the whole circuit

  // WebGL draws the whole scene (ground/track/skids/cars, z-buffer occlusion). The 2D canvas above it
  // carries only the transparent debug overlays, projected through the GL camera (see glProject).
  ctx.clearRect(0, 0, camera.viewW, camera.viewH);
  gl.render({ camera, vehicle: displayVehicle, skids, world: mp.world, bodyColor: mp.self?.color, showBody: carBodyOn });
  renderer.drawOverlaysProjected(ctx, displayVehicle, overlays.forces, overlays.velocity, glProject);

  // Off-screen player arrows live in screen space (no camera transform).
  mp.drawEdgeArrows(ctx, camera, glProject);

  updateHud(dt);
  requestAnimationFrame(frame);
}

resize();
requestAnimationFrame(frame);
