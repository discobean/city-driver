using CityDriver.Sim.Chassis;
using CityDriver.Sim.Drivetrain;
using CityDriver.Sim.Terrain;
using CityDriver.Sim.Tyres;

namespace CityDriver.Sim;

/// <summary>
/// A car assembled from separate parts. This class only passes forces and speeds between them, in
/// order; each part owns its own physics. Build one with <see cref="Cars.CarFactory"/>.
/// </summary>
public sealed class Vehicle(BodySpec spec, IDrivetrain drivetrain, ISuspension suspension, Steering steering, Brakes brakes,
    Aerodynamics aerodynamics, IReadOnlyList<Wheel> wheels, AidsSpec? aids = null)
{
    /// <summary>Ticks per second the physics is designed for, and the steps inside each tick.</summary>
    public const int TickRate = 120, Substeps = 4;

    readonly double[] _contactSpeed = new double[wheels.Count];
    double _acceleration;
    bool _placed;

    public BodySpec Spec => spec;
    public Body Body { get; } = new(spec, wheels, suspension.HubMasses);
    public ISuspension Suspension => suspension;
    /// <summary>Can be swapped for another at any time.</summary>
    public IDrivetrain Drivetrain { get; set; } = drivetrain;
    public Bodywork Bodywork { get; } = new(spec);
    public Steering Steering => steering;
    public Aids Aids { get; } = new(aids ?? new(), wheels.Count);
    public IReadOnlyList<Wheel> Wheels => wheels;
    public ITerrain Terrain { get; set; } = new FlatTerrain();
    /// <summary>Lying on its side or roof.</summary>
    public bool Overturned => Body.AxisUp.Z < 0.4 && Body.Speed < 1;

    public void Update(in Controls controls, double dt = 1.0 / TickRate)
    {
        if (!_placed) Place(Body.X, Body.Y, Body.Heading);
        int steps = Substeps;
        if (Drivetrain.FixedStep is { } step)
        {
            steps = (int)Math.Round(dt / step);
            if (steps < 1 || Math.Abs(dt - steps * step) > 1e-6)
                throw new ArgumentException($"This drivetrain needs ticks of a whole number of {step * 1000} ms steps, not {dt * 1000} ms.");
        }
        Drivetrain.Update(controls, Motion, dt);
        for (int i = 0; i < steps; i++) Step(controls, dt / steps);
    }

    Motion Motion => new(Body.Forward, Body.Speed, _acceleration);

    void Step(in Controls controls, double h)
    {
        var (steerLeft, steerRight) = steering.Update(controls.Steer, controls.Slack, Body.Forward, Body.Left + spec.CgToFrontAxle * Body.YawRate, Body.YawRate, h);
        foreach (var w in wheels) if (w.IsFront) w.SteerAngle = w.IsLeft ? steerLeft : steerRight;
        Aids.Update(controls, Body.Speed, wheels, h);
        brakes.Apply(controls.Brake, controls.Handbrake, wheels, Aids, h);

        var total = suspension.Update(Body, Terrain, h);
        foreach (var w in wheels) total += Grip(w, h);

        // Turn the wheels. The body feels the change in their spin about the axles, and nose up is the way they push back.
        double momentum = 0, before = 0;
        foreach (var w in wheels) before += w.Tyre.Inertia * w.Omega;
        Drivetrain.Turn(controls with { Throttle = controls.Throttle * Aids.Throttle }, Motion, _contactSpeed, h);
        foreach (var w in wheels)
        {
            momentum += w.Tyre.Inertia * w.Omega;
            w.Contact.UpdateWear(w.Omega);
        }
        total += new Wrench(Vec3.Zero, new(0, -(momentum - before) / h, 0));

        var weight = Body.ToCarDirection(new(0, 0, -Body.SprungMass * SimMath.Gravity));
        var drag = Body.ToCarDirection(aerodynamics.Force(Body.Velocity));
        total += new Wrench(weight + drag, Vec3.Zero);

        double speed = Body.Forward;
        Body.Accelerate(total, suspension.HubSpeeds, momentum, h);
        Bodywork.Collide(Body, wheels, Terrain);
        _acceleration = (Body.Forward - speed) / h;
        Body.Advance(h);
    }

    // The tyre's grip, on whichever surface it presses hardest.
    Wrench Grip(Wheel w, double h)
    {
        int best = -1;
        double load = 0;
        var touching = w.Touching;
        for (int i = 0; i < touching.Length; i++) if (touching[i].Force > load) { best = i; load = touching[i].Force; }
        var normal = best < 0 ? Body.AxisUp : touching[best].Normal;
        // Rolling direction and the way to its left, along the surface.
        var along = w.Axle.Cross(normal).Normalized;
        var across = normal.Cross(along);
        var point = best < 0 ? Body.ToWorld(w.Hub) - normal * w.Tyre.Radius : touching[best].Point;
        var velocity = suspension.VelocityAt(Body, w, point);
        double forward = velocity.Dot(along), left = velocity.Dot(across);
        _contactSpeed[w.Index] = forward;
        double lean = Math.Asin(Math.Clamp(w.Axle.Dot(normal), -1, 1));
        w.Contact.Update(new(load, best < 0 ? 0 : touching[best].Depth, forward, left, w.Omega, lean, best < 0 ? 1 : touching[best].Friction), h);
        w.Patch = new(point, normal, along);
        w.Shear = along * w.Contact.ForceLong + across * w.Contact.ForceLat;
        if (best < 0) return default;
        var twist = Body.ToCarDirection(normal * w.Contact.AligningTorque);
        return suspension.ThroughLinks(Body, w, point, w.Shear) + new Wrench(Vec3.Zero, twist);
    }

    /// <summary>Stands the car on the ground here, moving at this speed the way it faces.</summary>
    public void Place(double x, double y, double heading = 0, double speed = 0)
    {
        _placed = true;
        suspension.Reset();
        foreach (var w in wheels) w.Reset();
        Body.Place(x, y, heading, Plane(x, y, heading));
        Push(speed);
    }

    /// <summary>Sets it moving the way it faces, wheels turning to match.</summary>
    public void Push(double speed)
    {
        if (!_placed) Place(Body.X, Body.Y, Body.Heading);
        Body.Push(Body.AxisForward * speed);
        suspension.Follow(Body);
        foreach (var w in wheels) w.Omega = speed / w.Contact.Shape.RollingRadius;
    }

    /// <summary>Lifts the whole car and lets it fall.</summary>
    public void Lift(double height)
    {
        if (!_placed) Place(Body.X, Body.Y, Body.Heading);
        Body.Move(new(0, 0, height));
    }

    // Best-fit plane through the ground under the wheels.
    Surface Plane(double x, double y, double heading)
    {
        double sin = Math.Sin(heading), cos = Math.Cos(heading), n = wheels.Count, z = 0, zx = 0, zy = 0, sx = 0, x2 = 0, y2 = 0;
        foreach (var w in wheels)
        {
            double height = Terrain.HeightAt(x + cos * w.X - sin * w.Y, y + sin * w.X + cos * w.Y);
            z += height; zx += height * w.X; zy += height * w.Y; sx += w.X; x2 += w.X * w.X; y2 += w.Y * w.Y;
        }
        double det = n * x2 - sx * sx, perX = (n * zx - sx * z) / det, perY = zy / y2, k = 1 / Math.Sqrt(1 + perX * perX + perY * perY);
        return new((z * x2 - sx * zx) / det, (-perX * cos + perY * sin) * k, (-perX * sin - perY * cos) * k, k, 1);
    }

    public void Reset(double x = 0, double y = 0, double heading = 0)
    {
        Drivetrain.Reset();
        _acceleration = 0;
        steering.Reset();
        brakes.Reset();
        Aids.Reset();
        Place(x, y, heading);
    }
}
