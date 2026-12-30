namespace CityDriver.Sim.Drivetrain;

/// <summary>A direction in the car's own axes.</summary>
public readonly record struct Direction(double Forward, double Left, double Up);

/// <summary>Where someone is listening from: metres from the point on the road below the car's centre of gravity.</summary>
public readonly record struct Ear(double Forward, double Left, double Up, Direction Look);

/// <summary>
/// Something that can be heard. The game publishes and listens; one other thread renders. No other
/// member may be used from that thread, and it must have finished before the source is disposed.
/// </summary>
public interface ISoundSource
{
    const int SampleRate = 48000;

    /// <summary>Tells the sound what the car is doing, once per tick.</summary>
    void Publish(double speed);
    /// <summary>Moves the listener, taking this long to get there. 0 jumps.</summary>
    void Listen(in Ear ear, double seconds);
    void Render(Span<float> left, Span<float> right, float volume);
}
