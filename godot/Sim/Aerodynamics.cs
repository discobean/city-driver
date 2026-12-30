namespace CityDriver.Sim;

public sealed record AerodynamicsSpec
{
    /// <summary>Drag per (m/s)^2: half of air density x drag coefficient x frontal area.</summary>
    public required double Drag { get; init; }
}

/// <summary>Air drag, directly against the direction of travel.</summary>
public sealed class Aerodynamics(AerodynamicsSpec spec)
{
    public (double Forward, double Left) Force(double forward, double left)
    {
        double k = -spec.Drag * SimMath.Hypot(forward, left);
        return (k * forward, k * left);
    }
}
