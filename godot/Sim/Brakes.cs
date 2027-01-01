namespace CityDriver.Sim;

public sealed record BrakeSpec
{
    /// <summary>Total torque of all four brakes at full pedal, Nm.</summary>
    public required double MaxTorque { get; init; }
    /// <summary>Share of the pedal's braking sent to the front axle.</summary>
    public required double FrontBias { get; init; }
    /// <summary>Total handbrake torque on the rear axle, Nm.</summary>
    public required double HandbrakeTorque { get; init; }
    /// <summary>Handbrake lever travel per second (1 = full travel in one second).</summary>
    public double HandbrakeSpeed { get; init; } = 5;
}

/// <summary>Service brakes on all wheels, and a cable handbrake on the rears.</summary>
public sealed class Brakes(BrakeSpec spec)
{
    double _lever;

    public void Apply(double pedal, double handbrake, IReadOnlyList<Wheel> wheels, Aids aids, double h)
    {
        _lever = SimMath.Approach(_lever, Math.Clamp(handbrake, 0, 1), spec.HandbrakeSpeed * h);
        double service = Math.Clamp(pedal, 0, 1) * spec.MaxTorque * 0.5;
        foreach (var w in wheels)
            w.BrakeTorque = aids.Pressure(w) * service * (w.IsFront ? spec.FrontBias : 1 - spec.FrontBias)
                + (w.IsFront ? 0 : _lever * spec.HandbrakeTorque * 0.5);
    }

    public void Reset() => _lever = 0;
}
