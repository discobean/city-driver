using CityDriver.Sim.Terrain;
using static CityDriver.Sim.SimMath;

namespace CityDriver.Sim.Chassis;

public sealed record SuspensionSpec
{
    /// <summary>Natural frequency of the body on its springs, Hz.</summary>
    public required double RideFrequency { get; init; }
    public required double DampingRatio { get; init; }
    /// <summary>Damping in extension relative to compression.</summary>
    public double ReboundRatio { get; init; } = 1;
    /// <summary>Mass of wheel, hub and brake at each corner, kg.</summary>
    public required double UnsprungMass { get; init; }
    public double TyreDampingRatio { get; init; } = 0.05;
    /// <summary>Anti-roll bars: force on each wheel per metre that one side is squashed more than the other, N/m. 0 = none.</summary>
    public double FrontAntiRoll { get; init; }
    public double RearAntiRoll { get; init; }
    /// <summary>
    /// Independent suspension: the share of the body's lean that its arms take back out of the wheels. Each wheel swings
    /// on an arm, so it also leans as it moves up and down by itself. 0 keeps the wheels square to the body; 1 is a
    /// swing axle, pivoting in the middle of the car, which keeps them square to the road.
    /// </summary>
    public double FrontCamberRecovery { get; init; } = 0.5;
    public double RearCamberRecovery { get; init; } = 0.6;
    /// <summary>A beam joining the two wheels. Left out, each wheel moves on its own.</summary>
    public SolidAxleSpec? FrontSolidAxle { get; init; }
    public SolidAxleSpec? RearSolidAxle { get; init; }
}

public sealed record SolidAxleSpec
{
    /// <summary>The beam, differential and half shafts, on top of the wheels and hubs, kg.</summary>
    public required double Mass { get; init; }
    /// <summary>Distance between the left and right springs, m. They sit inside the wheels.</summary>
    public required double SpringSpacing { get; init; }
    /// <summary>Height above the axle at which its links hold the body sideways, m.</summary>
    public double RollCentre { get; init; }
}

/// <summary>Springs, dampers, bump stops, anti-roll bars and tyres: two axles, each independent or solid.</summary>
public sealed class Suspension : ISuspension
{
    readonly Axle _front, _rear;
    readonly double[] _relative;

    public IReadOnlyList<double> HubMasses { get; }
    public ReadOnlySpan<double> HubSpeeds => _relative;

    public Suspension(SuspensionSpec spec, BodySpec body, IReadOnlyList<Wheel> wheels)
    {
        double front = spec.UnsprungMass + (spec.FrontSolidAxle?.Mass ?? 0) / 2, rear = spec.UnsprungMass + (spec.RearSolidAxle?.Mass ?? 0) / 2;
        HubMasses = [.. wheels.Select(w => w.IsFront ? front : rear)];
        foreach (var w in wheels)
        {
            double corner = body.Mass * (w.IsFront ? body.CgToRearAxle : body.CgToFrontAxle) / body.WheelBase / 2;
            if (HubMasses[w.Index] > 0.8 * corner) throw new ArgumentException($"Unsprung mass {HubMasses[w.Index]} kg leaves too little sprung weight on its corner.");
        }
        double sprung = (body.Mass - HubMasses.Sum()) / wheels.Count;
        _relative = new double[wheels.Count];
        _front = new(spec, spec.FrontSolidAxle, spec.FrontAntiRoll, body, wheels[0], wheels[1], sprung);
        _rear = new(spec, spec.RearSolidAxle, spec.RearAntiRoll, body, wheels[2], wheels[3], sprung);
    }

    Axle Of(Wheel w) => w.IsFront ? _front : _rear;
    public bool IsSolid(bool front) => (front ? _front : _rear).IsSolid;

    public Wrench Update(Body body, ITerrain terrain, double h) => _front.Update(body, terrain, _relative, h) + _rear.Update(body, terrain, _relative, h);
    public Vec3 VelocityAt(Body body, Wheel w, Vec3 point) => Of(w).VelocityAt(body, w, point);
    public Wrench ThroughLinks(Body body, Wheel w, Vec3 point, Vec3 worldForce) => Of(w).ThroughLinks(body, w, point, worldForce);

    public void Follow(Body body) { _front.Follow(body); _rear.Follow(body); }
    public void Reset()
    {
        _front.Reset();
        _rear.Reset();
        Array.Clear(_relative);
    }
}
