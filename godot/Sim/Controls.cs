namespace CityDriver.Sim;

/// <summary>
/// What the driver asks for. Pedals and handbrake are 0..1, steering is -1 (full right) to
/// +1 (full left). The physics accepts any value in between; a keyboard only sends the ends.
/// </summary>
public readonly record struct Controls(
    double Throttle = 0, double Brake = 0, double Steer = 0, double Handbrake = 0,
    bool ShiftUp = false, bool ShiftDown = false);
