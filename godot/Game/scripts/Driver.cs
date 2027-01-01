using CityDriver.Sim;

namespace CityDriver;

/// <summary>
/// The keyboard and the controller together, both always live. For each control, whichever is pushed further wins, so
/// one that nobody touches changes nothing.
/// </summary>
public static class Driver
{
    public static Controls Read()
    {
        Controls keys = Keyboard.Read(), pad = Gamepad.Read();
        return new(Math.Max(keys.Throttle, pad.Throttle), Math.Max(keys.Brake, pad.Brake), Math.Abs(keys.Steer) >= Math.Abs(pad.Steer) ? keys.Steer : pad.Steer,
            Math.Max(keys.Handbrake, pad.Handbrake), keys.ShiftUp || pad.ShiftUp, keys.ShiftDown || pad.ShiftDown);
    }

    public static bool Recover => Keyboard.Recover || Gamepad.Recover;
    public static bool Start => Keyboard.Start || Gamepad.Start;
}
