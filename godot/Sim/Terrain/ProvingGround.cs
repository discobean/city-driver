namespace CityDriver.Sim.Terrain;

/// <summary>Something built on top of the ground. Its height is above whatever it stands on.</summary>
/// <param name="X">Where it starts.</param>
/// <param name="Y">Its centre line. It runs along x.</param>
/// <param name="Width">Of the full-height part. The sides slope down to the ground beyond it.</param>
public abstract record Feature(double X, double Y, double Width)
{
    /// <summary>How steep the sides are.</summary>
    public double SideSlope { get; init; } = 0.4;

    public abstract double Length { get; }
    public abstract double Top { get; }
    /// <summary>Half of the whole width, sloping sides included.</summary>
    public double Reach => Width / 2 + Top / SideSlope;
    /// <summary>Distances along it where the slope changes sharply, for drawing.</summary>
    public virtual IEnumerable<double> Edges => [];
    protected abstract double Profile(double along);

    public double Height(double x, double y)
    {
        double along = x - X, side = Math.Abs(y - Y) - Width / 2;
        if (along <= 0 || along >= Length || side >= Top / SideSlope) return 0;
        double height = Profile(along);
        if (side <= 0) return height;
        double t = 1 - side * SideSlope / Top;
        return height * t * t * (3 - 2 * t);
    }
}

/// <summary>
/// A ramp up, a flat top and a ramp down. Curves join both to the ground, because a sudden change of
/// slope would hit the wheels harder the faster you go. The top edges are sharp: that is the jump.
/// </summary>
/// <param name="Radius">Of the curve at the foot of the way up, m.</param>
public sealed record Ramp(double X, double Y, double Width, double Rise, double Slope, double Radius,
    double Flat, double DownSlope, double DownRadius) : Feature(X, Y, Width)
{
    double Up => Run(Slope, Radius);
    double Down => Run(DownSlope, DownRadius);
    // The curve covers slope * radius along the ground, and gains half of slope^2 * radius.
    double Run(double slope, double radius) => Rise / slope + slope * radius / 2;

    public override double Length => Up + Flat + Down;
    public override double Top => Rise;
    public override IEnumerable<double> Edges => [Up, Up + Flat];
    protected override double Profile(double along) =>
        Math.Min(Rise, Math.Min(Climb(along, Slope, Radius), Climb(Length - along, DownSlope, DownRadius)));

    static double Climb(double run, double slope, double radius) =>
        run < slope * radius ? run * run / (2 * radius) : slope * (run - slope * radius / 2);
}

/// <summary>A smooth hump across the road.</summary>
public sealed record Hump(double X, double Y, double Width, double Rise, double Along) : Feature(X, Y, Width)
{
    public override double Length => Along;
    public override double Top => Rise;
    protected override double Profile(double along) => Rise / 2 * (1 - Math.Cos(2 * Math.PI * along / Along));
}

/// <summary>
/// Dry tarmac to test cars on: a level straight with jump ramps along its right side and humps along its
/// left, a banked ring, two raised stunt tracks, and rolling hills all around that go on for ever.
/// </summary>
public sealed class ProvingGround : ITerrain
{
    // Level ground: the straight along x, a disc under the ring, and under each stunt track. The hills grow over Blend metres.
    const double StraightStart = -90, StraightEnd = 720, StraightHalfWidth = 45, Blend = 90;
    const double RingX = 120, RingY = 215, RingInside = 45, RingWidth = 26, RingRise = 4.5, RingBack = 24;
    static readonly (double West, double East, double South, double North)[] UnderTracks = [(365, 775, 115, 445), (-655, -175, 5, 285)];
    // The slope a wheel feels is averaged over about the length of a tyre's contact patch.
    const double Patch = 0.06;

    public IReadOnlyList<Feature> Features => _features;
    readonly Feature[] _features =
    [
        new Ramp(90, -14, 7, 0.4, 0.10, 18, 0, 0.35, 4),
        new Ramp(190, -14, 7, 0.8, 0.14, 25, 0, 0.35, 5),
        // A table: land on the way down.
        new Ramp(330, -14, 8, 1.4, 0.17, 40, 14, 0.12, 40),
        // For the wheels on one side only: it rolls the car over.
        new Ramp(250, 13, 1.2, 1.0, 0.22, 20, 0, 0.35, 5) { SideSlope = 2.5 },
        new Hump(70, 14, 8, 0.05, 1.8), new Hump(82, 14, 8, 0.08, 1.8), new Hump(94, 14, 8, 0.11, 1.8),
        new Hump(130, 14, 8, 0.25, 7), new Hump(155, 14, 8, 0.4, 10), new Hump(185, 14, 8, 0.6, 14),
    ];

