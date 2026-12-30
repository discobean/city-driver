using static CityDriver.Sim.SimMath;

namespace CityDriver.Sim.Tyres;

public sealed record TyreSpec
{
    public required string Compound { get; init; }
    /// <summary>Sidewall marking, such as "255/40R19 98".</summary>
    public required string Size { get; init; }
    /// <summary>Cold gauge pressure, Pa. Zero is a flat tyre.</summary>
    public double Pressure { get; init; } = 230_000;
    /// <summary>
    /// Pressure at which it carries its rated load, Pa: how strongly it is built. About 250 kPa for a car tyre,
    /// 290 for extra load, 350 for a light truck's load range C.
    /// </summary>
    public double RatedPressure { get; init; } = StandardRating;
    internal const double StandardRating = 250_000;
    /// <summary>Wheel lean at rest, rad. Positive leans the top of the wheel out.</summary>
    public double StaticCamber { get; init; }
    /// <summary>Share of body roll that leans the wheel.</summary>
    public double CamberGain { get; init; } = 0.8;
    /// <summary>Rolling resistance as a share of load, and its increase per m/s.</summary>
    public required double RollingResistance { get; init; }
    public double RollingResistancePerSpeed { get; init; }
}

/// <summary>The shape of a loaded tyre.</summary>
/// <param name="LoadedRadius">Hub height above the road, m.</param>
/// <param name="RollingRadius">Distance travelled per radian, m. Also the lever arm of drive force.</param>
/// <param name="PatchLength">Contact patch length, m.</param>
/// <param name="PatchWidth">Contact patch width, m.</param>
public readonly record struct TyreShape(double LoadedRadius, double RollingRadius, double PatchLength, double PatchWidth);

/// <summary>Stiffness and grip of a tyre at one load.</summary>
public readonly record struct TyreResponse(double Capacity, double Trail, double PeakLong, double PeakLat, double RelaxLong, double RelaxLat);

/// <summary>
/// A pneumatic tyre: how it deforms under load, and what the deformed shape can do. Nothing here
/// changes while driving; the moving parts live in <see cref="TyreContact"/>.
/// </summary>
public sealed class Tyre
{
    public const int Strips = 7;
    public const double MinLoad = 1;              // N; below this there is no contact patch
    const double RimContactStiffness = 2.5e6;     // N/m once the rim is on the road
    const double MinRelaxation = 0.02;            // m; numerical floor only
    const double FlatteningTolerance = 1e-10;     // m

    readonly double _tread;

    public TyreCompound Compound { get; }
    public TyreSize Size { get; }
    public TyreSpec Spec { get; }
    public BrushCurve Curve { get; }
    public double Radius => Size.Radius;
    public double RimRadius => Size.RimRadius;
    public double SidewallHeight => Size.SidewallHeight;
    public double CrownRadius { get; }
    /// <summary>Rotating inertia of tyre, rim and brake disc, kg m^2.</summary>
    public double Inertia { get; }
    public double RimStiffness => RimContactStiffness;
    /// <summary>Force to move the tread sideways and lengthways from the rim, N/m.</summary>
    public double LateralStiffness { get; }
    public double LongitudinalStiffness { get; }

    public Tyre(TyreSpec spec)
    {
        if (!(spec.Pressure >= 0)) throw new ArgumentException($"Tyre pressure must be zero or more, not {spec.Pressure}.");
        if (!(spec.RatedPressure > 0)) throw new ArgumentException($"Rated pressure must be more than zero, not {spec.RatedPressure}.");
        Spec = spec;
        Compound = TyreCompound.Named(spec.Compound);
        Size = TyreSize.Parse(spec.Size);
        Curve = new(Compound.SlidingRatio);
        CrownRadius = Compound.CrownRadius(Size.Width);
        _tread = TyreCompound.TreadShare * Size.Width;
        double scale = Compound.CarcassScale(Radius, spec.Pressure, spec.RatedPressure);
        LateralStiffness = Compound.CarcassLateralStiffness * scale;
        LongitudinalStiffness = Compound.CarcassLongitudinalStiffness * scale;
        // Mass of each part from its size, each at its own radius of gyration.
        double tyre = 24.5 * Size.Width * 2 * Math.PI * Radius;
        double rim = 95 * 2 * RimRadius * Size.Width;
        double hub = 18.5 * 2 * RimRadius;
        Inertia = tyre * Sq(0.92 * Radius) + rim * Sq(0.70 * RimRadius) + hub * Sq(0.45 * RimRadius);
    }

    /// <summary>Length of a circle's flat side when it is pressed in by a depth.</summary>
    internal static double Chord(double depth, double radius) =>
        2 * Math.Sqrt(Math.Max(0, 2 * radius * depth - depth * depth));

    double PatchLength(double flattening) => Chord(Math.Min(flattening, Radius), Radius);
    double PatchWidth(double flattening) => Math.Min(_tread, Chord(Math.Min(flattening, CrownRadius), CrownRadius));

