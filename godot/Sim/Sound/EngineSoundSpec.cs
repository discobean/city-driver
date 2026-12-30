namespace CityDriver.Sim.Sound;

/// <param name="FireDegrees">Crank angle at which it fires, 0 to 720.</param>
/// <param name="HeaderLength">Metres.</param>
/// <param name="Header">Cylinders with the same number share a header; -1 gives it its own.</param>
public sealed record CylinderSpec(double FireDegrees, int Bank, double HeaderLength, int Header = -1);

/// <param name="Length">Metres.</param>
/// <param name="Diameter">Metres. A wide section is a muffler.</param>
/// <param name="LossHz">Higher notes than this are absorbed.</param>
public sealed record PipeSpec(double Length, double Diameter, double LossHz, double Gain);

/// <summary>An engine as the sound simulation sees it: a naturally aspirated four-stroke petrol engine.</summary>
public sealed record EngineSoundSpec
{
    public required IReadOnlyList<CylinderSpec> Cylinders { get; init; }
    /// <summary>One bank's exhaust, from the collector to the tip. Every bank has the same.</summary>
    public required IReadOnlyList<PipeSpec> Exhaust { get; init; }

    public double Litres { get; init; } = 2;
    public double BoreStroke { get; init; } = 1;
    public double Compression { get; init; } = 10.5;
    public double RodRatio { get; init; } = 1.7;
    public double Idle { get; init; } = 850;
    public double Redline { get; init; } = 6500;

    // Valves: area multiplier, and timing in degrees after firing.
    public double Breathing { get; init; } = 1;
    public double ExhaustOpens { get; init; } = 128;
    public double ExhaustCloses { get; init; } = 374;
    public double IntakeOpens { get; init; } = 346;
    public double IntakeCloses { get; init; } = 588;

    // Combustion
    public double WallLoss { get; init; } = 1;
    public double BurnDegrees { get; init; } = 52;
    /// <summary>How much each combustion differs from the last.</summary>
    public double BurnVariation { get; init; } = 0.03;
    /// <summary>Share of that variation left at high revs.</summary>
    public double TopVariation { get; init; } = 1;

    // Exhaust
    public double HeaderDiameter { get; init; } = 0.042;
    /// <summary>The banks meet after this exhaust section; -1 keeps them apart.</summary>
    public int CrossoverAfter { get; init; } = -1;
    public double CrossoverMix { get; init; }
    /// <summary>Projected distance between the outlets, metres.</summary>
    public double OutletSpacing { get; init; }
    /// <summary>Unburnt fuel popping in the exhaust on the overrun, 0 to 1.</summary>
    public double Crackle { get; init; }
    /// <summary>How well a catalytic converter burns that fuel first, 0 to 1.</summary>
    public double Catalyst { get; init; }

    // Intake: metres, litres
    public double RunnerLength { get; init; } = 0.32;
    public double RunnerLoss { get; init; }
    public double PlenumLitres { get; init; } = 3;
    public double DuctLength { get; init; } = 0.45;

    // Tone
    public double Rasp { get; init; } = 1;
    /// <summary>Share of the rasp left near the redline.</summary>
    public double TopRasp { get; init; } = 1;
    public double ExhaustHiss { get; init; } = 1;
    public double IdleHiss { get; init; } = 1;
    public double IntakeHiss { get; init; } = 1;
    /// <summary>At low load the hiss comes in puffs; 0 = steady.</summary>
    public double Puffs { get; init; } = 1;
    /// <summary>Extra upper harmonics at idle.</summary>
    public double IdleEdge { get; init; }
    /// <summary>The lowest notes at the tailpipe.</summary>
    public double Depth { get; init; } = 1;
    /// <summary>1 = open headers: full throttle lets all the hiss through.</summary>
    public double OpenHeaders { get; init; }
    /// <summary>Distance dulls the exhaust above this, Hz.</summary>
    public double AirHz { get; init; } = 11000;
    /// <summary>Resonances of the engine block, Hz.</summary>
    public IReadOnlyList<double> Block { get; init; } = [850, 1900, 3600];
    public double ExhaustLevel { get; init; } = 1;
    public double IntakeLevel { get; init; } = 0.35;
    public double MechanicalLevel { get; init; } = 0.18;
}

public static class EngineSounds
{
    /// <summary>
    /// 6.2 litre cross-plane V8. Firing order 1-8-4-3-6-5-7-2: each bank fires unevenly, and that is the burble.
    /// </summary>
    public static readonly EngineSoundSpec MuscleV8 = new()
    {
        Cylinders = Layout([0, 90, 180, 270, 360, 450, 540, 630], [0, 1, 1, 0, 1, 0, 0, 1],
            [0.62, 0.78, 0.55, 0.85, 0.70, 0.60, 0.90, 0.66]),
        Exhaust = [new(1.3, 0.070, 8000, 0.97), new(0.9, 0.068, 7000, 0.97), new(0.50, 0.150, 2600, 0.93), new(0.75, 0.066, 7000, 0.97)],
        Litres = 6.2, BoreStroke = 1.12, Idle = 680, Redline = 6600,
        ExhaustOpens = 118, ExhaustCloses = 384, IntakeOpens = 338, IntakeCloses = 598, BurnVariation = 0.05,
        HeaderDiameter = 0.046, CrossoverAfter = 0, CrossoverMix = 0.45, Crackle = 0.35, Rasp = 0.9, IntakeLevel = 0.30,
    };

    /// <summary>One entry per cylinder, in firing order. Short lists of banks and headers repeat.</summary>
    public static CylinderSpec[] Layout(double[] degrees, int[] banks, double[] headers) =>
        [.. degrees.Select((d, i) => new CylinderSpec(d, banks[i % banks.Length], headers[i % headers.Length]))];
}
