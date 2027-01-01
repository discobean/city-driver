using CityDriver.Sim.Terrain;

namespace CityDriver.Sim.Chassis;

/// <summary>
/// Roof, sides, floor and bumpers against the ground, walls and kerbs. The body is rigid and does not
/// dent: a hit stops it almost dead, and dry friction holds it back as it slides.
/// </summary>
public sealed class Bodywork
{
    const double MetalFriction = 0.5, RubberFriction = 0.9;  // on tarmac and concrete
    const double Bounce = 0.12, BounceSpeed = 1;             // share of a hit's speed that comes back, above this speed (m/s)
    const double Slack = 0.004, Recovery = 0.08;             // m left overlapping; share of the rest removed per step
    const int Sweeps = 30;                                   // with 10, a hit square on could still throw the car to one side

    readonly record struct Box(Vec3 Min, Vec3 Max)
    {
        /// <summary>How deep a point is inside, and the nearest way out. Null when it is outside.</summary>
        public (double Depth, Vec3 Out)? Inside(Vec3 p)
        {
            Span<double> depths = [p.X - Min.X, Max.X - p.X, p.Y - Min.Y, Max.Y - p.Y, p.Z - Min.Z, Max.Z - p.Z];
            int best = 0;
            for (int i = 0; i < 6; i++) { if (depths[i] <= 0) return null; if (depths[i] < depths[best]) best = i; }
            double sign = best % 2 == 0 ? -1 : 1;
            return (depths[best], best switch { < 2 => new(sign, 0, 0), < 4 => new(0, sign, 0), _ => new(0, 0, sign) });
        }
    }

    struct Contact
    {
        public Vec3 Arm, Normal, AcrossA, AcrossB;           // in the car's axes, the arm from the sprung centre
        public double Friction, Bounce, MassN, MassA, MassB, PushN, PushA, PushB;
    }

    readonly Vec3[] _points;
    readonly Box[] _boxes;
    readonly double _reach;
    readonly List<Contact> _contacts = [];
    Vec3 _separate;

    /// <summary>Total push of the hardest hit since this was last cleared, N s.</summary>
    public double HardestHit { get; set; }
    /// <summary>Places where the body touches something now.</summary>
    public int Touching => _contacts.Count;

    public Bodywork(BodySpec s)
    {
        double front = s.CgToFrontBumper, rear = -s.CgToRearBumper, half = s.Width / 2, low = s.Clearance, top = s.Height, waist = 0.62 * top;
        double middle = (front + rear) / 2, length = front - rear;
        var points = new List<Vec3>();
        void Pair(double x, double y, double z) { points.Add(new(x, y, z)); points.Add(new(x, -y, z)); }
        // Bumpers: rounded corners, low and at bonnet height.
        foreach (double z in new[] { low + 0.05, 0.4 * top, 0.55 * top })
        {
            Pair(front, 0.55 * half, z); Pair(front - 0.12, 0.88 * half, z);
            Pair(rear, 0.6 * half, z); Pair(rear + 0.1, 0.92 * half, z);
        }
        // Sills, and doors flat enough to lie on.
        for (int i = 1; i <= 4; i++)
        {
            double x = rear + length * i / 5;
            Pair(x, 0.93 * half, low); Pair(x, half, 0.35 * top); Pair(x, half, waist);
        }
        // Floor, bonnet and boot.
        Pair(front - 0.5, 0.4 * half, low); Pair(rear + 0.5, 0.4 * half, low);
        Pair(front - 0.5, 0.7 * half, waist); Pair(rear + 0.35, 0.75 * half, 0.68 * top);
        // Roof.
        foreach (double x in new[] { -0.26, -0.1, 0.06 }) Pair(middle + x * length, (x == -0.1 ? 0.66 : 0.6) * half, x == -0.26 ? 0.95 * top : top);
        _points = [.. points];
        _boxes =
        [
            new(new(rear, -0.96 * half, low), new(front, 0.96 * half, waist)),
            new(new(middle - 0.28 * length, -0.66 * half, 0.5 * top), new(middle + 0.1 * length, 0.66 * half, top)),
        ];
        _reach = Math.Sqrt(Math.Max(front * front, rear * rear) + half * half + top * top);
    }

    /// <summary>Changes the body's speed so that nothing it touches is pushed into any further.</summary>
    public void Collide(Body body, IReadOnlyList<Wheel> wheels, ITerrain terrain)
    {
        _contacts.Clear();
        _separate = Vec3.Zero;
        foreach (var p in _points)
        {
            var at = body.ToWorld(p);
            Against(body, at, terrain, MetalFriction);
        }
        foreach (var w in wheels) if (!w.Upright) AgainstWheel(body, w, terrain);
        foreach (var b in terrain.Blocks) CornersAgainst(body, b);
        foreach (var track in terrain.Tracks)
            foreach (var edge in track.EdgesNear(body.ToWorld(body.SprungCentre), _reach)) EdgeAgainst(body, edge);
        if (_contacts.Count > 0) Solve(body);
    }

    void Against(Body body, Vec3 at, ITerrain terrain, double friction)
    {
        if (terrain.HeightUnder(at) > at.Z && terrain.Under(at) is var ground) Add(body, at, ground.Normal, (ground.Height - at.Z) * ground.NormalZ, friction * ground.Friction);
        var (tracks, blocks) = (terrain.Tracks, terrain.Blocks);
        for (int i = 0; i < tracks.Count; i++)
            if (tracks[i].Side(at, 0) is { } side) Add(body, at, side.Away, -side.Distance, friction);
        for (int i = 0; i < blocks.Count; i++)
        {
            var b = blocks[i];
            if (Far(b, at, 0)) continue;
            var (distance, away) = b.Outside(at);
            if (distance < 0) Add(body, at, away, -distance, friction);
        }
    }

