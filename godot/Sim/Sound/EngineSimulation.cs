using static CityDriver.Sim.Sound.Gas;

namespace CityDriver.Sim.Sound;

/// <summary>
/// The sound of an engine, as the by-product of simulating it: gas burns in each cylinder, leaves through
/// the valves, and its pressure waves run through the pipes. The car's own physics decides the speed.
/// <para>Ported from firing-order (https://github.com/Meenic/firing-order, MIT; see LICENSE-firing-order).
/// Only its engines driven from outside are ported: no starter, gearbox or idle control.</para>
/// </summary>
public sealed class EngineSimulation
{
    const double Dt = Rates.Step;

    // The original varies this for diesels and while starting, which are not ported.
    const double Ease = 1;

    sealed class Cylinder(CylinderSpec spec, int header, double trim, Pipe runner)
    {
        public readonly double FireDegrees = spec.FireDegrees;
        public readonly int Bank = spec.Bank, Header = header;
        public readonly double Trim = trim;             // no two cylinders are quite alike
        public readonly Pipe Runner = runner;
        public double Volume, Pressure = Atmosphere, Temperature = 400, Mass, FreshMass;
        public double PushedBack;                       // burnt gas pushed into the intake
        public double Heat, Burnt, BurnStart, BurnDegrees = 50;
        public bool Burning, Fires = true;
        public double ExhaustFlow, LastPhase;
    }

    readonly EngineSoundSpec _spec;
    readonly bool _calibrating;
    readonly Cylinder[] _cylinders;
    readonly ExhaustSystem _exhaust, _hiss;
    readonly BankState[] _banks;
    readonly Biquad[] _block;
    readonly Pipe _duct, _quietDuct;
    Noise _noise;
    OnePole _ductTip, _inletNoise, _quietTip, _hissLoss, _hissTip;
    OnePole _tickFilter = new(5500), _knockFilter = new(700), _mechanicalFilter = new(9000);
    Delay _inletDelay;
    PulseFollower _inletPulse = new();

    readonly double _sweptVolume, _clearance, _crankRadius, _rodLength, _pistonArea;
    readonly double _exhaustArea, _intakeArea, _throttleArea, _plenumVolume;
    readonly double _fullFlow;
    readonly double _exhaustDull = OnePole.CoefficientFor(1200), _exhaustBright = OnePole.CoefficientFor(3200);
    readonly double _inletDull = OnePole.CoefficientFor(1200), _inletBright = OnePole.CoefficientFor(3500);
    readonly double _throttleOpens = OnePole.CoefficientFor(25), _throttleCloses = OnePole.CoefficientFor(11);
    readonly double _exhaustGain = 1, _intakeGain = 1, _mechanicalGain = 1;

    double _speed, _targetSpeed, _glide;                // rad/s, and seconds left to reach the target
    double _angle;
    double _pedal, _plate, _throttle, _idleAir;
    double _plateOpen = 1;                              // eases the throttle open after a restart
    double _lastRpm, _rpmRate;
    bool _ignition = true, _sparkCut, _spark, _overrun;
    double _fuelCut, _coasting, _idleSpark = 1;
    double _plenum = Atmosphere, _exhaustFlow, _heat = 0.4;
    double _loose, _calm = 0.20, _rush, _suction, _hissDepth;
    double _tick, _clunk, _hush = 1, _still = 1;

    /// <summary>How much of the shaped hiss is heard, and its corrections: exhaust left and right, intake.</summary>
    internal double HissBlend, HissLeft, HissRight, HissIntake;

    /// <summary>Set by the microphone: inside the car the hiss stays steady at any load.</summary>
    internal bool InCabin;

    /// <param name="seed">Engines with different seeds differ a little, like two cars of the same model.</param>
    public EngineSimulation(EngineSoundSpec spec, uint seed = 0) : this(spec, seed, false)
    {
        (_exhaustGain, _intakeGain, _mechanicalGain) = Calibrate(spec);
        _speed = _targetSpeed = RadiansPerSecond(spec.Idle);
    }

