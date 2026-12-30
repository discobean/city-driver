using CityDriver.Sim.Cars;
using CityDriver.Sim.Terrain;
using static CityDriver.Sim.SimMath;

namespace CityDriver.Sim.Tests;

/// <summary>Hills, banks and jumps.</summary>
static class GroundTests
{
    const double Tick = 1 / 125.0;
    static readonly string[] Cars = ["mustang_gt", "aventador", "audi_s1", "porsche_930", "skyline_r34", "gwagon"];
    static readonly ProvingGround Ground = new();

    static Vehicle Car(string name = "mustang_gt", ITerrain? terrain = null)
    {
        var car = CarFactory.Build(CarSpec.Parse(File.ReadAllText(Path.Combine(AppContext.BaseDirectory, $"cars/{name}.json"))));
        car.Terrain = terrain ?? Ground;
        return car;
    }

    static void Drive(Vehicle car, double seconds, Controls controls, Action? each = null)
    {
        for (int i = 0; i < Math.Round(seconds / Tick); i++) { car.Update(controls, Tick); each?.Invoke(); }
    }

    /// <summary>Puts the car here, already moving.</summary>
    static void Place(Vehicle car, double x, double y, double heading, double speed)
    {
        car.Reset(x, y, heading);
        car.Push(speed);
    }

    /// <summary>Tilts sideways: rises to the left when the grade is positive.</summary>
    sealed class SideSlope(double grade) : ITerrain
    {
        readonly double _n = 1 / Math.Sqrt(1 + grade * grade);
        public Surface Sample(double x, double y) => new(grade * y, 0, -grade * _n, _n, 1);
    }

