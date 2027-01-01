using CityDriver.Sim.Terrain;
using static CityDriver.Sim.SimMath;

namespace CityDriver.Sim.Chassis;

/// <summary>
/// The two wheels at one end of the car, with their springs, dampers, bump stops and tyre springs. Weight
/// transfer, wheel lift and jumps come out of that. Dampers are solved implicitly, so stiff settings stay stable.
/// <para>A solid axle differs in four ways. Its beam makes moving one wheel move the other. Its springs sit
/// inside the wheels, so they resist its tilting less. Both wheels lean with it, not each by itself. And it holds the body sideways
/// at its own height instead of at the ground, so cornering tilts the axle as well as the body.</para>
/// </summary>
sealed class Axle
{
    const double StopGap = 0.7;        // share of static spring travel before a stop touches
    const double StopDamping = 0.3;    // damping ratio of the rubber stops
    const double MaxTilt = 0.8;        // sine of the lean past which a wheel lies on its side and no longer rolls

    readonly struct Pair(double left, double right)
    {
        public readonly double L = left, R = right;
        public double Side(int i) => i == 0 ? L : R;
        public static Pair operator +(Pair a, Pair b) => new(a.L + b.L, a.R + b.R);
        public static Pair operator -(Pair a, Pair b) => new(a.L - b.L, a.R - b.R);
        public static Pair operator *(double k, Pair a) => new(k * a.L, k * a.R);
    }

    readonly SuspensionSpec _spec;
    readonly SolidAxleSpec? _solid;
    readonly Wheel[] _wheels;
    readonly double _own, _shared;              // force per unit of a wheel's own acceleration, and of its partner's
    readonly double _hub, _moving, _track;      // mass at each wheel; that plus its share of the body; between the wheels
    readonly double _arm;                       // from an independent wheel in to the point it swings about; infinite if it stays square
    readonly double _near, _far;                // how much a spring moves with its own wheel, and with the other
    readonly double _spring, _damper, _bar, _springLoad, _travel, _tyreRate, _tyreDamper;
    Pair _speed;                                // of the hubs along the body's upright axis, over the ground
    double _twist, _nextTwist;                  // tilting torque on a solid axle, Nm. Positive raises the left wheel

    public bool IsSolid => _solid is not null;

    /// <param name="share">The body's mass on each wheel's spring, on average over the car.</param>
    public Axle(SuspensionSpec spec, SolidAxleSpec? solid, double bar, BodySpec body, Wheel left, Wheel right, double share)
    {
        (_spec, _solid, _bar, _wheels) = (spec, solid, bar, [left, right]);
        _track = left.Y - right.Y;
        double beam = solid?.Mass ?? 0;
        // A uniform beam carried by its ends.
        (_own, _shared) = (spec.UnsprungMass + beam / 3, beam / 6);
        _hub = spec.UnsprungMass + beam / 2;
        _moving = share + _hub;
        // Leaning over, each side moves by the lean times half the track, so an arm that long would undo all of it.
        _arm = _track / 2 / (left.IsFront ? spec.FrontCamberRecovery : spec.RearCamberRecovery);
        double spacing = (solid?.SpringSpacing ?? _track) / _track;
        (_near, _far) = ((1 + spacing) / 2, (1 - spacing) / 2);

        double corner = body.Mass * Gravity * (left.IsFront ? body.CgToRearAxle : body.CgToFrontAxle) / body.WheelBase / 2;
        double w0 = 2 * Math.PI * spec.RideFrequency, drop = left.Tyre.Deflection(corner);
        _spring = share * w0 * w0;
        _damper = 2 * spec.DampingRatio * share * w0;
        _springLoad = corner - _hub * Gravity;
        _travel = _springLoad / _spring;
        _tyreRate = corner / drop;
        _tyreDamper = 2 * spec.TyreDampingRatio * Math.Sqrt(_tyreRate * _hub);
        foreach (var w in _wheels) w.RestHeight = w.Tyre.Radius - drop;
    }

    // From movement at the wheels to movement at the springs, and from force at the springs to force at the wheels.
    Pair AtSprings(Pair p) => new(_near * p.L + _far * p.R, _far * p.L + _near * p.R);

    // Solves [a b; b d] x = p.
    static Pair Solve(double a, double b, double d, Pair p) => 1 / (a * d - b * b) * new Pair(d * p.L - b * p.R, a * p.R - b * p.L);

