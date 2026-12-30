using CityDriver.Sim.Powerplant;
using static CityDriver.Sim.SimMath;

namespace CityDriver.Sim.Tests;

/// <summary>Whole-car behaviour that has to come out of the physics.</summary>
static class BehaviourTests
{
    static void Drive(Vehicle car, double seconds, Controls controls, Action? each = null)
    {
        for (int i = 0; i < seconds * Vehicle.TickRate; i++) { car.Update(controls); each?.Invoke(); }
    }

    static Vehicle InNeutral()
    {
        var car = Traces.Mustang();
        car.Update(new(Brake: 1, ShiftDown: true));
        car.Update(new(Brake: 1));
        Check.That(car.Drivetrain.GearLabel == "N", $"expected N, got {car.Drivetrain.GearLabel}");
        return car;
    }

    static double Rpm(Vehicle car) => car.Drivetrain.EngineRpm;

    public static void Run()
    {
        Check.Test("idles against the brakes in Drive", () =>
        {
            var car = Traces.Mustang();
            double lowest = double.MaxValue;
            Drive(car, 5, new(Brake: 1), () => lowest = Math.Min(lowest, Rpm(car)));
            Check.That(car.Drivetrain.Running, "the engine stalled");
            Check.Near(Rpm(car), 700, 0.01, 0, "idle rpm");
            Check.That(car.Body.Speed < 1e-6, $"moved at {car.Body.Speed} m/s");
            return $"settles at {Rpm(car):F0} rpm, lowest {lowest:F0}";
        });
        Check.Test("creeps in Drive with no pedals", () =>
        {
            var car = Traces.Mustang();
            Drive(car, 8, new());
            Check.That(car.Drivetrain.Running && car.Body.Forward is > 0.5 and < 5, $"speed {car.Body.Forward}");
            return $"{car.Body.Forward * 3.6:F1} km/h";
        });
        Check.Test("settles back to idle after revving", () =>
        {
            var car = InNeutral();
            Drive(car, 1, new(Throttle: 1, Brake: 1));
            double peak = Rpm(car), lowest = double.MaxValue;
            Drive(car, 5, new(Brake: 1), () => lowest = Math.Min(lowest, Rpm(car)));
            Check.Near(Rpm(car), 700, 0.01, 0, "idle rpm");
            Check.That(lowest > 550, $"dipped to {lowest:F0} rpm");
            return $"from {peak:F0} rpm, lowest {lowest:F0}";
        });
        Check.Test("an overloaded engine stalls, then restarts", () =>
        {
            var e = new CombustionEngine(new() { PeakTorque = 542, PeakTorqueRpm = 4250, PeakPowerKw = 324, PeakPowerRpm = 6500, IdleRpm = 700, RedlineRpm = 7000, EngineBraking = 28, Inertia = 0.26 });
            void Spin(double load, double seconds) { for (int i = 0; i < seconds * 480; i++) { e.Update(0, 1 / 480.0); e.Spin(e.Omega > 0 ? load : 0, 1 / 480.0); } }
            Spin(150, 1);
            Check.That(!e.Running, "survived 150 Nm at idle");
            Spin(0, 3);
            e.Start();
            Spin(0, 3);
            Check.That(e.Running, "did not restart");
            return $"back at {e.Omega * ToRpm:F0} rpm";
        });
        Check.Test("coasts to a complete stop", () =>
        {
            var car = InNeutral();
            car.Body.VelocityX = 5;
            foreach (var w in car.Wheels) w.Omega = 5 / w.Tyre.Radius;
            Drive(car, 5, new());
            double v = car.Body.Forward;
            Drive(car, 1, new());
            double slowing = v - car.Body.Forward;
            Drive(car, 55, new());
            double x = car.Body.X;
            Drive(car, 5, new());
            Check.Near(slowing, 0.013 * Gravity, 0.15, 0, "deceleration");
            Check.That(car.Body.Speed < 1e-6 && Math.Abs(car.Body.X - x) < 1e-6, $"still moving at {car.Body.Speed} m/s");
            return $"slows at {slowing:F3} m/s^2, rolls {x:F1} m, then rests";
        });
        Check.Test("holds on a 15% slope with the brakes on", () =>
        {
            var car = Traces.Mustang();
            car.Terrain = new Slope();
            Drive(car, 3, new(Brake: 1));
            double x = car.Body.X;
            Drive(car, 10, new(Brake: 1));
            Check.That(Math.Abs(car.Body.X - x) < 1e-3, $"slid {car.Body.X - x} m");
            return $"moved {Math.Abs(car.Body.X - x):E1} m in 10 s";
        });
        Check.Test("left and right turns mirror exactly", () =>
        {
            Vehicle a = Traces.Mustang(), b = Traces.Mustang();
            foreach (var (c, s) in new[] { (a, 1), (b, -1) })
            {
                Drive(c, 3, new(Throttle: 0.6));
                Drive(c, 2, new(Throttle: 0.3, Steer: s));
            }
            Check.Near(a.Body.Y, -b.Body.Y, 1e-6, 1e-6, "sideways position");
            Check.That(a.Body.Heading > 0.2, $"positive steer should turn left, heading {a.Body.Heading}");
            return $"heading {a.Body.Heading * 57.3:F1} deg";
        });
        Check.Test("full brakes lock the wheels and stop the car", () =>
        {
            var car = Traces.Mustang();
            Drive(car, 60, new(Throttle: 1));
            double top = car.Body.Forward;
            while (car.Body.Forward > 27.78) car.Update(new(Brake: 0.3));
            double x = car.Body.X;
            bool locked = false;
            // It stops in about 3.5 s, then rocks on its wound-up tyres until that dies away.
            Drive(car, 12, new(Brake: 1), () => locked |= car.Body.Forward > 5 && car.Wheels[0].Omega == 0);
            Check.That(locked, "front wheels never locked");
            Check.That(car.Body.Speed < 1e-6, "did not stop");
            Check.That(car.Body.X - x is > 35 and < 75, $"stopped in {car.Body.X - x} m");
            return $"100-0 km/h in {car.Body.X - x:F1} m, top speed {top * 3.6:F0} km/h";
        });
        Check.Test("the handbrake locks the rear wheels only", () =>
        {
            var car = Traces.Mustang();
            while (car.Body.Forward < 50 / 3.6) car.Update(new(Throttle: 1));
            double time = 0;
            while ((car.Wheels[2].Omega != 0 || car.Wheels[3].Omega != 0) && time < 2) { car.Update(new(Handbrake: 1)); time += 1.0 / Vehicle.TickRate; }
            Check.That(time < 1, $"not locked after {time:F2} s");
            Check.That(car.Body.Forward > 5 && car.Wheels[0].Omega > 5 && car.Wheels[1].Omega > 5, "the front wheels should keep rolling");
            return $"locked after {time:F2} s from 50 km/h";
        });
        Check.Test("the lock-up clutch joins engine and turbine smoothly", () =>
        {
            var car = Traces.Mustang();
            Drive(car, 6, new(Throttle: 1));
            double jump = 0, last = car.Drivetrain.EngineRpm / ToRpm, previousSpeed = car.Body.Forward, jerk = 0;
            int gear = car.Drivetrain.Gear;
            Drive(car, 12, new(Throttle: 0.4), () =>
            {
                if (car.Drivetrain.Gear == gear) { jump = Math.Max(jump, Math.Abs(car.Drivetrain.EngineRpm / ToRpm - last)); }
                last = car.Drivetrain.EngineRpm / ToRpm; gear = car.Drivetrain.Gear;
                jerk = Math.Max(jerk, Math.Abs(car.Body.Forward - previousSpeed)); previousSpeed = car.Body.Forward;
            });
            Check.That(jump * ToRpm < 150 && jerk < 0.05, $"jumped {jump * ToRpm:F0} rpm, {jerk:F3} m/s in one tick");
            return $"largest engine speed change per tick {jump * ToRpm:F0} rpm, speed change {jerk:F3} m/s";
        });
        Check.Test("lifting off slows the car and spins the engine from the wheels", () =>
        {
            var car = Traces.Mustang();
            Drive(car, 8, new(Throttle: 1));
            double v = car.Body.Forward, worst = 0;
            Drive(car, 3, new(), () => { worst = Math.Max(worst, v - car.Body.Forward); v = car.Body.Forward; });
            Check.That(worst * Vehicle.TickRate < 5, $"deceleration spiked to {worst * Vehicle.TickRate} m/s^2");
            Check.That(Rpm(car) > 900, $"engine at {Rpm(car)} rpm");
            return $"peak {worst * Vehicle.TickRate:F2} m/s^2, engine {Rpm(car):F0} rpm";
        });
        Check.Test("lands a one metre drop and settles", () =>
        {
            var car = InNeutral();
            Drive(car, 1, new(Brake: 1));
            double rest = car.Chassis.Heave;
            car.Chassis.Lift(1);
            double peak = 0;
            Drive(car, 5, new(Brake: 1), () => peak = Math.Max(peak, car.Wheels.Sum(w => w.Contact.Load)));
            Check.Near(car.Chassis.Heave, rest, 0, 1e-4, "ride height");
            Check.That(!car.Chassis.Crashed, "reported a crash");
            Check.Near(car.Wheels.Sum(w => w.Contact.Load), 1720 * Gravity, 1e-3, 0, "weight on tyres");
            return $"peak load {peak / (1720 * Gravity):F1} times the car's weight";
        });
        Check.Test("reverses", () =>
        {
            var car = InNeutral();
            car.Update(new(Brake: 1, ShiftDown: true));
            Drive(car, 3, new(Throttle: 0.4));
            Check.That(car.Drivetrain.GearLabel == "R" && car.Body.Forward < -2, $"{car.Drivetrain.GearLabel} at {car.Body.Forward} m/s");
            return $"{car.Body.Forward * 3.6:F0} km/h";
        });
        Check.Test("stays finite under random driving", () =>
        {
            var random = new Random(1);
            var car = Traces.Mustang();
            for (int i = 0; i < 3000; i++)
            {
                Controls c = new(random.Next(2), random.Next(4) == 0 ? 1 : 0, random.Next(3) - 1, random.Next(6) == 0 ? 1 : 0, random.Next(20) == 0, random.Next(20) == 0);
                Drive(car, 0.2, c);
                Check.That(double.IsFinite(car.Body.X + car.Body.Heading + car.Drivetrain.EngineRpm / ToRpm + car.Chassis.Roll), $"not finite after {i} inputs");
                Check.That(car.Body.Speed < 90, $"impossible speed {car.Body.Speed}");
            }
            return $"600 s, engine running {car.Drivetrain.Running}, crashed {car.Chassis.Crashed}";
        });
        Check.Test("speed of the simulation", () =>
        {
            var car = Traces.Mustang();
            Drive(car, 5, new(Throttle: 1));
            var clock = System.Diagnostics.Stopwatch.StartNew();
            Drive(car, 60, new(Throttle: 0.7, Steer: 0.2));
            return $"{clock.Elapsed.TotalMilliseconds / 7200:F3} ms per tick (a tick is 8.3 ms)";
        });
        double to100 = 0;
        Check.Test("0-100 km/h", () =>
        {
            var car = Traces.Mustang();
            while (car.Body.Forward < 27.78 && to100 < 30) { car.Update(new(Throttle: 1)); to100 += 1.0 / Vehicle.TickRate; }
            Check.That(to100 is > 3.5 and < 7, $"took {to100:F2} s");
            return $"{to100:F2} s";
        });
    }
}
