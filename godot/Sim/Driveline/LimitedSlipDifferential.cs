namespace CityDriver.Sim.Driveline;

public sealed record DifferentialSpec
{
    /// <summary>0 is an open differential, 1 is fully locked.</summary>
    public required double Lock { get; init; }
    /// <summary>Torque that always resists a speed difference, Nm.</summary>
    public required double Preload { get; init; }
}

/// <summary>State of the two wheels a differential joins, and everything acting on them.</summary>
public readonly record struct AxleState(
    double OmegaL, double OmegaR, double InertiaL, double InertiaR,
    double ContactL, double ContactR, double BrakeL, double BrakeR);

/// <summary>
/// Solves an axle's two wheels together. Engine inertia only resists their average speed, never
/// their difference, which is why an open differential can spin one wheel while the other grips.
/// </summary>
public sealed class LimitedSlipDifferential(DifferentialSpec spec)
{
    const double MaxLockTorque = 1400;   // Nm at full lock
    const double LockStiffness = 400;    // Nm per rad/s of difference at full lock
    const int BrakeSweeps = 96;
    readonly double _stiffness = spec.Lock * LockStiffness;
    readonly double _limit = spec.Preload + spec.Lock * MaxLockTorque;

    public (double L, double R) Solve(in AxleState s, double torque, double reflectedInertia, double h)
    {
        var (l, r, held) = Drive(s, torque, reflectedInertia, _stiffness, 0, spec.Preload, h);
        double lockTorque = -_stiffness * (l - r) + held;
        if (_limit > 0 && Math.Abs(lockTorque) > _limit)
            (l, r, _) = Drive(s, torque, reflectedInertia, 0, Math.Clamp(lockTorque, -_limit, _limit), 0, h);
        return Brake(s, l, r, reflectedInertia, h);
    }

    static (double L, double R, double Held) Drive(in AxleState s, double torque, double je, double k, double fixedLock, double preload, double h)
    {
        double diff = s.OmegaL - s.OmegaR;
        double m11 = s.InertiaL + je * 0.25 + k * h, m12 = je * 0.25 - k * h, m22 = s.InertiaR + je * 0.25 + k * h;
        double det = m11 * m22 - m12 * m12;
        double b1 = 0.5 * torque - k * diff - s.ContactL + fixedLock;
        double b2 = 0.5 * torque + k * diff - s.ContactR - fixedLock;
        double l = s.OmegaL + h * (b1 * m22 - m12 * b2) / det;
        double r = s.OmegaR + h * (m11 * b2 - b1 * m12) / det;
        if (preload <= 0) return (l, r, 0);
        // Preload is dry friction: hold the difference at zero if it can, otherwise slip at the limit.
        double pl = h * (m22 + m12) / det, pr = -h * (m12 + m11) / det;
        double held = Math.Clamp(-(l - r) / (pl - pr), -preload, preload);
        return (l + pl * held, r + pr * held, held);
    }

    // Both brakes are solved together, because braking one wheel also moves the other through the
    // shared engine inertia. Projected Gauss-Seidel on dry-friction limits: it never adds energy.
    static (double L, double R) Brake(in AxleState s, double l, double r, double je, double h)
    {
        if (s.BrakeL <= 0 && s.BrakeR <= 0) return (l, r);
        double m11 = s.InertiaL + je * 0.25, off = je * 0.25, m22 = s.InertiaR + je * 0.25;
        double det = m11 * m22 - off * off;
        double ll = h * m22 / det, lr = -h * off / det, rr = h * m11 / det;
        double tl = 0, tr = 0;
        for (int i = 0; i < BrakeSweeps; i++)
        {
            double nl = Math.Clamp(tl - l / ll, -s.BrakeL, s.BrakeL), dl = nl - tl;
            l += ll * dl; r += lr * dl; tl = nl;
            double nr = Math.Clamp(tr - r / rr, -s.BrakeR, s.BrakeR), dr = nr - tr;
            l += lr * dr; r += rr * dr; tr = nr;
            if (dl == 0 && dr == 0) break;
        }
        return (l, r);
    }
}