    public Wrench Update(Body body, ITerrain terrain, Span<double> relative, double h)
    {
        Wheel left = _wheels[0], right = _wheels[1];
        // A beam leans both wheels together. Otherwise each swings on its own arm: pushed up, its top goes inwards, and
        // hanging down, outwards.
        foreach (var w in _wheels)
        {
            // Lying on its side it is a fixed part of the bodywork, or the springs would push the car about through it.
            if (!w.Upright) continue;
            int side = w.IsLeft ? 1 : -1;
            w.Lean = -side * w.Tyre.Spec.StaticCamber + (IsSolid ? Math.Atan((left.Travel - right.Travel) / _track) : side * Math.Atan(w.Travel / _arm));
        }

        var up = body.AxisUp;
        Vec3 sideL = Prepare(left, body, terrain, out double bodyL), sideR = Prepare(right, body, terrain, out double bodyR);
        Pair carried = new(bodyL, bodyR), squash = AtSprings(new(left.Travel, right.Travel)), closing = AtSprings(_speed - carried);

        // Springs and dampers, where they are mounted.
        double Damper(double travel, double speed, out double force)
        {
            var (bump, bumpRate) = Stop(travel);
            var (droop, droopRate) = Stop(-travel);
            force = _springLoad + _spring * travel + bump - droop;
            return (speed < 0 ? _damper * _spec.ReboundRatio : _damper) + 2 * StopDamping * Math.Sqrt((bumpRate + droopRate) * _moving);
        }
        double dL = Damper(squash.L, closing.L, out double fL), dR = Damper(squash.R, closing.R, out double fR);
        // An anti-roll bar pushes the lower side up and pulls the higher side down. It does nothing when both move together.
        double bar = _bar * (left.Travel - right.Travel);

        // Everything on the hubs that does not depend on their new speed.
        double Steady(Wheel w, Vec3 side, double speed) => -_hub * Gravity * up.Z - _hub * body.Spin.Cross(body.ToCarDirection(side + up * speed)).Z + w.Shear.Dot(up);
        double twist = _twist / _track;
        var steady = new Pair(Steady(left, sideL, bodyL) - bar + twist, Steady(right, sideR, bodyR) + bar - twist) - AtSprings(new(fL, fR));

        // The dampers resist the hubs' speed relative to the body, each hub feeling both of them through the beam.
        double own = _near * _near * dL + _far * _far * dR, other = _far * _far * dL + _near * _near * dR, cross = _near * _far * (dL + dR);
        var push = steady + new Pair(own * bodyL + cross * bodyR, cross * bodyL + other * bodyR);
        // Each surface a tyre touches adds a spring and damper; all are solved together.
        Pair TyrePush(Wheel w, Vec3 side)
        {
            double force = 0, resist = 0;
            foreach (ref var t in w.Touching)
            {
                t.Spring = _tyreRate * t.Depth;
                t.Damping = _tyreDamper;
                double onRim = t.Depth - w.Tyre.SidewallHeight;
                if (onRim > 0)
                {
                    t.Spring += w.Tyre.RimStiffness * onRim;
                    t.Damping += 2 * StopDamping * Math.Sqrt(w.Tyre.RimStiffness * _moving);
                }
                double along = t.Normal.Dot(up);
                force += along * (t.Spring - t.Damping * side.Dot(t.Normal));
                resist += along * along * t.Damping;
            }
            return new(force, resist);
        }
        Pair tyreL = TyrePush(left, sideL), tyreR = TyrePush(right, sideR);
        var momentum = new Pair(_own * _speed.L + _shared * _speed.R, _shared * _speed.L + _own * _speed.R);
        var speeds = Solve(_own + h * (own + tyreL.R), _shared + h * cross, _own + h * (other + tyreR.R), momentum + h * (push + new Pair(tyreL.L, tyreR.L)));

        // A tyre can only push. If it would pull, it left the ground during this step.
        bool pulling = false;
        double Press(Wheel w, Vec3 side, double speed)
        {
            double force = 0;
            foreach (ref var t in w.Touching)
            {
                double along = t.Normal.Dot(up);
                t.Force = t.Spring - t.Damping * (side.Dot(t.Normal) + speed * along);
                if (t.Force < 0) { t.Force = 0; pulling = true; }
                force += t.Force * along;
            }
            return force;
        }
        var pressed = new Pair(Press(left, sideL, speeds.L), Press(right, sideR, speeds.R));
        if (pulling) speeds = Solve(_own + h * own, _shared + h * cross, _own + h * other, momentum + h * (push + pressed));

        _speed = speeds;
        var moving = speeds - carried;
        left.Travel += h * moving.L;
        right.Travel += h * moving.R;
        (relative[left.Index], relative[right.Index]) = (moving.L, moving.R);

        // What reaches the body: the springs where they are mounted, the bar, and the hubs' weight through the links.
        closing = AtSprings(moving);
        double spacing = _near - _far;
        var result = new Wrench();
        for (int i = 0; i < 2; i++)
        {
            var w = _wheels[i];
            Lift(w.Y * spacing, i == 0 ? fL + dL * closing.L : fR + dR * closing.R);
            Lift(w.Y, i == 0 ? bar : -bar);
            var weight = body.ToCarDirection(new(0, 0, -_hub * Gravity)).Without(Vec3.Up);
            result += new Wrench(weight, (w.Hub - body.SprungCentre).Cross(weight));
            foreach (ref readonly var t in w.Touching) result += ThroughLinks(body, w, t.Point, t.Normal * t.Force);
        }
        void Lift(double y, double force)
        {
            var f = new Vec3(0, 0, force);
            result += new Wrench(f, (new Vec3(left.X, y, 0) - body.SprungCentre).Cross(f));
        }
        // The grip found after this step adds to the twist for the next.
        (_twist, _nextTwist) = (_nextTwist, 0);
        return result;
    }

