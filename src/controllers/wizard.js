// The mapping wizard: a modal that walks the user through binding every control, one at a time, by
// actually pressing it. It reads live pad + keyboard input each frame, detects which single source moved
// the most since the step began, and records that as the binding (see ./custom.js for how they're read).
//
// Two capture styles:
//   * ANALOG steps (throttle/brake, steer L/R) confirm on Space/Enter/Capture -- you hold the control at
//     the extreme, then confirm, so we can also read a pedal's rest<->full endpoints for calibration.
//   * DIGITAL steps (handbrake, paddles, clutch, reset, gate buttons) auto-capture the instant a clear
//     press appears -- you just tap the control.
// A source already held when a step BEGINS is baselined out, so a still-held confirm key or a leftover
// paddle can't be mis-captured as the next binding.
//
// On finish it persists the mapping and switches the game onto the custom device (the user's ask:
// "custom by default once mapped"). Re-running it just overwrites -- reconfigure any time.

import { firstPad } from "../gamepad.js";
import { saveCustom, describeBinding, keyLabel } from "./defaults.js";

const ACCENT = "#ffcc44";
const CONFIRM = new Set(["Space", "Enter"]); // never bindable -- they advance the wizard
const MAX_GEARS = 8;
const STILL = 0.12;        // per-frame input change below which everything counts as "quiet"
const SETTLE_FRAMES = 6;   // consecutive quiet frames before a tap step arms (~100ms @ 60fps)
const ARM_TIMEOUT = 120;   // ...but never wait forever: a jittery/broken axis shouldn't hang the step

// The eight core controls, in order, with the copy for each capture step. `two` marks the analog
// controls that also take a release/second reading.
const CORE = [
  { key: "throttle", label: "Throttle", analog: true, prompt: "Press the <b>throttle</b> all the way in", rel: "Now fully <b>release</b> the throttle" },
  { key: "brake", label: "Brake", analog: true, prompt: "Press the <b>brake</b> all the way in", rel: "Now fully <b>release</b> the brake" },
  { key: "steer", label: "Steering", steer: true, prompt: "Steer <b>all the way left</b>", rel: "Now steer <b>all the way right</b>" },
  { key: "ebrake", label: "Handbrake", prompt: "Press your <b>handbrake</b>" },
  { key: "shiftUp", label: "Shift up", prompt: "Press your <b>shift-up</b> paddle / button" },
  { key: "shiftDown", label: "Shift down", prompt: "Press your <b>shift-down</b> paddle / button" },
  { key: "clutch", label: "Clutch", prompt: "Press your <b>clutch</b>" },
  { key: "reset", label: "Reset", prompt: "Press your <b>reset</b> button" },
];

