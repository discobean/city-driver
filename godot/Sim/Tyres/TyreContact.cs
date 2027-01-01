using static CityDriver.Sim.SimMath;

namespace CityDriver.Sim.Tyres;

/// <summary>What the car is doing to one tyre this step.</summary>
/// <param name="Load">Force pressing the tyre onto the road, N.</param>
/// <param name="Drop">How far the tyre is squashed, m.</param>
/// <param name="Forward">Hub speed along the wheel's heading, m/s.</param>
/// <param name="Sideways">Hub speed to the wheel's left, m/s.</param>
/// <param name="Omega">Wheel rotation speed, rad/s.</param>
/// <param name="Camber">Lean relative to the road surface, rad. Positive leans the top to the right.</param>
/// <param name="Friction">Surface friction, where 1 is dry tarmac.</param>
public readonly record struct ContactInput(double Load, double Drop, double Forward, double Sideways, double Omega, double Camber, double Friction);

/// <summary>
/// The patch of rubber on the road. The carcass is a spring that winds up as the tyre slips and lets
/// go at the friction limit, so one model covers a parked car, normal grip and a full slide.
/// </summary>
public sealed class TyreContact(Tyre tyre)
{
    readonly double[] _strips = new double[Tyre.Strips];
    // How far the road has run on under the rim, m. Near the limit part of that is tread already slipping.
    double _stretchLong, _stretchLat;
    double _forward, _sideways;       // hub speed, m/s
    double _rollDirection;            // -1..1, which end of the patch fresh rubber enters

    public double Load { get; private set; }
    /// <summary>Lean relative to the road, rad. Positive raises the axle's left end.</summary>
    public double Camber { get; private set; }
    /// <summary>How far the force on the contact patch has bent it forward and left of the rim, m.</summary>
    public (double Forward, double Left) PatchShift => (ForceLong / tyre.LongitudinalStiffness, ForceLat / tyre.LateralStiffness);
    public TyreShape Shape { get; private set; } = new(tyre.Radius, tyre.Radius, 0, 0);
    /// <summary>Force along the wheel's heading, and to its left, N.</summary>
    public double ForceLong { get; private set; }
    public double ForceLat { get; private set; }
    /// <summary>Torque trying to straighten the wheel, Nm.</summary>
    public double AligningTorque { get; private set; }
    /// <summary>Torque the road puts on the wheel's axle, Nm. Positive slows forward rotation.</summary>
    public double RollingTorque { get; private set; }
    /// <summary>
    /// Torque lost to the rubber flexing as it rolls, Nm. Like a brake it opposes rotation and can
    /// hold a wheel still, so the car coasts to a true stop.
    /// </summary>
    public double RollingResistance { get; private set; }
    public double SlipRatio { get; private set; }
    public double SlipAngle { get; private set; }
    /// <summary>Demand on the tyre, where 1 is the grip peak.</summary>
    public double Saturation { get; private set; }
    public bool Sliding { get; private set; }
    /// <summary>How fast the tread moves over the road, along and across the wheel, m/s.</summary>
    public (double Along, double Across) SlideSpeed { get; private set; }
    /// <summary>Heat and wear going into the road, W. Zero unless the patch slides.</summary>
    public double SlidePower { get; private set; }
    /// <summary>Load on each strip across the tread, right to left, N. Current while sliding.</summary>
    public ReadOnlySpan<double> StripLoads => _strips;

