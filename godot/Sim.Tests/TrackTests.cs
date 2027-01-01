using CityDriver.Sim.Cars;
using CityDriver.Sim.Terrain;
using static CityDriver.Sim.SimMath;

namespace CityDriver.Sim.Tests;

/// <summary>The raised stunt tracks, one at a time.</summary>
static class TrackTests
{
    const double Tick = 1 / 125.0;
    static readonly string[] Cars = ["mustang_gt", "aventador", "audi_s1", "porsche_930", "skyline_r34", "gwagon", "wrangler", "fiat126", "focus_rs", "rx7", "stuntcar"];
    static readonly ProvingGround Ground = new();
    static StuntTrack Track = Ground.Tracks[0];

    static Vehicle Car(string name, double along, double left = 0, double turn = 0, double speed = 0)
    {
        var car = CarFactory.Build(CarSpec.Parse(File.ReadAllText(Path.Combine(AppContext.BaseDirectory, $"cars/{name}.json"))));
        car.Terrain = Ground;
        var at = Track.At(along, left);
        car.Place(at.X, at.Y, at.Heading + turn, speed);
        return car;
    }

    static void Drive(Vehicle car, double seconds, Controls controls, Action? each = null)
    {
        for (int i = 0; i < Math.Round(seconds / Tick); i++) { car.Update(controls, Tick); each?.Invoke(); }
    }

    static bool OnTrack(Vehicle car) => Track.Nearest(car.Body.X, car.Body.Y, StuntTrack.Width / 2) is { } s && car.Body.Origin.Z > Track.Height(s) - 0.5;

    public static void Run()
    {
        foreach (var track in Ground.Tracks)
        {
            Track = track;
            RunOn(track);
        }
    }

    static void RunOn(StuntTrack track)
    {
        Check.Test($"{track.Name}: closed, smooth, and well above the ground", () =>
        {
            double jump = 0, lowest = 99, highest = 0;
            for (double s = 0; s < Track.Length; s += 0.05)
                foreach (double left in new[] { -4.9, 0, 4.9 })
                {
                    var a = Track.At(s, left); var b = Track.At(s + 0.05, left);
                    Check.That(Hypot(a.X - b.X, a.Y - b.Y) < 0.06, $"the centre line jumps at {s:F1} m");
                    var back = Track.Nearest(a.X, a.Y, 6);
                    Check.That(back is { } p && Math.Abs(p.Left - left) < 1e-6 && Math.Abs(Math.IEEERemainder(p.Along - s, Track.Length)) < 1e-6, $"{s:F1} m, {left} m left is found at {back}");
                    if (Track.Gaps.Any(g => s + 0.05 >= g.From && s <= g.To)) continue;
                    jump = Math.Max(jump, Math.Abs(Track.Height(a) - Track.Height(b)));
                    double above = Track.Height(a) - Ground.Height(a.X, a.Y);
                    (lowest, highest) = (Math.Min(lowest, above), Math.Max(highest, above));
                    // The slope that the tyres feel is the slope of the road.
                    var road = Track.Above(a.X, a.Y)!.Value;
                    double Up(double dx, double dy) => Track.Above(a.X + dx, a.Y + dy)?.Height ?? double.NaN;
                    double sx = (Up(0.01, 0) - Up(-0.01, 0)) / 0.02;
                    if (!double.IsNaN(sx)) Check.Near(-road.NormalX / road.NormalZ, sx, 0, 0.01, $"slope at {s:F1} m");
                }
            Check.That(jump < 0.02 && lowest > 0.8, $"steps {jump:F3} m, lowest {lowest:F1} m");
            return $"{Track.Length:F0} m round, {lowest:F1} to {highest:F1} m high";
        });
        Check.Test($"{track.Name}: every car can drive a lap", () =>
        {
            var results = Cars.AsParallel().AsOrdered().Select(name => Lap(name, 18, 24)).ToList();
            return string.Join(", ", results);
        });
        Check.Test($"{track.Name}: driving off the edge drops the car to the ground", () =>
        {
            var results = Cars.AsParallel().AsOrdered().Select(name =>
            {
                var car = Car(name, 60, 0, 0.5, 14);
                double low = 99;
                Drive(car, 6, new(Throttle: 0.3), () => { low = Math.Min(low, car.Body.ToWorld(new(0, 0, car.Spec.CgHeight)).Z - Ground.Height(car.Body.X, car.Body.Y)); });
                Check.That(!OnTrack(car) && double.IsFinite(car.Body.X) && low > 0, $"{name}: on the track {OnTrack(car)}, lowest {low:F2} m");
                Check.That(car.Body.ToWorld(new(0, 0, car.Spec.CgHeight)).Z < 2.5, $"{name} hangs at {car.Body.Origin.Z:F1} m");
                return name;
            }).ToList();
            return $"{results.Count} cars";
        });
        Check.Test($"{track.Name}: a car that fell off is put back where it stays on, and can still jump the gap", () =>
        {
            Parallel.For(0, (int)(Track.Length / 6), i =>
            {
                string name = Cars[i % Cars.Length];
                var at = Track.Restart(i * 6);
                var car = Car(name, at.Along);
                Drive(car, 3, new(Brake: 1));
                Check.That(Track.Carrying(car.Body) is { } s && Math.Abs(s.Left) < 0.5 && Math.Abs(Math.IEEERemainder(s.Along - at.Along, Track.Length)) < 1.5, $"{name} slid from {at.Along:F0} m to {Track.Carrying(car.Body)}");
            });
            var (from, to) = Track.Gaps[0];
            var results = Cars.AsParallel().AsOrdered().Select(name =>
            {
                foreach (double fell in new[] { from - 1, (from + to) / 2, to + 1 })
                    Check.That(Track.Restart(fell).Along < from - 50, $"put back at {Track.Restart(fell).Along:F0} m after falling at {fell:F0} m");
                double speed = 0;
                string lap = Lap(name, 18, 24, Track.Restart(from).Along, 240, v => speed = v);
                return $"{name} {speed * 3.6:F0} km/h";
            }).ToList();
            return "reaches the gap at " + string.Join(", ", results);
        });
        Check.Test($"{track.Name}: its sides are walls", () =>
        {
            var results = Cars.AsParallel().AsOrdered().Select(name =>
            {
                var at = Track.At(60, -20);
                var car = Car(name, 60);
                car.Place(at.X, at.Y, at.Heading + Math.PI / 2, 14);
                double most = 0, nearest = 99;
                Drive(car, 5, new(), () => { most = Math.Max(most, car.Body.Origin.Z); nearest = Math.Min(nearest, -(Track.Nearest(car.Body.X, car.Body.Y, 40)?.Left ?? -99)); });
                Check.That(most < 1.5 && nearest > 5.5, $"{name}: climbed {most:F1} m, got to {nearest:F1} m from the middle");
                return $"{name} {most:F1} m";
            }).ToList();
            return "hit at 50 km/h, thrown up " + string.Join(", ", results);
        });
        Check.Test($"{track.Name}: a car can hang over the edge and stay", () =>
        {
            var results = new List<string>();
            foreach (string name in Cars)
            {
                // The middle of the right tyres 15 cm past the edge.
                var car = Car(name, 30);
                car.Body.Move(new(0, -StuntTrack.Width / 2 - 0.15 + car.Spec.RearTrack / 2, 0.1));
                Drive(car, 5, new(Brake: 1));
                double lean = Math.Acos(Math.Clamp(car.Body.AxisUp.Z, -1, 1)) * 57.3, speed = car.Body.Speed;
                Check.That(OnTrack(car) && speed < 0.05, $"{name}: on the track {OnTrack(car)}, moving at {speed:F2} m/s, leaning {lean:F0} deg");
                results.Add($"{name} {lean:F0} deg");
            }
            return "leaning " + string.Join(", ", results);
        });
    }

