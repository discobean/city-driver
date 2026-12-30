namespace CityDriver.Sim.Chassis;

/// <summary>Forces on the chassis from the previous substep.</summary>
/// <param name="AccelForward">Tyre force along the car divided by its mass, m/s^2.</param>
/// <param name="AccelLeft">Tyre force to the car's left divided by its mass, m/s^2.</param>
/// <param name="PitchTorque">Reaction from speeding up or slowing the wheels, Nm. Positive lifts the nose.</param>
public readonly record struct ChassisInput(double AccelForward, double AccelLeft, double PitchTorque);

/// <summary>Suspension: carries the body and decides how hard each tyre is pressed onto the road.</summary>
public interface IChassis
{
    /// <summary>Body height above its rest position, m.</summary>
    double Heave { get; }
    /// <summary>Body lean, rad. Positive raises the left side.</summary>
    double Roll { get; }
    /// <summary>Positive raises the nose, rad.</summary>
    double Pitch { get; }
    /// <summary>True once the car has rolled over or is resting on its body, which this model does not cover.</summary>
    bool Crashed { get; }

    void Update(in ChassisInput input, ReadOnlySpan<double> roadHeights, double h);
    /// <summary>Force between tyre and road, N, before allowing for slope.</summary>
    double WheelLoad(int wheel);
    /// <summary>How far the tyre is squashed, m.</summary>
    double TyreDrop(int wheel);
    /// <summary>Height of the wheel's centre, m, on the same scale as the road height.</summary>
    double HubHeight(int wheel);
    /// <summary>Lifts the whole car and lets it fall.</summary>
    void Lift(double height);
    void Reset();
}
