using CityDriver.Sim;

namespace CityDriver;

/// <summary>
/// The keyboard and the controller together, both always live. For each control, whichever is pushed further wins, so
/// one that nobody touches changes nothing.
/// </summary>
public static class Driver
{
    static bool _pad;       // the controller was used last

    /// <param name="speed">Of the car, m/s.</param>
    public static Controls Read(double speed)
    {
        Controls keys = Keyboard.Read(), pad = Gamepad.Read(speed);
        if (keys != new Controls()) _pad = false;
        else if (pad with { Slack = 0 } != new Controls()) _pad = true;
        return new(Math.Max(keys.Throttle, pad.Throttle), Math.Max(keys.Brake, pad.Brake), Math.Abs(keys.Steer) >= Math.Abs(pad.Steer) ? keys.Steer : pad.Steer,
            Math.Max(keys.Handbrake, pad.Handbrake), keys.ShiftUp || pad.ShiftUp, keys.ShiftDown || pad.ShiftDown,
            // Keys hold the steering wheel rigid, as they always have.
            _pad ? pad.Slack : 0);
    }

    public static bool Recover => Keyboard.Recover || Gamepad.Recover;
    public static bool Start => Keyboard.Start || Gamepad.Start;
}