function injectStyles() {
  if (document.getElementById("cd-wiz-style")) return;
  const s = document.createElement("style");
  s.id = "cd-wiz-style";
  s.textContent = `
    .cd-wiz-back { position: fixed; inset: 0; background: rgba(6,8,12,0.82);
      display: flex; align-items: center; justify-content: center; z-index: 80; }
    .cd-wiz { width: min(560px, 94vw); background: #12151b; border: 1px solid #262a33;
      border-radius: 14px; box-shadow: 0 24px 70px rgba(0,0,0,0.65); color: #e8eaed;
      font: 14px/1.5 ui-sans-serif, system-ui, sans-serif; overflow: hidden; }
    .cd-wiz header { display: flex; align-items: center; gap: 10px; padding: 15px 18px;
      border-bottom: 1px solid #22262e; }
    .cd-wiz header h2 { margin: 0; font-size: 16px; color: ${ACCENT}; flex: 1; letter-spacing: .3px; }
    .cd-wiz-x { background: none; border: 0; color: #8a8f98; font-size: 22px; line-height: 1;
      cursor: pointer; padding: 0 4px; }
    .cd-wiz-x:hover { color: #fff; }
    .cd-wiz-body { padding: 22px 20px 20px; text-align: center; }
    .cd-wiz-step { font-size: 11px; text-transform: uppercase; letter-spacing: .14em; color: #8a8f98; }
    .cd-wiz-prompt { font-size: 20px; margin: 12px 0 6px; line-height: 1.35; }
    .cd-wiz-prompt b { color: ${ACCENT}; }
    .cd-wiz-hint { color: #9aa0a8; font-size: 12.5px; min-height: 18px; }
    .cd-wiz-read { margin: 18px auto 6px; min-height: 40px; display: flex; align-items: center;
      justify-content: center; }
    .cd-wiz-chip { font: 600 15px ui-monospace, Menlo, monospace; padding: 8px 16px; border-radius: 8px;
      border: 1px solid #333842; color: #6f7078; background: #161a21; transition: all .08s; }
    .cd-wiz-chip.live { border-color: ${ACCENT}; color: #fff; background: #211d0f; box-shadow: 0 0 0 3px rgba(255,204,68,.12); }
    .cd-wiz-bar { height: 6px; width: 220px; margin: 0 auto 8px; border-radius: 4px; background: #22262e; overflow: hidden; }
    .cd-wiz-bar > i { display: block; height: 100%; width: 0; background: ${ACCENT}; transition: width .05s; }
    .cd-wiz-err { color: #ff6a58; min-height: 16px; font-size: 12px; }
    .cd-wiz-acts { display: flex; gap: 10px; justify-content: center; margin-top: 16px; flex-wrap: wrap; }
    .cd-wiz-btn { padding: 10px 18px; border-radius: 8px; border: 1px solid #333842; background: #1b1f27;
      color: #e8eaed; font: 600 13px ui-sans-serif, system-ui; cursor: pointer; }
    .cd-wiz-btn:hover { border-color: #4a5163; }
    .cd-wiz-btn.primary { background: ${ACCENT}; color: #1a1500; border-color: ${ACCENT}; }
    .cd-wiz-btn.primary:hover { filter: brightness(1.08); }
    .cd-wiz-btn.ghost { background: none; color: #8a8f98; border-color: transparent; }
    .cd-wiz-map { text-align: left; margin: 4px auto 0; max-width: 380px; display: grid;
      grid-template-columns: 1fr auto; gap: 4px 14px; font-size: 13px; }
    .cd-wiz-map .k { color: #9aa0a8; }
    .cd-wiz-map .v { color: #e8eaed; font-family: ui-monospace, Menlo, monospace; }
    .cd-wiz-foot { color: #6f7078; font-size: 11.5px; margin-top: 14px; }
  `;
  document.head.append(s);
}

export function createMappingWizard(manager, onDone) {
  function open() {
    injectStyles();
    new Wizard(manager, onDone).mount();
  }
  return { open };
}

class Wizard {
  constructor(manager, onDone) {
    this.manager = manager;
    this.onDone = onDone;
    this.map = { controls: {}, gears: null };
    this.keys = new Set();
    this.coreIdx = 0;       // index into CORE
    this.sub = 0;           // 0 = press/left, 1 = release/right (analog/steer only)
    this.phase = "intro";   // intro | core | gears-ask | gears-fwd | gears-rev | gears-neu | done
    this.baseline = null;
    this.startKeys = null;
    this.cand = null;       // best candidate seen this step
    this.autoCapture = false;
    this.err = "";
    this._raf = 0;
    this._pendingSteer = null; // captured "left" while collecting "right"
  }

  mount() {
    this.back = document.createElement("div");
    this.back.className = "cd-wiz-back";
    this.back.innerHTML = `<div class="cd-wiz">
      <header><h2>🛠️ Controller mapping wizard</h2><button class="cd-wiz-x" title="Cancel">×</button></header>
      <div class="cd-wiz-body"></div></div>`;
    this.body = this.back.querySelector(".cd-wiz-body");
    this.back.querySelector(".cd-wiz-x").addEventListener("click", () => this.cancel());
    document.getElementById("game").appendChild(this.back);

    this._onKeyDown = (e) => {
      this.keys.add(e.code);
      if (CONFIRM.has(e.code)) {
        e.preventDefault();
        if (this.phase === "review") this.commitReview();  // Space = keep it & move on
        else if (!this.autoCapture) this.confirm();         // Space = confirm a hold step
      }
      if (e.code === "Escape") this.cancel();
    };
    this._onKeyUp = (e) => this.keys.delete(e.code);
    window.addEventListener("keydown", this._onKeyDown);
    window.addEventListener("keyup", this._onKeyUp);

    this.render();
    this.loop();
  }

