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

  // rpm, throttle (0..1), rpmNorm (0..1 idle..redline)
  update(rpm, throttle, rpmNorm) {
    if (!this._started || !this.ctx) return;
    const { ctx, params: p } = this;
    const t = ctx.currentTime;
    const TC = 0.04; // smoothing time constant -> avoids zipper noise

    // Cylinder firing frequency (4-stroke: cylinders/2 firings per rev).
    const firing = Math.max(18, (rpm / 60) * (p.cylinders / 2) * p.pitch);
    for (const { o, def } of this.oscs) {
      o.frequency.setTargetAtTime(firing * def.mult, t, TC);
    }

    // Brightness opens with revs + throttle.
    const cutoff = Math.min(12000, (320 + rpmNorm * 3400 + throttle * 1700) * p.brightness);
    this.lowpass.frequency.setTargetAtTime(cutoff, t, TC);

    // Exhaust/induction noise.
    const ng = (0.015 + throttle * 0.11 + rpmNorm * 0.05) * p.rasp;
    this.noiseGain.gain.setTargetAtTime(ng, t, 0.05);
    this.noiseBP.frequency.setTargetAtTime(500 + rpmNorm * 1600, t, 0.05);

    // Loudness: idle floor + presence under load/revs.
    const level = this.enabled ? p.volume * (0.32 + throttle * 0.5 + rpmNorm * 0.32) : 0;
    this.master.gain.setTargetAtTime(level, t, 0.06);
  }
}
