namespace CityDriver.Sim;

public static class SimMath
{
    public const double Gravity = 9.81;
    /// <summary>Multiply rad/s by this to get rpm.</summary>
    public const double ToRpm = 60 / (2 * Math.PI);

    public static double Hypot(double a, double b) => Math.Sqrt(a * a + b * b);
    public static double Sq(double a) => a * a;

    /// <summary>Moves a value towards a target by at most maxDelta: a rate-limited actuator.</summary>
    public static double Approach(double current, double target, double maxDelta)
    {
        double d = target - current;
        return Math.Abs(d) <= maxDelta ? target : current + Math.Sign(d) * maxDelta;
    }

    /// <summary>Roll and pitch inertia of a uniform box.</summary>
    public static (double Roll, double Pitch) BoxInertia(double mass, double length, double width, double height) =>
        (mass * (width * width + height * height) / 12, mass * (length * length + height * height) / 12);
}
