using CityDriver.Sim.Transmission;

namespace CityDriver.Sim.Driveline;

/// <summary>Connects the gearbox output shaft to whichever wheels are driven.</summary>
public interface IDriveline : IOutputShaft
{
    bool Drives(Wheel wheel);
    /// <summary>Called each substep once the tyre forces and brake torques are known.</summary>
    void Begin(double h);
    /// <summary>Writes the last solution back to the wheels.</summary>
    void Commit();
}

/// <summary>Rear- or front-wheel drive: one axle with one differential.</summary>
public sealed class SingleAxleDriveline(Wheel left, Wheel right, DifferentialSpec spec) : IDriveline
{
    readonly LimitedSlipDifferential _differential = new(spec);
    AxleState _state;
    double _h, _left, _right;

    public double Omega => (left.Omega + right.Omega) / 2;
    public bool Drives(Wheel wheel) => wheel == left || wheel == right;

    public void Begin(double h)
    {
        _h = h;
        _state = new(left.Omega, right.Omega, left.Tyre.Inertia, right.Tyre.Inertia,
            left.Contact.RollingTorque, right.Contact.RollingTorque, left.FrictionTorque, right.FrictionTorque);
    }

    public double Solve(double torque, double reflectedInertia)
    {
        (_left, _right) = _differential.Solve(_state, torque, reflectedInertia, _h);
        return (_left + _right) / 2;
    }

    public void Commit()
    {
        left.Omega = _left;
        right.Omega = _right;
    }
}