    EngineSimulation(EngineSoundSpec spec, uint seed, bool calibrating)
    {
        _spec = spec;
        _calibrating = calibrating;
        _noise = new(0x9E3779B9u * (2 * seed + 1));

        int n = spec.Cylinders.Count;
        _sweptVolume = spec.Litres * 1e-3 / n;
        _clearance = _sweptVolume / (spec.Compression - 1);
        double bore = Math.Cbrt(4 * _sweptVolume * spec.BoreStroke / Math.PI);
        _pistonArea = Math.PI * bore * bore / 4;
        _crankRadius = _sweptVolume / _pistonArea / 2;
        _rodLength = _crankRadius * 2 * spec.RodRatio;
        _exhaustArea = 0.120 * _pistonArea * spec.Breathing;
        _intakeArea = 0.155 * _pistonArea * spec.Breathing;
        // Few cylinders share a throttle poorly, as their intake strokes do not overlap, so it must be larger.
        _throttleArea = 0.085 * _pistonArea * n * spec.Breathing * Math.Pow(Math.Max(1.0, 4.0 / n), 0.7);
        _plenumVolume = spec.PlenumLitres * 1e-3;
        _fullFlow = spec.Litres * 1e-3 * 1.1 * spec.Redline / 120 * 0.42;

        const double exhaustSound = 575, exhaustDensity = 0.40, intakeSound = 345, intakeDensity = 1.19;
        double headerArea = Math.PI * spec.HeaderDiameter * spec.HeaderDiameter / 4;
        var headers = new List<Header>();
        var numbers = new Dictionary<int, int>();
        _cylinders = new Cylinder[n];
        for (int i = 0; i < n; i++)
        {
            var c = spec.Cylinders[i];
            double trim = 1 + 0.012 * _noise.Signed();
            var runner = new Pipe(spec.RunnerLength * (1 + 0.008 * _noise.Signed()), 0.28 * _pistonArea * spec.Breathing,
                intakeSound, intakeDensity, 6500, 1.0, 0);
            if (c.Header < 0 || !numbers.TryGetValue(c.Header, out int header))
            {
                header = headers.Count;
                if (c.Header >= 0) numbers[c.Header] = header;
                headers.Add(new(new(c.HeaderLength * (1 + 0.004 * _noise.Signed()), headerArea,
                    exhaustSound * 1.06, exhaustDensity, 14000, 0.985, spec.Rasp), c.Bank));
            }
            double volume = VolumeAt(720 - c.FireDegrees);      // where the first step finds the piston
            _cylinders[i] = new(c, header, trim, runner) { Volume = volume, Mass = Atmosphere * volume / (R * 400) };
        }

        int banks = spec.Cylinders.Max(c => c.Bank) + 1;
        double tipRadius = spec.Exhaust[^1].Diameter / 2;
        var outlets = new Outlet[banks];
        _banks = new BankState[banks];
        for (int b = 0; b < banks; b++)
        {
            // Small length differences keep the two tips from sounding cloned.
            var pipes = spec.Exhaust.Select(p => new Pipe(p.Length * (1 + 0.035 * b / banks), Math.PI * p.Diameter * p.Diameter / 4,
                exhaustSound * 0.95, exhaustDensity, p.LossHz, p.Gain, spec.Rasp)).ToArray();
            double pan = banks == 1 ? 0 : (2.0 * b / (banks - 1) - 1) * 0.55;
            double flight = spec.OutletSpacing > 0 ? 1 + b * spec.OutletSpacing * Rates.Simulation / 343 : 0;
            outlets[b] = new(pipes)
            {
                Tip = new(Math.Clamp(0.18 * exhaustSound / tipRadius, 800, 9000)), Edge = new(1400), Air = new(spec.AirHz),
                Flight = flight, Path = new(flight),
                Left = Math.Cos((pan + 1) * Math.PI / 4), Right = Math.Sin((pan + 1) * Math.PI / 4),
            };
            _banks[b] = new(pipes.Sum(p => p.Length));
        }
        _exhaust = new([.. headers], outlets);
        _hiss = _exhaust.Twin();

        _duct = new(spec.DuctLength, _throttleArea * 1.7, intakeSound, intakeDensity, 7000, 0.97, 0);
        _quietDuct = _duct.Twin();
        _ductTip = _quietTip = _hissTip = new(Math.Clamp(0.18 * intakeSound / Math.Sqrt(_throttleArea * 1.7 / Math.PI), 500, 6000));
        _hissLoss.Coefficient = _duct.LossCoefficient;
        _inletDelay = new(_duct.Length * 2);
        _block = [.. spec.Block.Select((f, i) => Biquad.BandPass(f, i == 0 ? 2.2 : 3.0))];
    }

    /// <summary>
    /// Runs a copy at full load for a moment and measures each source, so that the levels in the spec mean
    /// the same for every engine.
    /// </summary>
    static (double, double, double) Calibrate(EngineSoundSpec spec)
    {
        var level = spec with { ExhaustLevel = 1, IntakeLevel = 1, MechanicalLevel = 1, IntakeHiss = 1 };
        var engine = new EngineSimulation(level, 0, true) { _pedal = 1, _heat = 1 };
        engine._speed = engine._targetSpeed = spec.Redline * 0.7 * 2 * Math.PI / 60;
        double exhaust = 0, intake = 0, mechanical = 0;
        OnePole left = new(35), right = new(35), inlet = new(35);
        int settle = (int)(Rates.Simulation * 0.45), total = (int)(Rates.Simulation * 0.85), count = 0;
        for (int i = 0; i < total; i++)
        {
            engine.Step(out double l, out double r, out double n, out double m);
            l = left.High(l); r = right.High(r); n = inlet.High(n);
            if (i <= settle) continue;
            exhaust += l * l + r * r; intake += n * n; mechanical += m * m; count++;
        }
        double Gain(double power) => 1 / Math.Sqrt(power / count + 1e-12);
        return (Gain(exhaust), Gain(intake), Gain(mechanical));
    }