  cancel() { this.destroy(); }
  destroy() {
    cancelAnimationFrame(this._raf);
    window.removeEventListener("keydown", this._onKeyDown);
    window.removeEventListener("keyup", this._onKeyUp);
    this.back?.remove();
    this.back = null;
  }

  // ---- capture engine -----------------------------------------------------
  beginCapture(auto) {
    this.autoCapture = auto;
    this.cand = null;
    this.err = "";
    this.baseline = snapshot(firstPad());
    this.startKeys = new Set(this.keys);
    // Tap steps (auto) must wait for inputs to SETTLE before arming, so a control the user is releasing
    // from the previous step (e.g. a stick springing back to centre) can't be mistaken for this binding.
    // Hold/confirm steps (analog, steer) arm immediately -- their target IS the dominant deflection.
    this.armed = !auto;
    this.settle = 0;
    this.armWait = 0;
    this.prevSnap = this.baseline;
    this.prevKeys = new Set(this.keys);
    // Axes that have passed through their centre since this capture began. A tap-step axis is only a
    // genuine "press" if it FIRST returned to centre and THEN deflected -- this rejects a stick that's
    // merely springing back from the previous step (it never re-deflects), even if it paused deflected.
    this.axisCentered = new Set();
  }

  // Is a candidate a genuine press we're willing to auto-capture? Buttons/keys are press-only already.
  // An axis counts only if it is BOTH currently deflected (|value| high) AND has visited centre this
  // step -- so a stick springing back from the previous step (never re-deflects) and a stick passing
  // THROUGH centre (|value| low there) are both rejected. This is what kills the "release trips it" bug.
  eligible(cand) {
    if (!cand || cand.dev <= 0.6) return false;
    if (cand.src === "axis") return this.axisCentered.has(cand.index) && Math.abs(cand.raw) > 0.55;
    return true;
  }

  loop() {
    if (!this.back) return;
    const gp = firstPad();
    const snap = snapshot(gp);
    // Note which axes are currently near centre, for the fresh-press guard above.
    snap.axes.forEach((v, i) => { if (Math.abs(v) < 0.3) this.axisCentered.add(i); });
    if (this.baseline) {
      if (!this.armed) {
        // Settling: track the moving inputs as the baseline until everything goes quiet (or give up after
        // ARM_TIMEOUT so a jittery axis can't stall). Nothing is captured while disarmed.
        const activity = maxDelta(snap, this.prevSnap, this.keys, this.prevKeys);
        this.baseline = snap;
        this.startKeys = new Set(this.keys);
        this.settle = activity < STILL ? this.settle + 1 : 0;
        if (this.settle >= SETTLE_FRAMES || ++this.armWait > ARM_TIMEOUT) this.armed = true;
        this.updateReadout(null);
      } else {
        const heldNew = new Set([...this.keys].filter((c) => !this.startKeys.has(c) && !CONFIRM.has(c)));
        const cand = detect(gp, this.baseline, heldNew);
        if (cand && (!this.cand || cand.dev > this.cand.dev)) this.cand = cand;
        this.updateReadout(cand);
        if (this.autoCapture && this.eligible(cand)) this.confirm(cand);
      }
    }
    this.prevSnap = snap;
    this.prevKeys = new Set(this.keys);
    this._raf = requestAnimationFrame(() => this.loop());
  }

  updateReadout(cand) {
    const chip = this.body.querySelector(".cd-wiz-chip");
    const bar = this.body.querySelector(".cd-wiz-bar > i");
    if (!chip) return;
    if (this.autoCapture && !this.armed) { // waiting for the previous control to be released
      chip.textContent = "release everything…"; chip.classList.remove("live");
      if (bar) bar.style.width = "0%";
      return;
    }
    const shown = cand || this.cand;
    if (shown) { chip.textContent = candLabel(shown); chip.classList.add("live"); }
    else { chip.textContent = "waiting for input…"; chip.classList.remove("live"); }
    if (bar) bar.style.width = `${Math.min(100, ((shown?.dev ?? 0) / 1) * 100)}%`;
  }