    public IReadOnlyList<Block> Blocks { get; } =
    [
        // A pavement with a kerb to climb, and a taller kerb to slide into.
        new(150, -32, 0, 120, 3, 0.12), new(120, 32, 0, 100, 0.4, 0.22),
        // A long wall, two slanted ones, a cube, and one to hit head-on.
        new(330, -41, 0, 140, 0.4, 1.0), new(420, 24, 0.5, 9, 0.5, 1.0), new(450, 10, -0.4, 9, 0.5, 1.0),
        new(480, -14, 0.3, 1.6, 1.6, 1.1), new(560, 30, 0, 0.6, 16, 2.0),
    ];

    readonly StuntTrack[] _tracks = [StuntTrack.HumpsAndGap(), StuntTrack.LittleRamp()];
    public IReadOnlyList<StuntTrack> Tracks => _tracks;

    public Surface Sample(double x, double y)
    {
        double slopeX = (Height(x + Patch, y) - Height(x - Patch, y)) / (2 * Patch);
        double slopeY = (Height(x, y + Patch) - Height(x, y - Patch)) / (2 * Patch);
        double n = 1 / Math.Sqrt(1 + slopeX * slopeX + slopeY * slopeY);
        return new(Height(x, y), -slopeX * n, -slopeY * n, n, 1);
    }

    public double HeightAt(double x, double y)
    {
        foreach (var t in _tracks) if (t.Above(x, y) is { } road) return road.Height;
        return Height(x, y);
    }

    public Surface Under(Vec3 at)
    {
        foreach (var t in _tracks) if (t.Under(at) is { } road) return road;
        return Sample(at.X, at.Y);
    }

    public double HeightUnder(Vec3 at)
    {
        foreach (var t in _tracks) if (t.Under(at) is { } road) return road.Height;
        return Height(at.X, at.Y);
    }

    public double Height(double x, double y)
    {
        double height = Base(x, y);
        if (Math.Abs(y) < StraightHalfWidth && x > 0 && x < StraightEnd)
            foreach (var f in _features) height += f.Height(x, y);
        return height;
    }

    /// <summary>The ground without the ramps and humps.</summary>
    public double Base(double x, double y)
    {
        double ring = Math.Sqrt((x - RingX) * (x - RingX) + (y - RingY) * (y - RingY));
        double straight = Math.Sqrt(Sq(Outside(x, StraightStart, StraightEnd)) + Sq(Outside(y, -StraightHalfWidth, StraightHalfWidth)));
        double away = Math.Min(straight, ring - (RingInside + RingWidth + RingBack));
        foreach (var (west, east, south, north) in UnderTracks) away = Math.Min(away, Math.Sqrt(Sq(Outside(x, west, east)) + Sq(Outside(y, south, north))));
        return Bank(ring) + (away > 0 ? Smooth(away / Blend) * Hills(x, y) : 0);
    }

    // Crests are gentle enough to stay on the road up to about 100 km/h.
    static double Hills(double x, double y) =>
        3.4 * Math.Sin(x / 41 + 1) * Math.Cos(y / 49) + 1.6 * Math.Sin((0.6 * x + 0.8 * y) / 23) + 0.7 * Math.Sin((0.9 * y - 0.4 * x) / 15 + 2);

    // Level inside, steeper and steeper towards the rim, then a smooth way down outside.
    static double Bank(double r)
    {
        if (r <= RingInside) return 0;
        double t = (r - RingInside) / RingWidth;
        return t <= 1 ? RingRise * t * t : RingRise * (1 - Smooth((r - RingInside - RingWidth) / RingBack));
    }

    static double Outside(double v, double from, double to) => v < from ? from - v : v > to ? v - to : 0;
    static double Sq(double v) => v * v;
    static double Smooth(double t) { t = Math.Clamp(t, 0, 1); return t * t * (3 - 2 * t); }
}
