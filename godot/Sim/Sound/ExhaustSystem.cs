namespace CityDriver.Sim.Sound;

sealed class Header(Pipe pipe, int bank)
{
    public readonly Pipe Pipe = pipe;
    public readonly int Bank = bank;
    /// <summary>Flow entering from the cylinders, this step and the last.</summary>
    public double Flow, LastFlow;
}

sealed class Outlet(Pipe[] pipes)
{
    public readonly Pipe[] Pipes = pipes;
    public OnePole Tip, Edge, Air;
    public Delay Path;
    public double Flight;               // samples from this outlet to the listener, 0 = not modelled
    public double Left, Right;
    public double Junction, Incoming;
}

/// <summary>
/// The headers and each bank's pipes. The engine has two: one carries the pressure waves, the other only
/// the hiss riding on them, so the hiss can be shaped without disturbing the cylinders.
/// </summary>
sealed class ExhaustSystem(Header[] headers, Outlet[] outlets)
{
    public readonly Header[] Headers = headers;
    public readonly Outlet[] Outlets = outlets;

    public ExhaustSystem Twin() => new(
        [.. Headers.Select(h => new Header(h.Pipe.Twin(), h.Bank))],
        [.. Outlets.Select(o => new Outlet([.. o.Pipes.Select(p => p.Twin())])
        {
            Tip = o.Tip, Edge = o.Edge, Air = o.Air, Left = o.Left, Right = o.Right,
            Flight = o.Flight, Path = new(o.Flight),
        })]);
}

/// <summary>A level compared with its own recent average, so it follows each pulse.</summary>
struct PulseFollower()
{
    OnePole _fast = new(1050), _slow = new(27);

    public double Relative(double x, double floor, double peak)
    {
        double level = _fast.Low(x);
        return Math.Clamp(level / (_slow.Low(level) + floor), 0, peak);
    }
}

/// <summary>What happens inside one bank's exhaust besides the waves: turbulence, and fuel lighting up.</summary>
sealed class BankState(double distance)
{
    public readonly double Distance = distance;     // samples from the collector to the tip
    public OnePole HissHigh, HissLow = new(260), Swirl = new(1600);
    public PulseFollower Pulse = new();
    public Delay Travel = new(distance * 1.5);
    public double Flow, HissCorrection;

    public double Fuel;
    public double PopLevel, PopTail, PopRise, PopSize, PopTime = 0.002;
}