    static double RadiansPerSecond(double rpm) => rpm * 2 * Math.PI / 60;

    public double Rpm => _speed * 60 / (2 * Math.PI);

    /// <summary>Sets what the car's engine is doing. It stays so until the next call.</summary>
    /// <param name="glide">Seconds to reach the new speed. The time between two calls, or a bit more, hides the steps.</param>
    public void Hold(double rpm, double throttle, bool sparkCut = false, bool ignition = true, double glide = 0)
    {
        _targetSpeed = Math.Max(0.0, rpm) * 2 * Math.PI / 60;
        _glide = glide;
        if (glide <= 0) _speed = _targetSpeed;
        _pedal = Math.Clamp(throttle, 0, 1);
        _sparkCut = sparkCut;
        _ignition = ignition;
    }

    /// <summary>The sound of a gear going in.</summary>
    public void Clunk(double strength = 9) => _clunk = strength;

    /// <summary>Makes a cylinder misfire; it still pumps air.</summary>
    public void SetFiring(int cylinder, bool fires) => _cylinders[cylinder].Fires = fires;

    /// <summary>For comparing with the original.</summary>
    internal double[] Probe() => [_cylinders[0].Pressure, _cylinders[0].Temperature, _plenum,
        _exhaust.Headers[0].Pipe.FarEnd, _exhaust.Outlets[1].Pipes[^1].FarEnd, _rush];
    internal double[] Gains => [_exhaustGain, _intakeGain, _mechanicalGain];

    /// <summary>One step at 96 kHz: the exhaust in stereo, the intake, and the engine block.</summary>
    internal void Step(out double left, out double right, out double intake, out double mechanical)
    {
        Controls();
        double turn = _speed * Dt;
        _angle += turn * (180 / Math.PI);
        if (_angle >= 720) _angle -= 720;

        double gasSpeed = 0.86 + 0.18 * _heat;
        double rasp = 1 - (1 - _spec.TopRasp) * Smooth((Rpm / _spec.Redline - 0.86) / 0.08);
        foreach (var h in _exhaust.Headers) { h.Pipe.Arrive(gasSpeed, rasp); h.Flow = 0; }
        foreach (var o in _exhaust.Outlets) foreach (var p in o.Pipes) p.Arrive(gasSpeed, rasp);
        if (!_calibrating) AdvanceHiss(gasSpeed);

        double knock = 0, runnerFlow = 0;
        foreach (var c in _cylinders) StepCylinder(c, ref knock, ref runnerFlow);
        StepIntake(runnerFlow, out intake);
        StepExhaust(out left, out right);
        if (_glide > 0)
        {
            _speed += (_targetSpeed - _speed) * Math.Min(1.0, Dt / _glide);
            _glide -= Dt;
        }
        StepMechanical(knock, out mechanical);
        if (!_calibrating) _noise.Unit();       // the original's road noise; drawn to keep both in step

        // Coasting with the throttle shut is quiet, and a stopped engine fades out.
        _hush += ((_overrun ? 0.3 : 1) - _hush) * Dt * (_plate > 0.05 ? 30 : 2);
        _still = Math.Clamp(_still + Dt * (_ignition || _speed > 1 ? 10 : -1), 0, 1);
        double level = _hush * _exhaustGain * _spec.ExhaustLevel;
        left *= level; right *= level;
        intake = intake * _intakeGain * _spec.IntakeLevel;
        left *= _still; right *= _still; intake *= _still; mechanical *= _still;
        double hiss = -_hush * _exhaustGain * _spec.ExhaustLevel * _still;
        HissLeft *= hiss; HissRight *= hiss; HissIntake *= _still;
    }

    /// <summary>0 to 1 with soft ends.</summary>
    internal static double Smooth(double x) { x = Math.Clamp(x, 0, 1); return x * x * (3 - 2 * x); }

