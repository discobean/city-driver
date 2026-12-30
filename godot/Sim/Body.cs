using static CityDriver.Sim.SimMath;

namespace CityDriver.Sim;

public sealed record BodySpec
{
    public required double Mass { get; init; }
    public required double CgHeight { get; init; }
    public required double CgToFrontAxle { get; init; }
    public required double CgToRearAxle { get; init; }
    public required double CgToFrontBumper { get; init; }
    public required double CgToRearBumper { get; init; }
    public required double FrontTrack { get; init; }
    public required double RearTrack { get; init; }
    public required double Width { get; init; }
    /// <summary>Of the roof, m.</summary>
    public double Height { get; init; } = 1.35;
    /// <summary>Under the floor, m.</summary>
    public double Clearance { get; init; } = 0.13;
    /// <summary>Yaw inertia relative to mass x front axle distance x rear axle distance.</summary>
    public required double DynamicIndex { get; init; }

    public double WheelBase => CgToFrontAxle + CgToRearAxle;
    public double YawInertia => Mass * CgToFrontAxle * CgToRearAxle * DynamicIndex;
}

/// <summary>A force on the car and its turning effect about the centre of the sprung mass, in the car's own axes.</summary>
public readonly record struct Wrench(Vec3 Force, Vec3 Torque)
{
    public static Wrench operator +(Wrench a, Wrench b) => new(a.Force + b.Force, a.Torque + b.Torque);
}

/// <summary>
/// The car as a solid that can move and turn any way in space. Everything on springs is rigid. The hubs
/// are carried along with it, except up and down the suspension, where they move on their own.
/// <para>Points on the car are given in its own axes, from the road level below its centre of gravity
/// when it stands still.</para>
/// </summary>
public sealed class Body
{
    readonly BodySpec _spec;
    readonly double _sprung;
    readonly double[] _hubMass;
    readonly Vec3 _centre, _inertia;            // centre and inertia of the sprung mass
    readonly Vec3[] _hubs;                      // at rest, from that centre
    readonly double[,] _inverse;                // of the 6x6 mass matrix, forces first
    Vec3 _position, _velocity;                  // of the sprung centre, world axes

    public Orientation Orientation { get; private set; } = Orientation.Level;
    /// <summary>Rotation speed about its own axes, rad/s: roll, pitch (nose down), yaw (to the left).</summary>
    public Vec3 Spin { get; set; }
    public Vec3 AxisForward { get; private set; } = new(1, 0, 0);
    public Vec3 AxisLeft { get; private set; } = new(0, 1, 0);
    public Vec3 AxisUp { get; private set; } = new(0, 0, 1);

    public BodySpec Spec => _spec;
    public double SprungMass => _sprung;
    /// <summary>Of the sprung mass, in the car's axes.</summary>
    public Vec3 SprungCentre => _centre;
    /// <summary>About its own axes, kg m^2.</summary>
    public Vec3 SprungInertia => _inertia;
    Vec3 CentreOfGravity => new(0, 0, _spec.CgHeight);

    /// <param name="hubMass">What each wheel carries that is not on springs, kg.</param>
    public Body(BodySpec spec, IReadOnlyList<Wheel> wheels, IReadOnlyList<double> hubMass)
    {
        _spec = spec;
        _hubMass = [.. hubMass];
        _sprung = spec.Mass - _hubMass.Sum();
        double Carried(Func<Wheel, double> each) => wheels.Sum(w => _hubMass[w.Index] * each(w));
        // Taking the wheels away moves the centre of gravity of what is left.
        _centre = new(-Carried(w => w.X) / _sprung, 0, Math.Max((spec.Mass * spec.CgHeight - Carried(w => w.Tyre.Radius)) / _sprung, 0));
        double track = (spec.FrontTrack + spec.RearTrack) / 2;
        var (roll, pitch) = BoxInertia(_sprung, spec.CgToFrontBumper + spec.CgToRearBumper, track, 2 * _centre.Z);
        double yaw = spec.YawInertia - Carried(w => w.X * w.X + w.Y * w.Y) - _sprung * Sq(_centre.X);
        if (yaw < 0.3 * spec.YawInertia) throw new ArgumentException("The wheels are too heavy for this yaw inertia.");
        _inertia = new(roll, pitch, yaw);
        _hubs = [.. wheels.Select(w => new Vec3(w.X, w.Y, w.Tyre.Radius) - _centre)];
        _inverse = Invert(MassMatrix());
        Place(0, 0, 0, new(0, 0, 0, 1, 1));
    }

