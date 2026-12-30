using CityDriver.Sim.Terrain;

namespace CityDriver.Sim.Chassis;

/// <summary>
/// Joins the wheels to the body, and decides how hard each tyre is pressed onto the ground. Each hub
/// slides up and down the body's own upright axis.
/// </summary>
public interface ISuspension
{
    /// <summary>Wheel, hub and brake at each corner, kg.</summary>
    double HubMass { get; }
    /// <summary>
    /// Moves the hubs for a step, finds what each wheel stands on, and returns what the springs and the ground's
    /// push on the wheels do to the body.
    /// </summary>
    Wrench Update(Body body, ITerrain terrain, double h);
    /// <summary>Speed of each hub along the suspension relative to the body, m/s.</summary>
    ReadOnlySpan<double> HubSpeeds { get; }
    /// <summary>Gives the hubs the body's own speed, for a car placed already moving.</summary>
    void Follow(Body body);
    void Reset();
}
