namespace CityDriver.Sim.Sound;

public enum MicrophonePosition { Outside, EngineBay, Cabin }

/// <summary>Turns the engine's separate sounds into 48 kHz stereo, as heard from one place.</summary>
public sealed class Microphone
{
    const int Taps = 47, Channels = 7;      // exhaust left and right, intake, block, then the three hiss corrections

    public MicrophonePosition Position { get; set; }
    public double Volume { get; set; } = 0.8;
    /// <summary>A recorder's level control. 0 = off: idle is as quiet next to full throttle as it really is.</summary>
    public double LevelControl { get; set; } = 1;

    readonly double[] _halfBand = new double[Taps];
    readonly double[] _history = new double[Channels * Taps];
    int _position;
    readonly Space _scene = new(), _hissScene = new();
    readonly Biquad[] _wall = Pair(620), _exhaust = Pair(1500), _hissWall = Pair(620), _hissExhaust = Pair(1500);
    Biquad _intake = LowPass(1500), _block = LowPass(1400), _hissIntake = LowPass(1500);
    double _envelope, _gain = 0.3;

    static Biquad LowPass(double hz) => Biquad.LowPass(hz, 0.6, Rates.Output);
    static Biquad[] Pair(double hz) => [LowPass(hz), LowPass(hz)];

    public Microphone()
    {
        // A low-pass that takes the 96 kHz simulation down to 48 kHz.
        double sum = 0;
        for (int i = 0; i < Taps; i++)
        {
            double x = i - (Taps - 1) / 2.0;
            double h = x == 0 ? 0.46 : Math.Sin(Math.PI * 0.46 * x) / (Math.PI * x);
            h *= 0.42 - 0.5 * Math.Cos(2 * Math.PI * i / (Taps - 1)) + 0.08 * Math.Cos(4 * Math.PI * i / (Taps - 1));
            _halfBand[i] = h; sum += h;
        }
        for (int i = 0; i < Taps; i++) _halfBand[i] /= sum;
    }

    /// <summary>Fills a buffer of interleaved left and right samples. Allocates nothing.</summary>
    public void Render(EngineSimulation engine, Span<float> stereo)
    {
        var position = Position;
        double power = -0.55 * LevelControl;
        double wet = position switch { MicrophonePosition.Outside => 0.16, MicrophonePosition.EngineBay => 0.10, _ => 0.05 };
        engine.InCabin = position == MicrophonePosition.Cabin;
        Span<double> s = stackalloc double[Channels];
        for (int n = 0; n + 1 < stereo.Length; n += 2)
        {
            Record(engine); Record(engine);
            Downsample(s);

            double left, right, hissLeft, hissRight, inlet;
            if (position == MicrophonePosition.Outside)
            {
                left = s[0] + 0.55 * s[2] + 0.8 * s[3]; right = s[1] + 0.55 * s[2] + 0.8 * s[3];
                hissLeft = s[4]; hissRight = s[5]; inlet = 0.55 * s[6];
            }
            else if (position == MicrophonePosition.EngineBay)
            {
                double near = 1.5 * s[2] + 2.6 * s[3];
                left = 0.45 * _exhaust[0].Run(s[0]) + near; right = 0.45 * _exhaust[1].Run(s[1]) + near;
                hissLeft = 0.45 * _hissExhaust[0].Run(s[4]); hissRight = 0.45 * _hissExhaust[1].Run(s[5]); inlet = 1.5 * s[6];
            }
            else
            {
                double near = 1.2 * _intake.Run(s[2]) + 1.2 * _block.Run(s[3]) + 0.10 * s[2];
                left = _wall[0].Run(s[0]) * 0.85 + 0.05 * s[0] + near; right = _wall[1].Run(s[1]) * 0.85 + 0.05 * s[1] + near;
                hissLeft = 0.85 * _hissWall[0].Run(s[4]) + 0.05 * s[4]; hissRight = 0.85 * _hissWall[1].Run(s[5]) + 0.05 * s[5];
                inlet = 1.2 * _hissIntake.Run(s[6]) + 0.1 * s[6];
            }
            _scene.Run(ref left, ref right, position, wet);

            // Level control: idle stays audible and full throttle does not clip.
            double loudness = 0.5 * (left * left + right * right);
            _envelope += (loudness > _envelope ? 0.0009 : 0.00010) * (loudness - _envelope);
            double wanted = Math.Pow((Math.Sqrt(_envelope) + 1e-4) / 0.9, power) * 0.24;
            _gain += 0.002 * (Math.Min(wanted, 1.6) - _gain);
            double level = _gain * Volume * 1.15;

            // The hiss goes through the same room, but does not change the level.
            hissLeft += inlet; hissRight += inlet;
            _hissScene.Run(ref hissLeft, ref hissRight, position, wet);
            double hiss = level * EngineSimulation.Smooth(engine.HissBlend);
            stereo[n] = (float)Limit(left * level + hissLeft * hiss);
            stereo[n + 1] = (float)Limit(right * level + hissRight * hiss);
        }
    }

