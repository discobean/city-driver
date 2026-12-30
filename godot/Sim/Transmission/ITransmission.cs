using CityDriver.Sim.Powerplant;

namespace CityDriver.Sim.Transmission;

/// <summary>What a gearbox can sense about the car when choosing a gear.</summary>
public readonly record struct GearboxSensors(double ForwardSpeed, double Speed, double WheelRadius, double EngineOmega, double CarrierOmega);

/// <summary>The driven wheels as seen from the gearbox output shaft.</summary>
public interface IOutputShaft
{
    /// <summary>Shaft speed at the start of the step, rad/s.</summary>
    double Omega { get; }
    /// <summary>
    /// Solves the driven wheels for this step and returns the new shaft speed. Safe to call more
    /// than once: a friction clutch can try several torques, and the last call is the one kept.
    /// </summary>
    double Solve(double torque, double reflectedInertia);
}

/// <summary>
/// Everything between crank and driveshaft, including whatever couples them (fluid converter,
/// friction clutch, solid shaft). Other gearboxes plug in by implementing this.
/// </summary>
public interface ITransmission
{
    string GearLabel { get; }
    int Gear { get; }
    /// <summary>Gear selection. Runs once per tick.</summary>
    void Update(in Controls controls, in GearboxSensors sensors, double dt);
    /// <summary>Moves torque between engine and wheels, advancing both. Runs every substep.</summary>
    void Transmit(IPowerplant engine, IOutputShaft output, double h);
    void Reset();
}