  // Confirm the current step using the best candidate (explicit cand from auto-capture, else running best).
  confirm(explicit) {
    const cand = explicit || this.cand;
    if (this.phase === "core") return this.confirmCore(cand);
    if (this.phase === "review") return this.redoCore();       // a fresh press on the review screen = redo
    if (this.phase === "gears-fwd") return this.confirmGate(cand, "fwd");
    if (this.phase === "gears-rev") return this.confirmGate(cand, "rev");
    if (this.phase === "gears-neu") return this.confirmGate(cand, "neu");
  }

  confirmCore(cand) {
    const step = CORE[this.coreIdx];
    if (!cand) return this.flash("No input detected — press the control, then confirm.");

    if (step.steer) {
      if (this.sub === 0) { this._pendingSteer = cand; return this.nextSub(); }
      // right captured -> combine, then review
      const steer = combineSteer(this._pendingSteer, cand, this.baseline);
      this._pendingSteer = null;
      return this.enterReview(steer);
    }

    if (step.analog) {
      if (this.sub === 0) {
        if (cand.src === "axis") { this._pendingAxis = { index: cand.index, hi: cand.raw }; return this.nextSub(); }
        // key or button: no calibration needed, review it
        return this.enterReview(toBinding(cand));
      }
      // release reading -> lo for the axis pedal
      const lo = readRaw(firstPad(), this._pendingAxis.index, this._pendingAxis.hi);
      const b = { src: "axis", index: this._pendingAxis.index, lo, hi: this._pendingAxis.hi };
      this._pendingAxis = null;
      return this.enterReview(b);
    }

    // digital control
    return this.enterReview(toDigital(cand, this.baseline));
  }

  // ---- per-control review: capture stops here, nothing advances until the user presses Space -------
  // This is the real fix for the "input from the previous step bleeds into the next" problem: the
  // deliberate pause means the stick/pedal is back at rest before the NEXT step ever starts listening,
  // and if a capture grabbed the wrong thing the user just presses the real control (or Redo) to remap.
  enterReview(binding) {
    this.reviewStep = CORE[this.coreIdx];
    this.reviewBinding = binding;
    this.phase = "review";
    this.sub = 0;
    this.beginCapture(true); // arm detection so "press it again to change" works; held inputs baseline out
    this.render();
  }
  commitReview() {
    this.map.controls[this.reviewStep.key] = this.reviewBinding;
    this.nextCore();
  }
  redoCore() { this.sub = 0; this._pendingAxis = null; this._pendingSteer = null; this.startCore(); }

  confirmGate(cand, which) {
    if (!cand) return this.flash("No input detected.");
    const b = toDigital(cand, this.baseline);
    if (which === "fwd") {
      this.map.gears.forward.push(b);
      if (this.map.gears.forward.length >= MAX_GEARS) return this.gotoGearRev();
      return this.startGate("gears-fwd"); // capture the next forward gear
    }
    if (which === "rev") { this.map.gears.reverse = b; return this.gotoGearNeu(); }
    this.map.gears.neutral = b; return this.finish();
  }

  flash(msg) { this.err = msg; const e = this.body.querySelector(".cd-wiz-err"); if (e) e.textContent = msg; }

  // ---- step transitions ---------------------------------------------------
  nextSub() { this.sub = 1; this.beginCapture(false); this.render(); }
  nextCore() {
    this.sub = 0;
    this.coreIdx++;
    if (this.coreIdx >= CORE.length) { this.phase = "gears-ask"; this.render(); return; }
    this.startCore();
  }
  startCore() {
    this.phase = "core";
    const step = CORE[this.coreIdx];
    this.beginCapture(!step.analog && !step.steer); // digital = auto-capture
    this.render();
  }
  startGate(phase) { this.phase = phase; this.beginCapture(true); this.render(); }
  gotoGearRev() { this.startGate("gears-rev"); }
  gotoGearNeu() { this.startGate("gears-neu"); }

  finish() {
    // Drop an empty gear set so an accidental "yes" doesn't leave a manual with no gears.
    if (this.map.gears && !this.map.gears.forward.length && !this.map.gears.reverse && !this.map.gears.neutral)
      this.map.gears = null;
    // Nothing bound (every control skipped)? Don't save or hijack the selection -- just bail out.
    if (!Object.values(this.map.controls).some((b) => b != null)) { this.phase = "empty"; return this.render(); }
    saveCustom(this.map);
    this.manager.custom?.reload();
    this.manager.select("custom");
    this.phase = "done";
    this.render();
  }