    // Force and torque needed per unit of acceleration, both in the car's axes. The hubs only add to it sideways and lengthways.
    double[,] MassMatrix()
    {
        var m = new double[6, 6];
        for (int i = 0; i < 3; i++) m[i, i] = _sprung;
        m[3, 3] = _inertia.X; m[4, 4] = _inertia.Y; m[5, 5] = _inertia.Z;
        for (int j = 0; j < 6; j++)
        {
            Vec3 a = j switch { 0 => new(1, 0, 0), 1 => new(0, 1, 0), 2 => new(0, 0, 1), _ => default };
            Vec3 w = j switch { 3 => new(1, 0, 0), 4 => new(0, 1, 0), 5 => new(0, 0, 1), _ => default };
            for (int i = 0; i < _hubs.Length; i++)
            {
                var r = _hubs[i];
                var f = (a + w.Cross(r)).Without(Vec3.Up) * _hubMass[i];
                var t = r.Cross(f);
                m[0, j] += f.X; m[1, j] += f.Y; m[2, j] += f.Z; m[3, j] += t.X; m[4, j] += t.Y; m[5, j] += t.Z;
            }
        }
        return m;
    }

    static double[,] Invert(double[,] source)
    {
        const int n = 6;
        var a = (double[,])source.Clone();
        var inverse = new double[n, n];
        for (int i = 0; i < n; i++) inverse[i, i] = 1;
        for (int c = 0; c < n; c++)
        {
            int pivot = c;
            for (int r = c + 1; r < n; r++) if (Math.Abs(a[r, c]) > Math.Abs(a[pivot, c])) pivot = r;
            for (int k = 0; k < n; k++) { (a[c, k], a[pivot, k]) = (a[pivot, k], a[c, k]); (inverse[c, k], inverse[pivot, k]) = (inverse[pivot, k], inverse[c, k]); }
            double p = 1 / a[c, c];
            for (int k = 0; k < n; k++) { a[c, k] *= p; inverse[c, k] *= p; }
            for (int r = 0; r < n; r++)
            {
                if (r == c || a[r, c] == 0) continue;
                double f = a[r, c];
                for (int k = 0; k < n; k++) { a[r, k] -= f * a[c, k]; inverse[r, k] -= f * inverse[c, k]; }
            }
        }
        return inverse;
    }

    /// <summary>The acceleration (or change of speed) that a force (or impulse) causes, in the car's axes.</summary>
    public (Vec3 Linear, Vec3 Angular) Respond(Wrench w)
    {
        var m = _inverse;
        double Row(int i) => m[i, 0] * w.Force.X + m[i, 1] * w.Force.Y + m[i, 2] * w.Force.Z + m[i, 3] * w.Torque.X + m[i, 4] * w.Torque.Y + m[i, 5] * w.Torque.Z;
        return (new(Row(0), Row(1), Row(2)), new(Row(3), Row(4), Row(5)));
    }

    // ---- where it is -------------------------------------------------------------------

    public Vec3 ToWorldDirection(Vec3 v) => AxisForward * v.X + AxisLeft * v.Y + AxisUp * v.Z;
    public Vec3 ToCarDirection(Vec3 v) => new(v.Dot(AxisForward), v.Dot(AxisLeft), v.Dot(AxisUp));
    public Vec3 ToWorld(Vec3 point) => _position + ToWorldDirection(point - _centre);
    public Vec3 ToCar(Vec3 world) => ToCarDirection(world - _position) + _centre;
    /// <summary>World velocity of a point fixed to the car.</summary>
    public Vec3 VelocityAt(Vec3 point) => _velocity + ToWorldDirection(Spin.Cross(point - _centre));

