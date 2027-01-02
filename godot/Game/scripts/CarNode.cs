using System.Text.Json;
using CityDriver.Sim;
using CityDriver.Sim.Cars;
using CityDriver.Sim.Drivetrain;
using CityDriver.Sim.Terrain;
using Godot;

namespace CityDriver;

/// <summary>Runs one simulated car and shows it. All of the physics is in CityDriver.Sim.</summary>
public partial class CarNode : Node3D
{
    sealed record VisualSpec(string Model, string[] Hide, float Scale, float ForwardOffset, TailpipeSpec[]? Tailpipes = null);

    [Export(PropertyHint.File, "*.json")] public string CarFile { get; set; } = "";

    public Vehicle Vehicle { get; private set; } = null!;
    public ProvingGround Ground { get; } = new();
    /// <summary>What the driver asked for in the last tick.</summary>
    public Controls Controls { get; private set; }
    /// <summary>Anti-lock brakes and traction control, on the cars that have them.</summary>
    public bool AidsOn { get => _aidsOn; set => Vehicle.Aids.On = _aidsOn = value; }
    bool _aidsOn = true;
    /// <summary>Raised after each physics tick.</summary>
    public event Action? Ticked;
    public event Action? WasReset;

    const double WallRoom = 3;      // m from the middle of the car to a wall

    CarSpec _spec = null!;
    readonly List<WheelNode> _wheels = [];
    readonly List<AxleNode> _axles = [];
    Node3D? _body;
    public BrakeLights BrakeLights { get; private set; } = null!;
    public ExhaustFlames Flames { get; private set; } = null!;

    /// <summary>The stunt track the car last started on. Null on the ground.</summary>
    public StuntTrack? Track { get; private set; }
    // Metres along the track where the car was last on it.
    double _along;

    public string CarName => _spec.Name;

    public override void _Ready() => Load(CarFile);

    /// <summary>
    /// Replaces the car with the one in this file, back where it starts. Returns the old drivetrain, if
    /// there was one, for the caller to dispose.
    /// </summary>
    public IDrivetrain? Load(string file)
    {
        var old = Vehicle?.Drivetrain;
        _spec = CarSpec.Parse(Godot.FileAccess.GetFileAsString(file));
        Vehicle = CarFactory.Build(_spec);
        Vehicle.Terrain = Ground;
        Vehicle.Aids.On = _aidsOn;
        var start = StartingPlace;
        Vehicle.Place(start.X, start.Y, start.Heading);
        _along = Track?.Start ?? 0;
        CarFile = file;
        foreach (var w in _wheels) w.Free();
        _wheels.Clear();
        foreach (var a in _axles) a.Free();
        _axles.Clear();
        _body?.Free();

        var visual = _spec.Visual.Deserialize<VisualSpec>(new JsonSerializerOptions(JsonSerializerDefaults.Web))!;
        _body = new Node3D { Name = "Body" };
        AddChild(_body);
        var model = GD.Load<PackedScene>(visual.Model).Instantiate<Node3D>();
        foreach (string name in visual.Hide) model.FindChild(name, owned: false)?.Free();
        // The model faces +z; Godot's forward is -z.
        model.Transform = new(new Basis(Vector3.Up, Mathf.Pi).Scaled(Vector3.One * visual.Scale), Axes.ToGodot(visual.ForwardOffset, 0, 0));
        _body.AddChild(model);
        model.AddChild(BrakeLights = new(model));
        _body.AddChild(Flames = new(visual.Tailpipes ?? [], model.Transform));

        foreach (var wheel in Vehicle.Wheels)
        {
            var node = new WheelNode(Vehicle, wheel);
            _wheels.Add(node);
            AddChild(node);
        }
        foreach (bool front in new[] { true, false })
        {
            if (!Vehicle.Suspension.IsSolid(front)) continue;
            var pair = Vehicle.Wheels.Where(w => w.IsFront == front).ToArray();
            var axle = new AxleNode(pair[0], pair[1]);
            _axles.Add(axle);
            AddChild(axle);
        }
        Pose();
        ResetPhysicsInterpolation();
        WasReset?.Invoke();
        return old;
    }

    public override void _PhysicsProcess(double delta)
    {
        if (Driver.Recover) Recover();
        if (Driver.Start) Vehicle.Drivetrain.Start();
        Controls = Driver.Read(Vehicle.Body.Speed);
        Vehicle.Update(Controls, delta);
        BrakeLights.Lit = Controls.Brake > 0;
        if (Track?.Carrying(Vehicle.Body) is { } spot) _along = spot.Along;
        Pose();
        Ticked?.Invoke();
    }

    /// <summary>Fits a fresh drivetrain, manual or automatic. Returns the old one for the caller to dispose.</summary>
    public IDrivetrain Refit(bool manual)
    {
        var old = Vehicle.Drivetrain;
        Vehicle.Drivetrain = CarFactory.Drivetrain(_spec, Vehicle.Wheels, manual);
        Reset();
        return old;
    }

    (double X, double Y, double Heading) StartingPlace => Track?.At(Track.Start) is { } at ? (at.X, at.Y, at.Heading) : (0, 0, 0);

    /// <summary>Puts the car at the start of a stunt track, or on the ground.</summary>
    public void StartFrom(StuntTrack? track)
    {
        Track = track;
        Reset();
    }

    public void Reset()
    {
        var start = StartingPlace;
        _along = Track?.Start ?? 0;
        PlaceAt(start.X, start.Y, start.Heading, 0);
    }

    /// <summary>
    /// Stands the car up where it crashed. If it started on the stunt track, that is where it was last on the track.
    /// </summary>
    public void Recover()
    {
        var b = Vehicle.Body;
        var (x, y, heading) = (b.X, b.Y, b.Heading);
        if (Track?.Restart(_along) is { } at) (x, y, heading) = (at.X, at.Y, at.Heading);
        else
            // Clear of the tracks' walls, which it may be lying against.
            foreach (var t in Ground.Tracks)
                if (t.Nearest(x, y, StuntTrack.Width / 2 + WallRoom) is { } near)
                {
                    var beside = t.At(near.Along, Math.CopySign(StuntTrack.Width / 2 + WallRoom, near.Left));
                    (x, y) = (beside.X, beside.Y);
                }
        PlaceAt(x, y, heading, 0);
    }

    /// <summary>Puts the car somewhere else, already moving. Heading is in radians to the left of forward, speed in m/s.</summary>
    public void PlaceAt(double x, double y, double heading, double speed)
    {
        Vehicle.Reset(x, y, heading);
        Vehicle.Push(speed);
        Pose();
        ResetPhysicsInterpolation();
        WasReset?.Invoke();
    }

    // This node is the body: everything fixed to it turns with it. The wheels move on their suspension inside it.
    void Pose()
    {
        var b = Vehicle.Body;
        Transform = new(Axes.Facing(b.AxisForward, b.AxisUp), Axes.ToGodot(b.Origin));
        foreach (var w in _wheels) w.Pose();
        foreach (var a in _axles) a.Pose();
    }
}
