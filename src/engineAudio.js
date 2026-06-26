// Procedurally synthesized engine sound (Web Audio API, no samples).
//
// The engine note is built from a bank of detuned sawtooth oscillators tuned to
// the cylinder firing frequency (derived from RPM), plus a band of filtered
// noise for induction/exhaust texture. A low-pass filter opens up with RPM and
// throttle for the "on-cam" brightness. Everything is driven live from the
// vehicle each frame. An AudioContext can only start from a user gesture, so
// start() must be called from a keypress/click.

export const AUDIO_DEFAULTS = {
  volume: 0.45, // master level
  pitch: 1.0, // overall pitch multiplier
  cylinders: 4, // firing pulses character (2 = lumpy V-twin, 8 = smooth V8+)
  brightness: 1.0, // filter cutoff scale (raspy/bright vs muffled)
  rasp: 1.0, // exhaust/induction noise amount
};

// Oscillator bank: harmonic multiple, detune (semitone fraction), wave, gain.
const OSC_DEFS = [
  { mult: 0.5, detune: 0, type: "sawtooth", gain: 0.35 }, // sub octave (body)
  { mult: 1, detune: -0.07, type: "sawtooth", gain: 0.55 },
  { mult: 1, detune: 0.07, type: "sawtooth", gain: 0.5 },
  { mult: 2, detune: 0, type: "sawtooth", gain: 0.28 }, // upper harmonic
  { mult: 3, detune: 0, type: "square", gain: 0.14 }, // bite
];

export class EngineAudio {
  constructor() {
    this.params = { ...AUDIO_DEFAULTS };
    this.enabled = true;
    this.ctx = null;
    this._started = false;
  }

  // Must be called from a user gesture (keydown / click).
  start() {
    if (this._started) return;
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    this.ctx = new Ctx();
    const ctx = this.ctx;

    // master -> compressor (clip protection) -> destination
    this.master = ctx.createGain();
    this.master.gain.value = 0;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -10;
    comp.ratio.value = 8;
    this.master.connect(comp);
    comp.connect(ctx.destination);
    this._fxOut = comp; // one-shot SFX bypass the master gain (heard even when engine off)

    // Oscillator bank -> low-pass -> oscGain -> master
    this.lowpass = ctx.createBiquadFilter();
    this.lowpass.type = "lowpass";
    this.lowpass.frequency.value = 700;
    this.lowpass.Q.value = 0.9;
    this.oscGain = ctx.createGain();
    this.oscGain.gain.value = 0.32;
    this.lowpass.connect(this.oscGain);
    this.oscGain.connect(this.master);

    this.oscs = OSC_DEFS.map((def) => {
      const o = ctx.createOscillator();
      o.type = def.type;
      o.frequency.value = 60;
      o.detune.value = def.detune * 100;
      const g = ctx.createGain();
      g.gain.value = def.gain;
      o.connect(g);
      g.connect(this.lowpass);
      o.start();
      return { o, def };
    });

    // Noise -> band-pass -> noiseGain -> master
    const buf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    this._noise = buf; // reused for one-shot gear-grind SFX
    const noise = ctx.createBufferSource();
    noise.buffer = buf;
    noise.loop = true;
    this.noiseBP = ctx.createBiquadFilter();
    this.noiseBP.type = "bandpass";
    this.noiseBP.frequency.value = 900;
    this.noiseBP.Q.value = 0.7;
    this.noiseGain = ctx.createGain();
    this.noiseGain.gain.value = 0;
    noise.connect(this.noiseBP);
    this.noiseBP.connect(this.noiseGain);
    this.noiseGain.connect(this.master);
    noise.start();

    // Starter motor: a gated whirr that plays WHILE cranking. A sawtooth motor tone
    // + brushed-noise whine, layered under the engine's own dead-crank chug. Routed
    // past the master gain (-> _fxOut) so it's audible even with the engine dead.
    this.starterGain = ctx.createGain();
    this.starterGain.gain.value = 0;
    this.starterGain.connect(this._fxOut);
    const so = ctx.createOscillator();
    so.type = "sawtooth";
    so.frequency.value = 210; // electric-motor growl
    const soLp = ctx.createBiquadFilter();
    soLp.type = "lowpass";
    soLp.frequency.value = 1500;
    so.connect(soLp);
    soLp.connect(this.starterGain);
    so.start();
    const sn = ctx.createBufferSource();
    sn.buffer = this._noise;
    sn.loop = true;
    const snBP = ctx.createBiquadFilter();
    snBP.type = "bandpass";
    snBP.frequency.value = 1900;
    snBP.Q.value = 0.6;
    const snG = ctx.createGain();
    snG.gain.value = 0.45; // brush/gear whine mixed under the motor tone
    sn.connect(snBP);
    snBP.connect(snG);
    snG.connect(this.starterGain);
    sn.start();

    this._started = true;
  }

