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
}

/// <summary>
/// A spring, damper, bump stops, wheel mass and tyre spring at each corner. Weight transfer, wheel lift
/// and jumps come out of that. Dampers are solved implicitly, so stiff settings stay stable.
/// </summary>
public sealed class IndependentSuspension : ISuspension
{
    const double StopGap = 0.7;        // share of static spring travel before a stop touches
    const double StopDamping = 0.3;    // damping ratio of the rubber stops
    const double MaxTilt = 0.8;        // sine of the lean past which a wheel lies on its side and no longer rolls

    sealed class Corner
    {
        public required double SpringLoad, Travel;  // at rest
        public required double TyreRate, TyreDamper;
        public double Speed;                         // of the hub along the body's upright axis, over the ground
    }

    readonly SuspensionSpec _spec;
    readonly IReadOnlyList<Wheel> _wheels;
    readonly Corner[] _corners;
    readonly double[] _relative, _before;     // hub speeds; travel at the start of the step
    readonly double _hub, _share, _spring, _damper;

    public double HubMass => _hub;
    public ReadOnlySpan<double> HubSpeeds => _relative;

    public IndependentSuspension(SuspensionSpec spec, BodySpec body, IReadOnlyList<Wheel> wheels)
    {
        (_spec, _wheels) = (spec, wheels);
        int n = wheels.Count;
        double m = body.Mass, wheelBase = body.WheelBase;
        double lightest = m * Math.Min(body.CgToFrontAxle, body.CgToRearAxle) / wheelBase / 2;
        if (spec.UnsprungMass > 0.8 * lightest)
            throw new ArgumentException($"Unsprung mass {spec.UnsprungMass} kg leaves too little sprung weight on the lightest corner.");
        _hub = spec.UnsprungMass;
        double sprung = m - n * _hub;
        _share = sprung / n;
        double w0 = 2 * Math.PI * spec.RideFrequency;
        _spring = sprung * w0 * w0 / n;
        _damper = 2 * spec.DampingRatio * sprung * w0 / n;
        _relative = new double[n];
        _before = new double[n];
        _corners = [.. wheels.Select(w =>
        {
            double corner = m * Gravity * (w.IsFront ? body.CgToRearAxle : body.CgToFrontAxle) / wheelBase / 2;
            double drop = w.Tyre.Deflection(corner), rate = corner / drop, spring = corner - _hub * Gravity;
            w.RestHeight = w.Tyre.Radius - drop;
            return new Corner { SpringLoad = spring, Travel = spring / _spring, TyreRate = rate, TyreDamper = 2 * spec.TyreDampingRatio * Math.Sqrt(rate * _hub) };
        })];
    }

    public Wrench Update(Body body, ITerrain terrain, double h)
    {
        Lean();
        for (int i = 0; i < _before.Length; i++) _before[i] = _wheels[i].Travel;
        var total = new Wrench();
        for (int i = 0; i < _corners.Length; i++) total += StepCorner(_wheels[i], _corners[i], body, terrain, h);
        return total;
    }

    // The suspension leans the wheels as the body rolls on its springs.
    void Lean()
    {
        for (int i = 0; i < _wheels.Count; i += 2)
        {
            Wheel left = _wheels[i], right = _wheels[i + 1];
            double roll = (right.Travel - left.Travel) / (left.Y - right.Y);
            foreach (var w in (ReadOnlySpan<Wheel>)[left, right])
                w.Lean = w.Tyre.Spec.StaticCamber * (w.IsLeft ? 1 : -1) - (1 + w.Tyre.Spec.CamberGain) * roll;
        }
    }

