namespace CityDriver.Sim;

public sealed record AerodynamicsSpec
{
    /// <summary>Drag per (m/s)^2: half of air density x drag coefficient x frontal area.</summary>
    public required double Drag { get; init; }
}

/// <summary>Air drag, directly against the direction of travel.</summary>
public sealed class Aerodynamics(AerodynamicsSpec spec)
{
    /// <summary>In world axes, like the velocity.</summary>
    public Vec3 Force(Vec3 velocity) => velocity * (-spec.Drag * velocity.Length);
}