    void Controls()
    {
        double rpm = Rpm;
        _plate += (_pedal > _plate ? _throttleOpens : _throttleCloses) * (_pedal - _plate);

        // Enough air to idle on.
        double error = Math.Clamp((_spec.Idle - rpm) / _spec.Idle, -1, 1);
        _rpmRate += ((rpm - _lastRpm) / (Dt * _spec.Idle) - _rpmRate) * Dt * 12;
        _lastRpm = rpm;
        _throttle = Math.Clamp(_plate, 0, 1);
        _idleAir = Math.Clamp(0.02 + 0.012 * error - 0.002 * _rpmRate, 0, 0.12);
        _idleSpark = rpm < _spec.Idle * 1.5 && _throttle < 0.05 ? Math.Clamp(1 + 2.5 * error, 0.45, 1.25) : 1;
        _plateOpen = _ignition ? Math.Min(1.0, _plateOpen + Dt / 0.15) : 0;
        _throttle *= _plateOpen; _idleAir *= _plateOpen;

        // Injected engines stop fuelling when you lift off, and ease it back in near idle.
        _overrun = _pedal < 0.02 && _plate < 0.08 && rpm > _spec.Idle * (_overrun ? 1.5 : 2.0);
        _fuelCut = Math.Clamp(_fuelCut + Dt * (_overrun ? 7.0 : _pedal > 0.02 ? -40.0 : -4.0), 0, 1);
        _coasting = _overrun || _fuelCut > 0 ? _coasting + Dt : 0;
        _spark = _ignition && !_sparkCut;
        _heat += (Math.Clamp(_exhaustFlow / _fullFlow, 0, 1) - _heat) * Dt * 1.2;
    }

    // ---- cylinders ---------------------------------------------------------------------

    internal double VolumeAt(double degrees)
    {
        double a = degrees * Math.PI / 180, s = _crankRadius * Math.Sin(a);
        return _clearance + _pistonArea * (_crankRadius + _rodLength - _crankRadius * Math.Cos(a) - Math.Sqrt(_rodLength * _rodLength - s * s));
    }

    /// <summary>How far a valve is open at an angle, 0 to 1.</summary>
    internal static double Opening(double degrees, double opens, double closes)
    {
        double u = (degrees - opens) / (closes - opens);
        if (u <= 0 || u >= 1) return 0;
        double s = Math.Sin(Math.PI * u);
        return s * s * (1.35 - 0.35 * s * s);
    }

    void StepCylinder(Cylinder c, ref double knock, ref double runnerFlow)
    {
        double angle = _angle - c.FireDegrees;                          // 0 = firing, 0 to 720
        if (angle < 0) angle += 720;
        double phase = angle > 360 ? angle - 720 : angle;
        if (c.LastPhase < -75 && phase >= -75) Ignite(c);
        ValveTicks(c, angle);
        c.LastPhase = phase;

        knock += Compress(c, VolumeAt(angle), phase);
        Exhale(c, _exhaustArea * Opening(angle, _spec.ExhaustOpens, _spec.ExhaustCloses));

        c.Runner.Arrive(1.0);
        double flow = 0, area = _intakeArea * Opening(angle, _spec.IntakeOpens, _spec.IntakeCloses);
        if (area > 1e-9)
            Inhale(c, ValveFlow(c.Pressure, c.Temperature, c.Volume, Atmosphere + 2 * c.Runner.NearEnd, 315, c.Runner.Impedance, area, out flow));
        runnerFlow += FinishRunner(c.Runner, flow);
    }

    /// <summary>Once per cycle: decides how much heat this charge will release, and when.</summary>
    void Ignite(Cylinder c)
    {
        const double heatPerKg = 2.55e6;
        double revs = Math.Clamp(Rpm / _spec.Redline, 0, 1);
        double residual = 1 - Math.Clamp(c.FreshMass / Math.Max(c.Mass, 1e-9), 0, 1);
        double vacuum = 1 - Math.Clamp(_plenum / Atmosphere, 0, 1);
        c.Burning = false;

        // Exhaust gas left in the cylinder slows and sometimes kills the burn: a lumpy idle.
        double dilution = Math.Clamp((residual - 0.16) / 0.40, 0, 1);
        double unsteady = 1 - 0.65 * Math.Clamp(_plenum / Atmosphere, 0, 1), luck = Math.Clamp(_noise.Gauss(), -2.5, 2.5);
        double variation = (1 - _loose) * (1 - (1 - _spec.TopVariation) * Smooth((revs - 0.15) / 0.35));
        double efficiency = 1 - 0.45 * dilution + (Math.Max(0.14 * variation, _spec.BurnVariation * unsteady * 1.4) + 0.16 * dilution) * luck;
        // The second draw is the original's traction control, unused here; it keeps both in step.
        bool fire = _spark && !(_noise.Unit() < (dilution - 0.62) * 0.9) && _noise.Unit() >= 0;

        double late = 0;
        if (fire && _fuelCut > 0)
        {
            // For a second after lifting, a few cylinders fire very late, straight into the exhaust.
            double crackle = _spec.Crackle * Math.Max(0.0, 1 - _coasting);
            if (_noise.Unit() < crackle * 0.45 * _fuelCut) { late = 48 + 25 * _noise.Unit(); efficiency *= 0.95; }
            else if (_noise.Unit() < _fuelCut) { _banks[c.Bank].Fuel += c.FreshMass * crackle * 0.6; return; }
        }
        if (!fire || !c.Fires)
        {
            _banks[c.Bank].Fuel += c.FreshMass * (0.25 + _spec.Crackle);
            return;
        }
        c.Heat = c.FreshMass * heatPerKg * Math.Clamp(efficiency, 0.1, 1.25) * c.Trim * _idleSpark;
        double advance = 9 + 17 * revs + 6 * vacuum - 6 * dilution;
        c.BurnStart = -advance + late - 7 * variation * luck;           // a weak burn is also a late one
        c.BurnDegrees = _spec.BurnDegrees * (1 + 0.55 * dilution) * (1 + 0.08 * unsteady * _noise.Gauss());
        c.Burning = true; c.Burnt = 0;
        c.FreshMass *= 0.02;
    }

