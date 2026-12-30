using Godot;

namespace CityDriver;

/// <summary>Follows behind the car, swinging round a little late so slides are visible.</summary>
public partial class ChaseCamera : Camera3D
{
    [Export] public CarNode Car { get; set; } = null!;
    [Export] public float Distance { get; set; } = 6.5f;
    [Export] public float Height { get; set; } = 2.3f;
    [Export] public float TurnRate { get; set; } = 5;

    float _heading;

    public override void _Ready()
    {
        PhysicsInterpolationMode = PhysicsInterpolationModeEnum.Off;
        Car.WasReset += () => _heading = 0;
    }

    public override void _Process(double delta)
    {
        var car = Car.GetGlobalTransformInterpolated();
        _heading = Mathf.LerpAngle(_heading, car.Basis.GetEuler().Y, 1 - Mathf.Exp(-TurnRate * (float)delta));
        var behind = new Basis(Vector3.Up, _heading) * Vector3.Back;
        LookAtFromPosition(car.Origin + behind * Distance + Vector3.Up * Height, car.Origin + Vector3.Up * 0.8f);
    }
}
