using static CityDriver.Sim.SimMath;

namespace CityDriver.Sim.Powerplant;

public sealed record CombustionEngineSpec
{
    public required double PeakTorque { get; init; }
    public required double PeakTorqueRpm { get; init; }
    public required double PeakPowerKw { get; init; }
    public required double PeakPowerRpm { get; init; }
    public required double IdleRpm { get; init; }
    public required double RedlineRpm { get; init; }
    /// <summary>Closed-throttle pumping and friction torque, Nm per 1000 rpm.</summary>
    public required double EngineBraking { get; init; }
    /// <summary>Crank and flywheel inertia, kg m^2.</summary>
    public required double Inertia { get; init; }
    /// <summary>How far revs fall before the limiter restores fuel, rpm.</summary>
    public double LimiterHysteresis { get; init; } = 250;
    public double StarterTorque { get; init; } = 190;
    /// <summary>Furthest the idle controller can open the throttle by itself.</summary>
    public double MaxIdleThrottle { get; init; } = 0.4;
}

/// <summary>A petrol engine: torque curve, idle control, fuel-cut limiter, starter and stalling.</summary>
public sealed class CombustionEngine(CombustionEngineSpec spec) : IPowerplant
{
    const double StallFraction = 0.45, CatchFraction = 0.55; // of idle speed
    const double MaxCrankTime = 0.5, UnfiredDragShare = 0.4;
    // Idle controller: throttle per relative speed error, its build-up per second, and the speed
    // (relative to idle) above which it stops adapting.
    const double IdleGain = 1.5, IdleIntegral = 3, IdleRange = 1.3;
    readonly TorqueCurve _curve = new(spec);
    readonly double _idle = spec.IdleRpm / ToRpm;
    double _starter, _idleThrottle = UnloadedIdle(spec);
    bool _cut;

    public double Omega { get; private set; } = spec.IdleRpm / ToRpm;
    public double Torque { get; private set; }
    public double Inertia => spec.Inertia;
    public double IdleRpm => spec.IdleRpm;
    public double RedlineRpm => spec.RedlineRpm;
    public double Throttle { get; private set; }
    public bool Limiting => _cut;
    public bool Running { get; private set; } = true;

    public void Start()
    {
        if (!Running && _starter <= 0) _starter = MaxCrankTime;
    }

    public void Update(double throttle, double h)
    {
        Throttle = throttle;
        double rpm = Omega * ToRpm;
        if (rpm >= spec.RedlineRpm) _cut = true;
        else if (rpm < spec.RedlineRpm - spec.LimiterHysteresis) _cut = false;

        if (Running)
        {
            double open = _cut ? 0 : Math.Max(throttle, IdleThrottle(throttle, h));
            Torque = open * _curve.At(rpm) - spec.EngineBraking * (1 - open) * (rpm / 1000);
            return;
        }
        Torque = -spec.EngineBraking * (rpm / 1000) * UnfiredDragShare;
        if (_starter > 0)
        {
            Torque += spec.StarterTorque * Math.Min(1, _starter / h);
            _starter = Math.Max(0, _starter - h);
        }
    }

    // Holds idle the way an engine computer does: by opening the throttle a little when revs sag. It
    // has limited reach, so a heavy enough load still drags the engine down and stalls it.
    double IdleThrottle(double pedal, double h)
    {
        double error = 1 - Omega / _idle;
        double open = Math.Clamp(_idleThrottle + IdleGain * error, 0, spec.MaxIdleThrottle);
        if (pedal <= open && Omega < _idle * IdleRange)
            _idleThrottle = Math.Clamp(_idleThrottle + IdleIntegral * error * h, 0, spec.MaxIdleThrottle);
        return open;
    }

    static double UnloadedIdle(CombustionEngineSpec s)
    {
        double drag = s.EngineBraking * s.IdleRpm / 1000;
        return drag / (new TorqueCurve(s).At(s.IdleRpm) + drag);
    }

    public void Spin(double loadTorque, double h)
    {
        Omega = Math.Max(0, Omega + h * (Torque - loadTorque) / Inertia);
        CheckFiring();
    }

    public void LockTo(double omega)
    {
        Omega = omega;
        CheckFiring();
    }

    void CheckFiring()
    {
        if (Running) Running = Omega >= _idle * StallFraction;
        else if (Omega >= _idle * CatchFraction) { Running = true; _starter = 0; }
    }

    public void Reset()
    {
        Omega = _idle;
        Torque = Throttle = _starter = 0;
        _idleThrottle = UnloadedIdle(spec);
        _cut = false;
        Running = true;
    }
}
