using CityDriver.Sim.Cars;
using CityDriver.Sim.Drivetrain;
using static CityDriver.Sim.SimMath;

namespace CityDriver.Sim.Tests;

/// <summary>Revforge's engine, gearbox and differentials on our tyres, brakes and body.</summary>
static class RevforgeTests
{
    const double Tick = 1 / 125.0;

    static CarSpec Spec(string car = "mustang_gt") => CarSpec.Parse(File.ReadAllText(Path.Combine(AppContext.BaseDirectory, $"cars/{car}.json")));

    static (Vehicle Car, RevforgeDrivetrain Drive) Mustang(RevforgeSpec? other = null, bool started = true)
    {
        var spec = Spec();
        var car = CarFactory.Build(spec);
        if (other is not null)
        {
            ((RevforgeDrivetrain)car.Drivetrain).Dispose();
            car.Drivetrain = CarFactory.Revforge(other, spec.Body, car.Wheels);
        }
        if (started) Drive(car, 3, new(Brake: 1));
        return (car, (RevforgeDrivetrain)car.Drivetrain);
    }

    static void Drive(Vehicle car, double seconds, Controls controls, Action? each = null)
    {
        for (int i = 0; i < Math.Round(seconds / Tick); i++) { car.Update(controls, Tick); each?.Invoke(); }
    }

    static double To100(Vehicle car)
    {
        double time = 0;
        while (car.Body.Forward < 100 / 3.6 && time < 90) { car.Update(new(Throttle: 1), Tick); time += Tick; }
        return time;
    }