    // Moves one wheel, and returns what it does to the body.
    Wrench StepCorner(Wheel w, Corner c, Body body, ITerrain terrain, double h)
    {
        Vec3 up = body.AxisUp, mount = w.Hub, hub = body.ToWorld(mount);
        w.Face(body);
        FindGround(w, hub, terrain);

        // The body's own motion at the hub: along the suspension, and what is left.
        var carried = body.VelocityAt(mount);
        double bodySpeed = carried.Dot(up);
        var aside = carried - up * bodySpeed;

        double travel = w.Travel;       // positive when squashed
        var (bump, bumpRate) = Stop(c, travel);
        var (droop, droopRate) = Stop(c, -travel);
        double moving = _share + _hub;
        double damper = (bodySpeed > c.Speed ? _damper * _spec.ReboundRatio : _damper)
            + 2 * StopDamping * Math.Sqrt((bumpRate + droopRate) * moving);
        // An anti-roll bar pushes the lower side up and pulls the higher side down. It does nothing when both move together.
        var other = _wheels[w.Index ^ 1];
        double bar = (w.IsFront ? _spec.FrontAntiRoll : _spec.RearAntiRoll) * (travel - _before[other.Index]);
        double spring = c.SpringLoad + _spring * travel + bump - droop + bar;

        // The hub is also swept round with the body, and feels the tyre's grip along its own slide.
        double hubForce = -spring - _hub * Gravity * up.Z - _hub * body.Spin.Cross(body.ToCarDirection(carried)).Z + w.Shear.Dot(up);
        // Each surface it touches adds a spring and damper; both are solved together with the suspension's.
        double push = hubForce + damper * bodySpeed, resist = damper;
        foreach (ref var t in w.Touching)
        {
            t.Stiffness = c.TyreRate; t.Damping = c.TyreDamper;
            t.Spring = c.TyreRate * t.Depth;
            double onRim = t.Depth - w.Tyre.SidewallHeight;
            if (onRim > 0)
            {
                t.Spring += w.Tyre.RimStiffness * onRim;
                t.Damping += 2 * StopDamping * Math.Sqrt(w.Tyre.RimStiffness * moving);
            }
            double along = t.Normal.Dot(up);
            push += along * (t.Spring - t.Damping * aside.Dot(t.Normal));
            resist += along * along * t.Damping;
        }
        double speed = (c.Speed + h / _hub * push) / (1 + h * resist / _hub);
        // A tyre can only push. If it would pull, it left the ground during this step.
        bool pulling = false;
        foreach (ref var t in w.Touching)
        {
            t.Force = t.Spring - t.Damping * (aside.Dot(t.Normal) + speed * t.Normal.Dot(up));
            if (t.Force < 0) { t.Force = 0; pulling = true; }
        }
        if (pulling)
        {
            double force = hubForce + damper * bodySpeed;
            foreach (ref var t in w.Touching) force += t.Force * t.Normal.Dot(up);
            speed = (c.Speed + h / _hub * force) / (1 + h * damper / _hub);
        }
        c.Speed = speed;
        int index = w.Index;
        _relative[index] = speed - bodySpeed;
        w.Travel += h * _relative[index];

        double onBody = spring - damper * (bodySpeed - speed);
        var arm = mount - body.SprungCentre;
        var result = new Wrench(new(0, 0, onBody), arm.Cross(new(0, 0, onBody)));
        // The ground's push sideways and lengthways goes straight to the body, at the point of contact, as does the hub's weight.
        var weight = body.ToCarDirection(new(0, 0, -_hub * Gravity)).Without(Vec3.Up);
        result += new Wrench(weight, arm.Cross(weight));
        foreach (ref readonly var t in w.Touching)
            result += ThroughLinks(body, w, t.Point, t.Normal * t.Force);
        return result;
    }

    /// <summary>
    /// A force on a wheel, as the body feels it. The part along the suspension moves the hub instead, and
    /// reaches the body through the spring; the links only carry its leverage about the hub.
    /// </summary>
    public static Wrench ThroughLinks(Body body, Wheel w, Vec3 point, Vec3 worldForce)
    {
        Vec3 f = body.ToCarDirection(worldForce), at = body.ToCar(point) - body.SprungCentre, along = new(0, 0, f.Z);
        return new(f - along, at.Cross(f) - (w.Hub - body.SprungCentre).Cross(along));
    }

    // What the tyre touches: the ground, and the nearest point of a wall or kerb.
    static void FindGround(Wheel w, Vec3 hub, ITerrain terrain)
    {
        w.ClearTouching();
        var ground = terrain.Sample(hub.X, hub.Y);
        w.Upright = Math.Abs(ground.Normal.Dot(w.Axle)) <= MaxTilt;
        double distance = (hub.Z - ground.Height) * ground.NormalZ;
        Touch(w, hub, ground.Normal, distance, ground.Friction);
        foreach (var b in terrain.Blocks)
        {
            double reach = b.Reach + w.Tyre.Radius;
            if (Sq(hub.X - b.X) + Sq(hub.Y - b.Y) > reach * reach || hub.Z - b.Base - b.Height > w.Tyre.Radius) continue;
            var (gap, away) = b.Outside(hub);
            Touch(w, hub, away, gap, 1);
        }
    }

    static void Touch(Wheel w, Vec3 hub, Vec3 normal, double distance, double friction)
    {
        double lean = normal.Dot(w.Axle);
        // Lying on its side, the wheel is part of the bodywork instead.
        if (Math.Abs(lean) > MaxTilt) return;
        // A tyre is a disc with some width.
        double extent = w.Tyre.Radius * Math.Sqrt(1 - lean * lean) + w.Tyre.Size.Width / 2 * Math.Abs(lean) * Math.Min(1, Math.Abs(lean) / 0.3);
        if (distance < extent) w.AddTouching(new() { Normal = normal, Depth = extent - distance, Point = hub - normal * distance, Friction = friction });
    }

    // Rubber stop: stiffens as it is squashed, then carries on at its solid stiffness.
    static (double Force, double Rate) Stop(Corner c, double travel)
    {
        double depth = travel - StopGap * c.Travel;
        if (depth <= 0) return (0, 0);
        double q = 8 * c.SpringLoad / (c.Travel * c.Travel);
        return (depth <= c.Travel ? q * depth * depth : q * c.Travel * (2 * depth - c.Travel), 2 * q * Math.Min(depth, c.Travel));
    }

    public void Reset()
    {
        foreach (var c in _corners) c.Speed = 0;
        Array.Clear(_relative);
    }

    /// <summary>Starts the hubs off with the body's own speed, for a car placed already moving.</summary>
    public void Follow(Body body)
    {
        for (int i = 0; i < _corners.Length; i++) _corners[i].Speed = body.VelocityAt(_wheels[i].Hub).Dot(body.AxisUp);
    }
}
