using static CityDriver.Sim.SimMath;

namespace CityDriver.Sim.Tyres;

/// <summary>
/// The rubber and construction of a tyre, separate from its size. Stiffnesses are identified once
/// on a 225/45R17 reference tyre from measurable targets, then carried to every other size.
/// </summary>
public sealed record TyreCompound
{
    // The reference tyre every compound is identified on.
    const double RefRadius = 0.32, RefWidth = 0.225, RefAspect = 0.45, RefPressure = 230_000, RefVerticalRate = 250_000;
    public const double TreadShare = 0.8; // tread width / section width
    const double RefTread = TreadShare * RefWidth;
    static readonly double RefLoad = new TyreSize(RefWidth, RefAspect, RefRadius - RefWidth * RefAspect,
        TyreSize.EstimateLoadIndex(RefWidth, RefAspect, RefRadius - RefWidth * RefAspect)).RatedLoad;

    /// <summary>Peak friction coefficient at rated load.</summary>
    public required double Grip { get; init; }
    /// <summary>Friction when fully sliding, relative to the peak.</summary>
    public required double SlidingRatio { get; init; }
    /// <summary>How quickly grip per kilogram falls as load rises.</summary>
    public required double LoadSensitivity { get; init; }
    /// <summary>Shear stiffness of the tread rubber, N/m^3.</summary>
    public required double TreadStiffness { get; init; }
    /// <summary>Twisting stiffness of the belt about the vertical axis, Nm/rad.</summary>
    public required double BeltYawStiffness { get; init; }
    /// <summary>Force to move the tread sideways and lengthways from the rim, on the reference tyre, N/m.</summary>
    public required double CarcassLateralStiffness { get; init; }
    public required double CarcassLongitudinalStiffness { get; init; }
    /// <summary>Resistance to uneven load across the tread when the wheel leans, N/m.</summary>
    public required double CarcassTiltStiffness { get; init; }
    /// <summary>Resistance of the belt to being flattened, N/m.</summary>
    public required double BeltStiffness { get; init; }
    /// <summary>Resistance of the sidewall to being squashed, N/m.</summary>
    public required double SidewallStiffness { get; init; }
    /// <summary>Curvature radius across the tread, relative to tread width.</summary>
    public required double CrownRatio { get; init; }
    /// <summary>Damping of carcass shear, seconds.</summary>
    public double CarcassDamping { get; init; } = 0.4;

    /// <summary>
    /// How stiff another tyre's sidewalls are against sideways and lengthways pull, relative to the reference
    /// tyre. They act all the way round, so it grows with radius. Air holds them taut; that tension grows with
    /// sidewall height as much as the leverage on it does, so height cancels out. The casing adds the share it
    /// has with no air, and is built as strong as the pressure it is rated for.
    /// </summary>
    public double CarcassScale(double radius, double pressure, double ratedPressure)
    {
        double casing = CarcassTiltStiffness / RefVerticalRate;
        return radius / RefRadius * ((1 - casing) * pressure / RefPressure + casing * ratedPressure / TyreSpec.StandardRating);
    }

    public double CrownRadius(double sectionWidth) => CrownRatio * Sq(TreadShare * sectionWidth) / RefTread;

    static readonly Dictionary<string, TyreCompound> Known = new()
    {
        ["sport"] = Identify(1.12, 0.70, 0.15, 17, 125e6, 0.55, 0.35, 135e3, 0.35),
        ["touring"] = Identify(0.95, 0.75, 0.12, 14, 87.5e6, 0.65, 0.42, 95e3, 0.35),
        ["economy"] = Identify(0.80, 0.78, 0.10, 11, 58e6, 0.65, 0.42, 95e3, 0.35), // a narrow tyre of the 1980s
        ["slick"] = Identify(1.50, 0.60, 0.22, 22, 209.3e6, 0.42, 0.28, 180e3, 0.20),
        ["drift"] = Identify(0.95, 0.80, 0.10, 12, 84.3e6, 0.60, 0.40, 140e3, 0.30),
        ["offroad"] = Identify(0.75, 0.75, 0.08, 10, 51.9e6, 0.75, 0.50, 80e3, 0.55),
    };

    public static TyreCompound Named(string name) => Known.TryGetValue(name, out var c) ? c
        : throw new ArgumentException($"Unknown tyre compound '{name}'. Known: {string.Join(", ", Known.Keys)}.");

    /// <param name="cornering">Cornering stiffness factor of the reference tyre.</param>
    /// <param name="relaxLat">Reference lateral relaxation length, m.</param>
    /// <param name="relaxLong">Reference longitudinal relaxation length, m.</param>
    /// <param name="flatRate">Vertical stiffness with no air pressure, N/m.</param>
    /// <param name="fullTreadLoad">Share of rated load at which the whole tread width touches.</param>
    static TyreCompound Identify(double grip, double sliding, double loadSens, double cornering, double tread,
        double relaxLat, double relaxLong, double flatRate, double fullTreadLoad)
    {
        double patchLength = RefLoad / RefPressure / RefTread;
        double lateral = grip * RefLoad * (1.83 * 1.46) / (2.2 / cornering);
        double longitudinal = 2 * tread * RefTread * Sq(patchLength / 2);
        if (longitudinal <= lateral) throw new ArgumentException("The tread must be stiffer than the tyre's lateral response.");
        var (belt, sidewall, crown) = IdentifyVertical(flatRate, fullTreadLoad);
        return new()
        {
            Grip = grip, SlidingRatio = sliding, LoadSensitivity = loadSens, TreadStiffness = tread,
            BeltYawStiffness = lateral * longitudinal * (patchLength / 6) / (longitudinal - lateral),
            CarcassLateralStiffness = lateral / relaxLat, CarcassLongitudinalStiffness = longitudinal / relaxLong,
            CarcassTiltStiffness = flatRate, BeltStiffness = belt, SidewallStiffness = sidewall, CrownRatio = crown,
        };
    }

    // Finds the belt and sidewall springs which, in series, give the target stiffness both flat and
    // inflated, then the crown that brings the full tread width into contact at the target load.
    static (double Belt, double Sidewall, double Crown) IdentifyVertical(double flatRate, double fullTreadLoad)
    {
        double SidewallFor(double belt) => flatRate * belt / (belt - flatRate);
        double Flattening(double belt) => RefLoad * (1 / RefVerticalRate - 1 / SidewallFor(belt));
        double Carried(double d, double belt) => RefPressure * RefTread * Tyre.Chord(d, RefRadius) + belt * d;
        double lo = flatRate * (1 + 1e-9), hi = RefVerticalRate * flatRate / (RefVerticalRate - flatRate);
        for (int i = 0; i < 200; i++)
        {
            double mid = (lo + hi) / 2, d = Flattening(mid);
            if (d > 0 && Carried(d, mid) > RefLoad) lo = mid; else hi = mid;
        }
        double beltRate = (lo + hi) / 2;
        lo = 0;
        hi = RefWidth * RefAspect;
        for (int i = 0; i < 120; i++)
        {
            double mid = (lo + hi) / 2;
            if (Carried(mid, beltRate) < fullTreadLoad * RefLoad) lo = mid; else hi = mid;
        }
        double flat = (lo + hi) / 2, crownRadius = (Sq(RefTread / 2) + flat * flat) / (2 * flat);
        return (beltRate, SidewallFor(beltRate), crownRadius / RefTread);
    }
}