    void Record(EngineSimulation engine)
    {
        var h = _history;
        int p = _position;
        engine.Step(out h[p], out h[Taps + p], out h[2 * Taps + p], out h[3 * Taps + p]);
        h[4 * Taps + p] = engine.HissLeft; h[5 * Taps + p] = engine.HissRight; h[6 * Taps + p] = engine.HissIntake;
        _position = (p + 1) % Taps;
    }

    void Downsample(Span<double> result)
    {
        int older = Taps - _position;       // the ring buffer starts at its oldest sample
        for (int c = 0; c < Channels; c++)
        {
            var h = _history.AsSpan(c * Taps, Taps);
            double sum = 0;
            for (int i = 0; i < older; i++) sum += _halfBand[i] * h[_position + i];
            for (int i = older; i < Taps; i++) sum += _halfBand[i] * h[i - older];
            result[c] = sum;
        }
    }

    /// <summary>Clean to 0.6, then rounds off.</summary>
    static double Limit(double x)
    {
        double a = Math.Abs(x);
        if (a <= 0.6) return x;
        double y = 0.6 + 0.38 * Math.Tanh((a - 0.6) / 0.38);
        return x < 0 ? -y : y;
    }

    /// <summary>A reflection off the ground and a small diffuse space.</summary>
    sealed class Space
    {
        static readonly double[] Lengths = [0.0297 * Rates.Output, 0.0371 * Rates.Output, 0.0411 * Rates.Output, 0.0437 * Rates.Output];
        readonly Delay[] _echo = [.. Lengths.Select(l => new Delay(l))], _ground = [new(400), new(400)];
        readonly OnePole[] _damping = [.. Lengths.Select(_ => new OnePole(2600, Rates.Output))];
        readonly OnePole[] _offset = [new(30, Rates.Output), new(30, Rates.Output)];
        readonly Biquad[] _boom = [Biquad.BandPass(95, 0.9, Rates.Output), Biquad.BandPass(95, 0.9, Rates.Output)];

        public void Run(ref double left, ref double right, MicrophonePosition position, double wet)
        {
            if (position == MicrophonePosition.Cabin) { left += 0.9 * _boom[0].Run(left); right += 0.9 * _boom[1].Run(right); }
            _ground[0].Write(left); _ground[1].Write(right);
            if (position == MicrophonePosition.Outside) { left += 0.30 * _ground[0].Read(173); right += 0.30 * _ground[1].Read(191); }
            double Echo(int i) => _damping[i].Low(_echo[i].Read(Lengths[i])) * 0.80;
            double a = Echo(0), b = Echo(1), c = Echo(2), d = Echo(3), sum = a + b + c + d;
            _echo[0].Write(left * 0.5 + a - 0.5 * sum); _echo[1].Write(right * 0.5 + b - 0.5 * sum);
            _echo[2].Write(left * 0.5 + c - 0.5 * sum); _echo[3].Write(right * 0.5 + d - 0.5 * sum);
            left += wet * (a + c - d) * 1.4; right += wet * (b + d - c) * 1.4;
            left = _offset[0].High(left); right = _offset[1].High(right);
        }
    }
}
