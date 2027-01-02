using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using static CityDriver.Sim.Drivetrain.RevforgeNative;

namespace CityDriver.Sim.Drivetrain;

public enum DifferentialKind { Open, Locked, Clutch, Torsen, Viscous }
public enum ShiftMode { Normal, Eco, Sport, Track, Paddles }

/// <summary>
/// One differential. Anything left out keeps Revforge's typical value for that kind. Torques are those at the
/// differential itself; the centre one sits before the final drive.
/// </summary>
public sealed record RevforgeDifferential
{
    public required DifferentialKind Kind { get; init; }
    /// <summary>Clutch type: torque that always resists a speed difference, Nm.</summary>
    public double Preload { get; init; } = -1;
    /// <summary>Clutch type: share of the torque it adds to that, accelerating and on engine braking.</summary>
    public double DriveLock { get; init; } = -1;
    public double CoastLock { get; init; } = -1;
    /// <summary>Torsen: how many times more torque the slower side can get.</summary>
    public double BiasRatio { get; init; } = -1;
    /// <summary>Viscous: Nm per rad/s of speed difference.</summary>
    public double Viscosity { get; init; } = -1;
    /// <summary>Centre only: share of the torque sent to the front.</summary>
    public double FrontShare { get; init; } = -1;
}

public sealed record RevforgeSpec
{
    /// <summary>One of Revforge's own cars, such as "v8_cross_plane" or "electric".</summary>
    public string? Preset { get; init; }
    /// <summary>Or a car of our own, in Revforge's format (Native/revforge/presets/presets.json).</summary>
    public JsonObject? Car { get; init; }
    /// <summary>The driver changes gear. Otherwise the gearbox does, whatever its kind.</summary>
    public bool Manual { get; init; }
    public ShiftMode ShiftMode { get; init; }
    public RevforgeDifferential? FrontDifferential { get; init; }
    public RevforgeDifferential? RearDifferential { get; init; }
    public RevforgeDifferential? CentreDifferential { get; init; }
}

/// <summary>Dials for the driver.</summary>
/// <param name="GearboxLoad">Torque as a share of what the gearbox can take; above 1 it wears.</param>
/// <param name="GearboxWear">0 is new. At 1 a tooth breaks.</param>
public readonly record struct Gauges(double Torque, double Load, double BoostBar, double ClutchSlipKw, double CoolantC, double OilC,
    double FuelLitresPerHour, double GearboxLoad, double GearboxWear, bool GearboxBroken, bool Cranking, bool Electric);

/// <summary>
/// Engine, clutch, gearbox and differentials from Revforge (Native/revforge), on our tyres and brakes.
/// It also makes the sound of all of them, and of the tyres.
/// </summary>
public sealed unsafe class RevforgeDrivetrain : IDrivetrain, ISoundSource, IDisposable
{
    public const double Step = 0.001;
    const double StandstillSpeed = 0.8;
    enum Range { Reverse, Neutral, Drive }

    readonly Handle _car;
    readonly IReadOnlyList<Wheel> _wheels;
    readonly double _centre;
    readonly bool _manual;
    State _state;
    Range _range = Range.Drive;
    bool _upHeld, _downHeld;

    /// <summary>Burns fuel in the exhaust to keep the turbo spinning when the throttle is let go.</summary>
    public bool AntiLag { get; }