    static double BurnHeat(Cylinder c, double phase)
    {
        if (!c.Burning || phase < c.BurnStart) return 0;
        double u = (phase - c.BurnStart) / c.BurnDegrees, burnt = 1;
        if (u >= 1) c.Burning = false;
        else burnt = 1 - Math.Exp(-6 * u * u * u);
        double heat = c.Heat * Math.Max(0.0, burnt - c.Burnt);
        c.Burnt = Math.Max(c.Burnt, burnt);
        return heat;
    }

    /// <summary>Compression or expansion, heat released, and heat lost to the walls. Returns the pressure rise.</summary>
    double Compress(Cylinder c, double volume, double phase)
    {
        double before = c.Pressure, r = (volume - c.Volume) / volume;
        c.Pressure *= 1 - Gamma * r + 0.5 * Gamma * (Gamma - 1) * r * r;
        double heat = BurnHeat(c, phase);
        c.Temperature = c.Pressure * volume / (c.Mass * R);
        double transfer = 1500 * _pistonArea * (0.25 + c.Pressure * 4e-7) * (0.4 + _speed * 2.2e-3);
        heat -= transfer * (c.Temperature - 460) * Dt * 2.2 * _spec.WallLoss;
        c.Pressure += (Gamma - 1) * heat / volume;
        if (c.Pressure < 3000) c.Pressure = 3000;
        c.Volume = volume;
        return c.Pressure - before;
    }

    void Exhale(Cylinder c, double area)
    {
        if (area <= 1e-9) { c.ExhaustFlow = 0; return; }
        var h = _exhaust.Headers[c.Header];
        double back = Atmosphere + 2 * h.Pipe.NearEnd + h.Pipe.Impedance * (h.LastFlow - c.ExhaustFlow);
        double mass = ValveFlow(c.Pressure, c.Temperature, c.Volume, back, 850, h.Pipe.Impedance, area, out double flow);
        MoveMass(c, mass, 850, 0);
        double dry = flow;
        flow *= 1 + 0.04 * _rush * _spec.ExhaustHiss * _noise.Signed();         // a turbulent jet at the valve
        if (!_calibrating)
        {
            double burst = Smooth((c.Pressure - back) / Atmosphere);            // keep more of the first rush
            _hiss.Headers[c.Header].Flow += 0.32 * _hissDepth * (1 - 0.36 * burst) * (flow - dry);
        }
        c.ExhaustFlow = flow; h.Flow += flow;
        _exhaustFlow += Math.Max(0.0, mass) * Dt * 6;
    }

    /// <summary>Moves gas out of a cylinder, or in when negative.</summary>
    /// <param name="fresh">Share of the incoming gas that can burn.</param>
    static void MoveMass(Cylinder c, double flow, double incomingTemperature, double fresh)
    {
        double mass = flow * Dt;
        if (mass >= 0)
        {
            double share = Math.Min(0.5, mass / c.Mass);
            c.Pressure -= Gamma * R * c.Temperature * mass / c.Volume;
            c.Mass *= 1 - share; c.FreshMass = Math.Min(c.FreshMass * (1 - share), c.Mass * 0.97);
        }
        else
        {
            c.Pressure -= Gamma * R * incomingTemperature * mass / c.Volume;
            c.Mass -= mass; c.FreshMass -= mass * fresh;
        }
        c.Pressure = Math.Max(c.Pressure, 3000.0);
        c.Temperature = c.Pressure * c.Volume / (c.Mass * R);
    }

    static void Inhale(Cylinder c, double flow)
    {
        if (flow >= 0) { c.PushedBack += flow * Dt * (1 - c.FreshMass / c.Mass); MoveMass(c, flow, 315, 1); return; }
        double burnt = Math.Min(c.PushedBack, -flow * Dt);              // breathes its own exhaust again first
        c.PushedBack -= burnt;
        double share = Math.Max(1e-12, -flow * Dt);
        MoveMass(c, flow, 315 + 250 * burnt / share, 1 - burnt / share);
    }