    // The hub drop is shared by two springs in series. Only belt flattening makes contact patch; the
    // sidewall just squashes. The belt is held up by air over the patch plus its own stiffness.
    double BeltFlattening(double drop)
    {
        double limited = Math.Min(drop, SidewallHeight);
        double Excess(double d) => Spec.Pressure * PatchLength(d) * PatchWidth(d) + Compound.BeltStiffness * d
            - Compound.SidewallStiffness * (limited - d);
        if (limited <= 0) return 0;
        double lo = 0, hi = limited;
        while (hi - lo > FlatteningTolerance)
        {
            double mid = (lo + hi) / 2;
            if (Excess(mid) < 0) lo = mid; else hi = mid;
        }
        return (lo + hi) / 2;
    }

    /// <summary>Force needed to push the hub down by a distance, N.</summary>
    public double VerticalForce(double drop)
    {
        if (drop <= 0) return 0;
        double limited = Math.Min(drop, SidewallHeight);
        return Compound.SidewallStiffness * (limited - BeltFlattening(drop)) + RimContactStiffness * (drop - limited);
    }

    /// <summary>How far the hub drops under a load, m.</summary>
    public double Deflection(double load)
    {
        if (load <= 0) return 0;
        double lo = 0, hi = SidewallHeight;
        while (VerticalForce(hi) < load) hi *= 2;
        for (int i = 0; i < 80; i++)
        {
            double mid = (lo + hi) / 2;
            if (VerticalForce(mid) < load) lo = mid; else hi = mid;
        }
        return (lo + hi) / 2;
    }

    public TyreShape ShapeAt(double drop)
    {
        double belt = BeltFlattening(drop), length = PatchLength(belt);
        // The belt does not stretch, so its arc rolls out along the flat chord.
        double half = length / 2, angle = Math.Asin(Math.Clamp(half / Radius, 0, 1));
        return new(Radius - Math.Clamp(drop, 0, SidewallHeight), angle > 1e-12 ? half / angle : Radius, length, PatchWidth(belt));
    }

    /// <summary>Largest horizontal force at a load, N. Grows more slowly than the load itself.</summary>
    public double Capacity(double load) => Capacity(load, Size.RatedLoad);
    double Capacity(double load, double rated) =>
        load > 0 ? Compound.Grip * rated * Math.Pow(load / rated, 1 - Compound.LoadSensitivity) : 0;

    /// <summary>Null when the tyre has no contact patch.</summary>
    public TyreResponse? ResponseAt(double load, in TyreShape shape)
    {
        if (!(load > MinLoad) || !(shape.PatchLength * shape.PatchWidth > 0)) return null;
        double a = shape.PatchLength / 2, trail = a / 3;
        double tread = 2 * Compound.TreadStiffness * shape.PatchWidth * a * a;
        double lateral = tread / (1 + tread * trail / Compound.BeltYawStiffness); // the belt twists as it corners
        double capacity = Capacity(load), reach = capacity * Curve.InitialSlope;
        return new(capacity, trail, reach / tread, reach / lateral,
            Math.Max(MinRelaxation, tread / LongitudinalStiffness),
            Math.Max(MinRelaxation, lateral / LateralStiffness));
    }

    /// <summary>
    /// Shares the load between strips across the tread. A leaning wheel presses one shoulder harder
    /// and can lift the other clear of the road.
    /// </summary>
    public void DistributeLoad(double load, double patchWidth, double camber, Span<double> strips)
    {
        double k = Compound.CarcassTiltStiffness / Strips, pitch = patchWidth / Strips, tan = Math.Tan(camber);
        Span<double> lift = stackalloc double[Strips];
        for (int i = 0; i < Strips; i++) lift[i] = (i - (Strips - 1) / 2) * pitch * tan;
        double depth = double.PositiveInfinity;
        for (int pass = 0, touching = Strips; pass < Strips; pass++)
        {
            double sum = 0;
            int count = 0;
            foreach (double c in lift) if (depth - c > 0) { sum += c; count++; }
            if (pass > 0 && count == touching) break;
            touching = count;
            depth = (load / k + sum) / count;
        }
        for (int i = 0; i < Strips; i++) strips[i] = Math.Max(0, k * (depth - lift[i]));
    }

    /// <summary>Grip left after uneven loading, relative to an upright tyre. Never above 1.</summary>
    public double CamberGrip(double load, ReadOnlySpan<double> strips)
    {
        double rated = Size.RatedLoad / Strips, sum = 0;
        foreach (double s in strips) sum += Capacity(s, rated);
        return sum / (Strips * Capacity(load / Strips, rated));
    }

    /// <summary>The slip angle that pushes sideways as hard as this much lean does, rad.</summary>
    public static double CamberSlip(double camber, in TyreShape shape) =>
        2.0 / 3 * (shape.PatchLength / 2 / shape.RollingRadius) * Math.Sin(camber);
}