    // A wheel lying on its side is a disc that slides on its rim and sidewall.
    void AgainstWheel(Body body, Wheel w, ITerrain terrain)
    {
        var hub = body.ToWorld(w.Hub);
        var normal = terrain.Under(hub).Normal;
        double lean = normal.Dot(w.Axle);
        var rim = normal.Without(w.Axle).Normalized;
        Against(body, hub - w.Axle * (Math.Sign(lean) * w.Tyre.Size.Width / 2) - rim * w.Tyre.Radius, terrain, RubberFriction);
        Against(body, hub - w.Axle * (Math.Sign(lean) * w.Tyre.Size.Width / 2) + rim * w.Tyre.Radius, terrain, RubberFriction);
    }

    static bool Far(Block b, Vec3 at, double extra) =>
        SimMath.Hypot(at.X - b.X, at.Y - b.Y) > b.Reach + extra || at.Z > b.Base + b.Height + extra;

    // The block's own edges, which can reach the body between the points above.
    void CornersAgainst(Body body, Block b)
    {
        var middle = body.ToWorld(body.SprungCentre);
        if (Far(b, middle, _reach)) return;
        var local = b.ToLocal(middle);
        void Edge(double x, double y, double z) => EdgeAgainst(body, new Vec3(b.X, b.Y, b.Base + z) + b.Along * x + b.Across * y);
        const double step = 0.2;
        double l = b.Length / 2, w = b.Width / 2;
        foreach (double x in (ReadOnlySpan<double>)[-l, l]) foreach (double y in (ReadOnlySpan<double>)[-w, w])
            for (double z = b.Height; z > 0; z -= step) Edge(x, y, z);
        for (double x = Math.Max(-l, local.X - _reach); x <= Math.Min(l, local.X + _reach); x += step) { Edge(x, -w, b.Height); Edge(x, w, b.Height); }
        for (double y = Math.Max(-w, local.Y - _reach); y <= Math.Min(w, local.Y + _reach); y += step) { Edge(-l, y, b.Height); Edge(l, y, b.Height); }
    }

    void EdgeAgainst(Body body, Vec3 at)
    {
        var p = body.ToCar(at);
        foreach (var box in _boxes)
            if (box.Inside(p) is { } hit) { Add(body, at, body.ToWorldDirection(-hit.Out), hit.Depth, MetalFriction); return; }
    }

    void Add(Body body, Vec3 at, Vec3 worldNormal, double depth, double friction)
    {
        Vec3 arm = body.ToCar(at) - body.SprungCentre, n = body.ToCarDirection(worldNormal);
        var a = (Math.Abs(n.X) < 0.7 ? new Vec3(1, 0, 0) : new Vec3(0, 1, 0)).Without(n).Normalized;
        var c = new Contact { Arm = arm, Normal = n, AcrossA = a, AcrossB = n.Cross(a), Friction = friction };
        double Mass(Vec3 d) { var (l, s) = body.Respond(new(d, arm.Cross(d))); return 1 / d.Dot(l + s.Cross(arm)); }
        (c.MassN, c.MassA, c.MassB) = (Mass(n), Mass(a), Mass(c.AcrossB));
        double speed = body.VelocityAt(arm + body.SprungCentre).Dot(worldNormal);
        c.Bounce = speed < -BounceSpeed ? -Bounce * speed : 0;
        _contacts.Add(c);
        // Move out along the deepest overlap in each direction.
        double excess = depth - Slack - _separate.Dot(worldNormal);
        if (excess > 0) _separate += worldNormal * excess;
    }

    // Contacts share the load, so go round them several times until they agree.
    void Solve(Body body)
    {
        Vec3 v = body.ToCarDirection(body.VelocityAt(body.SprungCentre)), spin = body.Spin;
        var total = new Wrench();
        var span = System.Runtime.InteropServices.CollectionsMarshal.AsSpan(_contacts);
        void Apply(Vec3 arm, Vec3 push)
        {
            var w = new Wrench(push, arm.Cross(push));
            var (l, s) = body.Respond(w);
            v += l; spin += s;
            total += w;
        }
        for (int i = 0; i < Sweeps; i++)
            foreach (ref var c in span)
            {
                double before = c.PushN;
                c.PushN = Math.Max(0, before - c.MassN * ((v + spin.Cross(c.Arm)).Dot(c.Normal) - c.Bounce));
                Apply(c.Arm, c.Normal * (c.PushN - before));
                var slide = v + spin.Cross(c.Arm);
                double wasA = c.PushA, wasB = c.PushB;
                double a = wasA - c.MassA * slide.Dot(c.AcrossA), b = wasB - c.MassB * slide.Dot(c.AcrossB);
                double limit = c.Friction * c.PushN, size = SimMath.Hypot(a, b);
                if (size > limit) { double k = size > 0 ? limit / size : 0; a *= k; b *= k; }
                (c.PushA, c.PushB) = (a, b);
                Apply(c.Arm, c.AcrossA * (a - wasA) + c.AcrossB * (b - wasB));
            }
        body.Kick(total);
        body.Move(_separate * Recovery);
        HardestHit = Math.Max(HardestHit, total.Force.Length);
    }
}
