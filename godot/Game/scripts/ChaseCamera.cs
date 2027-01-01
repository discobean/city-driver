using Godot;

namespace CityDriver;

/// <summary>
/// Follows behind the car, swinging round a little late so slides are visible. The right stick looks around it. Left
/// alone, the view drifts back behind the car as it drives, and stays put while it stands.
/// </summary>
public partial class ChaseCamera : Camera3D
{
    [Export] public CarNode Car { get; set; } = null!;
    [Export] public float Distance { get; set; } = 6.5f;
    [Export] public float Height { get; set; } = 2.3f;
    [Export] public float TurnRate { get; set; } = 5;

    const float Clearance = 0.8f, HeightRate = 8;
    const float MostLines = 1080;

    // Looking around: rad/s at full stick, how far it tilts from the usual view, and the way back.
    const float LookRate = 2.6f, LowestTilt = -0.2f, HighestTilt = 1.0f;
    const float ReturnAfter = 1, ReturnEase = 1.5f, ReturnRate = 0.65f, ReturnSpeed = 10;   // s left alone; s to get going; per s; m/s at which it is that fast
    const float Target = 0.8f;                                          // m above the car's floor, what it looks at

    float _heading, _height;
    float _turn, _tilt, _alone;        // from the usual view, to the left and upwards; s since the stick was touched
    bool _jump = true;

    public override void _Ready()
    {
        PhysicsInterpolationMode = PhysicsInterpolationModeEnum.Off;
        GetViewport().SizeChanged += Scale;
        Scale();
        Car.WasReset += () => { _heading = (float)Car.Vehicle.Body.Heading; _jump = true; _turn = _tilt = 0; };
    }

    public override void _ExitTree() => GetViewport().SizeChanged -= Scale;

    // A screen with very small pixels would need several times the work for hardly any gain, and a laptop on battery
    // cannot keep up. Text is still drawn at full size.
    void Scale() => GetViewport().Scaling3DScale = Mathf.Min(1, MostLines / GetWindow().Size.Y);

    void LookAround(float delta)
    {
        var stick = Gamepad.Look;
        _alone = stick == Vector2.Zero ? _alone + delta : 0;
        // Squared, so that small movements are fine ones.
        _turn = Mathf.Wrap(_turn - stick.X * Mathf.Abs(stick.X) * LookRate * delta, -Mathf.Pi, Mathf.Pi);
        _tilt = Mathf.Clamp(_tilt + stick.Y * Mathf.Abs(stick.Y) * LookRate * delta, LowestTilt, HighestTilt);
        if (_alone < ReturnAfter) return;
        float ease = Mathf.Min((_alone - ReturnAfter) / ReturnEase, 1), driving = Mathf.Min((float)Car.Vehicle.Body.Speed / ReturnSpeed, 1);
        float left = Mathf.Exp(-ReturnRate * ease * driving * delta);
        (_turn, _tilt) = (_turn * left, _tilt * left);
    }

    public override void _Process(double delta)
    {
        var car = Car.GetGlobalTransformInterpolated();
        // A tumbling car has no steady direction, so follow it only while it is roughly level.
        var facing = -car.Basis.Z;
        if (new Vector2(facing.X, facing.Z).Length() > 0.5f && car.Basis.Y.Y > 0.2f)
            _heading = Mathf.LerpAngle(_heading, Mathf.Atan2(-facing.X, -facing.Z), 1 - Mathf.Exp(-TurnRate * (float)delta));
        // Rides over bumps more smoothly than the car does.
        _height = _jump ? car.Origin.Y : Mathf.Lerp(_height, car.Origin.Y, 1 - Mathf.Exp(-HeightRate * (float)delta));
        _jump = false;
        LookAround((float)delta);
        var arm = new Basis(Vector3.Up, _heading + _turn) * new Basis(Vector3.Right, -_tilt) * new Vector3(0, Height - Target, Distance);
        var at = car.Origin with { Y = _height + Target } + arm;
        // Never inside a hill behind the car, or the road it is on.
        at.Y = Mathf.Max(at.Y, (float)Car.Ground.Under(new(-at.Z, -at.X, car.Origin.Y + 1)).Height + Clearance);
        LookAtFromPosition(at, car.Origin + Vector3.Up * Target);
    }
}