  // ---- rendering ----------------------------------------------------------
  render() {
    if (this.phase === "intro") return this.renderIntro();
    if (this.phase === "core") return this.renderCore();
    if (this.phase === "review") return this.renderReview();
    if (this.phase === "gears-ask") return this.renderGearsAsk();
    if (this.phase === "gears-fwd" || this.phase === "gears-rev" || this.phase === "gears-neu") return this.renderGate();
    if (this.phase === "done") return this.renderDone();
    if (this.phase === "empty") return this.renderEmpty();
  }

  renderReview() {
    const step = this.reviewStep;
    this.body.innerHTML = `
      <div class="cd-wiz-step">Step ${this.coreIdx + 1} of ${CORE.length} — ${step.label}</div>
      <div class="cd-wiz-prompt">✔ ${step.label} set to <b>${describeBinding(this.reviewBinding)}</b></div>
      <div class="cd-wiz-hint">Wrong one? Press the control again (or click Redo) to change it.
        Otherwise press <b>Space</b> to continue.</div>
      <div class="cd-wiz-acts">
        <button class="cd-wiz-btn primary" data-a="cont">Continue ▶</button>
        <button class="cd-wiz-btn" data-a="redo">Redo</button>
        <button class="cd-wiz-btn ghost" data-a="cancel">Cancel</button>
      </div>`;
    this.bind({ cont: () => this.commitReview(), redo: () => this.redoCore(), cancel: () => this.cancel() });
  }

  renderEmpty() {
    cancelAnimationFrame(this._raf);
    this.body.innerHTML = `
      <div class="cd-wiz-prompt">Nothing was mapped</div>
      <div class="cd-wiz-hint">You skipped every control, so there's no mapping to save. Run the wizard
        again and bind at least one control.</div>
      <div class="cd-wiz-acts">
        <button class="cd-wiz-btn primary" data-a="again">Start over</button>
        <button class="cd-wiz-btn ghost" data-a="close">Close</button>
      </div>`;
    this.bind({ again: () => { this.map = { controls: {}, gears: null }; this.coreIdx = 0; this.startCore(); }, close: () => this.destroy() });
  }

  renderIntro() {
    this.body.innerHTML = `
      <div class="cd-wiz-prompt">Let's map your controller</div>
      <div class="cd-wiz-hint">You'll press each control in turn — pedals, steering, buttons. Any gamepad
        axis/button <b>or</b> keyboard key works for any control. Keyboard keys are treated as a clean
        1/0 (no steering ramp).</div>
      <div class="cd-wiz-acts">
        <button class="cd-wiz-btn primary" data-a="start">Start wizard →</button>
        <button class="cd-wiz-btn ghost" data-a="cancel">Cancel</button>
      </div>
      <div class="cd-wiz-foot">Tip: hold the control, then press <b>Space</b> for pedals &amp; steering.</div>`;
    this.bind({ start: () => { this.coreIdx = 0; this.startCore(); }, cancel: () => this.cancel() });
  }

  renderCore() {
    const step = CORE[this.coreIdx];
    const analog = step.analog || step.steer;
    const prompt = this.sub === 1 ? step.rel : step.prompt;
    const total = CORE.length;
    const hint = analog
      ? "Hold it at the position, then press <b>Space</b> (or click Capture)."
      : "Just press it — captured automatically.";
    this.body.innerHTML = `
      <div class="cd-wiz-step">Step ${this.coreIdx + 1} of ${total} — ${step.label}</div>
      <div class="cd-wiz-prompt">${prompt}</div>
      <div class="cd-wiz-hint">${hint}</div>
      <div class="cd-wiz-read"><span class="cd-wiz-chip">waiting for input…</span></div>
      <div class="cd-wiz-bar"><i></i></div>
      <div class="cd-wiz-err">${this.err}</div>
      <div class="cd-wiz-acts">
        ${analog ? `<button class="cd-wiz-btn primary" data-a="cap">Capture</button>` : ""}
        <button class="cd-wiz-btn" data-a="skip">Skip</button>
        <button class="cd-wiz-btn ghost" data-a="cancel">Cancel</button>
      </div>`;
    this.bind({
      cap: () => this.confirm(),
      skip: () => this.skipCore(),
      cancel: () => this.cancel(),
    });
  }

