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
    readonly record struct Piece(double Start, double Length, double X, double Y, double Heading, double Curve);
    public readonly record struct Spot(double Along, double Left, double X, double Y, double Heading, double Curve);

    public const double Width = 10;
    const double Radius = 50, Half = Width / 2;
    const double RunUp = 190, PastGap = 4;        // m; the Fiat needs 160 to jump a gap

    // Corners of the loop, driven in this order. Straights between them, in turn: 280, 50, 70, 50, 110 and 200 m.
    static readonly (double X, double Y)[] Corners = [(760, 130), (760, 280), (590, 280), (590, 430), (380, 430), (380, 130)];

    readonly List<Piece> _pieces = [];
    readonly Level[] _levels;
    readonly Tilt[] _tilts;

    public double Length { get; }
    /// <summary>Where the road is missing.</summary>
    public IReadOnlyList<(double From, double To)> Gaps { get; }
    public double Start => 30;

    public StuntTrack()
    {
        int n = Corners.Length;
        double at = 0;
        for (int i = 0; i < n; i++)
        {
            var (from, corner, next) = (Corners[(i + n - 1) % n], Corners[i], Corners[(i + 1) % n]);
            double heading = Math.Atan2(corner.Y - from.Y, corner.X - from.X), turn = Math.IEEERemainder(Math.Atan2(next.Y - corner.Y, next.X - corner.X) - heading, 2 * Math.PI);
            double cut = Radius * Math.Tan(Math.Abs(turn) / 2), straight = Hypot(corner.X - from.X, corner.Y - from.Y) - 2 * Radius;
            double cos = Math.Cos(heading), sin = Math.Sin(heading);
            _pieces.Add(new(at, straight, from.X + Radius * cos, from.Y + Radius * sin, heading, 0));
            at += straight;
            _pieces.Add(new(at, Radius * Math.Abs(turn), corner.X - cut * cos, corner.Y - cut * sin, heading, Math.Sign(turn) / Radius));
            at += Radius * Math.Abs(turn);
        }
        Length = at;

        double S(int straight) => _pieces[2 * straight].Start;
        double jump = S(5) + 88;
        Gaps = [(jump, jump + 12)];
        _levels =
        [
            new(0, 5), new(40, 5),
            // Three humps, then over a hill.
            new(60, 6.4), new(80, 5), new(100, 6.4), new(120, 5), new(140, 6.4), new(160, 5), new(212, 9.5), new(268, 5),
            // Up through the second corner to the highest part, and down between the third and the fourth.
            new(S(1), 5), new(S(2), 8), new(S(2) + 70, 8), new(S(4) - 30, 4.5),
            // A hill with a flat top.
            new(S(4) + 20, 4.5), new(S(4) + 50, 7), new(S(4) + 62, 7), new(S(4) + 100, 4.5),
            // The jump, and a long way down to land on.
            new(S(5) + 45, 4.5), new(jump, 8.2, 0.17), new(jump + 12, 7.8, -0.05), new(jump + 85, 5),
            new(Length, 5),
        ];
        const double Bank = 0.38;
        _tilts =
        [
            new(0, Bank), new(24, 0), new(S(1) - 110, 0), new(S(1) - 75, Bank), new(S(2), Bank),
            new(S(2) + 70, -Bank), new(S(3), -Bank), new(S(3) + 50, Bank), new(S(4), Bank), new(S(4) + 28, 0), new(S(4) + 82, 0),
            new(S(4) + 110, Bank), new(S(5), Bank), new(S(5) + 32, 0), new(S(5) + 170, 0), new(S(5) + 200, Bank), new(Length, Bank),
        ];
    }

    // ---- shape -------------------------------------------------------------------------

    static double Wrap(double along, double length) => along - Math.Floor(along / length) * length;

    /// <summary>Height of the centre line, and how it changes per metre.</summary>
    (double Height, double Slope) Rise(double s)
    {
        int i = 1;
        while (i < _levels.Length - 1 && s > _levels[i].At) i++;
        var (a, b) = (_levels[i - 1], _levels[i]);
        double l = b.At - a.At, t = (s - a.At) / l, d = b.Height - a.Height, p = a.Slope * l, q = b.Slope * l;
        return (a.Height + t * (p + t * (3 * d - 2 * p - q + t * (p + q - 2 * d))), (p + t * (2 * (3 * d - 2 * p - q) + 3 * t * (p + q - 2 * d))) / l);
    }

    (double Bank, double Change) Banking(double s)
    {
        int i = 1;
        while (i < _tilts.Length - 1 && s > _tilts[i].At) i++;
        var (a, b) = (_tilts[i - 1], _tilts[i]);
        double l = b.At - a.At, t = (s - a.At) / l, d = b.Bank - a.Bank;
        return (a.Bank + d * t * t * (3 - 2 * t), 6 * d * t * (1 - t) / l);
    }

    /// <summary>A place on the centre line, or to the left of it.</summary>
    public Spot At(double along, double left = 0)
    {
        double s = Wrap(along, Length);
        var p = _pieces.FindLast(q => q.Start <= s);
        double run = s - p.Start, heading = p.Heading + run * p.Curve, x, y;
        if (p.Curve == 0) (x, y) = (p.X + run * Math.Cos(heading), p.Y + run * Math.Sin(heading));
        else (x, y) = (p.X + (Math.Sin(heading) - Math.Sin(p.Heading)) / p.Curve, p.Y - (Math.Cos(heading) - Math.Cos(p.Heading)) / p.Curve);
        return new(s, left, x - left * Math.Sin(heading), y + left * Math.Cos(heading), heading, p.Curve);
    }

    /// <summary>The nearest place on it. Null when that is further to the side than this.</summary>
    public Spot? Nearest(double x, double y, double within)
    {
        Spot? best = null;
        double least = within;
        foreach (var p in _pieces)
        {
            double dx = x - p.X, dy = y - p.Y, cos = Math.Cos(p.Heading), sin = Math.Sin(p.Heading);
            double run = dx * cos + dy * sin, left = dy * cos - dx * sin;
            if (p.Curve != 0)
            {
                double side = Math.Sign(p.Curve), inward = Radius - side * left;
                run = Radius * Math.Atan2(run, inward);
                left = side * (Radius - Hypot(dx * cos + dy * sin, inward));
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
        foreach (var (from, to) in Gaps) if (s > from - RunUp && s < to + PastGap) s = from - RunUp;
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
        foreach (var (from, to) in Gaps)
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
        foreach (int side in (int[])[-1, 1])
            if (Math.Abs(spot.Left - side * Half) < reach)
                for (double d = -reach; d <= reach; d += step)
                    if (End(Wrap(spot.Along + d, Length)).Beyond <= 0) yield return Corner(spot.Along + d, side * Half);
        foreach (var (from, to) in Gaps)
            foreach (double end in (double[])[from, to])
                if (Math.Abs(spot.Along - end) < reach)
                    for (double left = Math.Max(-Half, spot.Left - reach); left <= Math.Min(Half, spot.Left + reach); left += step) yield return Corner(end, left);
    }
}