    double FinishRunner(Pipe runner, double flow)
    {
        if (!_calibrating)
        {
            double draw = Math.Max(0.0, -flow);
            _suction += _cylinders.Length > 4 ? draw * draw * draw : draw;
        }
        double back = _plenum - Atmosphere - runner.FarEnd, push = runner.FarEnd - back;
        if (_spec.RunnerLoss > 0 && push > 0)                           // stops the runners from ringing on
        {
            double z = runner.Impedance, k = 0.595 * _spec.RunnerLoss / (runner.Area * runner.Area);
            back = runner.FarEnd - z * (Math.Sqrt(z * z + 4 * k * push) - z) / (2 * k);
        }
        double result = (runner.FarEnd - back) * runner.Admittance;
        runner.Send(runner.NearEnd + runner.Impedance * flow, back);
        return result;
    }

    // ---- intake ------------------------------------------------------------------------

    void StepIntake(double runnerFlow, out double sound)
    {
        _duct.Arrive(1.0);
        double area = _throttleArea * Math.Min(1.0, 0.0004 + _idleAir + Math.Pow(_throttle, 1.7));
        double plenum = _plenum, above = Atmosphere + 2 * _duct.NearEnd;
        double mass = ValveFlow(plenum, 320, _plenumVolume, above, 310, _duct.Impedance, area, out double flow);
        double upstream = mass >= 0 ? plenum : above;
        _plenum += 1.4 * Dt / _plenumVolume * (runnerFlow * plenum - mass / Math.Max(1e-3, upstream) * R * 312 * upstream);
        if (_speed < 5) _plenum += (Atmosphere - _plenum) * Dt * 3;
        _plenum = Math.Clamp(_plenum, 0.12 * Atmosphere, 6 * Atmosphere);

        _inletNoise.Coefficient = _inletDull + (_inletBright - _inletDull) * _rush;
        double hiss = _inletNoise.Low(_noise.Signed()) * Math.Abs(flow) * _duct.Impedance * 0.05 * _rush * _spec.IntakeHiss;
        double back = -_ductTip.Low(_duct.FarEnd) * 0.96;
        double inside = _calibrating ? 0 : Ease * (1 - _loose);
        sound = _duct.FarEnd + back + hiss * (1 - inside);
        _duct.Send(_duct.NearEnd + _duct.Impedance * flow + hiss * inside, back);
        if (_calibrating) return;

        // The same duct without the hiss tells how much of the sound is hiss.
        _quietDuct.Arrive(1.0);
        ValveFlow(plenum, 320, _plenumVolume, Atmosphere + 2 * _quietDuct.NearEnd, 310, _duct.Impedance, area, out double quietFlow);
        double reflected = -_quietTip.Low(_quietDuct.FarEnd) * 0.96;
        double clean = _quietDuct.FarEnd + reflected;
        _quietDuct.Send(_quietDuct.NearEnd + _duct.Impedance * quietFlow, reflected);

        // Replace it with hiss that swells gently with each cylinder's suction.
        double pulse = _inletPulse.Relative(_suction, 1e-12, 2);
        double draw = Math.Max(0.0, -quietFlow) + 0.32 * Math.Max(0.0, quietFlow);
        double source = _inletNoise.State * draw * _duct.Impedance * 0.05 * _rush * _spec.IntakeHiss;
        double wave = _hissLoss.Low(_inletDelay.Read(_duct.Length)) * _duct.Gain;
        _inletDelay.Write(source * (1 + 0.16 * (pulse - 1)));
        double low = _hissTip.Low(wave);
        double target = 0.33 * (sound - clean) + 0.20 * (wave - low + 0.075 * low);
        HissIntake = _hissDepth * (target - (sound - clean)) * _intakeGain * _spec.IntakeLevel;
    }

    // ---- exhaust -----------------------------------------------------------------------

    void AdvanceHiss(double gasSpeed)
    {
        _suction = 0;
        _hissDepth += (0.32 + 0.68 * Smooth(_throttle / 0.18) - _hissDepth) * Dt * 20;
        bool coast = _pedal < 0.02 && Rpm > 1.45 * _spec.Idle;
        bool active = _ignition && !coast && !_overrun && _coasting == 0;
        HissBlend = Math.Clamp(HissBlend + Dt * (active ? 15 : -200), 0, 1);

        // The hiss travels at the speed of the pressure waves it rides on.
        for (int i = 0; i < _hiss.Headers.Length; i++)
        {
            _hiss.Headers[i].Pipe.Receive(gasSpeed, _exhaust.Headers[i].Pipe.Shift);
            _hiss.Headers[i].Flow = 0;
        }
        for (int i = 0; i < _hiss.Outlets.Length; i++)
        {
            Pipe[] hiss = _hiss.Outlets[i].Pipes, waves = _exhaust.Outlets[i].Pipes;
            for (int j = 0; j < hiss.Length; j++) hiss[j].Receive(gasSpeed, waves[j].Shift);
        }
    }

