using CityDriver.Sim.Tyres;

namespace CityDriver.Sim;

/// <summary>One corner: where the wheel is mounted, its rotation, and the tyre it carries.</summary>
public sealed class Wheel(int index, bool front, bool left, double x, double y, Tyre tyre)
{
    public int Index { get; } = index;
    public bool IsFront { get; } = front;
    public bool IsLeft { get; } = left;
    /// <summary>Hub position from the centre of gravity: metres forward and metres left.</summary>
    public double X { get; } = x;
    public double Y { get; } = y;
    public Tyre Tyre { get; } = tyre;
    public TyreContact Contact { get; } = new(tyre);

    /// <summary>Rotation speed, rad/s. Positive rolls forward.</summary>
    public double Omega;
    /// <summary>Angle of the wheel relative to the body, rad. Positive points left.</summary>
    public double SteerAngle;
    /// <summary>Most torque the brakes can currently resist rotation with, Nm.</summary>
    public double BrakeTorque;
    /// <summary>All dry friction on the wheel: brakes plus rolling resistance, Nm.</summary>
    public double FrictionTorque => BrakeTorque + Contact.RollingResistance;

    /// <summary>
    /// Turns a wheel that no driveline is attached to. Dry friction can stop the wheel and hold
    /// it, but never drive it backwards.
    /// </summary>
    public void SpinFreely(double h)
    {
        double free = Omega - h * Contact.RollingTorque / Tyre.Inertia;
        double budget = FrictionTorque * h / Tyre.Inertia;
        Omega = Math.Abs(free) <= budget ? 0 : free - Math.Sign(free) * budget;
    }

    public void Reset()
    {
        Omega = SteerAngle = BrakeTorque = 0;
        Contact.Reset();
    }
}
