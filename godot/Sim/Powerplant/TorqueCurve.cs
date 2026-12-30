namespace CityDriver.Sim.Powerplant;

/// <summary>
/// Full-throttle torque against rpm, fitted through the figures on a spec sheet: peak torque
/// and peak power, each with its rpm. The fit is monotone between points, so it cannot overshoot.
/// </summary>
public sealed class TorqueCurve
{
    const double RadPerRpm = Math.PI / 30, Step = 160;
    const double IdleFraction = 0.45, RedlinePowerFraction = 0.88;
    readonly List<(double Rpm, double Torque)> _points = [];

    public TorqueCurve(CombustionEngineSpec s)
    {
        double rT = Math.Clamp(s.PeakTorqueRpm, s.IdleRpm + 300, 7000);
        double rP = Math.Max(rT + 300, s.PeakPowerRpm);
        double rRed = Math.Max(rP + 300, s.RedlineRpm);
        double watts = s.PeakPowerKw * 1000;
        double fP = Math.Clamp(watts / (rP * RadPerRpm) / s.PeakTorque, 0.05, 0.985);
        double fRed = Math.Clamp(RedlinePowerFraction * watts / (rRed * RadPerRpm) / s.PeakTorque, 0.05, fP - 0.02);
        foreach (var (rpm, f) in SampleMonotone([s.IdleRpm, rT, rP, rRed], [IdleFraction, 1, fP, fRed]))
            _points.Add((rpm, f * s.PeakTorque));
    }

    public double At(double rpm)
    {
        if (rpm <= _points[0].Rpm) return _points[0].Torque;
        for (int i = 0; i < _points.Count - 1; i++)
        {
            var (r0, t0) = _points[i];
            var (r1, t1) = _points[i + 1];
            if (rpm <= r1) return t0 + (t1 - t0) * (rpm - r0) / (r1 - r0);
        }
        return _points[^1].Torque;
    }

    // Fritsch-Carlson monotone cubic interpolation.
    static IEnumerable<(double, double)> SampleMonotone(double[] xs, double[] ys)
    {
        int n = xs.Length;
        var d = new double[n - 1];
        for (int i = 0; i < n - 1; i++) d[i] = (ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]);
        var m = new double[n];
        m[0] = d[0];
        m[n - 1] = d[n - 2];
        for (int i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
        for (int i = 0; i < n - 1; i++)
        {
            if (d[i] == 0) { m[i] = m[i + 1] = 0; continue; }
            double a = m[i] / d[i], b = m[i + 1] / d[i], s = a * a + b * b;
            if (s > 9)
            {
                double t = 3 / Math.Sqrt(s);
                m[i] = t * a * d[i];
                m[i + 1] = t * b * d[i];
            }
        }
        for (double x = xs[0]; x <= xs[n - 1] - 1e-6; x += Step)
        {
            int i = 0;
            while (i < n - 2 && x > xs[i + 1]) i++;
            double w = xs[i + 1] - xs[i], t = (x - xs[i]) / w, t2 = t * t, t3 = t2 * t;
            yield return (x, (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * w * m[i]
                + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * w * m[i + 1]);
        }
        yield return (xs[n - 1], ys[n - 1]);
    }
}