    public static void Run()
    {
        Check.Test("revforge: the Mustang makes its published power", () =>
        {
            var (_, d) = Mustang();
            Check.Near(d.PeakTorque, 542, 0.01, 0, "peak torque");
            Check.Near(d.PeakPowerKw, 324, 0.05, 0, "peak power");
            return $"{d.PeakTorque:F0} Nm at {d.PeakTorqueRpm:F0}, {d.PeakPowerKw:F0} kW at {d.PeakPowerRpm:F0} rpm";
        });
        Check.Test("revforge: starts, idles and holds on the brakes", () =>
        {
            var (car, d) = Mustang(started: false);
            Check.That(!d.Running, "was already running");
            double caught = 0, time = 0, lowest = double.MaxValue;
            Drive(car, 8, new(Brake: 1), () => { time += Tick; if (d.Running && caught == 0) caught = time; if (time > 4) lowest = Math.Min(lowest, d.EngineRpm); });
            Check.That(d.Running && caught > 0.2, $"running {d.Running}, caught after {caught:F2} s");
            Check.That(lowest > 500 && car.Body.Speed < 0.01, $"lowest {lowest:F0} rpm, moving at {car.Body.Speed} m/s");
            return $"catches after {caught:F2} s, idles at {d.EngineRpm:F0} rpm, lowest {lowest:F0}";
        });
        Check.Test("revforge: 0-100 km/h and top speed", () =>
        {
            var (car, d) = Mustang();
            double time = To100(car);
            int top = 0;
            Drive(car, 60, new(Throttle: 1), () => top = Math.Max(top, d.Gear));
            Check.That(time is > 3.5 and < 7.5, $"took {time:F2} s");
            Check.That(car.Body.Forward * 3.6 is > 220 and < 310, $"top speed {car.Body.Forward * 3.6:F0} km/h");
            return $"{time:F2} s, {car.Body.Forward * 3.6:F0} km/h in gear {d.Gear}, highest used {top}";
        });
        Check.Test("revforge: waits in neutral when stopped, reverses and stops", () =>
        {
            var (car, d) = Mustang();
            Drive(car, 6, new());
            double crept = car.Body.Forward;
            Check.That(d.Gear == 0 && d.GearLabel == "D (neutral)" && Math.Abs(crept) < 0.05, $"in gear {d.Gear}, shown as {d.GearLabel}, moving at {crept} m/s");
            Drive(car, 4, new(Brake: 1));
            Check.That(car.Body.Speed < 0.02, $"still moving at {car.Body.Speed} m/s");
            foreach (string gear in new[] { "N", "R" })
            {
                Drive(car, 0.2, new(Brake: 1, ShiftDown: true)); Drive(car, 0.5, new(Brake: 1));
                Check.That(d.GearLabel == (gear == "R" ? "R (neutral)" : gear), $"expected {gear}, got {d.GearLabel}");
            }
            Drive(car, 3, new(Throttle: 0.4));
            Check.That(car.Body.Forward < -2 && d.GearLabel == "R", $"{d.GearLabel}, {car.Body.Forward} m/s");
            return $"stands still in neutral, reverses at {-car.Body.Forward * 3.6:F0} km/h";
        });
        Check.Test("revforge: lifting off and full braking", () =>
        {
            var (car, d) = Mustang();
            Drive(car, 8, new(Throttle: 1));
            double v = car.Body.Forward, worst = 0;
            Drive(car, 2, new(), () => { worst = Math.Max(worst, (v - car.Body.Forward) / Tick); v = car.Body.Forward; });
            bool locked = false;
            double x = car.Body.X, from = car.Body.Forward;
            Drive(car, 14, new(Brake: 1), () => locked |= car.Body.Forward > 5 && car.Wheels[0].Omega == 0);
            Check.That(worst < 6, $"deceleration spiked to {worst:F1} m/s^2");
            Check.That(locked && car.Body.Speed < 0.02 && d.Running, $"locked {locked}, speed {car.Body.Speed}, running {d.Running}");
            return $"lift-off peaks at {worst:F1} m/s^2; stops from {from * 3.6:F0} km/h in {car.Body.X - x:F0} m, still running";
        });
        Check.Test("revforge: the handbrake locks the rear wheels only", () =>
        {
            var (car, d) = Mustang();
            while (car.Body.Forward < 50 / 3.6) car.Update(new(Throttle: 1), Tick);
            double time = 0;
            while ((car.Wheels[2].Omega != 0 || car.Wheels[3].Omega != 0) && time < 2) { car.Update(new(Handbrake: 1), Tick); time += Tick; }
            Check.That(time < 1.2 && car.Wheels[0].Omega > 5, $"after {time:F2} s, front {car.Wheels[0].Omega}");
            Drive(car, 3, new(Handbrake: 1));
            Check.That(d.Running, "the engine stalled");
            return $"locked after {time:F2} s from 50 km/h";
        });
        foreach (var kind in Enum.GetValues<DifferentialKind>())
            Check.Test($"revforge: {kind} differential, one wheel on ice", () => OnIce(kind));
        Check.Test("revforge: all-wheel drive pulls from the front when the rear is on ice", () =>
        {
            double Pull(DifferentialKind centre)
            {
                var (car, _) = Mustang(new() { Preset = "hot_hatch_turbo", CentreDifferential = new() { Kind = centre } });
                car.Terrain = new Ice(car);
                Drive(car, 1.5, new(Throttle: 0.6));
                return car.Body.Forward;
            }
            double open = Pull(DifferentialKind.Open), locked = Pull(DifferentialKind.Locked);
            Check.That(locked > open * 1.3, $"open {open:F1} m/s, locked {locked:F1} m/s");
            return $"after 1.5 s: open centre {open:F1} m/s, locked {locked:F1} m/s";
        });
        Check.Test("revforge: driver changes gear in a manual", () =>
        {
            var (car, d) = Mustang(new() { Preset = "v8_cross_plane", Manual = true });
            Check.That(d.GearLabel == "N", $"started in {d.GearLabel}");
            var seen = new List<string>();
            for (int gear = 1; gear <= 3; gear++)
            {
                Drive(car, 0.1, new(Throttle: 0.3, ShiftUp: true));
                Drive(car, 3, new(Throttle: 0.6));
                seen.Add($"{d.GearLabel} at {car.Body.Forward * 3.6:F0} km/h");
            }
            Check.That(d.Gear == 3 && d.Running && car.Body.Forward > 10, string.Join(", ", seen));
            return string.Join(", ", seen);
        });
        // Torque and power from the car's maker or our own figures, and the range of published 0-100 km/h times, widened for
        // a launch with no clutch technique or driver aids.
        foreach (var (name, torque, power, least, most) in new[]
            { ("aventador", 690.0, 515.0, 2.7, 5.0), ("audi_s1", 490, 350, 2.8, 5.5), ("porsche_930", 432, 221, 4.8, 8.0), ("skyline_r34", 392, 259, 4.5, 7.0), ("gwagon", 850, 430, 3.8, 6.5), ("wrangler", 637, 350, 4.2, 7.0), ("fiat126", 41, 17.7, 35, 60), ("focus_rs", 440, 224, 5.0, 8.0), ("rx7", 275, 169, 4.5, 8.0), ("stuntcar", 666, 367, 3.0, 6.0) })
            Check.Test($"revforge: {name}", () => Another(name, torque, power, least, most));
        Check.Test("revforge: front-wheel drive pulls from the front, and runs wide on the throttle", () =>
        {
            var car = CarFactory.Build(Spec("focus_rs"));
            Check.That(((RevforgeDrivetrain)car.Drivetrain).Driven.SequenceEqual([true, true, false, false]), "the wrong wheels are driven");
            // A standing start: only the front tyres can spin.
            Drive(car, 3, new(Brake: 1));
            double front = 0, rear = 0;
            Drive(car, 2, new(Throttle: 1), () => { front = Math.Max(front, car.Wheels[0].Contact.Saturation); rear = Math.Max(rear, car.Wheels[2].Contact.Saturation); });
            Check.That(front > 1 && rear < 0.3, $"front {front:F1}, rear {rear:F1} of peak slip");
            // The same corner at the limit, then a second and a half with the throttle down or lifted.
            (double Radius, double Turned) Corner(double throttle)
            {
                car.Reset();
                car.Push(17);
                Drive(car, 2.5, new(Throttle: 0.3, Steer: 0.3));
                double heading = car.Body.Heading, path = 0;
                Drive(car, 1.5, new(Throttle: throttle, Steer: 0.3), () => path += car.Body.Speed * Tick);
                double turned = car.Body.Heading - heading;
                return (path / turned, turned * 57.3);
            }
            var power = Corner(1); var lift = Corner(0);
            Check.That(power.Radius > 1.25 * lift.Radius, $"radius {power.Radius:F0} m on the throttle, {lift.Radius:F0} m lifted");
            return $"start: front tyres at {front:F1} of peak slip, rear {rear:F1}; corner of {power.Radius:F0} m radius on the throttle, {lift.Radius:F0} m lifted";
        });
        Check.Test("revforge: every preset drives this car", () =>
        {
            var results = RevforgeDrivetrain.Presets.AsParallel().Select(p =>
            {
                var (car, d) = Mustang(new() { Preset = p.Id });
                Drive(car, 3, new(Brake: 1));
                double time = To100(car);
                Check.That(double.IsFinite(car.Body.X + d.EngineRpm) && car.Body.Forward > 12, $"{p.Id}: {car.Body.Forward} m/s, {d.EngineRpm} rpm, running {d.Running}");
                return (p.Id, time);
            }).ToList();
            return string.Join(", ", results.OrderBy(r => r.time).Select(r => $"{r.Id} {(r.time < 40 ? $"{r.time:F1} s" : "-")}"));
        });
        Check.Test("revforge: stays finite under random driving", () =>
        {
            int stalls = 0;
            Parallel.For(1, 5, seed =>
            {
                var random = new Random(seed);
                var (car, d) = Mustang();
                for (int i = 0; i < 750; i++)
                {
                    Controls c = new(random.Next(2), random.Next(4) == 0 ? 1 : 0, random.Next(3) - 1, random.Next(6) == 0 ? 1 : 0, random.Next(20) == 0, random.Next(20) == 0);
                    Drive(car, 0.2, c);
                    Check.That(double.IsFinite(car.Body.X + car.Body.Heading + d.EngineRpm + car.Body.Roll) && car.Body.Speed < 90, $"seed {seed}, input {i}: speed {car.Body.Speed}, {d.EngineRpm} rpm");
                    if (!d.Running && !d.Gauges.Cranking) { Interlocked.Increment(ref stalls); d.Start(); }
                }
            });
            return $"600 s, restarted {stalls} times";
        });
        Check.Test("revforge: sounds like an engine, and squeals only when sliding", Sound);
        Check.Test("revforge: speed of the simulation", () =>
        {
            var (car, d) = Mustang();
            Drive(car, 3, new(Throttle: 1));
            var clock = System.Diagnostics.Stopwatch.StartNew();
            Drive(car, 20, new(Throttle: 0.7, Steer: 0.2));
            double physics = clock.Elapsed.TotalMilliseconds / 2500;
            float[] l = new float[480], r = new float[480];
            d.Publish(20);
            for (int i = 0; i < 100; i++) d.Render(l, r, 0.7f);
            clock.Restart();
            for (int i = 0; i < 1000; i++) d.Render(l, r, 0.7f);
            return $"physics {physics:F3} ms per 8 ms tick, sound {clock.Elapsed.TotalSeconds / 10:P0} of one core";
        });
    }

