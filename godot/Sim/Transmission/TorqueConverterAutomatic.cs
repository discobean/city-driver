using CityDriver.Sim.Powerplant;
using static CityDriver.Sim.SimMath;

namespace CityDriver.Sim.Transmission;

public sealed record AutomaticSpec
{
    public required double[] GearRatios { get; init; }
    public required double ReverseRatio { get; init; }
    public required double FinalDrive { get; init; }
    public required TorqueConverterSpec Converter { get; init; }
    public required double UpshiftRpm { get; init; }
    public required double DownshiftRpm { get; init; }
    /// <summary>Share of torque that survives the gears.</summary>
    public double Efficiency { get; init; } = 0.9;
    /// <summary>The lock-up clutch stays open below this speed (m/s) and this gear.</summary>
    public double LockupSpeed { get; init; } = 5;
    public int LockupMinGear { get; init; } = 2;
    /// <summary>Most torque the lock-up clutch can hold, Nm.</summary>
    public required double LockupTorque { get; init; }
}

/// <summary>
/// A conventional automatic: R/N/D selector, planetary gears, torque converter and lock-up clutch.
/// The selector only changes direction at a standstill. On the move it limits the top gear.
/// </summary>
public sealed class TorqueConverterAutomatic(AutomaticSpec spec) : ITransmission
{
    const double ShiftTime = 0.4, TorqueDipTime = 0.3, LockupTime = 0.3, LockupSpeedRatio = 0.92, StandstillSpeed = 0.8;
    enum Range { Reverse, Neutral, Drive }

    readonly TorqueConverter _converter = new(spec.Converter);
    Range _range = Range.Drive;
    int _gear, _topGear = spec.GearRatios.Length - 1;
    double _shift, _lockup;
    bool _upHeld, _downHeld;

    public int Gear => _range switch { Range.Reverse => -1, Range.Neutral => 0, _ => _gear + 1 };
    public string GearLabel => _range switch { Range.Reverse => "R", Range.Neutral => "N", _ => $"D{_gear + 1}" };
    double Ratio => spec.FinalDrive * _range switch
    {
        Range.Reverse => -spec.ReverseRatio,
        Range.Neutral => 0,
        _ => spec.GearRatios[_gear],
    };

    public void Update(in Controls c, in GearboxSensors s, double dt)
    {
        bool up = c.ShiftUp && !_upHeld, down = c.ShiftDown && !_downHeld;
        _upHeld = c.ShiftUp;
        _downHeld = c.ShiftDown;
        if (s.Speed < StandstillSpeed)
        {
            if (_range == Range.Drive) _gear = 0;
            if (up) Select(+1);
            else if (down) Select(-1);
        }
        else if (_range == Range.Drive)
        {
            if (down) _topGear = Math.Max(0, _topGear - 1);
            else if (up) _topGear = Math.Min(spec.GearRatios.Length - 1, _topGear + 1);
        }

        _shift -= dt;
        if (_range == Range.Drive && _shift <= 0)
        {
            double rpm = Math.Abs(s.ForwardSpeed) / s.WheelRadius * Math.Abs(Ratio) * ToRpm;
            if (rpm > spec.UpshiftRpm && s.ForwardSpeed > 0.5 && _gear < _topGear) { _gear++; _shift = ShiftTime; }
            else if ((rpm < spec.DownshiftRpm || _gear > _topGear) && _gear > 0) { _gear--; _shift = ShiftTime; }
        }

        double speedRatio = s.EngineOmega > 1 ? s.CarrierOmega * Ratio / s.EngineOmega : 0;
        bool driving = c.Throttle > 0.05 && c.Brake < 0.02 && c.Handbrake == 0;
        bool wantLock = driving && _range == Range.Drive && _gear >= spec.LockupMinGear - 1
            && Math.Abs(s.ForwardSpeed) > spec.LockupSpeed && speedRatio > LockupSpeedRatio && _shift <= 0;
        _lockup = Math.Clamp(_lockup + (wantLock ? dt : -dt) / LockupTime, 0, 1);
    }

    void Select(int step)
    {
        var next = (Range)Math.Clamp((int)_range + step, 0, 2);
        if (next != _range) { _range = next; _gear = 0; }
        if (_range == Range.Drive) _topGear = spec.GearRatios.Length - 1;
    }

    public void Transmit(IPowerplant engine, IOutputShaft output, double h)
    {
        double ratio = Ratio;
        if (_range == Range.Neutral)
        {
            // The turbine is attached to nothing and simply follows the pump.
            engine.Spin(0, h);
            output.Solve(0, 0);
            return;
        }
        var (pump, turbine) = _converter.Torques(engine.Omega, output.Omega * ratio);
        turbine *= _shift > 0 ? Math.Clamp(1 - _shift / TorqueDipTime, 0.5, 1) : 1;

        // Speed difference across the lock-up clutch at the end of the step, if it carries this torque.
        double Slip(double clutch)
        {
            double torque = turbine + clutch;
            // Gear losses are paid by whichever side is driving.
            double shaft = torque * ratio * (torque > 0 ? spec.Efficiency : 1 / spec.Efficiency);
            return engine.Omega + h * (engine.Torque - pump - clutch) / engine.Inertia - ratio * output.Solve(shaft, 0);
        }

        double held = HoldingTorque(Slip, _shift > 0 ? 0 : _lockup * spec.LockupTorque);
        engine.Spin(pump + held, h);
    }

    // Dry friction: the torque that stops the clutch slipping, or all it can carry if that is not enough.
    // The final call to slip leaves the output shaft solved with the returned torque.
    static double HoldingTorque(Func<double, double> slip, double limit)
    {
        double lo = -limit, hi = limit, slipHi = slip(hi);
        if (limit <= 0 || slipHi >= 0) return hi;
        double slipLo = slip(lo);
        if (slipLo <= 0) return lo;
        double torque = 0;
        for (int i = 0; i < 40; i++)
        {
            // Straight-line estimate, with a midpoint every third try so it always converges.
            torque = i % 3 == 2 ? (lo + hi) / 2 : lo + (hi - lo) * slipLo / (slipLo - slipHi);
            double s = slip(torque);
            if (Math.Abs(s) < 1e-9) break;
            if (s > 0) { lo = torque; slipLo = s; } else { hi = torque; slipHi = s; }
        }
        return torque;
    }

    public void Reset()
    {
        _range = Range.Drive;
        _gear = 0;
        _topGear = spec.GearRatios.Length - 1;
        _shift = _lockup = 0;
        _upHeld = _downHeld = false;
    }
}
