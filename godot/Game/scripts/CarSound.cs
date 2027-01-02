using CityDriver.Sim.Drivetrain;
using Godot;

namespace CityDriver;

/// <summary>
/// Plays the car live, as heard from the camera. A thread of its own makes the sound, so a slow frame
/// does not interrupt it.
/// </summary>
public partial class CarSound : AudioStreamPlayer
{
    const int Block = ISoundSource.SampleRate / 200;
    const double FramesToScreen = 3;    // between drawing a picture and seeing it

    [Export] public CarNode Car { get; set; } = null!;
    [Export] public Camera3D Camera { get; set; } = null!;
    [Export(PropertyHint.Range, "0,1")] public float Loudness { get; set; } = 0.8f;

    /// <summary>Times the sound could not keep up.</summary>
    public int Skips => _playback?.GetSkips() ?? 0;

    readonly object _lock = new();
    ISoundSource? _source;
    bool _jump = true;
    volatile bool _stop;
    AudioStreamGeneratorPlayback? _playback;
    System.Threading.Thread? _thread;
    // Pops in the exhaust, and when each will be heard: the sound is made a little ahead.
    readonly System.Collections.Concurrent.ConcurrentQueue<(ulong At, float Force)> _pops = new();

    public override void _Ready()
    {
        ProcessPhysicsPriority = 1;     // after the car has moved
        _source = Car.Vehicle.Drivetrain as ISoundSource;
        Car.Ticked += Publish;
        Car.WasReset += Jump;
        Stream = new AudioStreamGenerator { MixRate = ISoundSource.SampleRate, BufferLength = 0.04f };
        Play();
        _playback = (AudioStreamGeneratorPlayback)GetStreamPlayback();
        _thread = new(Generate) { IsBackground = true, Name = "Car sound" };
        _thread.Start();
    }

    public override void _ExitTree()
    {
        Car.Ticked -= Publish;
        Car.WasReset -= Jump;
        _stop = true;
        _thread?.Join();
        Stop();
        _playback?.Dispose();
        _playback = null;
    }

    /// <summary>Changes what is heard. Once this returns, the old source is no longer in use.</summary>
    public void Use(ISoundSource? source)
    {
        lock (_lock) _source = source;
        Jump();
    }

    void Jump() => _jump = true;

    void Publish() => _source?.Publish(Car.Vehicle.Body.Speed);

    // The camera moves every frame, and its speed relative to the car changes the pitch, as it should.
    public override void _Process(double delta)
    {
        // A flame must be drawn before its bang is heard, to be seen together with it.
        ulong seen = Time.GetTicksUsec() + (ulong)(1e6 * FramesToScreen / Math.Max(Engine.GetFramesPerSecond(), 30));
        while (_pops.TryPeek(out var pop) && seen >= pop.At && _pops.TryDequeue(out pop)) Car.Flames.Fire(pop.Force);
        if (_source is null) return;
        var car = Car.GetGlobalTransformInterpolated();
        var at = car.AffineInverse() * Camera.GlobalPosition;
        var look = car.Basis.Inverse() * -Camera.GlobalBasis.Z;
        _source.Listen(new(-at.Z, -at.X, at.Y, new(-look.Z, -look.X, look.Y)), _jump ? 0 : delta);
        _jump = false;
    }

    void Generate()
    {
        const double Seconds = (double)Block / ISoundSource.SampleRate;
        if (!RealTime.Claim(Seconds, Seconds / 2)) GD.PushWarning("The sound may skip: its thread could not be made real-time.");
        float[] left = new float[Block], right = new float[Block];
        var frames = new Vector2[Block];
        int room = _playback!.GetFramesAvailable();     // while it is empty
        ISoundSource? heard = null;
        uint pops = 0;
        while (!_stop)
        {
            int free = _playback.GetFramesAvailable();
            if (free < Block) { System.Threading.Thread.Sleep(2); continue; }
            lock (_lock)
            {
                if (_source is { } source)
                {
                    source.Render(left, right, Loudness);
                    var (count, force) = source.Pops;
                    if (source == heard && count != pops) _pops.Enqueue((Time.GetTicksUsec() + (ulong)(1e6 * Math.Max(room - free, 0) / ISoundSource.SampleRate), force));
                    (heard, pops) = (source, count);
                }
                else { Array.Clear(left); Array.Clear(right); }
            }
            for (int i = 0; i < Block; i++) frames[i] = new(left[i], right[i]);
            _playback.PushBuffer(frames);
        }
    }
}
