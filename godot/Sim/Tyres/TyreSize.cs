using System.Globalization;
using System.Text.RegularExpressions;
using static CityDriver.Sim.SimMath;

namespace CityDriver.Sim.Tyres;

/// <summary>Dimensions read from the marking on a sidewall, such as "255/40R19 98". Metres.</summary>
public sealed partial record TyreSize(double Width, double AspectRatio, double RimRadius, int LoadIndex)
{
    public double SidewallHeight => Width * AspectRatio;
    public double Radius => RimRadius + SidewallHeight;
    /// <summary>The load the tyre is rated to carry, N.</summary>
    public double RatedLoad => LoadIndexKg[LoadIndex - 60] * Gravity;

    [GeneratedRegex(@"^\s*(\d{2,3})\s*/\s*(\d{2,3})\s*[rR]\s*(\d{1,2}(?:\.\d)?)(?:\s+(\d{2,3})[A-Za-z]?)?\s*$")]
    private static partial Regex Marking();

    public static TyreSize Parse(string marking)
    {
        var m = Marking().Match(marking);
        if (!m.Success) throw new FormatException($"'{marking}' is not a tyre size like '255/40R19 98'.");
        double Number(int i) => double.Parse(m.Groups[i].Value, CultureInfo.InvariantCulture);
        double width = Number(1) / 1000, aspect = Number(2) / 100, rim = Number(3) * 25.4 / 2000;
        int index = m.Groups[4].Success ? (int)Number(4) : EstimateLoadIndex(width, aspect, rim);
        if (index is < 60 or > 160) throw new FormatException($"Load index {index} in '{marking}' is outside 60-160.");
        return new(width, aspect, rim, index);
    }

    // Load capacity follows air volume. Calibrated so a 205/55R16 lands on its real index of 91.
    public static int EstimateLoadIndex(double width, double aspect, double rimRadius)
    {
        double kg = 42115 * width * width * aspect * (2 * rimRadius + 2 * width * aspect);
        int best = 0;
        for (int i = 1; i < LoadIndexKg.Length; i++)
            if (Math.Abs(LoadIndexKg[i] - kg) < Math.Abs(LoadIndexKg[best] - kg)) best = i;
        return Math.Clamp(best + 60, 60, 130);
    }

    // ISO load index table, starting at index 60.
    static readonly double[] LoadIndexKg =
    [
        250, 257, 265, 272, 280, 290, 300, 307, 315, 325, 335, 345, 355, 365, 375, 387, 400, 412, 425, 437,
        450, 462, 475, 487, 500, 515, 530, 545, 560, 580, 600, 615, 630, 650, 670, 690, 710, 730, 750, 775,
        800, 825, 850, 875, 900, 925, 950, 975, 1000, 1030, 1060, 1090, 1120, 1150, 1180, 1215, 1250, 1285, 1320, 1360,
        1400, 1450, 1500, 1550, 1600, 1650, 1700, 1750, 1800, 1850, 1900, 1950, 2000, 2060, 2120, 2180, 2240, 2300, 2360, 2430,
        2500, 2575, 2650, 2725, 2800, 2900, 3000, 3075, 3150, 3250, 3350, 3450, 3550, 3650, 3750, 3875, 4000, 4125, 4250, 4375, 4500,
    ];
}
