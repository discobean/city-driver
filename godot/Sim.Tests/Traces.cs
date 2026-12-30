using System.Text.Json;
using CityDriver.Sim.Cars;
using CityDriver.Sim.Terrain;

namespace CityDriver.Sim.Tests;

/// <summary>A constant 15% grade along x, matching the original's test slope.</summary>
sealed class Slope(double grade = 0.15) : ITerrain
{
    readonly double _n = 1 / Math.Sqrt(1 + grade * grade);
    public Surface Sample(double x, double y) => new(grade * x, -grade * _n, 0, _n, 1);
}

static class Traces
{
    static CarSpec Spec() => CarSpec.Parse(File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "cars/mustang_gt_simple.json")));
    public static Vehicle Mustang() => CarFactory.Build(Spec());

    // The original's handbrake was too weak to lock the wheels, and the traces were recorded with it.
    static Vehicle OriginalMustang()
    {
        var spec = Spec();
        return CarFactory.Build(spec with { Brakes = spec.Brakes with { HandbrakeTorque = 2200 } });
    }

    /// <summary>
    /// Drives every recorded scenario against the original. The port matched to about nine digits before
    /// its shortcuts were replaced, so what remains here is the effect of replacing them: small, not zero.
    /// </summary>
    public static void Run()
    {
        var root = JsonDocument.Parse(File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "Reference/vehicle-traces.json"))).RootElement;
        int every = root.GetProperty("every").GetInt32();
        foreach (var s in root.GetProperty("traces").EnumerateObject())
            Check.Test($"close to the original: {s.Name}", () => Compare(s.Value, every));
    }

    static string Compare(JsonElement scenario, int every)
    {
        var car = OriginalMustang();
        if (scenario.GetProperty("terrain").GetString() == "slope") car.Terrain = new Slope();
        double drop = scenario.GetProperty("drop").GetDouble();
        if (drop > 0) car.Chassis.Lift(drop);
        var frames = scenario.GetProperty("frames");
        double position = 0, speed = 0, heading = 0, travelled = 0;
        int tick = 0;
        foreach (var p in scenario.GetProperty("script").EnumerateArray())
        {
            double V(int i) => i < p.GetArrayLength() ? p[i].GetDouble() : 0;
            for (int k = 0; k < (int)V(0); k++, tick++)
            {
                car.Update(new(V(1), V(2), V(3), V(4), V(5) > 0, V(6) > 0));
                travelled += car.Body.Speed / Vehicle.TickRate;
                if (tick % every != 0) continue;
                var f = frames[tick / every];
                position = Math.Max(position, SimMath.Hypot(car.Body.X - f[0].GetDouble(), car.Body.Y - f[1].GetDouble()));
                heading = Math.Max(heading, Math.Abs(car.Body.Heading - f[2].GetDouble()));
                speed = Math.Max(speed, SimMath.Hypot(car.Body.VelocityX - f[3].GetDouble(), car.Body.VelocityY - f[4].GetDouble()));
            }
        }
        string result = $"within {position:F2} m over {travelled:F0} m, {speed:F2} m/s, {heading * 57.3:F2} deg";
        Check.That(position < 0.5 + 0.01 * travelled && speed < 0.6 && heading < 0.02, result);
        return result;
    }
}