    // Finds what a wheel touches, and the body's own motion at its hub: along the suspension, and what is left.
    static Vec3 Prepare(Wheel w, Body body, ITerrain terrain, out double along)
    {
        w.Face(body);
        FindGround(w, body.ToWorld(w.Hub), terrain);
        var carried = body.VelocityAt(w.Hub);
        along = carried.Dot(body.AxisUp);
        return carried - body.AxisUp * along;
    }

    // Height at which a solid axle's links hold the body sideways, in the car's axes.
    double LinkHeight => (_wheels[0].Hub.Z + _wheels[1].Hub.Z) / 2 + _solid!.RollCentre;

    public Vec3 VelocityAt(Body body, Wheel w, Vec3 point)
    {
        var at = body.ToCar(point);
        double along = _speed.Side(w.IsLeft ? 0 : 1);
        var velocity = body.VelocityAt(at);
        velocity += body.AxisUp * (along - body.VelocityAt(w.Hub).Dot(body.AxisUp));
        if (!IsSolid) return velocity;
        // Sideways it moves with the body at the links, and swings about them as the axle tilts.
        double links = LinkHeight, sideways = body.VelocityAt(at with { Z = links }).Dot(body.AxisLeft) + (_speed.L - _speed.R) / _track * (links - at.Z);
        return velocity + body.AxisLeft * (sideways - velocity.Dot(body.AxisLeft));
    }

    public Wrench ThroughLinks(Body body, Wheel w, Vec3 point, Vec3 worldForce)
    {
        Vec3 f = body.ToCarDirection(worldForce), at = body.ToCar(point), along = new(0, 0, f.Z), arm = at - body.SprungCentre;
        var torque = arm.Cross(f) - (w.Hub - body.SprungCentre).Cross(along);
        if (IsSolid)
        {
            // The leverage that would roll the body tilts the axle instead.
            double links = LinkHeight;
            _nextTwist += (links - at.Z) * f.Y + (at.Y - w.Hub.Y) * f.Z;
            torque = torque with { X = -(links - body.SprungCentre.Z) * f.Y };
        }
        return new(f - along, torque);
    }

    // What the tyre touches: the road, the edge of a raised one, and the nearest point of a wall or kerb.
    static void FindGround(Wheel w, Vec3 hub, ITerrain terrain)
    {
        w.ClearTouching();
        var ground = terrain.Under(hub);
        w.Upright = Math.Abs(ground.Normal.Dot(w.Axle)) <= MaxTilt;
        double distance = (hub.Z - ground.Height) * ground.NormalZ;
        Touch(w, hub, ground.Normal, distance, ground.Friction);
        var (tracks, blocks) = (terrain.Tracks, terrain.Blocks);
        for (int i = 0; i < tracks.Count; i++)
            if (tracks[i].Side(hub, w.Tyre.Radius) is { } side) Touch(w, hub, side.Away, side.Distance, 1);
        for (int i = 0; i < blocks.Count; i++)
        {
            var b = blocks[i];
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
    (double Force, double Rate) Stop(double travel)
    {
        double depth = travel - StopGap * _travel;
        if (depth <= 0) return (0, 0);
        double q = 8 * _springLoad / (_travel * _travel);
        return (depth <= _travel ? q * depth * depth : q * _travel * (2 * depth - _travel), 2 * q * Math.Min(depth, _travel));
    }

    public void Follow(Body body) => _speed = new(body.VelocityAt(_wheels[0].Hub).Dot(body.AxisUp), body.VelocityAt(_wheels[1].Hub).Dot(body.AxisUp));

    public void Reset() { _speed = default; _twist = _nextTwist = 0; }
}
