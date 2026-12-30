using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text.Json;
using CityDriver.Sim.Sound;

namespace CityDriver.Sim.Tests;

/// <summary>Compares the engine sound with the original it was ported from. See Reference/record-engine-sound.cpp.</summary>
static class EngineSoundTests
{
    const int Update = 48000 / 60;

    // The same V8 with the options it leaves at their defaults switched on.
    static readonly EngineSoundSpec Options = EngineSounds.MuscleV8 with
    {
        OpenHeaders = 0.6, OutletSpacing = 0.4, IdleEdge = 2, RunnerLoss = 0.5, TopVariation = 0.7, TopRasp = 0.5,
        Puffs = 0.6, Depth = 1.2, Catalyst = 0.3, ExhaustHiss = 0.8, IdleHiss = 0.6, IntakeHiss = 0.7, Crackle = 0.9,
    };

    public static void Run(string? folder = null)
    {
        folder ??= Path.Combine(AppContext.BaseDirectory, "Reference");
        var reference = JsonDocument.Parse(File.ReadAllText(Path.Combine(folder, "engine-sound.json"))).RootElement;
        double[] List(string name) => [.. reference.GetProperty(name).EnumerateArray().Select(v => v.GetDouble())];
        double[] x = List("noise");

        Check.Test("sound: noise", () => { var n = new Noise(0x9E3779B9u); return Same(x.Select(_ => n.Signed()), x); });
        Check.Test("sound: gauss", () => { var n = new Noise(0x9E3779B9u); var y = List("gauss"); return Same(y.Select(_ => n.Gauss()), y); });
        Check.Test("sound: one-pole filter", () => { var f = new OnePole(1200); return Same(x.Select(v => f.Low(v)).ToArray().Concat(x.Select(v => f.High(v))), List("onePole")); });
        Check.Test("sound: band-pass filter", () => { var f = Biquad.BandPass(850, 2.2); return Same(x.Select(v => f.Run(v)), List("bandpass")); });
        Check.Test("sound: low-pass filter", () => { var f = Biquad.LowPass(1500, 0.6, 48000); return Same(x.Select(v => f.Run(v)), List("lowpass")); });
        Check.Test("sound: delay", () => { var d = new Delay(40); return Same(x.Select(v => { d.Write(v); return d.Read(7.3); }), List("delay")); });
        Check.Test("sound: pipe", () =>
        {
            var p = new Pipe(0.1, 0.0015, 575, 0.4, 8000, 0.97, 0.9);
            return Same(x.SelectMany(v =>
            {
                p.Arrive(0.95, 0.8);
                double[] y = [p.FarEnd, p.NearEnd];
                p.Send(v * 4e4 - 0.3 * p.NearEnd, -0.8 * p.FarEnd);
                return y;
            }), List("pipe"));
        });
        Check.Test("sound: valve flow", () =>
        {
            var rows = List("valveFlow").Chunk(9).ToArray();
            return Same(rows.SelectMany(r => new[] { Gas.ValveFlow(r[0], r[1], r[2], r[3], r[4], r[5], r[6], out double u), u }), rows.SelectMany(r => r[7..]));
        });
        Check.Test("sound: piston and valve travel", () =>
        {
            var e = new EngineSimulation(EngineSounds.MuscleV8);
            return Same(Enumerable.Range(0, 103).SelectMany(i => new[] { e.VolumeAt(i * 7), EngineSimulation.Opening(i * 7, 118, 384) }), List("geometry"));
        });

        var script = reference.GetProperty("script").EnumerateArray().Select(p => p.EnumerateArray().Select(v => v.GetDouble()).ToArray()).ToArray();
        int every = reference.GetProperty("every").GetInt32();
        using var recording = new BinaryReader(File.OpenRead(Path.Combine(folder, "engine-sound.bin")));
        foreach (var (name, spec, gains) in new[] { ("V8", EngineSounds.MuscleV8, "muscleGains"), ("V8 with every option", Options, "optionsGains") })
        {
            int updates = script.Sum(p => (int)Math.Round(p[0] * 60));
            byte[] audio = recording.ReadBytes(updates * (Update / every) * 2 * sizeof(float)), state = recording.ReadBytes(updates * 6 * sizeof(double));
            Check.Test($"sound: {name} matches the original", () => Compare(spec, List(gains), script, every, audio, state));
        }
        Check.Test("sound: V8 follows the car without steps", Follows);
        Check.Test("sound: playing allocates nothing", () =>
        {
            var (engine, mic, buffer) = (new EngineSimulation(EngineSounds.MuscleV8), new Microphone(), new float[Update * 2]);
            mic.Render(engine, buffer);
            long before = GC.GetAllocatedBytesForCurrentThread();
            for (int i = 0; i < 60; i++) { engine.Hold(3000 + i * 20, 0.5, glide: 1.0 / 60); mic.Render(engine, buffer); }
            long bytes = GC.GetAllocatedBytesForCurrentThread() - before;
            Check.That(bytes == 0, $"{bytes} bytes in 60 updates");
            return "60 updates";
        });
    }

