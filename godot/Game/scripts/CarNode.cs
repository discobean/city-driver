using System.Text.Json;
using CityDriver.Sim;
using CityDriver.Sim.Cars;
using CityDriver.Sim.Drivetrain;
using Godot;

namespace CityDriver;

/// <summary>Runs one simulated car and shows it. All of the physics is in CityDriver.Sim.</summary>
public partial class CarNode : Node3D
{
    sealed record VisualSpec(string Model, string[] Hide, float Scale, float ForwardOffset);

    [Export(PropertyHint.File, "*.json")] public string CarFile { get; set; } = "";

    public Vehicle Vehicle { get; private set; } = null!;
    /// <summary>Raised after each physics tick.</summary>
    public event Action? Ticked;
    public event Action? WasReset;

    CarSpec _spec = null!;
    readonly List<WheelNode> _wheels = [];
    Node3D? _body;

    public string CarName => _spec.Name;

    public override void _Ready() => Load(CarFile);

    /// <summary>
    /// Replaces the car with the one in this file, back at the start. Returns the old drivetrain, if
    /// there was one, for the caller to dispose.
    /// </summary>
    public IDrivetrain? Load(string file)
    {
        var old = Vehicle?.Drivetrain;
        _spec = CarSpec.Parse(Godot.FileAccess.GetFileAsString(file));
        Vehicle = CarFactory.Build(_spec);
        CarFile = file;
        foreach (var w in _wheels) w.Free();
        _wheels.Clear();
        _body?.Free();

        var visual = _spec.Visual.Deserialize<VisualSpec>(new JsonSerializerOptions(JsonSerializerDefaults.Web))!;
        _body = new Node3D { Name = "Body" };
        AddChild(_body);
        var model = GD.Load<PackedScene>(visual.Model).Instantiate<Node3D>();
        foreach (string name in visual.Hide) model.FindChild(name, owned: false)?.Free();
        // The model faces +z; Godot's forward is -z.
        model.Transform = new(new Basis(Vector3.Up, Mathf.Pi).Scaled(Vector3.One * visual.Scale), Axes.ToGodot(visual.ForwardOffset, 0, 0));
        _body.AddChild(model);

        foreach (var wheel in Vehicle.Wheels)
        {
            var node = new WheelNode(Vehicle, wheel);
            _wheels.Add(node);
            AddChild(node);
        }
        Pose();
        ResetPhysicsInterpolation();
        WasReset?.Invoke();
        return old;
    }

    public override void _PhysicsProcess(double delta)
    {
        if (Keyboard.Reset) Reset();
        if (Keyboard.Start) Vehicle.Drivetrain.Start();
        Vehicle.Update(Keyboard.Read(), delta);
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

    public void Reset()
    {
        Vehicle.Reset();
        Pose();
        ResetPhysicsInterpolation();
        WasReset?.Invoke();
    }

    // This node carries position and heading; the body leans inside it and each wheel sits on the road.
    void Pose()
    {
        var b = Vehicle.Body;
        Transform = new(Axes.Attitude(b.Heading, 0, 0), Axes.ToGodot(b.X, b.Y, 0));
        _body!.Transform = new(Axes.Attitude(0, Vehicle.Chassis.Roll, Vehicle.Chassis.Pitch), Axes.ToGodot(0, 0, Vehicle.Chassis.Heave));
        foreach (var w in _wheels) w.Pose();
    }
}
