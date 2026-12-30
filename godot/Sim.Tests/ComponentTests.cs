using System.Text.Json;
using CityDriver.Sim.Driveline;
using CityDriver.Sim.Powerplant;
using CityDriver.Sim.Tyres;

namespace CityDriver.Sim.Tests;

/// <summary>Individual parts against values from the original JavaScript physics.</summary>
static class ComponentTests
{
    const double Rel = 1e-7, Abs = 1e-9;

    public static void Run()
    {
        var data = JsonDocument.Parse(File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "Reference/component-vectors.json"))).RootElement;
        foreach (var t in data.GetProperty("tyres").EnumerateArray())
            Check.Test($"tyre {t.GetProperty("type")} {t.GetProperty("size")}", () => Tyre(t));
        Check.Test("differential and brakes", () => Axles(data.GetProperty("axles")));
        Check.Test("engine torque curve", () =>
        {
            var curve = new TorqueCurve(new() { PeakTorque = 542, PeakTorqueRpm = 4250, PeakPowerKw = 324, PeakPowerRpm = 6500, IdleRpm = 700, RedlineRpm = 7000, EngineBraking = 28, Inertia = 0.26 });
            double worst = 0;
            foreach (var p in data.GetProperty("torqueCurve").EnumerateArray())
                worst = Math.Max(worst, Check.Near(curve.At(p[0].GetDouble()), 542 * p[1].GetDouble(), Rel, Abs, $"torque at {p[0]} rpm"));
            return $"worst error {worst:E1}";
        });
    }

    static string Tyre(JsonElement e)
    {
        var tyre = new Tyre(new() { Compound = e.GetProperty("type").GetString()!, Size = e.GetProperty("size").GetString()!, RollingResistance = 0.013 });
        double worst = 0;
        void Same(double a, double b, string what) => worst = Math.Max(worst, Check.Near(a, b, Rel, Abs, what));
        Same(tyre.Inertia, e.GetProperty("inertia").GetDouble(), "inertia");
        Same(tyre.Size.RatedLoad, e.GetProperty("ratedLoad").GetDouble(), "rated load");
        Same(tyre.Compound.BeltStiffness, e.GetProperty("belt").GetDouble(), "belt stiffness");
        Same(tyre.Compound.SidewallStiffness, e.GetProperty("sidewall").GetDouble(), "sidewall stiffness");
        Same(tyre.Compound.CrownRatio, e.GetProperty("crownRatio").GetDouble(), "crown ratio");
        foreach (var p in e.GetProperty("curve").EnumerateArray())
        {
            var (force, trail) = tyre.Curve.At(p[0].GetDouble());
            Same(force, p[1].GetDouble(), $"curve force at {p[0]}");
            Same(trail, p[2].GetDouble(), $"curve trail at {p[0]}");
        }
        // The original gives every size the reference tyre's sidewalls. Ours fit the tyre, so it responds sooner or later.
        double scale = tyre.LateralStiffness / tyre.Compound.CarcassLateralStiffness;
        int count = 0;
        var strips = new double[Tyres.Tyre.Strips];
        foreach (var p in e.GetProperty("points").EnumerateArray())
        {
            double load = p.GetProperty("load").GetDouble(), camber = p.GetProperty("camber").GetDouble();
            var o = p.GetProperty("out");
            var shape = tyre.ShapeAt(tyre.Deflection(load));
            var r = tyre.ResponseAt(load, shape)!.Value;
            tyre.DistributeLoad(load, shape.PatchWidth, camber, strips);
            double[] got = [tyre.Deflection(load), shape.LoadedRadius, shape.RollingRadius, shape.PatchLength, shape.PatchWidth, r.Trail,
                double.NaN, double.NaN, r.PeakLong, r.PeakLat, r.RelaxLong, r.RelaxLat, r.Capacity, load / tyre.Deflection(load),
                tyre.CamberGrip(load, strips), Tyres.Tyre.CamberSlip(camber, shape), .. strips];
            for (int i = 0; i < got.Length; i++)
            {
                if (double.IsNaN(got[i])) continue;
                double want = o[i].GetDouble();
                if (i is 10 or 11)
                {
                    const double least = 0.02;
                    // At its least, the original does not say what it would have been.
                    want = want > least ? Math.Max(least, want / scale) : Math.Clamp(got[i], least, Math.Max(least, least / scale));
                }
                Same(got[i], want, $"output {i} at {load} N, camber {camber}");
                count++;
            }
        }
        return $"{count} values, worst error {worst:E1}";
    }

    static string Axles(JsonElement cases)
    {
        double worst = 0;
        foreach (var c in cases.EnumerateArray())
        {
            double[] a = c.GetProperty("in").EnumerateArray().Select(v => v.GetDouble()).ToArray();
            var diff = new LimitedSlipDifferential(new() { Lock = a[8], Preload = a[9] });
            var (l, r) = diff.Solve(new(a[0], a[1], a[2], a[3], a[6], a[7], a[10], a[11]), a[5], a[4], a[12]);
            worst = Math.Max(worst, Check.Near(l, c.GetProperty("out")[0].GetDouble(), 1e-7, 1e-7, "left wheel"));
            worst = Math.Max(worst, Check.Near(r, c.GetProperty("out")[1].GetDouble(), 1e-7, 1e-7, "right wheel"));
        }
        return $"{cases.GetArrayLength()} cases, worst error {worst:E1}";
    }
}
