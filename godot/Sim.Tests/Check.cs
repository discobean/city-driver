namespace CityDriver.Sim.Tests;

/// <summary>A minimal test runner, so the tests need no packages.</summary>
static class Check
{
    static int _failed, _passed;

    public static void Test(string name, Func<string> body)
    {
        try { Console.WriteLine($"PASS  {name}: {body()}"); _passed++; }
        catch (Exception e) { Console.WriteLine($"FAIL  {name}: {e.Message}"); _failed++; }
    }

    public static void That(bool ok, string message) { if (!ok) throw new Exception(message); }

    /// <summary>Compares with a relative tolerance, plus an absolute one for values near zero.</summary>
    public static double Near(double actual, double expected, double relative, double absolute, string what)
    {
        double error = Math.Abs(actual - expected);
        That(error <= absolute + relative * Math.Abs(expected), $"{what}: got {actual:R}, expected {expected:R}");
        return error / Math.Max(1, Math.Abs(expected));
    }

    public static int Finish()
    {
        Console.WriteLine($"\n{_passed} passed, {_failed} failed");
        return _failed == 0 ? 0 : 1;
    }
}
