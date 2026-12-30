namespace CityDriver.Sim.Powerplant;

/// <summary>
/// Makes torque and owns its own rotating mass. It knows nothing about the gearbox: the
/// transmission reads its speed and decides what load to put on it.
/// </summary>
public interface IPowerplant
{
    /// <summary>Crank speed, rad/s.</summary>
    double Omega { get; }
    /// <summary>Torque at the crank this step after internal losses, Nm.</summary>
    double Torque { get; }
    /// <summary>Rotating inertia at the crank, kg m^2.</summary>
    double Inertia { get; }
    double IdleRpm { get; }
    double RedlineRpm { get; }
    /// <summary>What the driver asks for, 0 to 1.</summary>
    double Throttle { get; }
    /// <summary>The rev limiter is holding power back.</summary>
    bool Limiting { get; }
    bool Running { get; }

    void Update(double throttle, double h);
    /// <summary>Advances the crank against a load torque.</summary>
    void Spin(double loadTorque, double h);
    /// <summary>The crank is rigidly joined to something already solved: take its speed.</summary>
    void LockTo(double omega);
    void Start();
    void Reset();
}