    static string Another(string name, double torque, double power, double least, double most)
    {
        var car = CarFactory.Build(Spec(name));
        var d = (RevforgeDrivetrain)car.Drivetrain;
        Check.Near(d.PeakTorque, torque, 0.02, 0, "peak torque");
        Check.Near(d.PeakPowerKw, power, 0.07, 0, "peak power");
        Drive(car, 4, new(Brake: 1));
        Check.That(d.Running && car.Body.Speed < 0.02, $"running {d.Running}, moving at {car.Body.Speed} m/s");
        Check.That(d.Gear == 0 && d.GearLabel == "D (neutral)", $"waiting in gear {d.Gear}, shown as {d.GearLabel}");
        // Pulling away includes finding first gear, which takes about 0.4 s.
        double idle = d.EngineRpm, revs = 0, moves = 0;
        for (double t = Tick; (moves == 0 || revs == 0) && t < 2; t += Tick)
        {
            double before = car.Body.Forward;
            car.Update(new(Throttle: 1), Tick);
            if (revs == 0 && d.EngineRpm > idle + 100) revs = t;
            if (moves == 0 && (car.Body.Forward - before) / Tick > 1) moves = t;
        }
        Check.That(revs is > 0 and < 0.6 && moves is > 0 and < 1, $"throttle felt late: revs after {revs:F2} s, moves after {moves:F2} s");
        Drive(car, 4, new(Brake: 1));
        double time = To100(car), boost = 0;
        Check.That(time >= least && time <= most, $"0-100 km/h took {time:F2} s");
        Drive(car, 45, new(Throttle: 1), () => boost = Math.Max(boost, d.Gauges.BoostBar));
        double top = car.Body.Forward * 3.6;
        Drive(car, 15, new(Brake: 1));
        Check.That(car.Body.Speed < 0.03 && d.Running && !d.Gauges.GearboxBroken, $"after stopping: {car.Body.Speed} m/s, running {d.Running}, gearbox broken {d.Gauges.GearboxBroken}");
        // A steady corner, then a slide.
        Drive(car, 4, new(Throttle: 0.5)); Drive(car, 3, new(Throttle: 0.3, Steer: 0.3)); Drive(car, 3, new(Throttle: 1, Steer: 1));
        // The G-Wagon is tall enough to roll over on its tyres alone when thrown about like this.
        Check.That((!car.Overturned || name == "gwagon") && double.IsFinite(car.Body.X), "rolled over in a corner");
        double hand = 0;
        car.Reset();
        Drive(car, 3, new(Brake: 1));
        while (car.Body.Forward < 50 / 3.6 && hand < 20) { car.Update(new(Throttle: 1), Tick); hand += Tick; }
        hand = 0;
        while ((car.Wheels[2].Omega != 0 || car.Wheels[3].Omega != 0) && hand < 3) { car.Update(new(Handbrake: 1), Tick); hand += Tick; }
        Check.That(hand < 2, "the handbrake did not lock the rear wheels");
        return $"{d.PeakTorque:F0} Nm at {d.PeakTorqueRpm:F0}, {d.PeakPowerKw:F0} kW at {d.PeakPowerRpm:F0}; moves after {moves:F2} s, 0-100 in {time:F1} s, {top:F0} km/h"
            + (boost > 0 ? $", {boost:F1} bar" : "") + $"; handbrake locks in {hand:F2} s";
    }