    public void Update(in ContactInput c, double h)
    {
        Load = c.Load;
        Camber = c.Camber;
        (_forward, _sideways) = (c.Forward, c.Sideways);
        Shape = tyre.ShapeAt(c.Load > Tyre.MinLoad ? c.Drop : 0);
        if (tyre.ResponseAt(c.Load, Shape) is not { } t) { Release(); return; }

        double r = Shape.RollingRadius, tread = c.Omega * r;
        double slipLong = tread - c.Forward;
        // A leaning wheel rolls like a cone, and pushes the way its top leans.
        double slipLat = c.Sideways + tread * Math.Tan(Tyre.CamberSlip(c.Camber, Shape));
        SlideSpeed = (slipLong, slipLat);
        // Fresh rubber enters the patch at the road speed or the tread speed, whichever is greater.
        double refresh = Math.Max(Math.Abs(c.Forward), Math.Abs(tread));

        double wasLong = _stretchLong, wasLat = _stretchLat;
        _stretchLong = t.RelaxLong * (_stretchLong + h * slipLong) / (t.RelaxLong + h * refresh);
        _stretchLat = t.RelaxLat * (_stretchLat + h * slipLat) / (t.RelaxLat + h * refresh);
        double strain = Hypot(_stretchLong / (t.PeakLong * t.RelaxLong), _stretchLat / (t.PeakLat * t.RelaxLat));
        Sliding = strain > 1;

        double dirLong, dirLat;
        if (Sliding)
        {
            // Past breakaway the carcass stays at its limit and the force follows the actual slip.
            _stretchLong /= strain;
            _stretchLat /= strain;
            SlipRatio = refresh > 0 ? slipLong / refresh : 0;
            SlipAngle = Math.Atan2(slipLat, refresh);
            double gLong = slipLong / t.PeakLong, gLat = slipLat / t.PeakLat, g = Hypot(gLong, gLat);
            dirLong = gLong / g;
            dirLat = gLat / g;
            Saturation = refresh > 0 ? g / refresh : double.PositiveInfinity;
        }
        else
        {
            SlipRatio = _stretchLong / t.RelaxLong;
            double tan = _stretchLat / t.RelaxLat;
            SlipAngle = Math.Atan(tan);
            double sLong = SlipRatio / t.PeakLong, sLat = tan / t.PeakLat;
            Saturation = Hypot(sLong, sLat);
            double inverse = Saturation > 1e-5 ? 1 / Saturation : 0;
            dirLong = sLong * inverse;
            dirLat = sLat * inverse;
        }

        double capacity = t.Capacity * c.Friction;
        if (c.Camber != 0 || Sliding)
        {
            tyre.DistributeLoad(c.Load, Shape.PatchWidth, c.Camber, _strips);
            if (c.Camber != 0) capacity *= tyre.CamberGrip(c.Load, _strips);
        }

        var (force, trail) = tyre.Curve.At(Saturation);
        double magnitude = Saturation > 1e-5 ? capacity * force : 0;
        double damping = tyre.Compound.CarcassDamping * c.Load / h;
        double fLong = magnitude * dirLong + damping * (_stretchLong - wasLong);
        double fLat = -magnitude * dirLat - damping * (_stretchLat - wasLat);
        double demand = Hypot(fLong, fLat) / capacity;
        if (demand > 1) { fLong /= demand; fLat /= demand; }

        ForceLong = fLong;
        ForceLat = fLat;
        RollingTorque = fLong * r;
        RollingResistance = c.Load * r * (tyre.Spec.RollingResistance + tyre.Spec.RollingResistancePerSpeed * Math.Abs(tread));
        // The side force acts behind the wheel's centre, so it straightens the wheel. "Behind" swaps
        // ends when the wheel changes direction, as new rubber rolls through the patch.
        double rolled = h * tread / Shape.PatchLength;
        _rollDirection = (_rollDirection + rolled) / (1 + Math.Abs(rolled));
        AligningTorque = -_rollDirection * t.Trail * trail * fLat;
    }

    /// <summary>Works out rubber wear once the wheel's new speed is known.</summary>
    public void UpdateWear(double omega) =>
        SlidePower = Sliding ? Hypot(ForceLong, ForceLat) * Hypot(omega * Shape.RollingRadius - _forward, _sideways) : 0;

    void Release()
    {
        _stretchLong = _stretchLat = _rollDirection = ForceLong = ForceLat = AligningTorque = RollingTorque = RollingResistance = 0;
        SlipRatio = SlipAngle = Saturation = SlidePower = 0;
        Sliding = false;
        SlideSpeed = default;
    }

    public void Reset()
    {
        Release();
        Load = 0;
        Shape = new(tyre.Radius, tyre.Radius, 0, 0);
    }
}
