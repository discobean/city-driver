using System.Runtime.InteropServices;

namespace CityDriver;

/// <summary>Asks the system to run a thread on time, every time, as audio programs do.</summary>
static class RealTime
{
    /// <summary>
    /// The calling thread works for up to <paramref name="work"/> in every <paramref name="period"/> seconds.
    /// On a Mac, an ordinary thread can be left waiting for 100 ms or more, even when the processor is idle.
    /// </summary>
    public static bool Claim(double period, double work)
    {
        if (!OperatingSystem.IsMacOS())
        {
            System.Threading.Thread.CurrentThread.Priority = ThreadPriority.Highest;
            return true;
        }
        if (mach_timebase_info(out var unit) != 0) return false;
        uint Ticks(double seconds) => (uint)(seconds * 1e9 * unit.Denominator / unit.Numerator);
        var policy = new TimeConstraint { Period = Ticks(period), Computation = Ticks(work), Constraint = Ticks(period), Preemptible = 1 };
        return thread_policy_set(mach_thread_self(), TimeConstraintPolicy, ref policy, 4) == 0;
    }

    const int TimeConstraintPolicy = 2;

    struct Timebase { public uint Numerator, Denominator; }
    struct TimeConstraint { public uint Period, Computation, Constraint; public int Preemptible; }

    [DllImport("libSystem.dylib")] static extern int mach_timebase_info(out Timebase info);
    [DllImport("libSystem.dylib")] static extern uint mach_thread_self();
    [DllImport("libSystem.dylib")] static extern int thread_policy_set(uint thread, int flavor, ref TimeConstraint policy, uint count);
}