    /// <summary>Steers along the middle, slowing for corners. Returns the lap time and the flights.</summary>
    public static string Lap(string name, double corner, double straight, double? from = null, double? distance = null, Action<double>? atGap = null)
    {
        double start = from ?? Track.Start, end = distance ?? Track.Length;
        var car = Car(name, start);
        Drive(car, 3, new(Brake: 1));
        double done = 0, last = start, time = 0, wide = 0, flight = 0, longest = 0, hardest = 0, top = 0;
        while (done < end)
        {
            var b = car.Body;
            var here = Track.Nearest(b.X, b.Y, 12);
            Check.That(here is not null && b.Origin.Z > Track.Height(here.Value) - 1.5 && !car.Overturned, $"{name} fell off {last:F0} m along, at {b.Speed * 3.6:F0} km/h, after {time:F0} s");
            var at = here!.Value;
            done += Math.IEEERemainder(at.Along - last, Track.Length);
            if (last < Track.Gaps[0].From && at.Along >= Track.Gaps[0].From) atGap?.Invoke(b.Forward);
            last = at.Along;
            wide = Math.Max(wide, Math.Abs(at.Left));
            // Aim at a point ahead on the centre line.
            double v = Math.Max(b.Forward, 3), look = 5 + 0.45 * v;
            var aim = Track.At(at.Along + look);
            double angle = Math.IEEERemainder(Math.Atan2(aim.Y - b.Y, aim.X - b.X) - b.Heading, 2 * Math.PI);
            double road = Math.Atan(2 * car.Spec.WheelBase * Math.Sin(angle) / look);
            double want = Enumerable.Range(0, 7).Any(i => Track.At(at.Along + i * 7).Curve != 0) ? corner : straight;
            double error = want - b.Forward;
            // Ease off when the tyres spin, as a driver would.
            double spin = car.Wheels.Max(w => w.Contact.Saturation), ease = Math.Clamp(2 - spin, 0.1, 1);
            car.Update(new(Throttle: Math.Clamp(error * 0.5 + 0.15, 0, 1) * ease, Brake: Math.Clamp(-error * 0.12 - 0.05, 0, 0.6), Steer: Math.Clamp(road / 0.5 - 0.05 * (b.YawRate - v * 2 * Math.Sin(angle) / look), -1, 1)), Tick);
            time += Tick;
            bool up = car.Wheels.All(w => w.Contact.Load <= 0);
            flight = up ? flight + b.Speed * Tick : 0;
            longest = Math.Max(longest, flight);
            hardest = Math.Max(hardest, car.Wheels.Max(w => w.Contact.Load));
            top = Math.Max(top, b.Forward);
            Check.That(time < 200, $"{name} is only {done:F0} m round after {time:F0} s");
        }
        return $"{name} {time:F0} s (up to {top * 3.6:F0} km/h, flew {longest:F0} m, {wide:F1} m from the middle)";
    }
}