    /// <param name="Held">Share of the lowest notes that an open pipe end sends back in; faster gas lets more escape.</param>
    /// <param name="Burble">How much the pulses stand out; more at low load.</param>
    /// <param name="Bright">Filter coefficient of the hiss.</param>
    readonly record struct ExhaustTone(double Held, double Burble, double Bright, double Load, double Inside);

    void StepExhaust(out double left, out double right)
    {
        _exhaustFlow -= _exhaustFlow * Dt * 6;
        double pull = Math.Clamp(_exhaustFlow / (_fullFlow / 0.42 * 0.7), 0, 1), load = InCabin ? 1 : pull;
        _loose += (_spec.OpenHeaders * Math.Clamp(2 * pull - 1, 0, 1) - _loose) * Dt / 0.4;
        // Turbulence grows faster than the flow and gets brighter with it. Some is always left.
        const double least = 0.20 + 0.24;
        _calm += (least + (1 - least) * load * load - _calm) * Dt / 0.15;
        _rush = load + Ease * (_calm - load);
        var tone = new ExhaustTone((0.12 - 0.064 * Ease) * (1 - load), 1 + Ease * (1 - load) * (1 - load),
            _exhaustDull + (_exhaustBright - _exhaustDull) * _rush, load, _calibrating ? 0 : Ease * (1 - _loose));
        Propagate(_exhaust, tone, false, out left, out right);
        if (!_calibrating) Propagate(_hiss, tone, true, out HissLeft, out HissRight);
    }

    void Propagate(ExhaustSystem system, in ExhaustTone tone, bool hissOnly, out double left, out double right)
    {
        left = right = 0;
        var headers = system.Headers;
        var outlets = system.Outlets;
        for (int b = 0; b < outlets.Length; b++)                        // headers meet at the collector
        {
            var o = outlets[b];
            var first = o.Pipes[0];
            double sum = first.Admittance * first.NearEnd, total = first.Admittance;
            foreach (var h in headers)
                if (h.Bank == b) { sum += h.Pipe.Admittance * h.Pipe.FarEnd; total += h.Pipe.Admittance; }
            o.Junction = (2 * sum + (hissOnly ? 0 : Afterfire(_banks[b]))) / total;
            o.Incoming = o.Junction - first.NearEnd;
        }
        foreach (var h in headers)
        {
            h.Pipe.Send(h.Pipe.NearEnd + h.Pipe.Impedance * h.Flow, outlets[h.Bank].Junction - h.Pipe.FarEnd);
            h.LastFlow = h.Flow;
        }

        int last = outlets[0].Pipes.Length - 1;
        for (int k = 0; k < last; k++)                                  // from each section to the next
        {
            double average = 0;
            foreach (var o in outlets)
            {
                Pipe p = o.Pipes[k], q = o.Pipes[k + 1];
                o.Junction = 2 * (p.Admittance * p.FarEnd + q.Admittance * q.NearEnd) / (p.Admittance + q.Admittance);
                average += o.Junction;
            }
            average /= outlets.Length;
            double mix = k == _spec.CrossoverAfter ? _spec.CrossoverMix : 0;
            foreach (var o in outlets)
            {
                Pipe p = o.Pipes[k], q = o.Pipes[k + 1];
                double junction = o.Junction + mix * (average - o.Junction);
                p.Send(o.Incoming, junction - p.FarEnd);
                o.Incoming = junction - q.NearEnd;
            }
        }

        for (int b = 0; b < outlets.Length; b++)                        // the tailpipe tips
        {
            var o = outlets[b];
            var p = o.Pipes[last];
            double low = o.Tip.Low(p.FarEnd), back = -low * 0.88;
            double sound = (p.FarEnd - low) * tone.Burble + (0.12 - tone.Held) * _spec.Depth * low;
            if (_spec.IdleEdge > 0)
            {
                double idle = Ease * (1 - Smooth((Rpm / _spec.Idle - 1.2) / 1.8));
                sound += _spec.IdleEdge * idle * (0.22 * sound + o.Edge.High(sound));
            }
            double hiss = hissOnly ? _banks[b].HissCorrection : TipHiss(b, p, back, tone);
            sound += hiss * (1 - tone.Inside);
            p.Send(o.Incoming + hiss * tone.Inside / tone.Burble, back);        // hiss from inside takes on the pipe's sound
            sound = o.Air.Low(sound);
            if (o.Flight > 0) { o.Path.Write(sound); sound = o.Path.Read(o.Flight); }
            left += sound * o.Left; right += sound * o.Right;
        }
    }

