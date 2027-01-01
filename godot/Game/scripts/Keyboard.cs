using CityDriver.Sim;
using Godot;

namespace CityDriver;

/// <summary>Keys are switches: every control is either fully on or fully off.</summary>
public static class Keyboard
{
    public static Controls Read() => new(
        Throttle: On(Key.W, Key.Up), Brake: On(Key.S, Key.Down),
        Steer: On(Key.A, Key.Left) - On(Key.D, Key.Right), Handbrake: On(Key.Space),
        ShiftUp: On(Key.E) > 0, ShiftDown: On(Key.Q) > 0);

    public static bool Recover => On(Key.R) > 0;
    public static bool Start => On(Key.I) > 0;

    static double On(params Key[] keys) => keys.Any(Input.IsPhysicalKeyPressed) ? 1 : 0;
}
