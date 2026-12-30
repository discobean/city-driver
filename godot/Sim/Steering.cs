namespace CityDriver.Sim;

public sealed record SteeringSpec
{
    /// <summary>Road-wheel angle at full lock, rad.</summary>
    public required double MaxAngle { get; init; }
    /// <summary>How fast the rack can turn the road wheels, rad/s.</summary>
    public required double RackSpeed { get; init; }
    /// <summary>Steering-wheel degrees per road-wheel degree. Only used to display the wheel.</summary>
    public required double Ratio { get; init; }
}

/// <summary>A mechanical rack with Ackermann geometry. No speed-dependent assistance.</summary>
public sealed class Steering(SteeringSpec spec, double wheelBase, double frontTrack)
{
    public double Angle { get; private set; }
    public double SteeringWheelAngle => Angle * spec.Ratio;

    public (double Left, double Right) Update(double command, double h)
    {
        Angle = SimMath.Approach(Angle, Math.Clamp(command, -1, 1) * spec.MaxAngle, spec.RackSpeed * h);
        if (Math.Abs(Angle) < 1e-4) return (Angle, Angle);
        // Each front wheel points along its own circle around the shared turning centre.
        double radius = wheelBase / Math.Tan(Math.Abs(Angle));
        double inner = Math.Atan(wheelBase / (radius - frontTrack / 2));
        double outer = Math.Atan(wheelBase / (radius + frontTrack / 2));
        return Angle > 0 ? (inner, outer) : (-outer, -inner);
    }

    public void Reset() => Angle = 0;
}