    public static void Run()
    {
        Check.Test("ground: level where it should be, and no steps", () =>
        {
            Check.That(Ground.Height(0, 0) == 0 && Ground.Height(500, 10) == 0, "the straight is not level");
            double worst = 0, highest = 0, steepest = 0;
            var random = new Random(1);
            for (int i = 0; i < 400000; i++)
            {
                double x = random.NextDouble() * 1600 - 500, y = random.NextDouble() * 1200 - 500;
                double height = Ground.Height(x, y);
                worst = Math.Max(worst, Math.Max(Math.Abs(Ground.Height(x + 0.01, y) - height), Math.Abs(Ground.Height(x, y + 0.01) - height)));
                highest = Math.Max(highest, height);
                if (Math.Abs(y) > 60) steepest = Math.Max(steepest, Math.Sqrt(1 / Sq(Ground.Sample(x, y).NormalZ) - 1));
            }
            // The sides of the roll-over ramp are the steepest thing there is.
            Check.That(worst < 0.04, $"rises {worst} m within a centimetre");
            return $"up to {highest:F1} m high, hills up to {steepest * 100:F0}% steep";
        });
        Check.Test("ground: parks on a 10% side slope without pulling away", () =>
        {
            var car = Car(terrain: new SideSlope(0.10));
            Drive(car, 6, new(Brake: 1));
            double y = car.Body.Y, camber = car.Wheels.Max(w => Math.Abs(w.Contact.Camber));
            Drive(car, 10, new(Brake: 1));
            Check.That(Math.Abs(car.Body.Y - y) < 0.01 && camber < 0.03, $"slid {car.Body.Y - y} m, wheels lean {camber * 57.3:F1} deg");
            return $"moved {Math.Abs(car.Body.Y - y) * 1000:F2} mm in 10 s, wheels lean {camber * 57.3:F1} deg from the road";
        });
        Check.Test("ground: rolling over hills neither gains nor loses energy", () =>
        {
            // With no rolling resistance or drag, speed must come back when the height does.
            var spec = CarSpec.Parse(File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "cars/mustang_gt_simple.json")));
            var car = CarFactory.Build(spec with
            {
                Aerodynamics = new() { Drag = 0 },
                FrontTyres = spec.FrontTyres with { RollingResistance = 0, RollingResistancePerSpeed = 0 },
                RearTyres = spec.RearTyres with { RollingResistance = 0, RollingResistancePerSpeed = 0 },
            });
            car.Terrain = new Waves();
            car.Update(new(Brake: 1, ShiftDown: true), Tick);
            car.Push(15);
            double mass = 1720 + car.Wheels.Sum(w => w.Tyre.Inertia / Sq(w.Contact.Shape.RollingRadius)), low = 1e9, high = 0;
            Drive(car, 30, new(), () =>
            {
                double energy = mass * Sq(car.Body.Forward) / 2 + 1720 * Gravity * car.Terrain.Sample(car.Body.X, 0).Height;
                low = Math.Min(low, energy); high = Math.Max(high, energy);
            });
            Check.That((high - low) / high < 0.06, $"energy varies by {(high - low) / high:P1}");
            return $"varies by {(high - low) / high:P1} over {car.Body.X:F0} m of 2 m hills";
        });
        Check.Test("ground: pulls away uphill and holds on the brakes", () =>
        {
            var results = new List<string>();
            foreach (string name in Cars)
            {
                var car = Car(name, new Slope(0.15));
                Drive(car, 4, new(Brake: 1));
                double x = car.Body.X, back = 0;
                Drive(car, 5, new(Throttle: 1), () => back = Math.Max(back, x - car.Body.X));
                results.Add($"{name} rolls back {back:F2} m, then climbs {car.Body.X - x:F0} m");
            }
            Check.That(results.All(r => !r.Contains("climbs -") && !r.Contains("climbs 0")), string.Join("; ", results));
            string all = string.Join("; ", results);
            return all;
        });
        foreach (var (ramp, speeds) in new[] { (0, new[] { 10.0, 15, 20 }), (1, [12, 17, 22]), (2, [15, 20, 25]) })
            Check.Test($"ground: ramp {ramp + 1} at {string.Join(", ", speeds.Select(s => $"{s * 3.6:F0}"))} km/h", () => Jump(ramp, speeds));
        Check.Test("suspension: anti-roll bars cut lean, not ride, and can be left off", () =>
        {
            string file = File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "cars/gwagon.json"));
            Vehicle With(double? front, double? rear)
            {
                var spec = CarSpec.Parse(file);
                var chassis = System.Text.Json.Nodes.JsonNode.Parse(spec.Chassis.GetRawText())!.AsObject();
                foreach (var (key, value) in new[] { ("frontAntiRoll", front), ("rearAntiRoll", rear) })
                    if (value is null) chassis.Remove(key); else chassis[key] = value;
                var car = CarFactory.Build(spec with { Chassis = System.Text.Json.JsonSerializer.SerializeToElement(chassis) });
                car.Terrain = new FlatTerrain();
                return car;
            }
            double Lean(Vehicle car)
            {
                car.Place(0, 0, 0, 16);
                double sum = 0;
                Drive(car, 4, new(Throttle: 0.25, Steer: 0.12), () => sum = 0.95 * sum + 0.05 * Math.Abs(car.Body.Roll));
                return sum * 57.3;
            }
            // Dropped level, both sides move together and the bars must not be felt.
            double Bounce(Vehicle car)
            {
                Drive(car, 2, new(Brake: 1)); car.Lift(0.2);
                double low = 1;
                Drive(car, 1, new(Brake: 1), () => low = Math.Min(low, car.Body.Origin.Z));
                return low;
            }
            double none = Lean(With(null, null)), zero = Lean(With(0, 0)), front = Lean(With(40000, null)), rear = Lean(With(null, 40000)), both = Lean(With(40000, 40000));
            Check.That(none == zero, $"left out {none}, zero {zero}");
            Check.That(front < 0.75 * none && rear < 0.75 * none && both < Math.Min(front, rear), $"none {none:F1}, front {front:F1}, rear {rear:F1}, both {both:F1} deg");
            Check.Near(Bounce(With(40000, 40000)), Bounce(With(0, 0)), 0, 1e-6, "lowest point after a drop");
            return $"leans {none:F1} deg with none, {front:F1} with a front bar, {rear:F1} with a rear one, {both:F1} with both; same ride";
        });
        Check.Test("ground: humps at 40 and 70 km/h", () =>
        {
            double worst = 0;
            foreach (string name in Cars)
                foreach (double speed in new[] { 11.0, 19 })
                {
                    var car = Car(name);
                    Place(car, 50, 14, 0, speed);
                    Drive(car, 160 / speed, new(Throttle: 0.15), () => worst = Math.Max(worst, car.Wheels.Max(w => w.Contact.Load)));
                    Check.That(!car.Overturned && car.Body.X > 180 && Math.Abs(car.Body.Y - 14) < 3, $"{name} at {speed} m/s: crashed {car.Overturned}, at {car.Body.X:F0}, {car.Body.Y:F1}");
                }
            return $"every car, hardest hit {worst / 1000:F0} kN on one wheel";
        });
        Check.Test("ground: the banked ring lets a car corner with less steering", () =>
        {
            double Steer(ITerrain ground)
            {
                var car = Car(terrain: ground);
                const double r = 62, v = 19;
                Place(car, 120 + r, 215, Math.PI / 2, v);
                double sum = 0;
                int n = 0;
                for (int i = 0; i < 14 / Tick; i++)
                {
                    double dx = car.Body.X - 120, dy = car.Body.Y - 215, radius = Hypot(dx, dy);
                    // Follow the circle: steer towards its tangent, and back to the right radius.
                    double wanted = Math.Atan2(dy, dx) + Math.PI / 2 + Math.Clamp((radius - r) * 0.06, -0.4, 0.4);
                    double error = Math.IEEERemainder(wanted - car.Body.Heading, 2 * Math.PI);
                    double steer = Math.Clamp(0.09 + 2.2 * error - 0.25 * (car.Body.YawRate - v / r), -1, 1);
                    car.Update(new(Throttle: Math.Clamp((v - car.Body.Speed) * 0.4 + 0.12, 0, 1), Steer: steer), Tick);
                    if (i > 5 / Tick) { sum += car.Wheels[0].Contact.Saturation + car.Wheels[1].Contact.Saturation; n += 2; }
                    Check.That(Math.Abs(radius - r) < 8 && !car.Overturned, $"left the ring at radius {radius:F1}");
                }
                return sum / n;
            }
            double banked = Steer(Ground), level = Steer(new FlatTerrain());
            Check.That(banked < 0.85 * level, $"front tyres at {banked:P0} of their grip, {level:P0} on the level");
            return $"front tyres at {banked:P0} of peak slip, {level:P0} on the level, at 68 km/h";
        });
        Check.Test("ground: random driving in the hills stays finite", () =>
        {
            int crashes = 0;
            Parallel.For(0, 6, seed =>
            {
                var random = new Random(seed);
                var car = Car(Cars[seed]);
                Place(car, 200, -250, 0, 10);
                for (int i = 0; i < 600; i++)
                {
                    Drive(car, 0.2, new(random.Next(3) > 0 ? 1 : 0, random.Next(5) == 0 ? 1 : 0, random.Next(3) - 1, random.Next(10) == 0 ? 1 : 0));
                    Check.That(double.IsFinite(car.Body.X + car.Body.Heading + car.Drivetrain.EngineRpm + car.Body.Origin.Z) && car.Body.Speed < 100, $"{Cars[seed]}, input {i}: {car.Body.Speed} m/s");
                    if (car.Overturned) { Interlocked.Increment(ref crashes); Place(car, 200, -250, random.NextDouble() * 6, 10); }
                }
            });
            return $"720 s, {crashes} crashes";
        });
    }

    sealed class Waves : ITerrain
    {
        public Surface Sample(double x, double y)
        {
            double slope = Math.Sin(x / 20) / 20, n = 1 / Math.Sqrt(1 + slope * slope);
            return new(1 - Math.Cos(x / 20), -slope * n, 0, n, 1);
        }
    }

    static string Jump(int index, double[] speeds)
    {
        var ramp = (Ramp)Ground.Features[index];
        var results = new List<string>();
        foreach (double speed in speeds)
        {
            double longest = 0, highest = 0, hardest = 0;
            foreach (string name in Cars)
            {
                var car = Car(name);
                Place(car, ramp.X - 8, ramp.Y, 0, speed);
                double from = 0, flight = 0, pitch = 0;
                bool flying = false;
                Drive(car, 60 / speed + 3, new(Throttle: 0.15), () =>
                {
                    bool up = car.Wheels.All(w => w.Contact.Load <= 0);
                    if (up && !flying) from = car.Body.X;
                    if (up) highest = Math.Max(highest, car.Body.Origin.Z - Ground.Height(car.Body.X, car.Body.Y));
                    flying = up;
                    if (flying) flight = Math.Max(flight, car.Body.X - from);
                    pitch = Math.Max(pitch, Math.Abs(car.Body.Pitch));
                    hardest = Math.Max(hardest, car.Wheels.Max(w => w.Contact.Load));
                });
                Check.That(!car.Overturned, $"{name} at {speed * 3.6:F0} km/h crashed: flew {flight:F1} m, pitched {pitch * 57.3:F0} deg");
                Check.That(Math.Abs(car.Body.Y - ramp.Y) < 4 && car.Drivetrain.Running, $"{name} at {speed * 3.6:F0} km/h drifted to {car.Body.Y - ramp.Y:F1} m, running {car.Drivetrain.Running}");
                longest = Math.Max(longest, flight);
            }
            results.Add($"{speed * 3.6:F0} km/h flies {longest:F0} m, {highest:F1} m up, lands with {hardest / 1000:F0} kN");
        }
        return string.Join("; ", results);
    }
}
