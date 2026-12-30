namespace CityDriver.Sim.Drivetrain;

/// <summary>What the car is doing, for a drivetrain to react to.</summary>
/// <param name="Forward">Speed along the car, m/s.</param>
/// <param name="Speed">Speed in any direction, m/s.</param>
/// <param name="Acceleration">Along the car, m/s^2.</param>
public readonly record struct Motion(double Forward, double Speed, double Acceleration);

/// <summary>
/// Everything that turns the wheels, from the engine to the hubs. The tyres and brakes have already
/// said how hard they resist; this works out the new wheel speeds.
/// </summary>
public interface IDrivetrain
{
    double EngineRpm { get; }
    double RedlineRpm { get; }
    bool Running { get; }
    /// <summary>Gear engaged: 0 is neutral, -1 is reverse.</summary>
    int Gear { get; }
    string GearLabel { get; }
    /// <summary>The only substep it can take, in seconds, or null for any.</summary>
    double? FixedStep { get; }

    /// <summary>Gear selection. Runs once per tick.</summary>
    void Update(in Controls controls, in Motion motion, double dt);
    /// <summary>Advances the engine and all four wheels by one substep.</summary>
    /// <param name="contactSpeed">Speed of each hub along its wheel's heading, m/s.</param>
    void Turn(in Controls controls, in Motion motion, ReadOnlySpan<double> contactSpeed, double h);
    void Start();
    void Reset();
}
