using CityDriver.Sim;
using Godot;

namespace CityDriver;

/// <summary>
/// A game controller, named here as on a PS5 one: R2 throttle, L2 brake, left stick to steer, cross handbrake. Every
/// connected controller works.
/// </summary>
public static class Gamepad
{
    // Sticks and triggers seldom rest at exactly zero. Travel is measured from the end of this, so there is no jump.
    const double StickRest = 0.08, TriggerRest = 0.04;
    // Makes small movements of the stick steer less: 1 is a straight line, and higher is gentler near the middle. It
    // grows with speed, because the faster a car goes the less steering it takes to use all of its grip. Full stick is
    // always full lock, to catch a slide at any speed.
    const double SteeringCurve = 1.7, FastSteeringCurve = 2.2, Fast = 150 / 3.6;
    // A thumb cannot feel the front tyres pull the steering wheel towards a slide, so the less the stick is pushed, the
    // more the wheel is left to them. At full stick the driver has all of it.
    const double MostSlack = 0.85;
    // A curve for the triggers too. Half the brakes already lock the wheels, and half the throttle gives most of an engine's
    // torque, so this spreads the useful part over more of the trigger. That changes little with speed.
    const double PedalCurve = 1.5;

    /// <summary>For tests: read only this controller, which need not exist.</summary>
    public static int? Pretend { get; set; }

    /// <param name="speed">Of the car, m/s.</param>
    public static Controls Read(double speed) => new(
        Throttle: Pressed(JoyAxis.TriggerRight), Brake: Pressed(JoyAxis.TriggerLeft), Steer: -Curved(Stick(JoyAxis.LeftX), speed),
        Handbrake: On(JoyButton.A) ? 1 : 0, ShiftUp: On(JoyButton.RightShoulder), ShiftDown: On(JoyButton.LeftShoulder), Slack: MostSlack * (1 - Math.Abs(Stick(JoyAxis.LeftX))));

    /// <summary>The right stick, for looking around: to the right, and down. -1 to 1.</summary>
    public static Vector2 Look => new((float)Stick(JoyAxis.RightX), (float)Stick(JoyAxis.RightY));
    public static bool Recover => On(JoyButton.Y);
    public static bool Start => On(JoyButton.Start);

    static int[] _devices = [];
    static ulong _asked = ulong.MaxValue;

    // Asking Godot is slow, so only once a tick.
    static int[] Devices
    {
        get
        {
            if (Pretend is { } device) return [device];
            if (_asked == Engine.GetPhysicsFrames()) return _devices;
            _asked = Engine.GetPhysicsFrames();
            return _devices = [.. Input.GetConnectedJoypads()];
        }
    }

    static bool On(JoyButton button) => Devices.Any(d => Input.IsJoyButtonPressed(d, button));
    static double Pressed(JoyAxis axis) => Devices.Select(d => Math.Pow(Beyond(Input.GetJoyAxis(d, axis), TriggerRest), PedalCurve)).DefaultIfEmpty().Max();
    static double Stick(JoyAxis axis) => Devices.Select(d => (double)Input.GetJoyAxis(d, axis)).Select(v => Math.Sign(v) * Beyond(Math.Abs(v), StickRest)).DefaultIfEmpty().MaxBy(Math.Abs);
    static double Curved(double value, double speed) =>
        Math.Sign(value) * Math.Pow(Math.Abs(value), double.Lerp(SteeringCurve, FastSteeringCurve, Math.Min(speed / Fast, 1)));
    static double Beyond(double value, double rest) => Math.Clamp((value - rest) / (1 - rest), 0, 1);
}
