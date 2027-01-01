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

/// <summary>
/// A mechanical rack with Ackermann geometry. No speed-dependent assistance. The front tyres pull it towards the way
/// they are travelling, as castor does in every car, and the driver and they share it by how loosely it is held.
/// </summary>
public sealed class Steering(SteeringSpec spec, double wheelBase, double frontTrack)
{
    const double Damping = 0.07;                    // s; how far the wheels lag the pull as the car turns
    const double SlowSpeed = 2, FullSpeed = 6;      // m/s, where the pull starts and where it is all there

    public double Angle { get; private set; }
    public double SteeringWheelAngle => Angle * spec.Ratio;

    /// <param name="slack">How loosely the driver holds it, 0 to 1.</param>
    /// <param name="forward">Speed of the front axle the way the car points, and to its left, m/s.</param>
    public (double Left, double Right) Update(double command, double slack, double forward, double left, double yawRate, double h)
    {
        double pull = Math.Clamp(slack, 0, 1) * Math.Clamp((forward - SlowSpeed) / (FullSpeed - SlowSpeed), 0, 1);
        double wanted = Math.Clamp(command, -1, 1) * spec.MaxAngle;
        if (pull > 0) wanted = Math.Clamp((1 - pull) * wanted + pull * (Math.Atan2(left, forward) - Damping * yawRate), -spec.MaxAngle, spec.MaxAngle);
        Angle = SimMath.Approach(Angle, wanted, spec.RackSpeed * h);
        if (Math.Abs(Angle) < 1e-4) return (Angle, Angle);
        // Each front wheel points along its own circle around the shared turning centre.
        double radius = wheelBase / Math.Tan(Math.Abs(Angle));
        double inner = Math.Atan(wheelBase / (radius - frontTrack / 2));
        double outer = Math.Atan(wheelBase / (radius + frontTrack / 2));
        return Angle > 0 ? (inner, outer) : (-outer, -inner);
    }

    public void Reset() => Angle = 0;
}
