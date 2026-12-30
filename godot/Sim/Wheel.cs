using CityDriver.Sim.Tyres;

namespace CityDriver.Sim;

/// <summary>One place where a tyre presses on something.</summary>
public struct Touch
{
    /// <summary>Away from what it touches, world axes.</summary>
    public Vec3 Normal;
    public Vec3 Point;
    /// <summary>How far the tyre is squashed, m.</summary>
    public double Depth;
    public double Friction;
    /// <summary>Pushing the wheel away, N.</summary>
    public double Force;
    internal double Spring, Stiffness, Damping;
}

/// <summary>A tyre's footprint, in world axes.</summary>
/// <param name="Along">The way it rolls.</param>
public readonly record struct Patch(Vec3 Point, Vec3 Normal, Vec3 Along);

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

    // ---- position ----------------------------------------------------------------------

    /// <summary>How far the suspension is squashed from rest, m.</summary>
    public double Travel;
    /// <summary>Height of the wheel's centre at rest, m.</summary>
    public double RestHeight;
    /// <summary>Lean relative to the body, rad. Positive raises the axle's left end.</summary>
    public double Lean;
    /// <summary>Centre of the wheel in the car's axes.</summary>
    public Vec3 Hub => new(X, Y, RestHeight + Travel);
    /// <summary>Direction of the axle, towards the car's left, world axes.</summary>
    public Vec3 Axle { get; private set; } = new(0, 1, 0);

    /// <summary>Where the tyre meets the ground, or would.</summary>
    public Patch Patch { get; internal set; }
    /// <summary>The tyre's grip on the ground in the last step, N, world axes.</summary>
    public Vec3 Shear;

    /// <summary>False when it lies on its side, and slides instead of rolling.</summary>
    public bool Upright { get; internal set; } = true;

    readonly Touch[] _touching = new Touch[3];
    int _touches;
    /// <summary>Everything the tyre presses on.</summary>
    public Span<Touch> Touching => _touching.AsSpan(0, _touches);
    internal void ClearTouching() => _touches = 0;
    internal void AddTouching(in Touch t) { if (_touches < _touching.Length) _touching[_touches++] = t; }

    /// <summary>Points the axle for the current steering and lean.</summary>
    public void Face(Body body)
    {
        double ss = Math.Sin(SteerAngle), cs = Math.Cos(SteerAngle), sl = Math.Sin(Lean), cl = Math.Cos(Lean);
        Axle = (body.AxisForward * -ss + body.AxisLeft * cs) * cl + body.AxisUp * sl;
    }

    public void Reset()
    {
        Omega = SteerAngle = BrakeTorque = Travel = Lean = 0;
        Shear = Vec3.Zero;
        _touches = 0;
        Contact.Reset();
    }
}
