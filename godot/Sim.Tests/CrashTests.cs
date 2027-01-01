using CityDriver.Sim.Cars;
using CityDriver.Sim.Terrain;
using static CityDriver.Sim.SimMath;

namespace CityDriver.Sim.Tests;

/// <summary>Tumbling, rolling over, and hitting things.</summary>
static class CrashTests
{
    const double Tick = 1 / 125.0;
    static readonly string[] Cars = ["mustang_gt", "aventador", "audi_s1", "porsche_930", "skyline_r34", "gwagon", "wrangler", "fiat126", "focus_rs", "rx7", "stuntcar"];
    static readonly ProvingGround Ground = new();

    static Vehicle Car(string name = "mustang_gt", ITerrain? terrain = null)
    {
        var car = CarFactory.Build(CarSpec.Parse(File.ReadAllText(Path.Combine(AppContext.BaseDirectory, $"cars/{name}.json"))));
        car.Terrain = terrain ?? new FlatTerrain();
        return car;
    }

    static void Drive(Vehicle car, double seconds, Controls controls, Action? each = null)
    {
        for (int i = 0; i < Math.Round(seconds / Tick); i++) { car.Update(controls, Tick); each?.Invoke(); }
    }

    sealed record With(params Block[] Things) : ITerrain
    {
        public Surface Sample(double x, double y) => new(0, 0, 0, 1, 1);
        public IReadOnlyList<Block> Blocks => Things;
    }

    static double Tilt(Vehicle car) => Math.Acos(Math.Clamp(car.Body.AxisUp.Z, -1, 1)) * 57.3;

    // Motion of the whole car, and the height it could still fall.
    static double Energy(Vehicle car) => car.Spec.Mass * (Sq(car.Body.Speed) / 2 + Gravity * car.Body.ToWorld(new(0, 0, car.Spec.CgHeight)).Z)
        + (car.Body.SprungInertia.X * Sq(car.Body.Spin.X) + car.Body.SprungInertia.Y * Sq(car.Body.Spin.Y) + car.Spec.YawInertia * Sq(car.Body.Spin.Z)) / 2;

    static bool Sane(Vehicle car) => double.IsFinite(car.Body.X + car.Body.Origin.Z + car.Body.Spin.Length + car.Drivetrain.EngineRpm);