    /// <param name="mass">Of the whole car, kg.</param>
    /// <param name="centre">Middle of the car's length, metres ahead of its centre of gravity.</param>
    public RevforgeDrivetrain(RevforgeSpec spec, IReadOnlyList<Wheel> wheels, double mass, double centre)
    {
        _wheels = wheels;
        _centre = centre;
        _manual = spec.Manual;
        AntiLag = spec.Car?["antiLag"]?.GetValue<string>() is not (null or "off");
        byte* error = stackalloc byte[256];
        _car = cd_create(spec.Preset, Json(spec), (int)Math.Round(mass), ISoundSource.SampleRate, error, 256);
        if (_car.IsInvalid) throw new ArgumentException($"Revforge: {Encoding.UTF8.GetString(System.Runtime.InteropServices.MemoryMarshal.CreateReadOnlySpanFromNullTerminated(error))}");

        double* inertia = stackalloc double[4];
        for (int i = 0; i < 4; i++) inertia[i] = wheels[i].Tyre.Inertia;
        int driven = cd_attach(_car, inertia, wheels[2].Tyre.Radius);
        Driven = [.. Enumerable.Range(0, 4).Select(i => (driven & 1 << i) != 0)];
        Fit(0, spec.FrontDifferential); Fit(1, spec.RearDifferential); Fit(2, spec.CentreDifferential);
        cd_manual(_car, _manual ? 1 : 0);
        cd_shift_mode(_car, (int)spec.ShiftMode);
        double* power = stackalloc double[4];
        cd_power(_car, power);
        (PeakTorque, PeakTorqueRpm, PeakPowerKw, PeakPowerRpm) = (power[0], power[1], power[2], power[3]);
        Read();
        Start();
    }

    static string? Json(RevforgeSpec spec)
    {
        if (spec.Car is null) return spec.Preset is null ? throw new ArgumentException("Revforge: give a preset or a car.") : null;
        // The body sets the sound and how long a gear change takes; the car's own file describes the rest.
        var car = new JsonObject
        {
            ["id"] = "car", ["name"] = "car", ["description"] = "", ["body"] = "coupe", ["massKg"] = 1500, ["rimInch"] = 19,
            ["drive"] = "rear", ["placement"] = "front", ["insulation"] = "light",
        };
        foreach (var (key, value) in spec.Car) car[key] = value?.DeepClone();
        return car.ToJsonString();
    }

    void Fit(int where, RevforgeDifferential? d)
    {
        if (d is not null) cd_differential(_car, where, (int)d.Kind, d.Preload, d.DriveLock, d.CoastLock, d.BiasRatio, d.Viscosity, d.FrontShare);
    }

    /// <summary>The names of Revforge's own cars, for <see cref="RevforgeSpec.Preset"/>.</summary>
    public static IReadOnlyList<(string Id, string Name)> Presets { get; } = ReadPresets();

    static List<(string, string)> ReadPresets()
    {
        var all = new List<(string, string)>();
        byte* id = stackalloc byte[64], name = stackalloc byte[64];
        string Text(byte* p) => Encoding.UTF8.GetString(System.Runtime.InteropServices.MemoryMarshal.CreateReadOnlySpanFromNullTerminated(p));
        while (cd_preset(all.Count, id, name, 64) != 0) all.Add((Text(id), Text(name)));
        return all;
    }

    public double PeakTorque { get; }
    public double PeakTorqueRpm { get; }
    public double PeakPowerKw { get; }
    public double PeakPowerRpm { get; }
    /// <summary>Which wheels are driven.</summary>
    public IReadOnlyList<bool> Driven { get; }
    public double EngineRpm => _state.Rpm;
    public double RedlineRpm => _state.RedlineRpm;
    public bool Running => _state.Running != 0;
    public int Gear => _state.Gear;
    public string GearLabel => _state.Broken != 0 ? "broken" : _manual
        ? Gear switch { < 0 => "R", 0 => "N", _ => $"{Gear}" }
        : (_range, Gear) switch
        {
            (Range.Neutral, _) => "N",
            (var r, _) when _state.Electric != 0 => r == Range.Drive ? "D" : "R",
            // The selector is in D or R, but no gear is engaged yet.
            (Range.Drive, 0) => "D (neutral)",
            (Range.Reverse, 0) => "R (neutral)",
            (Range.Reverse, _) => "R",
            _ => $"D{Gear}",
        };
    public double? FixedStep => Step;
    public Gauges Gauges => new(_state.Torque, _state.Load, _state.BoostBar, _state.ClutchSlipKw, _state.CoolantC, _state.OilC, _state.FuelLph,
        _state.GearboxLoad, _state.GearboxWear, _state.Broken != 0, _state.Cranking != 0, _state.Electric != 0);