    /// <summary>Flat ground, icy under the left wheels, or under this car's rear wheels.</summary>
    sealed class Ice(Vehicle? rear = null) : Terrain.ITerrain
    {
        public Terrain.Surface Sample(double x, double y) => new(0, 0, 0, 1, (rear is null ? y > 0 : x < rear.Body.X) ? 0.1 : 1);
    }

    static string OnIce(DifferentialKind kind)
    {
        var (car, _) = Mustang(new() { Preset = "v8_cross_plane", RearDifferential = new() { Kind = kind } });
        car.Terrain = new Ice();
        double left = 0, right = 0, gap = 0;
        int n = 0;
        // The torque each side gets: what the road resists with, plus what spins the wheel up.
        double[] was = [0, 0];
        Drive(car, 1.5, new(Throttle: 0.5), () =>
        {
            double Torque(int i)
            {
                var w = car.Wheels[2 + i];
                double torque = w.Contact.RollingTorque + w.Contact.RollingResistance + w.Tyre.Inertia * (w.Omega - was[i]) / Tick;
                was[i] = w.Omega;
                return torque;
            }
            left += Torque(0); right += Torque(1); gap += car.Wheels[2].Omega - car.Wheels[3].Omega; n++;
        });
        (left, right, gap) = (left / n, right / n, gap / n);
        string result = $"left {left:F0} Nm, right {right:F0} Nm, {gap:F1} rad/s apart";
        Check.That(kind switch
        {
            DifferentialKind.Open => Math.Abs(right - left) < 0.05 * left && gap > 5,
            DifferentialKind.Locked => right > 3 * left && Math.Abs(gap) < 0.05,
            DifferentialKind.Torsen => right / left is > 2.5 and < 3.1,
            _ => right > 1.3 * left,
        }, result);
        return result;
    }

