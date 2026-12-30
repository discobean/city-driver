namespace CityDriver.Sim.Tyres;

/// <summary>
/// Grip against slip for a tread of bristles under parabolic pressure. The front of the patch grips
/// and the rear slides; the peak, the fall-off and the loss of self-centring all come from that split.
/// Input 1 is the slip that gives peak force.
/// </summary>
public sealed class BrushCurve
{
    readonly double _sliding, _localSliding, _peakAt, _peak;

    /// <summary>Slope at zero slip, in the curve's own units.</summary>
    public double InitialSlope => 3 * _peakAt / _peak;

    public BrushCurve(double slidingRatio)
    {
        _sliding = Math.Clamp(slidingRatio, 0.2, 0.95);
        // Find the local friction that makes the whole patch slide at the requested ratio of the peak.
        double lo = 0, hi = 1;
        for (int i = 0; i < 60; i++)
        {
            double mid = (lo + hi) / 2;
            if (mid / Peak(mid).Force < _sliding) lo = mid; else hi = mid;
        }
        _localSliding = (lo + hi) / 2;
        (_peakAt, _peak) = Peak(_localSliding);
    }

    static (double At, double Force) Peak(double k)
    {
        double a = 9 - 6 * k, b = -12 + 6 * k, y = (-b - Math.Sqrt(b * b - 12 * a)) / (2 * a), x = 1 - y;
        return (y, 3 * y * x * x + k * (3 * y * y - 2 * y * y * y));
    }

    /// <summary>Force as a share of the peak, and the remaining share of the self-centring lever arm.</summary>
    public (double Force, double Trail) At(double slip)
    {
        double y = Math.Min(1, Math.Max(0, slip) * _peakAt);
        if (y >= 1) return (_sliding, 0);
        double x = 1 - y, x3 = x * x * x;
        double raw = 3 * y * x * x + _localSliding * (3 * y * y - 2 * y * y * y);
        if (raw <= 0) return (0, 1);
        double moment = 2 * y * x3 + _localSliding * (0.5 - 2 * x3 + 1.5 * x3 * x);
        return (raw / _peak, 6 * (moment / raw - 0.5));
    }
}
