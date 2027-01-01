using static CityDriver.Sim.SimMath;

namespace CityDriver.Sim.Terrain;

/// <summary>
/// A raised road in a closed loop, solid down to the ground, with banked corners, humps and gaps to jump. Nothing
/// stops a car from driving off its edges.
/// <para>Places on it are given as metres along its centre line and metres to the left of that.</para>
/// </summary>
public sealed class StuntTrack
{
    /// <summary>Height and slope of the road at a distance along it. A smooth curve joins each to the next.</summary>
    readonly record struct Level(double At, double Height, double Slope = 0);
    /// <summary>How much the road rises to the right for each metre across.</summary>
    readonly record struct Tilt(double At, double Bank);
    /// <summary>Part of the centre line, straight when its curve is 0. The curve is 1 / radius, positive to the left.</summary>
    readonly record struct Piece(double Start, double Length, double X, double Y, double Heading, double Curve)
    {
        public double Cos { get; } = Math.Cos(Heading);
        public double Sin { get; } = Math.Sin(Heading);
        // No part of its centre line is further than half its length from the middle of it.
        public double MiddleX { get; } = X + Ahead(Heading, Length / 2, Curve).X;
        public double MiddleY { get; } = Y + Ahead(Heading, Length / 2, Curve).Y;
        public bool Near(double x, double y, double within) => Sq(x - MiddleX) + Sq(y - MiddleY) <= Sq(Length / 2 + within);
    }

    // How far a path that starts this way goes in x and y.
    static (double X, double Y) Ahead(double heading, double run, double curve) => curve == 0
        ? (run * Math.Cos(heading), run * Math.Sin(heading))
        : ((Math.Sin(heading + run * curve) - Math.Sin(heading)) / curve, (Math.Cos(heading) - Math.Cos(heading + run * curve)) / curve);

    public readonly record struct Spot(double Along, double Left, double X, double Y, double Heading, double Curve);

    /// <summary>What a track does along its length, once its corners have fixed how long each straight is.</summary>
    /// <param name="RunUp">How far before a gap to put back a car that did not clear it, m.</param>
    readonly record struct Course(double Start, double RunUp, (double From, double To)[] Gaps, Level[] Levels, Tilt[] Tilts);

    public const double Width = 10;
    const double Half = Width / 2, PastGap = 4;

    readonly Piece[] _pieces;
    readonly (double West, double East, double South, double North) _bounds;    // of the centre line
    readonly Course _course;

    public string Name { get; }
    public double Length { get; }
    /// <summary>Where cars start, m along it.</summary>
    public double Start => _course.Start;
    /// <summary>Where the road is missing.</summary>
    public IReadOnlyList<(double From, double To)> Gaps => _course.Gaps;

    /// <param name="corners">Of the loop, in the order they are driven, with their radius.</param>
    /// <param name="course">Told where each straight starts, and the length of the whole loop. Straight 0 leads to corner 0.</param>
    StuntTrack(string name, (double X, double Y, double Radius)[] corners, Func<double[], double, Course> course)
    {
        Name = name;
        int n = corners.Length;
        double Turn(int i)
        {
            var (from, corner, next) = (corners[(i + n - 1) % n], corners[i % n], corners[(i + 1) % n]);
            return Math.IEEERemainder(Math.Atan2(next.Y - corner.Y, next.X - corner.X) - Math.Atan2(corner.Y - from.Y, corner.X - from.X), 2 * Math.PI);
        }
        double Cut(int i) => corners[i % n].Radius * Math.Tan(Math.Abs(Turn(i)) / 2);
        double at = 0;
        var pieces = new List<Piece>();
        var straights = new double[n];
        for (int i = 0; i < n; i++)
        {
            var (from, corner) = (corners[(i + n - 1) % n], corners[i]);
            double heading = Math.Atan2(corner.Y - from.Y, corner.X - from.X), cos = Math.Cos(heading), sin = Math.Sin(heading);
            double before = Cut(i + n - 1), after = Cut(i), straight = Hypot(corner.X - from.X, corner.Y - from.Y) - before - after, arc = corner.Radius * Math.Abs(Turn(i));
            if (straight <= 0) throw new ArgumentException($"{name}: no room for the corners at each end of straight {i}.");
            straights[i] = at;
            pieces.Add(new(at, straight, from.X + before * cos, from.Y + before * sin, heading, 0));
            pieces.Add(new(at + straight, arc, corner.X - after * cos, corner.Y - after * sin, heading, Math.Sign(Turn(i)) / corner.Radius));
            at += straight + arc;
        }
        Length = at;
        _pieces = [.. pieces];
        // The loop stays inside the polygon of its corners.
        _bounds = (corners.Min(c => c.X), corners.Max(c => c.X), corners.Min(c => c.Y), corners.Max(c => c.Y));
        _course = course(straights, at);
    }

