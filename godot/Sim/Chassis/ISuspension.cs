using CityDriver.Sim.Terrain;

namespace CityDriver.Sim.Chassis;

/// <summary>
/// Joins the wheels to the body, and decides how hard each tyre is pressed onto the ground. Each hub
/// slides up and down the body's own upright axis.
/// </summary>
public interface ISuspension
{
    /// <summary>What each wheel carries with it that is not on springs, kg.</summary>
    IReadOnlyList<double> HubMasses { get; }
    /// <summary>
    /// Moves the hubs for a step, finds what each wheel stands on, and returns what the springs and the ground's
    /// push on the wheels do to the body.
    /// </summary>
    Wrench Update(Body body, ITerrain terrain, double h);
    /// <summary>Speed of each hub along the suspension relative to the body, m/s.</summary>
    ReadOnlySpan<double> HubSpeeds { get; }
    /// <summary>World velocity of a point on a wheel that is not turning, such as where it meets the ground.</summary>
    Vec3 VelocityAt(Body body, Wheel w, Vec3 point);
    /// <summary>
    /// A force on a wheel, as the body feels it through the links. The part along the suspension moves the hub
    /// instead, and reaches the body through the spring.
    /// </summary>
    Wrench ThroughLinks(Body body, Wheel w, Vec3 point, Vec3 worldForce);
    /// <summary>Whether the wheels at this end are joined by a beam.</summary>
    bool IsSolid(bool front);
    /// <summary>Gives the hubs the body's own speed, for a car placed already moving.</summary>
    void Follow(Body body);
    void Reset();
}