    void Read() { fixed (State* s = &_state) cd_state(_car, s); }

    public void Update(in Controls c, in Motion motion, double dt)
    {
        bool up = c.ShiftUp && !_upHeld, down = c.ShiftDown && !_downHeld;
        _upHeld = c.ShiftUp;
        _downHeld = c.ShiftDown;
        if (_manual)
        {
            if (up || down) cd_shift(_car, up ? 1 : -1);
        }
        else if ((up || down) && motion.Speed < StandstillSpeed)
        {
            _range = (Range)Math.Clamp((int)_range + (up ? 1 : -1), 0, 2);
            cd_selector(_car, 2 - (int)_range);
        }
        else if (up || down) cd_shift(_car, up ? 1 : -1);
    }

    public void Turn(in Controls controls, in Motion motion, ReadOnlySpan<double> contactSpeed, double h)
    {
        RevforgeNative.Controls c = new() { Throttle = controls.Throttle, Brake = controls.Brake, Handbrake = controls.Handbrake };
        WheelIn* wheels = stackalloc WheelIn[4];
        double* omega = stackalloc double[4];
        for (int i = 0; i < 4; i++)
        {
            var w = _wheels[i];
            wheels[i] = new() { ContactSpeed = contactSpeed[i], Reaction = w.Contact.RollingTorque, Friction = w.FrictionTorque };
        }
        cd_step(_car, &c, motion.Acceleration, wheels, omega);
        for (int i = 0; i < 4; i++) _wheels[i].Omega = omega[i];
        Read();
    }

    public void Start() { if (!Running) cd_crank(_car); }

    public void Reset()
    {
        double* still = stackalloc double[4];
        for (int i = 0; i < 4; i++) still[i] = 0;
        cd_place(_car, still);
        cd_repair(_car);
        _range = Range.Drive;
        cd_selector(_car, 0);
        Read();
        Start();
    }

    // ---- sound -------------------------------------------------------------------------

    public void Publish(double speed)
    {
        WheelSoundIn* wheels = stackalloc WheelSoundIn[4];
        for (int i = 0; i < 4; i++)
        {
            var w = _wheels[i];
            var t = w.Contact;
            wheels[i] = new()
            {
                X = (float)(w.X - _centre), Y = (float)w.Y, Load = (float)t.Load,
                SlideLong = (float)t.SlideSpeed.Along, SlideLat = (float)t.SlideSpeed.Across,
                Roll = (float)(w.Omega * t.Shape.RollingRadius), Radius = (float)t.Shape.LoadedRadius,
                Saturation = (float)Math.Min(t.Saturation, 100),
            };
        }
        cd_push_sound(_car, wheels, speed);
    }

    public void Listen(in Ear ear, double seconds)
    {
        Pose pose = new()
        {
            AtX = (float)(ear.Forward - _centre), AtY = (float)ear.Left, AtZ = (float)ear.Up,
            ForwardX = (float)ear.Look.Forward, ForwardY = (float)ear.Look.Left, ForwardZ = (float)ear.Look.Up, UpZ = 1, Seconds = (float)seconds,
        };
        cd_listen(_car, &pose);
    }

    public void Render(Span<float> left, Span<float> right, float volume)
    {
        fixed (float* l = left, r = right) cd_render(_car, l, r, Math.Min(left.Length, right.Length), volume);
    }

    public (uint Count, float Force) Pops
    {
        get
        {
            float force;
            uint count = cd_pops(_car, &force);
            return (count, force);
        }
    }

    /// <summary>How much each tyre is squealing, 0 to 1, and its note in Hz.</summary>
    public (float[] Share, float[] Hertz) Squeal()
    {
        float[] share = new float[4], hertz = new float[4];
        fixed (float* s = share, h = hertz) cd_squeal(_car, s, h);
        return (share, hertz);
    }

    public void Dispose() => _car.Dispose();
}
