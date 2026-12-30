using System.Text.Json;
using CityDriver.Sim;
using CityDriver.Sim.Cars;
using Godot;

namespace CityDriver;

/// <summary>Runs one simulated car and shows it. All of the physics is in CityDriver.Sim.</summary>
public partial class CarNode : Node3D
{
    sealed record VisualSpec(string Model, string[] Hide, float Scale, float ForwardOffset);

    [Export(PropertyHint.File, "*.json")] public string CarFile { get; set; } = "";

    public Vehicle Vehicle { get; private set; } = null!;
    public CarSpec Spec { get; private set; } = null!;
    /// <summary>Raised after each physics tick.</summary>
    public event Action? Ticked;
    public event Action? WasReset;

    readonly List<WheelNode> _wheels = [];
    Node3D _body = null!;

    public override void _Ready()
    {
        var spec = Spec = CarSpec.Parse(Godot.FileAccess.GetFileAsString(CarFile));
        Vehicle = CarFactory.Build(spec);
        var visual = spec.Visual.Deserialize<VisualSpec>(new JsonSerializerOptions(JsonSerializerDefaults.Web))!;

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
    }

    public override void _PhysicsProcess(double delta)
    {
        if (Keyboard.Reset) Reset();
        if (Keyboard.Start) Vehicle.Engine.Start();
        Vehicle.Update(Keyboard.Read(), delta);
        Pose();
        Ticked?.Invoke();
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
        _body.Transform = new(Axes.Attitude(0, Vehicle.Chassis.Roll, Vehicle.Chassis.Pitch), Axes.ToGodot(0, 0, Vehicle.Chassis.Heave));
        foreach (var w in _wheels) w.Pose();
    }
}