    /// <summary>Humps, a hill, corners both ways and a gap to jump.</summary>
    public static StuntTrack HumpsAndGap() => new("the stunt track",
        // The straights are 280, 50, 70, 50, 110 and 200 m long.
        [(760, 130, 50), (760, 280, 50), (590, 280, 50), (590, 430, 50), (380, 430, 50), (380, 130, 50)], (s, length) =>
    {
        const double Bank = 0.38;
        double jump = s[5] + 88;
        return new(30, 190, // the Fiat needs a run-up of 160 m
            [(jump, jump + 12)],
            [
                new(0, 5), new(40, 5),
                // Three humps, then over a hill.
                new(60, 6.4), new(80, 5), new(100, 6.4), new(120, 5), new(140, 6.4), new(160, 5), new(212, 9.5), new(268, 5),
                // Up through the second corner to the highest part, and down between the third and the fourth.
                new(s[1], 5), new(s[2], 8), new(s[2] + 70, 8), new(s[4] - 30, 4.5),
                // A hill with a flat top.
                new(s[4] + 20, 4.5), new(s[4] + 50, 7), new(s[4] + 62, 7), new(s[4] + 100, 4.5),
                // The jump, and a long way down to land on.
                new(s[5] + 45, 4.5), new(jump, 8.2, 0.17), new(jump + 12, 7.8, -0.05), new(jump + 85, 5),
                new(length, 5),
            ],
            [
                new(0, Bank), new(24, 0), new(s[1] - 110, 0), new(s[1] - 75, Bank), new(s[2], Bank),
                new(s[2] + 70, -Bank), new(s[3], -Bank), new(s[3] + 50, Bank), new(s[4], Bank), new(s[4] + 28, 0), new(s[4] + 82, 0),
                new(s[4] + 110, Bank), new(s[5], Bank), new(s[5] + 32, 0), new(s[5] + 170, 0), new(s[5] + 200, Bank), new(length, Bank),
            ]);
    });

    /// <summary>
    /// After the first track of Stunt Car Racer: over a high crest, down a big drop to a low corner, then a ramp to
    /// jump off halfway along the back.
    /// </summary>
    public static StuntTrack LittleRamp() => new("the Little Ramp",
        [(-190, 20, 50), (-190, 130, 50), (-600, 270, 45), (-640, 20, 45)], (s, length) =>
    {
        const double Bank = 0.38;
        double first = s[1] - 50 * Math.PI / 2, ramp = s[2] + 165, third = s[3] - 45 * 1.75, last = length - 45 * 1.75;
        return new(32, 70,
            [(ramp, ramp + 4)],
            [
                new(0, 9), new(44, 9), new(112, 15), new(165, 15), new(250, 3), new(s[2] + 40, 3),
                new(s[2] + 110, 4.5), new(ramp, 8.5, 0.16), new(ramp + 4, 6.2, -0.05), new(ramp + 60, 4), new(third, 9),
                new(s[3], 9), new((s[3] + last) / 2, 11), new(last, 9), new(length, 9),
            ],
            [
                new(0, Bank), new(26, 0), new(first - 36, 0), new(first, Bank), new(s[2], Bank), new(s[2] + 36, 0),
                new(third - 36, 0), new(third, Bank), new(s[3], Bank), new(s[3] + 36, 0), new(last - 36, 0), new(last, Bank), new(length, Bank),
            ]);
    });

    // ---- shape -------------------------------------------------------------------------