  skipCore() {
    const step = CORE[this.coreIdx];
    if (step.steer && this.sub === 1) { this._pendingSteer = null; }
    if (step.analog && this.sub === 1) { this._pendingAxis = null; }
    if (this.sub === 0) this.map.controls[step.key] = null; // leave unbound
    this.nextCore();
  }

  renderGearsAsk() {
    this.body.innerHTML = `
      <div class="cd-wiz-prompt">Configure gear buttons?</div>
      <div class="cd-wiz-hint">Add an <b>H-gate</b> (1, 2, 3 … R, N) so you can drive a full manual gearbox.
        Skip this and you still get sequential paddles for the automatic/DCT boxes.</div>
      <div class="cd-wiz-acts">
        <button class="cd-wiz-btn primary" data-a="yes">Yes — map gears</button>
        <button class="cd-wiz-btn" data-a="no">No — paddles only</button>
      </div>`;
    this.bind({
      yes: () => { this.map.gears = { forward: [], reverse: null, neutral: null }; this.startGate("gears-fwd"); },
      no: () => this.finish(),
    });
  }

  renderGate() {
    let title, prompt, hint, canDone = false, doneLabel = "";
    if (this.phase === "gears-fwd") {
      const n = this.map.gears.forward.length + 1;
      title = `Gear ${n}`;
      prompt = `Press the button/key for <b>gear ${n}</b>`;
      hint = "Press it — captured automatically. Use Done when you've mapped your top gear.";
      canDone = this.map.gears.forward.length > 0; doneLabel = "Done, next → Reverse";
    } else if (this.phase === "gears-rev") {
      title = "Reverse";
      prompt = "Press the <b>reverse</b> gate button/key";
      hint = "Press it, or skip if you have no reverse gate.";
      canDone = true; doneLabel = "Skip reverse";
    } else {
      title = "Neutral";
      prompt = "Press a <b>neutral</b> button/key (optional)";
      hint = "Handy for a button box. Skip if your H-gate has its own neutral (no button held = N).";
      canDone = true; doneLabel = "Skip neutral";
    }
    const mapped = (this.map.gears.forward || []).map((b, i) => `<div class="k">Gear ${i + 1}</div><div class="v">${describeBinding(b)}</div>`).join("");
    this.body.innerHTML = `
      <div class="cd-wiz-step">H-gate — ${title}</div>
      <div class="cd-wiz-prompt">${prompt}</div>
      <div class="cd-wiz-hint">${hint}</div>
      <div class="cd-wiz-read"><span class="cd-wiz-chip">waiting for input…</span></div>
      <div class="cd-wiz-bar"><i></i></div>
      <div class="cd-wiz-err">${this.err}</div>
      ${mapped ? `<div class="cd-wiz-map">${mapped}</div>` : ""}
      <div class="cd-wiz-acts">
        ${canDone ? `<button class="cd-wiz-btn primary" data-a="done">${doneLabel}</button>` : ""}
        <button class="cd-wiz-btn ghost" data-a="cancel">Cancel</button>
      </div>`;
    this.bind({
      done: () => {
        if (this.phase === "gears-fwd") return this.gotoGearRev();
        if (this.phase === "gears-rev") return this.gotoGearNeu();
        return this.finish();
      },
      cancel: () => this.cancel(),
    });
  }

  renderDone() {
    cancelAnimationFrame(this._raf);
    const c = this.map.controls;
    const rows = CORE.map((s) => {
      const v = s.key === "steer" ? describeBinding(c.steer) : describeBinding(c[s.key]);
      return `<div class="k">${s.label}</div><div class="v">${v}</div>`;
    }).join("");
    const gearRow = this.map.gears
      ? `<div class="k">H-gate</div><div class="v">${this.map.gears.forward.length} gears${this.map.gears.reverse ? " · R" : ""}${this.map.gears.neutral ? " · N" : ""}</div>`
      : `<div class="k">H-gate</div><div class="v">paddles only</div>`;
    this.body.innerHTML = `
      <div class="cd-wiz-prompt">✅ Mapping saved</div>
      <div class="cd-wiz-hint">You're now driving on the <b>Custom Controller</b>. Reconfigure any time from
        the Controllers panel.</div>
      <div class="cd-wiz-map">${rows}${gearRow}</div>
      <div class="cd-wiz-acts"><button class="cd-wiz-btn primary" data-a="close">Done</button></div>`;
    this.bind({ close: () => { this.onDone?.(); this.destroy(); } });
  }