    static string Sound()
    {
        var (car, d) = Mustang(started: false);
        const int block = ISoundSource.SampleRate / 125;
        float[] l = new float[block], r = new float[block];
        d.Listen(new(-6.5, 0, 2.3, new(1, 0, -0.2)), 0);
        (double Loud, double Squeal, double Peak) Hear(double seconds, Controls c)
        {
            double sum = 0, squeal = 0, peak = 0;
            int n = 0;
            Drive(car, seconds, c, () =>
            {
                d.Publish(car.Body.Speed);
                d.Render(l, r, 0.7f);
                foreach (float v in l) { Check.That(float.IsFinite(v) && Math.Abs(v) <= 1, $"bad sample {v}"); sum += v * v; peak = Math.Max(peak, Math.Abs(v)); n++; }
                squeal = Math.Max(squeal, d.Squeal().Share.Max());
            });
            return (Math.Sqrt(sum / n), squeal, peak);
        }
        Hear(3, new(Brake: 1));
        var idle = Hear(2, new(Brake: 1));
        var gentle = Hear(5, new(Throttle: 0.3));
        var cruise = Hear(2, new(Throttle: 0.1, Steer: 0.05));
        var slide = Hear(2, new(Throttle: 0.1, Brake: 1, Steer: 1));
        Hear(4, new(Brake: 1));
        var launch = Hear(2.5, new(Throttle: 1));
        string result = $"loudness idle {idle.Loud:F3}, cruise {cruise.Loud:F3}, launch {launch.Loud:F3}; squeal gentle {gentle.Squeal:F2}, cruise {cruise.Squeal:F2}, locked wheels {slide.Squeal:F2}, launch {launch.Squeal:F2}";
        Check.That(idle.Loud > 0.002 && launch.Loud > 1.5 * idle.Loud && gentle.Squeal < 0.2 && cruise.Squeal < 0.2 && slide.Squeal > 0.5, result);
        return result;
    }
}