    static double Wrap(double along, double length) => along - Math.Floor(along / length) * length;

    /// <summary>Height of the centre line, and how it changes per metre.</summary>
    (double Height, double Slope) Rise(double s)
    {
        int i = 1;
        while (i < _course.Levels.Length - 1 && s > _course.Levels[i].At) i++;
        var (a, b) = (_course.Levels[i - 1], _course.Levels[i]);
        double l = b.At - a.At, t = (s - a.At) / l, d = b.Height - a.Height, p = a.Slope * l, q = b.Slope * l;
        return (a.Height + t * (p + t * (3 * d - 2 * p - q + t * (p + q - 2 * d))), (p + t * (2 * (3 * d - 2 * p - q) + 3 * t * (p + q - 2 * d))) / l);
    }

    (double Bank, double Change) Banking(double s)
    {
        int i = 1;
        while (i < _course.Tilts.Length - 1 && s > _course.Tilts[i].At) i++;
        var (a, b) = (_course.Tilts[i - 1], _course.Tilts[i]);
        double l = b.At - a.At, t = (s - a.At) / l, d = b.Bank - a.Bank;
        return (a.Bank + d * t * t * (3 - 2 * t), 6 * d * t * (1 - t) / l);
    }

    /// <summary>A place on the centre line, or to the left of it.</summary>
    public Spot At(double along, double left = 0)
    {
        double s = Wrap(along, Length);
        int i = _pieces.Length - 1;
        while (i > 0 && _pieces[i].Start > s) i--;
        ref readonly var p = ref _pieces[i];
        double run = s - p.Start, heading = p.Heading + run * p.Curve;
        var (x, y) = Ahead(p.Heading, run, p.Curve);
        return new(s, left, p.X + x - left * Math.Sin(heading), p.Y + y + left * Math.Cos(heading), heading, p.Curve);
    }

    /// <summary>The nearest place on it. Null when that is further to the side than this.</summary>
    public Spot? Nearest(double x, double y, double within)
    {
        if (x < _bounds.West - within || x > _bounds.East + within || y < _bounds.South - within || y > _bounds.North + within) return null;
        Spot? best = null;
        double least = within;
        foreach (ref readonly var p in _pieces.AsSpan())
        {
            if (!p.Near(x, y, within)) continue;
            double dx = x - p.X, dy = y - p.Y, cos = p.Cos, sin = p.Sin;
            double run = dx * cos + dy * sin, left = dy * cos - dx * sin;
            if (p.Curve != 0)
            {
                double radius = 1 / Math.Abs(p.Curve), side = Math.Sign(p.Curve), inward = radius - side * left;
                run = radius * Math.Atan2(run, inward);
                left = side * (radius - Hypot(dx * cos + dy * sin, inward));
            }
            if (run < -1e-6 || run > p.Length + 1e-6 || Math.Abs(left) > least) continue;
            least = Math.Abs(left);
            best = new(p.Start + run, left, x, y, p.Heading + run * p.Curve, p.Curve);
        }
        return best;
    }

    /// <summary>
    /// Where to put back a car that came off here: the middle of the road, and far enough before a gap to jump it.
    /// </summary>
    public Spot Restart(double along)
    {
        double s = Wrap(along, Length);
        foreach (var (from, to) in _course.Gaps) if (s > from - _course.RunUp && s < to + PastGap) s = from - _course.RunUp;
        return At(s);
    }

    /// <summary>Whether a car is on the road, or just above it, rather than fallen off.</summary>
    public Spot? Carrying(Body car) =>
        car.AxisUp.Z > 0.5 && Nearest(car.X, car.Y, Half) is { } spot && End(spot.Along).Beyond <= 0 && Math.Abs(car.Origin.Z - Height(spot)) < 0.6 ? spot : null;

    public double Height(in Spot at) => Rise(at.Along).Height - Banking(at.Along).Bank * at.Left;