  bind(handlers) {
    this.body.querySelectorAll("[data-a]").forEach((el) => {
      el.addEventListener("click", () => handlers[el.dataset.a]?.());
    });
  }
}

// ---- pure capture helpers (exported for tests) --------------------------------------------------
export function snapshot(gp) {
  return {
    axes: gp ? gp.axes.map((a) => (typeof a === "number" ? a : 0)) : [],
    buttons: gp ? gp.buttons.map((b) => b?.value ?? 0) : [],
  };
}
function readRaw(gp, index, fallback) {
  const v = gp?.axes?.[index];
  return typeof v === "number" ? v : fallback;
}
// The single source that deviated most from the step's baseline. Keys count as deviation 1.0; a swung
// axis can reach 2.0 and a floored trigger 1.0. Returns { src, index?/code?, raw?, dev } or null.
export function detect(gp, baseline, heldNewKeys) {
  let best = null;
  const keep = (c) => { if (c && (!best || c.dev > best.dev)) best = c; };
  for (const code of heldNewKeys) keep({ src: "key", code, dev: 1.0 });
  if (gp) {
    gp.buttons.forEach((b, i) => {
      const v = b?.value ?? 0;
      const dev = v - (baseline.buttons[i] ?? 0);
      if (dev > 0.5) keep({ src: "button", index: i, raw: v, dev });
    });
    gp.axes.forEach((a, i) => {
      const v = typeof a === "number" ? a : 0;
      const dev = Math.abs(v - (baseline.axes[i] ?? 0));
      if (dev > 0.5) keep({ src: "axis", index: i, raw: v, dev });
    });
  }
  return best;
}
// Largest single-input change between two snapshots (plus any key press/release) -- the "is anything
// still moving?" signal the settle-gate waits to fall quiet before it arms a tap step.
export function maxDelta(cur, prev, keysNow, keysPrev) {
  let m = 0;
  const na = Math.max(cur.axes.length, prev.axes.length);
  for (let i = 0; i < na; i++) m = Math.max(m, Math.abs((cur.axes[i] ?? 0) - (prev.axes[i] ?? 0)));
  const nb = Math.max(cur.buttons.length, prev.buttons.length);
  for (let i = 0; i < nb; i++) m = Math.max(m, Math.abs((cur.buttons[i] ?? 0) - (prev.buttons[i] ?? 0)));
  if (keysNow.size !== keysPrev.size) return 1;
  for (const k of keysNow) if (!keysPrev.has(k)) return 1;
  return m;
}

// A short label for the live readout / chip.
function candLabel(c) {
  if (!c) return "—";
  if (c.src === "key") return `⌨ ${keyLabel(c.code)}`;
  if (c.src === "button") return `🎮 Button ${c.index}`;
  return `🎮 Axis ${c.index}`;
}
// A candidate -> an analog binding (used for throttle/brake when key/button; axes handled with lo/hi).
export function toBinding(c) {
  if (c.src === "key") return { src: "key", code: c.code };
  if (c.src === "button") return { src: "button", index: c.index };
  return { src: "axis", index: c.index }; // shouldn't hit here (axes go through calibration)
}
// A candidate -> a DIGITAL binding. An axis records the baseline->pressed span so >0.5 fires correctly.
export function toDigital(c, baseline) {
  if (c.src === "key") return { src: "key", code: c.code };
  if (c.src === "button") return { src: "button", index: c.index };
  return { src: "axis", index: c.index, lo: baseline?.axes?.[c.index] ?? 0, hi: c.raw };
}
// Combine the two steering captures. Same axis both times -> one calibrated axis; otherwise a
// digital left/right pair (keyboard keys, or two buttons).
export function combineSteer(left, right, baseline) {
  if (left.src === "axis" && right.src === "axis" && left.index === right.index)
    return { kind: "axis", index: left.index, left: left.raw, right: right.raw };
  return { kind: "keys", left: toDigital(left, baseline), right: toDigital(right, baseline) };
}