    /// <summary>The road level below the centre of gravity, moving with the car.</summary>
    public Vec3 Origin => ToWorld(Vec3.Zero);
    public double X => ToWorld(CentreOfGravity).X;
    public double Y => ToWorld(CentreOfGravity).Y;
    /// <summary>Compass direction it points in, rad to the left of world x.</summary>
    public double Heading { get; private set; }
    /// <summary>Lean against the horizon, rad. Positive raises the left side.</summary>
    public double Roll => Math.Atan2(AxisLeft.Z, AxisUp.Z);
    /// <summary>Positive raises the nose, rad.</summary>
    public double Pitch => Math.Asin(Math.Clamp(AxisForward.Z, -1, 1));
    public double YawRate => Spin.Z;

    /// <summary>World velocity of the centre of gravity, m/s.</summary>
    public Vec3 Velocity => VelocityAt(CentreOfGravity);
    public double Speed => Velocity.Length;
    /// <summary>Speed the way it points, and to its left.</summary>
    public double Forward => Velocity.Dot(AxisForward);
    public double Left => Velocity.Dot(AxisLeft);

    // ---- moving it ---------------------------------------------------------------------

    /// <summary>Stands it on the ground here, at rest.</summary>
    public void Place(double x, double y, double heading, in Terrain.Surface ground)
    {
        Heading = heading;
        Turn(Orientation.On(ground.Normal, heading));
        _position = new Vec3(x, y, ground.Height) + ToWorldDirection(_centre);
        _velocity = Spin = Vec3.Zero;
    }

    public void Move(Vec3 by) => _position += by;
    /// <summary>Sets it moving without turning.</summary>
    public void Push(Vec3 velocity) { _velocity = velocity; Spin = Vec3.Zero; }
    public void SetOrientation(Orientation o) => Turn(o);

    /// <summary>
    /// Applies forces for a step. <paramref name="hubSpeeds"/> are the hubs' speeds along the suspension relative to the body.
    /// </summary>
    /// <param name="wheelMomentum">Spin momentum of the wheels about the axles, which resists being turned.</param>
    public void Accelerate(Wrench w, ReadOnlySpan<double> hubSpeeds, double wheelMomentum, double h)
    {
        // What the hubs and the turning body need just to keep following the car round.
        var momentum = new Vec3(_inertia.X * Spin.X, _inertia.Y * Spin.Y + wheelMomentum, _inertia.Z * Spin.Z);
        w += new Wrench(Vec3.Zero, -Spin.Cross(momentum));
        for (int i = 0; i < _hubs.Length; i++)
        {
            var r = _hubs[i];
            var f = (Spin.Cross(Spin.Cross(r)) + 2 * Spin.Cross(new Vec3(0, 0, hubSpeeds[i]))).Without(Vec3.Up) * -_hubMass[i];
            w += new Wrench(f, r.Cross(f));
        }
        Kick(new(w.Force * h, w.Torque * h));
    }

    /// <summary>Changes its speed at once, by an impulse in the car's axes about the sprung centre.</summary>
    public void Kick(in Wrench impulse)
    {
        var (linear, angular) = Respond(impulse);
        _velocity += ToWorldDirection(linear);
        Spin += angular;
    }

    public void Advance(double h)
    {
        _position += _velocity * h;
        Turn(Orientation.Turned(Spin, h));
        // Pointing nearly straight up or down it has no heading, so keep the last.
        if (AxisForward.X * AxisForward.X + AxisForward.Y * AxisForward.Y > 0.01)
            Heading += Math.IEEERemainder(Math.Atan2(AxisForward.Y, AxisForward.X) - Heading, 2 * Math.PI);
    }

    void Turn(Orientation o)
    {
        Orientation = o;
        (AxisForward, AxisLeft, AxisUp) = (o.Forward, o.Left, o.Up);
    }
}
