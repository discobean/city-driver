using CityDriver.Sim;
using CityDriver.Sim.Sound;
using Godot;

namespace CityDriver;

/// <summary>
/// Plays the car's engine live. The physics sets the speed and throttle after each tick; a thread of its
/// own simulates the sound, so a slow frame does not interrupt it.
/// </summary>
public partial class EngineSound : AudioStreamPlayer
{
    const int Rate = 48000, Block = Rate / 200;
    // Two physics ticks often land in one frame, so glide a little longer than one.
    const double Glide = 1.0 / 50;

    readonly record struct EngineState(double Rpm, double Throttle, bool Limiting, bool Running);

    [Export] public CarNode Car { get; set; } = null!;

    /// <summary>Times the sound could not keep up.</summary>
    public int Skips => _playback?.GetSkips() ?? 0;

    readonly object _lock = new();
    EngineState _state;
    bool _changed;
    volatile bool _stop;
    AudioStreamGeneratorPlayback? _playback;
    System.Threading.Thread? _thread;

    public override void _Ready()
    {
        if (Car.Spec.Sound is not { } sound) return;
        var engine = Car.Vehicle.Engine;
        sound = sound with { Idle = engine.IdleRpm, Redline = engine.RedlineRpm };
        Follow();
        Car.Ticked += Follow;
        Stream = new AudioStreamGenerator { MixRate = Rate, BufferLength = 0.04f };
        _thread = new(() => Generate(sound)) { IsBackground = true, Name = "Engine sound", Priority = ThreadPriority.AboveNormal };
        Play();
        _playback = (AudioStreamGeneratorPlayback)GetStreamPlayback();
        _thread.Start();
    }

    public override void _ExitTree()
    {
        Car.Ticked -= Follow;
        _stop = true;
        _thread?.Join();
        Stop();
        _playback?.Dispose();
        _playback = null;
    }

    void Follow()
    {
        var e = Car.Vehicle.Engine;
        lock (_lock)
        {
            _state = new(e.Omega * SimMath.ToRpm, e.Throttle, e.Limiting, e.Running);
            _changed = true;
        }
    }

    void Generate(EngineSoundSpec spec)
    {
        var engine = new EngineSimulation(spec);
        var microphone = new Microphone();
        var samples = new float[Block * 2];
        var frames = new Vector2[Block];
        while (!_stop)
        {
            if (_playback!.GetFramesAvailable() < Block) { System.Threading.Thread.Sleep(2); continue; }
            EngineState state;
            bool changed;
            lock (_lock) { state = _state; changed = _changed; _changed = false; }
            if (changed) engine.Hold(state.Rpm, state.Throttle, state.Limiting, state.Running, Glide);
            microphone.Render(engine, samples);
            for (int i = 0; i < Block; i++) frames[i] = new(samples[2 * i], samples[2 * i + 1]);
            _playback.PushBuffer(frames);
        }
    }
}
