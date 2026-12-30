using static CityDriver.Sim.SimMath;

namespace CityDriver.Sim.Chassis;

public sealed record SuspensionSpec
{
    /// <summary>Natural frequency of the body on its springs, Hz.</summary>
    public required double RideFrequency { get; init; }
    public required double DampingRatio { get; init; }
    /// <summary>Damping in extension relative to compression.</summary>
    public double ReboundRatio { get; init; } = 1;
    /// <summary>Mass of wheel, hub and brake at each corner, kg.</summary>
    public required double UnsprungMass { get; init; }
    public double TyreDampingRatio { get; init; } = 0.05;
}

/// <summary>
/// A sprung body that heaves, rolls and pitches on four corners, each with its own spring, damper,
/// bump stops, wheel mass and tyre spring. Weight transfer, wheel lift and jumps come out of that.
/// Dampers are solved implicitly, so stiff settings stay stable.
/// </summary>
public sealed class QuarterCarChassis : IChassis
{
    const double StopGap = 0.7;        // share of static spring travel before a stop touches
    const double StopDamping = 0.3;    // damping ratio of the rubber stops
    const double CrashTime = 0.35, CrashSink = -0.4; // s, m/s

    sealed class Corner
    {
        public required double X, Y;               // from the sprung centre of gravity
        public required double SpringLoad, TyreLoad, Travel; // at rest
        public required double RestHubHeight, TyreRate, TyreDamper, Clearance, RimRate;
        public required double LiftPerLeft, LiftPerForward;  // hub force per unit of acceleration
        public double Height, Speed, Road, Load;
    }

    readonly SuspensionSpec _spec;
    readonly Corner[] _corners;
    readonly (double X, double Y)[] _bodyCorners;
    readonly double _hub, _body, _bodyHeight, _spring, _damper, _rollInertia, _pitchInertia, _floor, _maxRoll, _maxPitch;
    double _heaveSpeed, _rollSpeed, _pitchSpeed, _sinking;
    bool _settled;

    public double Heave { get; private set; }
    public double Roll { get; private set; }
    public double Pitch { get; private set; }
    public bool Crashed { get; private set; }

    public QuarterCarChassis(SuspensionSpec spec, BodySpec body, IReadOnlyList<Wheel> wheels)
    {
        _spec = spec;
        int n = wheels.Count;
        double m = body.Mass, wheelBase = body.WheelBase, track = (body.FrontTrack + body.RearTrack) / 2;
        double lightest = m * Math.Min(body.CgToFrontAxle, body.CgToRearAxle) / wheelBase / 2;
        if (spec.UnsprungMass > 0.8 * lightest)
            throw new ArgumentException($"Unsprung mass {spec.UnsprungMass} kg leaves too little sprung weight on the lightest corner.");
        _hub = spec.UnsprungMass;
        _body = m - n * _hub;
        // Taking the wheels away moves the centre of gravity of what is left.
        double shift = -_hub * wheels.Sum(w => w.X) / _body;
        _bodyHeight = Math.Max((m * body.CgHeight - _hub * wheels.Sum(w => w.Tyre.Radius)) / _body, 0);
        double w0 = 2 * Math.PI * spec.RideFrequency;
        _spring = _body * w0 * w0 / n;
        _damper = 2 * spec.DampingRatio * _body * w0 / n;
        (_rollInertia, _pitchInertia) = BoxInertia(_body, body.CgToFrontBumper + body.CgToRearBumper, track, 2 * _bodyHeight);
        double frontLoad = _body * Gravity * (body.CgToRearAxle + shift) / wheelBase / 2;
        double rearLoad = _body * Gravity * (body.CgToFrontAxle - shift) / wheelBase / 2;
        _corners = wheels.Select(w =>
        {
            double sprung = w.IsFront ? frontLoad : rearLoad;
            double corner = m * Gravity * (w.IsFront ? body.CgToRearAxle : body.CgToFrontAxle) / wheelBase / 2;
            double rate = corner / w.Tyre.Deflection(corner);
            return new Corner
            {
                X = w.X - shift, Y = w.Y, SpringLoad = sprung, TyreLoad = sprung + _hub * Gravity, Travel = sprung / _spring,
                RestHubHeight = w.Tyre.Radius - corner / rate, TyreRate = rate, TyreDamper = 2 * spec.TyreDampingRatio * Math.Sqrt(rate * _hub),
                Clearance = w.Tyre.SidewallHeight, RimRate = w.Tyre.RimStiffness,
                LiftPerLeft = _hub * w.Tyre.Radius / w.Y,
                LiftPerForward = (w.IsFront ? 1 : -1) * (n / 2.0) * _hub * w.Tyre.Radius / wheelBase,
            };
        }).ToArray();

        _floor = 0.35 * body.CgHeight;
        double front = body.CgToFrontBumper - shift, rear = -body.CgToRearBumper - shift, side = body.Width / 2;
        _bodyCorners = [(front, side), (front, -side), (rear, side), (rear, -side)];
        _maxRoll = 1.05 * Math.Atan(track / 2 / body.CgHeight);
        _maxPitch = 1.05 * Math.Atan(Math.Min(body.CgToFrontAxle, body.CgToRearAxle) / body.CgHeight);
    }