    Surface Road(in Spot at)
    {
        var (height, slope) = Rise(at.Along);
        var (bank, change) = Banking(at.Along);
        double along = (slope - change * at.Left) / (1 - at.Curve * at.Left), cos = Math.Cos(at.Heading), sin = Math.Sin(at.Heading);
        double gx = along * cos + bank * sin, gy = along * sin - bank * cos, n = 1 / Math.Sqrt(1 + gx * gx + gy * gy);
        return new(height - bank * at.Left, -gx * n, -gy * n, n, 1);
    }

    // ---- touching it -------------------------------------------------------------------

    // How far outside the end of the road, in a gap: negative on the road. And the way along it that leads off.
    (double Beyond, double Way) End(double s)
    {
        double beyond = double.NegativeInfinity, way = 1;
        foreach (var (from, to) in _course.Gaps)
        {
            if (s > from && s < to) return s - from < to - s ? (s - from, 1) : (to - s, -1);
            double off = s <= from ? s - from : to - s;
            if (off > beyond) (beyond, way) = (off, s <= from ? 1 : -1);
        }
        return (beyond, way);
    }

    /// <summary>The road here seen from above. Null beside it and in a gap.</summary>
    public Surface? Above(double x, double y) =>
        Nearest(x, y, Half) is { } spot && End(spot.Along).Beyond <= 0 ? Road(spot) : null;

    /// <summary>The road under this point. Null where the point is beside it, or came in through its side.</summary>
    public Surface? Under(Vec3 at)
    {
        if (Nearest(at.X, at.Y, Half) is not { } spot) return null;
        double inside = -Math.Max(Math.Abs(spot.Left) - Half, End(spot.Along).Beyond);
        if (inside < 0) return null;
        var road = Road(spot);
        return (road.Height - at.Z) * road.NormalZ <= inside ? road : null;
    }

    /// <summary>
    /// Its sides and edges: how far away a point is, and which way leads off. Negative inside. Null when that is
    /// further than <paramref name="reach"/>, or when the point is over the road.
    /// </summary>
    public (double Distance, Vec3 Away)? Side(Vec3 at, double reach)
    {
        if (Nearest(at.X, at.Y, Half + reach) is not { } spot) return null;
        var (beyond, way) = End(spot.Along);
        double beside = Math.Abs(spot.Left) - Half, cos = Math.Cos(spot.Heading), sin = Math.Sin(spot.Heading);
        if (beyond > reach) return null;
        var outward = new Vec3(-sin, cos, 0) * (spot.Left < 0 ? -1 : 1);
        var onward = new Vec3(cos, sin, 0) * way;
        // The nearest point of the road's edge, for its height there.
        double s = beyond > 0 ? spot.Along - way * beyond : spot.Along;
        double over = at.Z - Height(spot with { Along = s, Left = Math.Clamp(spot.Left, -Half, Half) });
        if (beside <= 0 && beyond <= 0)
        {
            double inside = Math.Max(beside, beyond);
            return over >= 0 || -over * Road(spot).NormalZ <= -inside ? null : (inside, beside > beyond ? outward : onward);
        }
        var gap = outward * Math.Max(beside, 0) + onward * Math.Max(beyond, 0) + Vec3.Up * Math.Max(over, 0);
        double distance = gap.Length;
        return distance > reach ? null : (distance, gap / distance);
    }

    /// <summary>Points along the top edges near a place, for a car's floor to rest on.</summary>
    public IEnumerable<Vec3> EdgesNear(Vec3 at, double reach)
    {
        const double step = 0.2;
        if (Nearest(at.X, at.Y, Half + reach) is not { } spot) yield break;
        Vec3 Corner(double s, double left) { var p = At(s, left); return new(p.X, p.Y, Height(p)); }
        for (int side = -1; side <= 1; side += 2)
            if (Math.Abs(spot.Left - side * Half) < reach)
                for (double d = -reach; d <= reach; d += step)
                    if (End(Wrap(spot.Along + d, Length)).Beyond <= 0) yield return Corner(spot.Along + d, side * Half);
        foreach (var (from, to) in _course.Gaps)
            foreach (double end in (double[])[from, to])
                if (Math.Abs(spot.Along - end) < reach)
                    for (double left = Math.Max(-Half, spot.Left - reach); left <= Math.Min(Half, spot.Left + reach); left += step) yield return Corner(end, left);
    }
}