    static string Same(IEnumerable<double> actual, IEnumerable<double> expected)
    {
        double[] a = [.. actual], b = [.. expected];
        Check.That(a.Length == b.Length, $"{a.Length} values, expected {b.Length}");
        double worst = 0;
        for (int i = 0; i < a.Length; i++) worst = Math.Max(worst, Check.Near(a[i], b[i], 1e-12, 1e-12, $"value {i}"));
        return Error(worst);
    }

    static string Error(double worst) => worst == 0 ? "identical" : $"within {worst:E1}";

    static void Play(double[][] script, EngineSimulation engine, Microphone mic, Action<int, float[]> each)
    {
        var buffer = new float[Update * 2];
        int update = 0;
        foreach (var p in script)
        {
            mic.Position = (MicrophonePosition)(int)p[6];
            int n = (int)Math.Round(p[0] * 60);
            for (int i = 0; i < n; i++, update++)
            {
                engine.Hold(p[1] + (p[2] - p[1]) * (i + 1) / n, p[3], p[4] != 0 && i / 3 % 2 == 0, p[5] != 0, 1.0 / 60);
                mic.Render(engine, buffer);
                each(update, buffer);
            }
        }
    }

    static string Compare(EngineSoundSpec spec, double[] gains, double[][] script, int every, byte[] audioBytes, byte[] stateBytes)
    {
        var audio = MemoryMarshal.Cast<byte, float>(audioBytes).ToArray();
        var state = MemoryMarshal.Cast<byte, double>(stateBytes).ToArray();
        var engine = new EngineSimulation(spec);
        double level = 0, sound = 0, inside = 0, power = 0;
        for (int i = 0; i < 3; i++) level = Math.Max(level, Check.Near(engine.Gains[i], gains[i], 1e-9, 0, $"gain {i}"));
        int at = 0;
        Play(script, engine, new(), (update, buffer) =>
        {
            for (int i = 0; i < Update; i += every)
                for (int c = 0; c < 2; c++, at++)
                {
                    float v = buffer[2 * i + c];
                    Check.That(float.IsFinite(v) && Math.Abs(v) <= 1, $"bad sample {v} at update {update}");
                    sound = Math.Max(sound, Math.Abs(v - audio[at])); power += v * v;
                }
            double[] probe = engine.Probe();
            for (int i = 0; i < probe.Length; i++)
                inside = Math.Max(inside, Math.Abs(probe[i] - state[update * probe.Length + i]) / Math.Max(1, Math.Abs(state[update * probe.Length + i])));
        });
        double rms = Math.Sqrt(power / at);
        string result = $"{at} samples {Error(sound)}, pressures {Error(inside)}, loudness {rms:F2}";
        Check.That(sound < 1e-4 && inside < 1e-4 && rms > 0.03, result);
        return result;
    }

    /// <summary>The original's own check that the speed glides between updates.</summary>
    static string Follows()
    {
        var spec = EngineSounds.MuscleV8;
        var engine = new EngineSimulation(spec);
        var mic = new Microphone();
        double from = 0.5 * spec.Redline, to = 0.8 * spec.Redline, last = from, step = 0;
        engine.Hold(from, 0.8);
        var buffer = new float[80];
        for (int i = 0; i < 60 * 20; i++)
        {
            if (i % 20 == 0) engine.Hold(from + (to - from) * (i / 20 + 1) / 60, 0.8, glide: 1.0 / 60);
            mic.Render(engine, buffer);
            step = Math.Max(step, Math.Abs(engine.Rpm - last)); last = engine.Rpm;
        }
        Check.That(Math.Abs(last - to) < 0.001 * to && step < 1.5 * (to - from) / (60 * 20), $"ended at {last:F0}, largest step {step:F2} rpm");
        return $"ended at {last:F0} rpm, largest step {step:F2} rpm";
    }

    /// <summary>What the sound costs: share of one core, and the slowest update. Run alone, in Release.</summary>
    public static void Time()
    {
        double[][] script = JsonDocument.Parse(File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "Reference/engine-sound.json"))).RootElement
            .GetProperty("script").EnumerateArray().Select(p => p.EnumerateArray().Select(v => v.GetDouble()).ToArray()).ToArray();
        for (int pass = 0; pass < 4; pass++)
        {
            long start = Stopwatch.GetTimestamp();
            var engine = new EngineSimulation(EngineSounds.MuscleV8);
            double build = Stopwatch.GetElapsedTime(start).TotalMilliseconds, slowest = 0;
            long before = GC.GetAllocatedBytesForCurrentThread(), begin = Stopwatch.GetTimestamp(), last = begin;
            int updates = 0;
            Play(script, engine, new(), (_, _) =>
            {
                long now = Stopwatch.GetTimestamp();
                slowest = Math.Max(slowest, Stopwatch.GetElapsedTime(last, now).TotalMilliseconds);
                last = now; updates++;
            });
            double seconds = Stopwatch.GetElapsedTime(begin).TotalSeconds;
            Console.WriteLine($"start-up {build:F0} ms, {100 * seconds * 60 / updates:F1}% of one core, slowest 16.7 ms update took {slowest:F1} ms, "
                + $"{GC.GetAllocatedBytesForCurrentThread() - before} bytes allocated");
        }
    }
}
