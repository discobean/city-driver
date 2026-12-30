using Godot;

namespace CityDriver;

/// <summary>Keeps the ground under the car. The grid is drawn from world position, so it stays put.</summary>
public partial class Ground : MeshInstance3D
{
    [Export] public CarNode Car { get; set; } = null!;

    public override void _Ready() => PhysicsInterpolationMode = PhysicsInterpolationModeEnum.Off;
    public override void _Process(double delta) => Position = Car.Position with { Y = 0 };
}
