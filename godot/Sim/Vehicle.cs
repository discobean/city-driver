using CityDriver.Sim.Chassis;
using CityDriver.Sim.Drivetrain;
using CityDriver.Sim.Terrain;

namespace CityDriver.Sim;

/// <summary>
/// A car assembled from separate parts. This class only passes forces and speeds between them, in
/// order; each part owns its own physics. Build one with <see cref="Cars.CarFactory"/>.
/// </summary>
public sealed class Vehicle(BodySpec spec, IDrivetrain drivetrain, IChassis chassis, Steering steering, Brakes brakes,
    Aerodynamics aerodynamics, IReadOnlyList<Wheel> wheels)
{
    /// <summary>Ticks per second the physics is designed for, and the steps inside each tick.</summary>
    public const int TickRate = 120, Substeps = 4;

    readonly double[] _road = new double[wheels.Count], _contactSpeed = new double[wheels.Count];
    ChassisInput _chassisInput;
    double _acceleration;

    public BodySpec Spec => spec;
    public Body Body { get; } = new(spec);
    /// <summary>Can be swapped for another at any time.</summary>
    public IDrivetrain Drivetrain { get; set; } = drivetrain;
    public IChassis Chassis => chassis;
    public Steering Steering => steering;
    public IReadOnlyList<Wheel> Wheels => wheels;
    public ITerrain Terrain { get; set; } = new FlatTerrain();

    public void Update(in Controls controls, double dt = 1.0 / TickRate)
    {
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
        var (steerLeft, steerRight) = steering.Update(controls.Steer, h);
        foreach (var w in wheels) if (w.IsFront) w.SteerAngle = w.IsLeft ? steerLeft : steerRight;
        brakes.Apply(controls.Brake, controls.Handbrake, wheels, h);

        for (int i = 0; i < wheels.Count; i++)
        {
            var (x, y) = Body.ToWorld(wheels[i].X, wheels[i].Y);
            _road[i] = Terrain.Sample(x, y).Height;
        }
        chassis.Update(_chassisInput, _road, h);

        double tyreForward = 0, tyreLeft = 0, slopeForward = 0, slopeLeft = 0, yaw = 0, pitch = 0;
        double forward = Body.Forward, left = Body.Left, sin = Math.Sin(Body.Heading), cos = Math.Cos(Body.Heading);
        foreach (var w in wheels)
        {
            var (x, y) = Body.ToWorld(w.X, w.Y);
            var road = Terrain.Sample(x, y);
            double vertical = chassis.WheelLoad(w.Index);
            // On a slope, part of the weight pulls the car downhill instead of pressing on the road.
            double wx = vertical * road.NormalX, wy = vertical * road.NormalY;
            double downForward = cos * wx + sin * wy, downLeft = -sin * wx + cos * wy;

            var (along, across) = HubVelocity(w, forward, left);
            _contactSpeed[w.Index] = along;
            w.Contact.Update(new(vertical * road.NormalZ, chassis.TyreDrop(w.Index), along, across, w.Omega, Camber(w, road), road.Friction), h);

            double sinSteer = Math.Sin(w.SteerAngle), cosSteer = Math.Cos(w.SteerAngle);
            double fx = w.Contact.ForceLong * cosSteer - w.Contact.ForceLat * sinSteer;
            double fy = w.Contact.ForceLong * sinSteer + w.Contact.ForceLat * cosSteer;
            tyreForward += fx;
            tyreLeft += fy;
            slopeForward += downForward;
            slopeLeft += downLeft;
            yaw += w.X * (fy + downLeft) - w.Y * (fx + downForward) + w.Contact.AligningTorque;
        }

        // Turn the wheels. The pitch reaction on the body is the change in their angular momentum.
        foreach (var w in wheels) pitch -= w.Tyre.Inertia * w.Omega;
        Drivetrain.Turn(controls, Motion, _contactSpeed, h);
        foreach (var w in wheels)
        {
            pitch += w.Tyre.Inertia * w.Omega;
            var (along, across) = HubVelocity(w, forward, left);
            w.Contact.UpdateWear(along, across, w.Omega);
        }

        var (dragForward, dragLeft) = aerodynamics.Force(forward, left);
        _chassisInput = new(tyreForward / spec.Mass, tyreLeft / spec.Mass, pitch / h);
        _acceleration = (tyreForward + slopeForward + dragForward) / spec.Mass;
        Body.Integrate(tyreForward + slopeForward + dragForward, tyreLeft + slopeLeft + dragLeft, yaw, h);
    }

    // Speed of a hub along and to the left of its own heading.
    (double Along, double Across) HubVelocity(Wheel w, double forward, double left)
    {
        double vx = forward - Body.YawRate * w.Y, vy = left + Body.YawRate * w.X;
        double sin = Math.Sin(w.SteerAngle), cos = Math.Cos(w.SteerAngle);
        return (vx * cos + vy * sin, -vx * sin + vy * cos);
    }

    // Lean of the wheel measured against the road surface rather than the horizon.
    double Camber(Wheel w, in Surface road)
    {
        double lean = w.Tyre.Spec.StaticCamber * (w.IsLeft ? 1 : -1) - w.Tyre.Spec.CamberGain * chassis.Roll;
        double heading = Body.Heading + w.SteerAngle, cos = Math.Cos(lean);
        return Math.Asin(Math.Clamp(-road.NormalX * Math.Sin(heading) * cos + road.NormalY * Math.Cos(heading) * cos
            + road.NormalZ * Math.Sin(lean), -1, 1));
    }

    public void Reset(double x = 0, double y = 0, double heading = 0)
    {
        Body.Place(x, y, heading);
        Drivetrain.Reset();
        _acceleration = 0;
        chassis.Reset();
        steering.Reset();
        brakes.Reset();
        foreach (var w in wheels) w.Reset();
        _chassisInput = default;
    }
}
