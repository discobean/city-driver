namespace CityDriver.Sim.Sound;

/// <summary>Sample rates. The engine is simulated at twice the output rate.</summary>
static class Rates
{
    public const int Output = 48000;
    public const double Simulation = Output * 2.0;
    public const double Step = 1.0 / Simulation;
}

/// <summary>Repeatable random numbers (xorshift). The same seed always gives the same engine.</summary>
struct Noise(uint seed)
{
    uint _state = seed;

    /// <summary>0 to 1.</summary>
    public double Unit()
    {
        _state ^= _state << 13; _state ^= _state >> 17; _state ^= _state << 5;
        return _state * (1.0 / 4294967296.0);
    }

    /// <summary>-1 to 1.</summary>
    public double Signed() => Unit() * 2.0 - 1.0;

    /// <summary>Roughly a normal distribution.</summary>
    public double Gauss() => (Unit() + Unit() + Unit() + Unit() - 2.0) * 1.732;
}

/// <summary>A 6 dB per octave filter, read as its low or its high part.</summary>
struct OnePole
{
    public double Coefficient, State;

    public OnePole(double cutoff, double rate = Rates.Simulation) => Coefficient = CoefficientFor(cutoff, rate);

    public static double CoefficientFor(double cutoff, double rate = Rates.Simulation) =>
        1.0 - Math.Exp(-2 * Math.PI * cutoff / rate);

    public double Low(double x) { State += Coefficient * (x - State); return State; }
    public double High(double x) { State += Coefficient * (x - State); return x - State; }
}

struct Biquad
{
    double _b0, _b1, _b2, _a1, _a2, _z1, _z2;

    public static Biquad BandPass(double frequency, double q, double rate = Rates.Simulation)
    {
        double w = 2 * Math.PI * frequency / rate, alpha = Math.Sin(w) / (2 * q), a0 = 1 + alpha;
        return new() { _b0 = alpha / a0, _b2 = -(alpha / a0), _a1 = -2 * Math.Cos(w) / a0, _a2 = (1 - alpha) / a0 };
    }

    public static Biquad LowPass(double frequency, double q, double rate = Rates.Simulation)
    {
        double w = 2 * Math.PI * frequency / rate, alpha = Math.Sin(w) / (2 * q), a0 = 1 + alpha, c = Math.Cos(w);
        double b1 = (1 - c) / a0;
        return new() { _b0 = b1 / 2, _b1 = b1, _b2 = b1 / 2, _a1 = -2 * c / a0, _a2 = (1 - alpha) / a0 };
    }

    public double Run(double x)
    {
        double y = _b0 * x + _z1;
        _z1 = _b1 * x - _a1 * y + _z2;
        _z2 = _b2 * x - _a2 * y;
        return y;
    }
}

/// <summary>A delay line that can be read between samples.</summary>
struct Delay
{
    readonly float[] _buffer;
    int _write;

    public Delay(double maxSamples)
    {
        int n = 16;
        while (n < (int)maxSamples + 8) n <<= 1;
        _buffer = new float[n];
    }

    public void Write(double x)
    {
        var b = _buffer;
        b[_write & (b.Length - 1)] = (float)x;
        _write++;
    }

    /// <summary>Reads what was written <paramref name="delay"/> samples ago; at least 1.</summary>
    public readonly double Read(double delay)
    {
        var b = _buffer;
        int whole = (int)delay, mask = b.Length - 1;
        double f = delay - whole;
        return b[(_write - whole) & mask] * (1 - f) + b[(_write - whole - 1) & mask] * f;
    }
}
