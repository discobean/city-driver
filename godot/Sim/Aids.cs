namespace CityDriver.Sim;

/// <summary>Which electronic aids the real car has.</summary>
public sealed record AidsSpec
{
    public bool Abs { get; init; }
    public bool TractionControl { get; init; }
}

/// <summary>
/// Anti-lock brakes and traction control. Like the real ones they watch how fast each wheel turns against the car's
/// speed, let go of a brake that is about to lock its wheel, and ease the throttle when a wheel spins. Nothing else:
/// they never steer, or brake for the driver.
/// </summary>
public sealed class Aids(AidsSpec spec, int wheels)
{
    const double Locking = -0.11, Spinning = 0.15;          // slip ratio, a little past the best grip
    const double Release = 14, Reapply = 5;                 // of full brake pressure, per second
    const double Ease = 6, Restore = 3, LeastThrottle = 0.05;
    const double AbsSpeed = 2;                              // m/s; below it a wheel may lock, or the car would never stop

    readonly double[] _pressure = [.. Enumerable.Repeat(1.0, wheels)];

    public AidsSpec Spec => spec;
    /// <summary>The driver's switch.</summary>
    public bool On { get; set; }
    public bool AbsWorking { get; private set; }
    public bool TractionWorking => Throttle < 0.95;
    /// <summary>Share of the driver's throttle that is let through.</summary>
    public double Throttle { get; private set; } = 1;
    /// <summary>Share of the pedal's pressure that each wheel's brake gets.</summary>
    public double Pressure(Wheel w) => _pressure[w.Index];

    public void Update(in Controls controls, double speed, IReadOnlyList<Wheel> wheels, double h)
    {
        bool abs = On && spec.Abs && controls.Brake > 0 && speed > AbsSpeed;
        AbsWorking = false;
        double spin = 0;
        foreach (var w in wheels)
        {
            double slip = w.Contact.Load > 0 ? w.Contact.SlipRatio : 0;
            ref double p = ref _pressure[w.Index];
            p = !abs ? 1 : Math.Clamp(p + (slip < Locking ? -Release : Reapply) * h, 0, 1);
            AbsWorking |= p < 0.95;
            spin = Math.Max(spin, slip);
        }
        bool easing = On && spec.TractionControl && spin > Spinning;
        Throttle = !(On && spec.TractionControl) ? 1 : Math.Clamp(Throttle + (easing ? -Ease * Math.Min((spin - Spinning) / Spinning, 1) : Restore) * h, LeastThrottle, 1);
    }

    public void Reset()
    {
        Array.Fill(_pressure, 1);
        Throttle = 1;
        AbsWorking = false;
    }
}