    public double WheelLoad(int i) => _corners[i].Load;
    public double TyreDrop(int i) => Math.Max(0, Drop(_corners[i]));
    public double HubHeight(int i) => _corners[i].RestHubHeight + _corners[i].Height;
    static double Drop(Corner c) => c.TyreLoad / c.TyreRate - (c.Height - c.Road);
    double BodyHeight(Corner c) => Heave + Roll * c.Y + Pitch * c.X;

    public void Update(in ChassisInput input, ReadOnlySpan<double> road, double h)
    {
        if (!_settled) Settle(road);
        double lift = 0, rollTorque = 0, pitchTorque = 0;
        for (int i = 0; i < _corners.Length; i++)
        {
            var c = _corners[i];
            double roadSpeed = (road[i] - c.Road) / h;
            c.Road = road[i];
            double f = StepCorner(c, input, roadSpeed, h);
            lift += f;
            rollTorque += f * c.Y;
            pitchTorque += f * c.X;
        }
        _heaveSpeed += h * (lift - _body * Gravity) / _body;
        _rollSpeed += h * (rollTorque + _body * input.AccelLeft * _bodyHeight) / _rollInertia;
        _pitchSpeed += h * (pitchTorque + _body * input.AccelForward * _bodyHeight + input.PitchTorque) / _pitchInertia;
        Heave += h * _heaveSpeed;
        Roll += h * _rollSpeed;
        Pitch += h * _pitchSpeed;
        foreach (var c in _corners) c.Height += h * c.Speed;
        DetectCrash(h);
    }

    // Moves one wheel and returns the force its suspension puts on the body.
    double StepCorner(Corner c, in ChassisInput input, double roadSpeed, double h)
    {
        double bodySpeed = _heaveSpeed + _rollSpeed * c.Y + _pitchSpeed * c.X;
        double stroke = BodyHeight(c) - c.Height; // positive when extended
        var (bump, bumpRate) = Stop(c, -stroke);
        var (droop, droopRate) = Stop(c, stroke);
        double moving = _body / _corners.Length + _hub;
        double damper = (bodySpeed > c.Speed ? _damper * _spec.ReboundRatio : _damper)
            + 2 * StopDamping * Math.Sqrt((bumpRate + droopRate) * moving);
        double spring = c.SpringLoad - _spring * stroke + bump - droop;

        double tyre = c.TyreLoad - c.TyreRate * (c.Height - c.Road), tyreDamper = c.TyreDamper;
        double onRim = Drop(c) - c.Clearance;
        if (onRim > 0)
        {
            tyre += c.RimRate * onRim;
            tyreDamper += 2 * StopDamping * Math.Sqrt(c.RimRate * moving);
        }

        double hubForce = -spring - _hub * Gravity + c.LiftPerLeft * input.AccelLeft + c.LiftPerForward * input.AccelForward;
        double airborne = (c.Speed + h / _hub * (hubForce + damper * bodySpeed)) / (1 + h * damper / _hub);
        c.Load = 0;
        double speed = airborne;
        if (tyre > 0)
        {
            speed = (c.Speed + h / _hub * (hubForce + tyre + damper * bodySpeed + tyreDamper * roadSpeed))
                / (1 + h * (damper + tyreDamper) / _hub);
            c.Load = tyre - tyreDamper * (speed - roadSpeed);
            // A tyre can only push. If it would pull, it left the road during this step.
            if (c.Load < 0) { c.Load = 0; speed = airborne; }
        }
        c.Speed = speed;
        return spring - damper * (bodySpeed - speed);
    }

