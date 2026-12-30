namespace CityDriver.Sim.Sound;

/// <summary>Pressure waves running both ways along a pipe.</summary>
sealed class Pipe
{
    public readonly double Length;      // travel time in samples
    public readonly double Area, Impedance, Admittance, Gain;
    public readonly double LossCoefficient;
    readonly double _steepness;
    Delay _forward, _backward;          // forward runs away from the engine
    OnePole _lossForward, _lossBackward;

    /// <summary>What arrives at the far end, and back at the engine's end.</summary>
    public double FarEnd, NearEnd;

    /// <summary>How much earlier than normal the wave arrives, because loud crests travel faster.</summary>
    public double Shift;

    public Pipe(double length, double area, double soundSpeed, double density, double lossHz, double gain, double steepness)
    {
        Area = area; Impedance = density * soundSpeed / area; Admittance = 1 / Impedance;
        Length = Math.Max(3.0, length / soundSpeed * Rates.Simulation);
        Gain = gain; _steepness = steepness;
        _lossForward = _lossBackward = new OnePole(lossHz);
        LossCoefficient = _lossForward.Coefficient;
        _forward = new(Length * 1.5 + 8); _backward = new(Length * 1.5 + 8);
    }

    Pipe(Pipe other)
    {
        Area = other.Area; Impedance = other.Impedance; Admittance = other.Admittance;
        Length = other.Length; Gain = other.Gain; _steepness = other._steepness;
        LossCoefficient = other.LossCoefficient;
        _lossForward = _lossBackward = new OnePole { Coefficient = LossCoefficient };
        _forward = new(Length * 1.5 + 8); _backward = new(Length * 1.5 + 8);
    }

    /// <summary>A silent pipe of the same shape.</summary>
    public Pipe Twin() => new(this);

    /// <param name="speed">Speed of sound relative to the design value; hot gas is faster.</param>
    public void Arrive(double speed, double rasp = 1)
    {
        double k = Math.Clamp(FarEnd * 8.9e-6 * _steepness * rasp, -0.14, 0.14);
        Shift += 0.25 * (k - Shift);
        Receive(speed, Shift);
    }

    public void Receive(double speed, double shift)
    {
        double d = Length / speed;
        FarEnd = _lossForward.Low(_forward.Read(Math.Max(1.0, d * (1 - shift)))) * Gain;
        NearEnd = _lossBackward.Low(_backward.Read(Math.Max(1.0, d))) * Gain;
    }

    public void Send(double forward, double backward) { _forward.Write(forward); _backward.Write(backward); }
}

static class Gas
{
    public const double Atmosphere = 101325.0;
    public const double R = 287.0;
    public const double Gamma = 1.33;   // average for hot gas

    /// <summary>
    /// Flow through a valve between a volume and the end of a pipe. Solved implicitly, so it is stable
    /// however far the valve opens. Returns the mass flow out of the volume in kg/s.
    /// </summary>
    public static double ValveFlow(double pressure, double temperature, double volume, double pipePressure,
        double pipeTemperature, double impedance, double area, out double pipeFlow)
    {
        if (pipePressure < 0.1 * Atmosphere) pipePressure = 0.1 * Atmosphere;
        double d = pressure - pipePressure;
        bool leaving = d >= 0;
        double upstream = leaving ? pressure : pipePressure, downstream = leaving ? pipePressure : pressure;
        double source = leaving ? temperature : pipeTemperature;
        double density = upstream / (R * source);
        // The gas expands on the way through and takes on the pipe's temperature.
        double expansion = Math.Min(6.0, upstream / downstream) * (leaving ? pipeTemperature / temperature : 1.0);
        double compliance = Gamma * pressure * Rates.Step / volume;
        double z = leaving ? impedance * expansion + compliance : impedance + compliance * expansion;
        double k = 2 * area * area / density;
        double u = 0.5 * (-k * z + Math.Sqrt(k * k * z * z + 4 * k * Math.Abs(d)));
        u = Math.Min(u, 0.67 * area * Math.Sqrt(R * source));           // choked at the speed of sound
        if (!leaving)
        {
            pipeFlow = -u;
            return -u * Math.Max(0.1 * Atmosphere, pipePressure - impedance * u) / (R * pipeTemperature);
        }
        pipeFlow = u * expansion;
        return u * density;
    }
}