    public static void Run()
    {
        Check.Test("3D: a tumbling body keeps its energy and momentum", () =>
        {
            var body = new Body(Car().Spec, Car().Wheels, [1e-6, 1e-6, 1e-6, 1e-6]);
            // Spinning about the middle axis, which is unstable: it must flip over and back by itself.
            body.Spin = new(0.02, 6, 0.02);
            var i = body.SprungInertia;
            Vec3 Momentum() => body.ToWorldDirection(new(i.X * body.Spin.X, i.Y * body.Spin.Y, i.Z * body.Spin.Z));
            double Spinning() => i.X * Sq(body.Spin.X) + i.Y * Sq(body.Spin.Y) + i.Z * Sq(body.Spin.Z);
            var m = Momentum();
            double e = Spinning(), worst = 0, lowest = 6;
            for (int k = 0; k < 20000; k++)
            {
                body.Accelerate(default, [0, 0, 0, 0], 0, 0.001); body.Advance(0.001);
                worst = Math.Max(worst, Math.Max((Momentum() - m).Length / m.Length, Math.Abs(Spinning() / e - 1)));
                lowest = Math.Min(lowest, body.Spin.Y);
            }
            Check.That(worst < 0.03, $"drifts by {worst:P1}");
            return $"within {worst:P1} over 20 s";
        });
        Check.Test("3D: thrown in the air, the car falls like anything else", () =>
        {
            var car = Car();
            Drive(car, 3, new(Brake: 1));
            car.Lift(60); car.Push(20);
            car.Body.Spin = new(3, 1, 0.5);
            double z = car.Body.ToWorld(new(0, 0, 0.5)).Z;
            Drive(car, 2, new());
            double fell = z - car.Body.ToWorld(new(0, 0, 0.5)).Z;
            Check.Near(fell, Gravity * 2, 0.02, 0, "metres fallen in 2 s");
            return $"{fell:F1} m in 2 s, turned {Tilt(car):F0} deg from upright";
        });
        Check.Test("3D: leaning past its balance point it falls over, short of it falls back", () =>
        {
            var results = new List<string>();
            foreach (string name in Cars)
            {
                double tipping = Math.Atan(Car(name).Spec.FrontTrack / 2 / Car(name).Spec.CgHeight) * 57.3;
                bool Falls(double degrees)
                {
                    var car = Car(name);
                    Drive(car, 0.1, new());
                    car.Body.SetOrientation(Orientation.About(new(1, 0, 0), degrees / 57.3));
                    // Resting on the wheels of its right side.
                    car.Lift(-car.Wheels.Where(w => !w.IsLeft).Min(w => car.Body.ToWorld(w.Hub).Z) + car.Wheels[1].Tyre.Radius * Math.Cos(degrees / 57.3) + 0.1 * Math.Sin(degrees / 57.3));
                    car.Push(0);
                    Drive(car, 5, new());
                    return Tilt(car) > 60;
                }
                double low = 20, high = 85;
                for (int i = 0; i < 7; i++) { double mid = (low + high) / 2; if (Falls(mid)) high = mid; else low = mid; }
                Check.Near(high, tipping, 0, 9, $"{name} tipping angle");
                results.Add($"{name} {high:F0} deg (geometry says {tipping:F0})");
            }
            return string.Join(", ", results);
        });
        Check.Test("crash: dropped on its roof, side or nose it comes to rest", () =>
        {
            var results = new List<string>();
            foreach (var (what, turn) in new[] { ("roof", Orientation.About(new(1, 0, 0), 3.0)), ("side", Orientation.About(new(1, 0, 0), 1.6)), ("nose", Orientation.About(new(0, 1, 0), 1.3)) })
            {
                var car = Car();
                Drive(car, 0.1, new());
                car.Body.SetOrientation(turn);
                car.Lift(2.5); car.Push(0);
                double most = Energy(car), lowest = 1e9;
                Drive(car, 9, new(Brake: 1), () =>
                {
                    double now = Energy(car);
                    Check.That(Sane(car) && now < most + 1500, $"{what}: gained {now - most:F0} J");
                    lowest = Math.Min(lowest, car.Body.ToWorld(car.Body.SprungCentre).Z);
                });
                Check.That(car.Body.Speed < 0.05 && car.Body.Spin.Length < 0.1 && lowest > 0.1, $"{what}: {car.Body.Speed:F2} m/s, {car.Body.Spin.Length:F2} rad/s, centre {lowest:F2} m high");
                results.Add($"{what} ends {Tilt(car):F0} deg from upright");
            }
            return string.Join(", ", results);
        });
        Check.Test("crash: sliding on its roof slows by dry friction", () =>
        {
            var car = Car();
            Drive(car, 0.1, new());
            car.Body.SetOrientation(Orientation.About(new(1, 0, 0), Math.PI));
            car.Lift(car.Spec.Height + 0.02); car.Push(15);
            double x = car.Body.X;
            Drive(car, 8, new());
            Check.Near(car.Body.X - x, 15 * 15 / (2 * 0.5 * Gravity), 0.15, 0, "metres slid");
            return $"slides {car.Body.X - x:F1} m from 54 km/h";
        });
        Check.Test("crash: the one-sided ramp rolls every car over", () =>
        {
            var results = new List<string>();
            foreach (string name in Cars)
            {
                var car = Car(name, Ground);
                double most = 0, turned = 0;
                car.Place(235, 13 + car.Spec.FrontTrack / 2, 0, 20);
                Drive(car, 7, new(), () => { most = Math.Max(most, Tilt(car)); turned += car.Body.Spin.X * Tick; Check.That(Sane(car), $"{name} blew up"); });
                results.Add($"{name} {Math.Abs(turned) * 57.3:F0} deg");
                Check.That(most > 80, $"{name} only leaned {most:F0} deg");
            }
            return string.Join(", ", results);
        });
        Check.Test("crash: head-on into a wall", () =>
        {
            var wall = new With(new Block(30, 0, 0, 0.6, 16, 2));
            var results = new List<string>();
            foreach (string name in Cars)
                foreach (double speed in new[] { 8.0, 30 })
                {
                    var car = Car(name, wall);
                    car.Place(0, 0, 0, speed);
                    double back = 0, nose = 0;
                    Drive(car, 45 / speed + 1, new(), () =>
                    {
                        back = Math.Min(back, car.Body.Forward);
                        nose = Math.Max(nose, car.Body.ToWorld(new(car.Spec.CgToFrontBumper, 0, 0.5)).X);
                        Check.That(Sane(car), $"{name} blew up");
                    });
                    Check.That(nose < 29.7 + 0.1 && back > -0.4 * speed, $"{name} at {speed} m/s: nose reached {nose:F2} m, bounced at {back:F1} m/s");
                    if (name == "mustang_gt") results.Add($"{speed * 3.6:F0} km/h bounces back at {-back * 3.6:F0}");
                }
            return "every car; the Mustang at " + string.Join(", ", results);
        });
        Check.Test("crash: a glancing wall turns the car and lets it carry on", () =>
        {
            var car = Car(terrain: new With(new Block(60, 0, 0, 120, 0.4, 1)));
            car.Place(0, -4, 0.15, 25);
            double closest = -9;
            Drive(car, 3, new(), () => closest = Math.Max(closest, car.Wheels.Max(w => car.Body.ToWorld(w.Hub).Y)));
            Check.That(closest < 0.1 && car.Body.Forward > 12 && Tilt(car) < 30, $"wheels reached {closest:F2}, {car.Body.Forward:F1} m/s, tilt {Tilt(car):F0}");
            return $"keeps {car.Body.Speed * 3.6:F0} of 90 km/h, now heading {car.Body.Heading * 57.3:F0} deg";
        });
        Check.Test("crash: climbs a 12 cm kerb, and stands on it", () =>
        {
            var results = new List<string>();
            foreach (string name in Cars)
            {
                var car = Car(name, new With(new Block(35, 0, 0, 20, 10, 0.12)));
                car.Place(10, 0, 0, 6);
                double hardest = 0;
                Drive(car, 9, new(), () => { hardest = Math.Max(hardest, car.Wheels.Max(w => w.Contact.Load)); if (car.Body.X > 33) car.Update(new(Brake: 1), Tick); });
                Drive(car, 3, new(Brake: 1));
                Check.That(Math.Abs(car.Body.Origin.Z - 0.12) < 0.01 && car.Body.X is > 25 and < 45, $"{name} ended at {car.Body.X:F1} m, {car.Body.Origin.Z:F3} m high");
                results.Add($"{hardest / 1000:F0}");
            }
            return $"at 22 km/h every car, hardest hits {string.Join(", ", results)} kN";
        });
        Check.Test("crash: sliding sideways into a kerb can trip the car over", () =>
        {
            double Slide(string name, double speed)
            {
                var car = Car(name, new With(new Block(0, 12, 0, 60, 0.4, 0.22)));
                car.Place(0, 0, 0);
                car.Body.Push(new(0, speed, 0));
                double most = 0;
                Drive(car, 5, new(Handbrake: 1), () => { most = Math.Max(most, Tilt(car)); Check.That(Sane(car), $"{name} blew up"); });
                return most;
            }
            double slow = Slide("mustang_gt", 13), fast = Slide("mustang_gt", 27);
            Check.That(slow < 45 && fast > 80, $"leans {slow:F0} deg at 47 km/h, {fast:F0} deg at 97 km/h");
            return $"the Mustang leans {slow:F0} deg at 47 km/h, and rolls {fast:F0} deg at 97 km/h";
        });
        Check.Test("crash: hard cornering on the level slides instead of rolling", () =>
        {
            foreach (string name in Cars)
            {
                var car = Car(name);
                car.Place(0, 0, 0, 30);
                double most = 0;
                Drive(car, 5, new(Throttle: 0.5, Steer: 1), () => most = Math.Max(most, Tilt(car)));
                Check.That(most < 15, $"{name} leaned {most:F0} deg");
            }
            return "every car at 108 km/h";
        });
        Check.Test("crash: random driving among the walls and ramps stays finite", () =>
        {
            int flips = 0;
            double fastest = 0;
            Parallel.For(0, 12, seed =>
            {
                var random = new Random(seed);
                var car = Car(Cars[seed % 6], Ground);
                void Start() => car.Place(random.NextDouble() * 500, random.NextDouble() * 70 - 35, random.NextDouble() * 6.3, random.NextDouble() * 40);
                Start();
                for (int i = 0; i < 300; i++)
                {
                    Drive(car, 0.2, new(random.Next(3) > 0 ? 1 : 0, random.Next(5) == 0 ? 1 : 0, random.Next(3) - 1, random.Next(10) == 0 ? 1 : 0));
                    double height = car.Body.ToWorld(car.Body.SprungCentre).Z - Ground.Height(car.Body.X, car.Body.Y);
                    Check.That(Sane(car) && car.Body.Speed < 100 && height is > 0 and < 15, $"seed {seed}, input {i}: {car.Body.Speed:F0} m/s, {height:F1} m up");
                    lock (Ground) fastest = Math.Max(fastest, car.Body.Spin.Length);
                    if (car.Overturned) { Interlocked.Increment(ref flips); Start(); }
                }
            });
            return $"720 s, overturned {flips} times, fastest spin {fastest:F0} rad/s";
        });
        Check.Test("3D: speed of the simulation among the walls", () =>
        {
            var car = Car(terrain: Ground);
            car.Place(0, 0, 0, 10);
            Drive(car, 2, new(Throttle: 0.3));
            var clock = System.Diagnostics.Stopwatch.StartNew();
            Drive(car, 16, new(Throttle: 0.5, Steer: 0.3));
            return $"{clock.Elapsed.TotalMilliseconds / 2000:F3} ms per 8 ms tick";
        });
    }
}