    // Rubber stop: stiffens as it is squashed, then carries on at its solid stiffness.
    static (double Force, double Rate) Stop(Corner c, double travel)
    {
        double depth = travel - StopGap * c.Travel;
        if (depth <= 0) return (0, 0);
        double q = 8 * c.SpringLoad / (c.Travel * c.Travel);
        return (depth <= c.Travel ? q * depth * depth : q * c.Travel * (2 * depth - c.Travel), 2 * q * Math.Min(depth, c.Travel));
    }

    // Best-fit plane through the road under the wheels.
    (double Height, double PerX, double PerY) RoadPlane()
    {
        double n = _corners.Length, z = 0, zx = 0, zy = 0, x = 0, x2 = 0, y2 = 0;
        foreach (var c in _corners)
        {
            z += c.Road; zx += c.Road * c.X; zy += c.Road * c.Y;
            x += c.X; x2 += c.X * c.X; y2 += c.Y * c.Y;
        }
        double det = n * x2 - x * x;
        return ((z * x2 - x * zx) / det, (n * zx - x * z) / det, zy / y2);
    }

    void Settle(ReadOnlySpan<double> road)
    {
        double lifted = Heave;
        for (int i = 0; i < _corners.Length; i++) _corners[i].Road = road[i];
        (Heave, Pitch, Roll) = RoadPlane();
        Heave += lifted;
        foreach (var c in _corners) { c.Height = c.Road + lifted; c.Speed = 0; }
        _settled = true;
    }

    void DetectCrash(double h)
    {
        var (g0, gx, gy) = RoadPlane();
        double sinRoll = Math.Sin(Roll), sinPitch = Math.Sin(Pitch);
        double drop = (_bodyHeight - _floor) * Math.Cos(Roll) * Math.Cos(Pitch);
        double lowest = double.PositiveInfinity, sink = 0;
        foreach (var (x, y) in _bodyCorners)
        {
            double height = _bodyHeight + Heave + sinRoll * y + sinPitch * x - drop - (g0 + gx * x + gy * y);
            if (height < lowest) { lowest = height; sink = _heaveSpeed + _rollSpeed * y + _pitchSpeed * x; }
        }
        _sinking = lowest < 0 && sink < CrashSink ? _sinking + h : 0;
        bool tipped = _corners.Any(c => c.Load > 0) && (Math.Abs(Roll) > _maxRoll || Math.Abs(Pitch) > _maxPitch);
        if (tipped || _sinking > CrashTime) Crashed = true;
    }

    public void Lift(double height)
    {
        Heave += height;
        if (_settled) foreach (var c in _corners) c.Height += height;
    }

    public void Reset()
    {
        Heave = Roll = Pitch = _heaveSpeed = _rollSpeed = _pitchSpeed = _sinking = 0;
        Crashed = _settled = false;
        foreach (var c in _corners) c.Height = c.Speed = c.Road = c.Load = 0;
    }
}
