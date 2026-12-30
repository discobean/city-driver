using static CityDriver.Sim.SimMath;

namespace CityDriver.Sim.Transmission;

public sealed record TorqueConverterSpec
{
    /// <summary>Engine speed at full throttle with the turbine held still, rpm.</summary>
    public required double StallRpm { get; init; }
    /// <summary>Engine torque that produces that stall speed, Nm.</summary>
    public required double StallTorque { get; init; }
    /// <summary>Torque multiplication at stall.</summary>
    public required double StallTorqueRatio { get; init; }
    /// <summary>Turbine/pump speed ratio where multiplication ends and the stator freewheels.</summary>
    public double CouplingSpeedRatio { get; init; } = 0.86;
    /// <summary>Coupling strength when the wheels drive the engine, relative to normal drive.</summary>
    public double OverrunCapacity { get; init; } = 0.6;
}

/// <summary>A fluid coupling: torque follows the difference of the squared shaft speeds.</summary>
public sealed class TorqueConverter(TorqueConverterSpec spec)
{
    readonly double _capacity = spec.StallTorque / Sq(spec.StallRpm / ToRpm);

    /// <summary>Load on the engine, and torque delivered to the gearbox.</summary>
    public (double Pump, double Turbine) Torques(double engine, double turbine)
    {
        if (engine <= 1) return (0, 0);
        if (turbine > engine)
        {
            double t = _capacity * spec.OverrunCapacity * (turbine * turbine - engine * engine);
            return (-t, -t);
        }
        // A turbine turning backwards is deeper slip than stall, hence the signed square.
        double pump = _capacity * (engine * engine - turbine * Math.Abs(turbine));
        double ratio = 1 + (spec.StallTorqueRatio - 1) * Math.Clamp(1 - turbine / engine / spec.CouplingSpeedRatio, 0, 1);
        return (pump, pump * ratio);
    }
}