  resume() {
    if (this.ctx && this.ctx.state === "suspended") this.ctx.resume();
  }

  setEnabled(on) {
    this.enabled = on;
    if (on) {
      this.start();
      this.resume();
    }
  }

  // One-shot gear grind/clash burst (strength ~0..1). Bypasses the master gain
  // so a missed shift is audible even with the engine off.
  playClash(strength = 1) {
    if (!this._started || !this.ctx || !this.enabled) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this._noise;
    src.loop = true;
    const bp = ctx.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.value = 1800 + strength * 900;
    bp.Q.value = 0.8;
    const g = ctx.createGain();
    const lvl = (0.06 + 0.32 * strength) * this.params.volume;
    g.gain.setValueAtTime(lvl, t);
    g.gain.exponentialRampToValueAtTime(0.0008, t + 0.18 + strength * 0.08);
    src.connect(bp);
    bp.connect(g);
    g.connect(this._fxOut);
    src.start(t);
    src.stop(t + 0.3);
  }

  // rpm (crank speed), throttle (0..1), running (combustion vs just spinning),
  // cranking (starter engaged -> add the starter whirr).
  update(rpm, throttle, running = true, cranking = false) {
    if (!this._started || !this.ctx) return;
    const { ctx, params: p } = this;
    const t = ctx.currentTime;
    const TC = 0.04; // smoothing time constant -> avoids zipper noise
    rpm = Math.max(0, rpm);

    // Starter motor whirr: gated by `cranking`, layered under the dead-crank chug.
    const sg = this.enabled && cranking ? 0.16 * p.volume : 0;
    this.starterGain.gain.setTargetAtTime(sg, t, 0.03);

    // The engine's voice is tied to crank speed: silent stopped, present from
    // idle up. A dead engine (stalled / cranking) only spins -- no combustion --
    // so it's quieter, duller, and ignores the throttle.
    const presence = Math.min(1, rpm / 1300); // loudness ramp: full by ~1300 rpm
    const bright = Math.min(1, rpm / 6500); // filter opens with revs
    const thr = running ? throttle : 0;
    const combustion = running ? 1 : 0.4;

    // Cylinder firing frequency (4-stroke: cylinders/2 firings per rev).
    const firing = Math.max(12, (rpm / 60) * (p.cylinders / 2) * p.pitch);
    for (const { o, def } of this.oscs) {
      o.frequency.setTargetAtTime(firing * def.mult, t, TC);
    }

    // Brightness opens with revs + throttle.
    const cutoff = Math.min(12000, (360 + bright * 3200 + thr * 1600) * p.brightness);
    this.lowpass.frequency.setTargetAtTime(cutoff, t, TC);

    // Exhaust/induction noise.
    const ng = (presence * 0.04 + thr * 0.1) * p.rasp * combustion;
    this.noiseGain.gain.setTargetAtTime(ng, t, 0.05);
    this.noiseBP.frequency.setTargetAtTime(500 + bright * 1600, t, 0.05);

    // Loudness: scales with crank speed, fuller with combustion + load. While
    // cranking, hold a small floor so the dead engine turning over is audible under
    // the starter whirr (the firing freq at crank speed is very low otherwise).
    let level = this.enabled ? p.volume * combustion * (presence * 0.5 + thr * 0.42) : 0;
    if (this.enabled && cranking) level = Math.max(level, 0.12 * p.volume);
    this.master.gain.setTargetAtTime(level, t, 0.06);
  }
}
