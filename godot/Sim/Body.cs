namespace CityDriver.Sim;

public sealed record BodySpec
{
    public required double Mass { get; init; }
    public required double CgHeight { get; init; }
    public required double CgToFrontAxle { get; init; }
    public required double CgToRearAxle { get; init; }
    public required double CgToFrontBumper { get; init; }
    public required double CgToRearBumper { get; init; }
    public required double FrontTrack { get; init; }
    public required double RearTrack { get; init; }
    public required double Width { get; init; }
    /// <summary>Yaw inertia relative to mass x front axle distance x rear axle distance.</summary>
    public required double DynamicIndex { get; init; }

    public double WheelBase => CgToFrontAxle + CgToRearAxle;
    public double YawInertia => Mass * CgToFrontAxle * CgToRearAxle * DynamicIndex;
}

/// <summary>Position and motion over the ground. World axes: x and y horizontal, z up.</summary>
public sealed class Body(BodySpec spec)
{
    public double X, Y, Heading, VelocityX, VelocityY, YawRate;

    public double Speed => SimMath.Hypot(VelocityX, VelocityY);
    public double Forward => Math.Cos(Heading) * VelocityX + Math.Sin(Heading) * VelocityY;
    public double Left => -Math.Sin(Heading) * VelocityX + Math.Cos(Heading) * VelocityY;

    public (double X, double Y) ToWorld(double forward, double left) =>
        (X + Math.Cos(Heading) * forward - Math.Sin(Heading) * left, Y + Math.Sin(Heading) * forward + Math.Cos(Heading) * left);

    /// <summary>Applies forces given along the car's own axes, plus a yaw torque.</summary>
    public void Integrate(double forward, double left, double yawTorque, double h)
    {
        double sin = Math.Sin(Heading), cos = Math.Cos(Heading);
        VelocityX += h * (cos * forward - sin * left) / spec.Mass;
        VelocityY += h * (sin * forward + cos * left) / spec.Mass;
        YawRate += h * yawTorque / spec.YawInertia;
        Heading += h * YawRate;
        X += h * VelocityX;
        Y += h * VelocityY;
    }

    public void Place(double x, double y, double heading)
    {
        (X, Y, Heading) = (x, y, heading);
        VelocityX = VelocityY = YawRate = 0;
    }
}
