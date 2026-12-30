using CityDriver.Sim.Driveline;
using CityDriver.Sim.Powerplant;
using CityDriver.Sim.Transmission;

namespace CityDriver.Sim.Drivetrain;

/// <summary>A drivetrain put together from our own engine, gearbox and driveline.</summary>
public sealed class AssembledDrivetrain(IPowerplant engine, ITransmission transmission, IDriveline driveline, IReadOnlyList<Wheel> wheels) : IDrivetrain
{
    public double EngineRpm => engine.Omega * SimMath.ToRpm;
    public double RedlineRpm => engine.RedlineRpm;
    public bool Running => engine.Running;
    public int Gear => transmission.Gear;
    public string GearLabel => transmission.GearLabel;
    public double? FixedStep => null;

    public void Update(in Controls controls, in Motion motion, double dt)
    {
        double radius = 0;
        int driven = 0;
        foreach (var w in wheels) if (driveline.Drives(w)) { radius += w.Contact.Shape.RollingRadius; driven++; }
        transmission.Update(controls, new(motion.Forward, motion.Speed, radius / driven, engine.Omega, driveline.Omega), dt);
    }

    public void Turn(in Controls controls, in Motion motion, ReadOnlySpan<double> contactSpeed, double h)
    {
        engine.Update(Math.Clamp(controls.Throttle, 0, 1), h);
        driveline.Begin(h);
        transmission.Transmit(engine, driveline, h);
        driveline.Commit();
        foreach (var w in wheels) if (!driveline.Drives(w)) w.SpinFreely(h);
    }

    public void Start() => engine.Start();
    public void Reset() { engine.Reset(); transmission.Reset(); }
}
