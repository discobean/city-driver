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

    /// <summary>For tests: read only this controller, which need not exist.</summary>
    public static int? Pretend { get; set; }

    public static Controls Read() => new(
        Throttle: Pressed(JoyAxis.TriggerRight), Brake: Pressed(JoyAxis.TriggerLeft), Steer: -Stick(JoyAxis.LeftX),
        Handbrake: On(JoyButton.A) ? 1 : 0, ShiftUp: On(JoyButton.RightShoulder), ShiftDown: On(JoyButton.LeftShoulder));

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
    static double Pressed(JoyAxis axis) => Devices.Select(d => Beyond(Input.GetJoyAxis(d, axis), TriggerRest)).DefaultIfEmpty().Max();
    static double Stick(JoyAxis axis) => Devices.Select(d => (double)Input.GetJoyAxis(d, axis)).Select(v => Math.Sign(v) * Beyond(Math.Abs(v), StickRest)).DefaultIfEmpty().MaxBy(Math.Abs);
    static double Beyond(double value, double rest) => Math.Clamp((value - rest) / (1 - rest), 0, 1);
}