    double TipHiss(int bank, Pipe pipe, double back, in ExhaustTone tone)
    {
        var b = _banks[bank];
        double flow = Math.Abs(pipe.FarEnd - back);
        b.Flow += (flow - b.Flow) * Dt * 6;
        double gust = 0.8 * _spec.Puffs * Ease * (1 - tone.Load);
        double puff = 1 - gust + gust * Math.Min(flow / (b.Flow + 1e-9), 4.0);
        b.HissHigh.Coefficient = tone.Bright;
        double hiss = b.HissHigh.Low(_noise.Signed());
        hiss -= b.HissLow.Low(hiss);
        hiss *= flow * puff * 0.022 * _rush * _spec.ExhaustHiss;
        hiss *= 1 - (1 - _spec.IdleHiss) * Ease * (1 - tone.Load);
        if (_calibrating) return hiss;

        // Follow the bank's pulse to where the hiss enters the last pipe.
        double release = 0;
        foreach (var h in _exhaust.Headers) if (h.Bank == bank) release += Math.Max(0.0, h.Pipe.FarEnd);
        b.Travel.Write(release);
        double delay = Math.Max(1.0, (b.Distance - tone.Inside * pipe.Length) / (0.86 + 0.18 * _heat));
        double beat = b.Pulse.Relative(b.Travel.Read(delay), 1e-6, 2.1);
        double outward = Smooth(0.5 + 0.5 * (pipe.FarEnd - back) / (b.Flow + 1e-6));
        double jet = hiss * (0.63 + 0.37 * outward) * (1 + 0.29 * (beat - 1));
        double target = 0.72 * jet + 0.28 * b.Swirl.Low(jet);
        b.HissCorrection = _hissDepth * (hiss - 0.69 * target);
        return hiss;
    }

    /// <summary>Unburnt fuel lighting up in the hot exhaust: the pops and bangs.</summary>
    double Afterfire(BankState b)
    {
        b.Fuel -= b.Fuel * Dt * (1.6 + 40 * _spec.Catalyst);
        if (b.PopLevel < 0.02)
        {
            double unit = _sweptVolume * 1.2, charge = b.Fuel / unit;
            if (charge > 0.15 && _heat > 0.12 && _noise.Unit() < Dt * Math.Min(charge, 6.0) * 7.0 * (0.15 + _spec.Crackle))
            {
                b.PopSize = Math.Min(charge, 4.0) * (0.25 + _noise.Unit()) * unit * 55000;
                b.PopLevel = b.PopTail = 1; b.PopRise = 0; b.PopTime = 0.0010 + 0.0022 * _noise.Unit();
                b.Fuel *= 0.35;
            }
        }
        if (b.PopTail <= 1e-4) return 0;
        b.PopLevel -= b.PopLevel * Dt / b.PopTime;
        b.PopTail -= b.PopTail * Dt / (b.PopTime * 4);
        b.PopRise += (1 - b.PopRise) * Dt / 0.00012;
        // The burning pocket swells, then shrinks as it cools: a crack, not a thud.
        double swell = (b.PopLevel - 0.25 * b.PopTail) * b.PopRise;
        return Math.Clamp(b.PopSize * 1.25 * swell, -0.25, 0.60) * (1 + 0.5 * _noise.Signed()) * Math.Clamp(Rpm / _spec.Idle - 1, 0.3, 1);
    }

    // ---- engine block ------------------------------------------------------------------

    void ValveTicks(Cylinder c, double angle)
    {
        double before = c.LastPhase < 0 ? c.LastPhase + 720 : c.LastPhase;
        double revs = 0.25 + Rpm / _spec.Redline, loud = revs * (1 + 0.2 * revs);
        if (before < _spec.IntakeCloses && angle >= _spec.IntakeCloses) _tick += loud * (0.7 + 0.5 * _noise.Unit());
        if (before < _spec.ExhaustCloses && angle >= _spec.ExhaustCloses && before > 90) _tick += loud * (0.5 + 0.5 * _noise.Unit());
    }

    void StepMechanical(double knock, out double sound)
    {
        knock = _knockFilter.High(knock) * 2.2e-4;
        _clunk -= _clunk * Dt * 420;
        double hit = knock + _tickFilter.Low(_tick * (0.6 + _noise.Signed())) * 2.0 + _clunk * (0.7 + 0.6 * _noise.Signed());
        _tick -= _tick * Dt * 2600;
        double ring = _block[0].Run(hit) * 1.2 + _block[1].Run(hit) + _block[2].Run(hit) * 0.8;
        sound = _mechanicalFilter.Low(ring) * _mechanicalGain * _spec.MechanicalLevel;
    }
}
